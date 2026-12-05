// Campaign dispatch + reply engine (movidos de server.js -- grupo D do mapa Onda 3, Run E).
// Movimento puro: corpos identicos aos de server.js na revisao 0ae005a (apos runs A-D; funcoes
// renumeradas mas nao alteradas). Ordem de declaracao segue o agrupamento funcional (dispatch,
// depois reply), nao a ordem fisica original -- declaracoes de funcao top-level sao hoisted,
// entao a reordenacao dentro do mesmo modulo nao muda semantica.
//
// NOTA DE TOPOLOGIA: o mapa original previa dispatch.js e reply.js como modulos separados, mas
// ha ciclo real de chamadas entre os dois grupos:
//   - executeCampaignDispatch (dispatch) chama markCampaignLeadWaitingReply,
//     updateLeadConversationState e updateLeadImportItemCampaignProgress (reply).
//   - startNextCampaignLeadInQueue e continueCampaignLeadFromReply (reply) chamam
//     buildDispatchLeads e getClientName (dispatch).
// Por isso os dois grupos foram fundidos neste unico arquivo, conforme a regra do run
// ("se a divisao em 4 criar ciclo interno, mescle os modulos conflitantes").

import { normalizeString } from "../textNormalize.js";
import { supabase, pgDatabasePool } from "../services/database.js";
import { wrapMessageUrlsWithSmartLinks } from "../services/smartLinks.js";
import { normalizeIsoDate } from "../services/httpInfra.js";
import {
  isMissingSchemaError,
  leadMatchesCampaignSegmentation,
} from "../services/analytics.js";
import {
  sanitizePhone,
  buildPhoneLookupVariants,
} from "../services/leadImport.js";
import {
  logCampaignDispatch,
  checkEvolutionInstanceHealth,
  DEFAULT_REQUEST_TIMEOUT_MS,
  getLeadClientEvolutionInstances,
  resolveInstanceIdentifier,
  extractEvolutionInstanceSlug,
} from "../services/evolution.js";
import {
  getSegmentationCatalog,
  isFilterShape,
  normalizeFilters,
  leadMatchesSegmentation,
} from "../segmentation.js";
import {
  dispatchCampaignSequence,
  getCampaignStepPlan,
  normalizeCampaignAnalyticsMeta,
  postEvolutionPayload,
  applyMessagePlaceholders,
} from "../campaign-outbound.js";
import { maskPhoneForLog, leadsTableName } from "../services/tenant.js";
import {
  resolveCampaignDispatchSettings,
  getSafeDispatchSettingsLog,
  logCampaignReplyFlow,
  resolveEnvCampaignQualificationWebhookSettings,
} from "./settings.js";
import { createLeadMessaging } from "../domains/shared/leadMessaging.js";
import { claimQueueLead, isStaleQueueClaim, releaseQueueLead } from "./queueClaim.js";
import { evaluateQueueSendWindow, nextDayWindowOpening } from "./queueBrakes.js";
import { DEFERRAL_REASON, clearQueueDeferral, deferQueue, hasQueueDeferral } from "./queueDeferral.js";
import { isPhoneOptedOut } from "../services/optOut.js";
import { buildQuotaGateForWebhook } from "../services/campaignQuotaGate.js";
import { getLeadClientN8nSettings } from "../services/n8nSettings.js";
import { evaluateReplySendGate } from "./sendGate.js";
import { phoneSpellingsOf } from "../services/canonicalPhone.js";
import { splitProgressPatch, sqlPatchCampaignProgress } from "./progressSql.js";
import { compararAndamentoComTabela } from "./leadStateShadow.js";
import { evaluateReplyContinuation, isCampaignEnded, isCampaignStopped, queueAllowedByLots, readInboundShape } from "./replyGuard.js";
import { afterSegment, decideBranchReply, pendingReplyTimeoutDays, segmentEndIndex, sequenceHasBranches } from "./replyBranch.js";
import { darLeadAoDonoDoBastao, escolherChipDoBastao } from "./handoffOwner.js";

const { appendLeadMessage } = createLeadMessaging({
  supabase,
  normalizeString,
  leadsTableName,
  isMissingSchemaError,
});

/**
 * Prepara o texto do passo da campanha para o lead individualizado,
 * auto-encurtando URLs em smart links rastreados caso configurado ou
 * por padrão quando existirem links HTTP/HTTPS.
 */
export async function prepareCampaignStepText({
  text,
  clientId,
  leadId = null,
  campaignId = null,
  dispatchId = null,
  trackLinks = true,
  pool = pgDatabasePool,
  baseUrl = process.env.APP_BASE_URL || process.env.PUBLIC_APP_URL || "https://crm.vexoia.com",
} = {}) {
  if (!text || typeof text !== "string") return text;
  if (trackLinks === false) return text;
  if (!/https?:\/\//i.test(text)) return text;
  if (!pool) return text;

  try {
    return await wrapMessageUrlsWithSmartLinks(pool, {
      text,
      clientId,
      leadId,
      campaignId,
      dispatchId,
      baseUrl,
    });
  } catch (err) {
    console.warn("[campaign/dispatch] Falha ao auto-encurtar links com smart links:", err?.message);
    return text;
  }
}

// ---- dispatch ----

export async function getClientName(clientId) {
  if (!supabase) return clientId;

  const { data, error } = await supabase
    .from("leads_clients")
    .select("id, name")
    .eq("id", clientId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data?.name || clientId;
}

// Catálogo de segmentação (fields[] + featuredKpis) do tenant. Leitura leve.
export async function getSegmentationCatalogForClient(clientId) {
  const empty = { version: 2, fields: [], featuredKpis: [] };
  if (!supabase || !clientId) return empty;
  const { data, error } = await supabase
    .from("lead_client_n8n_settings")
    .select("segmentation_config")
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) {
    if (isMissingSchemaError(error)) return empty;
    throw error;
  }
  return getSegmentationCatalog(data?.segmentation_config);
}

// Campanha de público do Banco de Dados (analytics_meta.audienceCriteria é objeto). A tela grava esse público como
// uma planilha própria (sourceType "banco") e põe o id dela em import_id; sem esse id, a origem cai em NULL, que
// buildDispatchLeads lê como "todas as planilhas" (o filtro de import_id abaixo só entra quando há valor). Foi assim que
// a campanha 0d3e7b15, de 2 leads, montou lote de 504 (21/10/2026). A tela manda audienceCriteria: null quando não é
// Banco, então a chave existir não basta: precisa ser objeto.
export function hasBancoAudienceCriteria(campaign) {
  const criteria = campaign?.analytics_meta?.audienceCriteria;
  return Boolean(criteria) && typeof criteria === "object" && !Array.isArray(criteria);
}

// Origem dos leads de uma campanha. Uma campanha pode apontar para varias
// planilhas importadas: a lista fica em analytics_meta.importIds (jsonb), e a
// coluna import_id guarda a primeira, para nao quebrar quem le so a coluna.
export function resolveCampaignImportSelection(campaign) {
  if (campaign?.analytics_meta?.importSource === "__crm__") return "__crm__";
  const many = campaign?.analytics_meta?.importIds;
  if (Array.isArray(many) && many.length > 0) return many;
  return campaign?.import_id || null;
}

// Origem de uma campanha para os caminhos que MONTAM OU RODAM LOTE.
// Diferente de resolveCampaignImportSelection, aqui campanha de público do Banco sem origem NAO vira "todas as
// planilhas": ela e um erro. Em buildDispatchLeads o filtro de import_id so e aplicado quando ha valor, entao null/[]/""
// devolvem a base inteira do tenant. Foi assim que uma campanha de 2 leads montou lote de 504 (0d3e7b15, 21/10/2026).
//
// Divida conhecida: NULL ainda significa "todas" para campanha que nao e do Banco — a tela grava NULL quando o dono
// escolhe "Todas as planilhas" (padrao do seletor). So campanhas novas gravam importSource "__all__"; a trava final
// (NULL = erro sempre) espera o historico estar preenchido.
export function resolveCampaignImportSelectionStrict(campaign) {
  const selection = resolveCampaignImportSelection(campaign);
  if (selection === "__crm__" || selection === "__all__") return selection;
  if (Array.isArray(selection) && selection.length > 0) return selection;
  if (typeof selection === "string" && selection.trim() !== "") return selection;
  // Ausência: quem chamou precisa recusar (CAMPAIGN_WITHOUT_SOURCE). Devolver "__crm__" aqui só fazia a trava passar:
  // o executor monta o lote com resolveCampaignImportSelection, que devolve null, e null lê todas as planilhas.
  if (hasBancoAudienceCriteria(campaign)) return null;
  return "__all__";
}

// SPEC 17: o limite de um lote é o do PRÓPRIO lote. Lote sem fatia (limit_per_run nulo) cobre o público inteiro.
// O limit_per_run da CAMPANHA deixou de ser fallback: era o "50" padrão da tela, que ninguém escolhe e que cortava
// campanha sem lotes em silêncio (120 leads, saíam 50). Ocorrência recorrente continua sem limite. Lotes que já
// existiam no deploy ganham o limite efetivo de antes por scripts/backfillDispatchLimit.js, rodado ANTES do deploy.
export function resolveDispatchLeadLimit(dispatch, { isOccurrence = false } = {}) {
  if (isOccurrence) return null;
  const limit = Number(dispatch?.limit_per_run);
  return Number.isInteger(limit) && limit > 0 ? limit : null;
}

export async function buildDispatchLeads({ clientId, importId = null, limit = null, offset = null, segmentation = null, excludeDispatchId = null, excludeCampaignId = null, supabaseClient = null }) {
  const client = supabaseClient || supabase;
  if (!client) return [];

  // Roteamento de segmentação unificada:
  //  - shape novo { filters:[...] } → catálogo do tenant + matcher genérico.
  //  - shape legado { gender, productType, ... } → matcher hardcoded (compat, não muda campanha antiga).
  let segMatcher;
  if (isFilterShape(segmentation)) {
    const catalog = await getSegmentationCatalogForClient(clientId);
    const filters = normalizeFilters(segmentation, catalog);
    segMatcher = (item) => leadMatchesSegmentation(item, catalog.fields, filters);
  } else {
    segMatcher = (item) => leadMatchesCampaignSegmentation(item, segmentation);
  }

  let allData = [];
  const PAGE_SIZE = 1000;
  let from = 0;
  let hasMore = true;

  // Opt-out NÃO filtra esta lista, de propósito. Quem pediu para sair continua na lista e é pulado no ENVIO
  // (dispatchCampaignSequence, lendo a fonte única em services/optOut.js), onde o lote registra o run 'skipped'.
  // Tirar daqui mexia em duas coisas que dependem de a lista ser estável: a janela limit/offset dos lotes (um pedido de
  // saída entre dois lotes deslocava a janela do seguinte) e o fechamento do lote (alvo congelado maior que o processado
  // deixava o lote 'interrupted' com pendente que nunca seria enviado). Efeito colateral aceito: prévia e contagem de
  // público incluem quem está em opt-out.

  while (hasMore) {
    let query;
    if (importId === "__crm__") {
      query = client
        .from("leads")
        .select("id, client_id, telefone, created_at, nome, tipo_cliente, faixa_consumo, qualificacao, cidade, estado, status, opt_out, metadata, dados")
        .eq("client_id", clientId)
        .not("telefone", "is", null)
        .order("created_at", { ascending: false })
        // Desempate por id: importação em lote grava muitos leads com created_at igual, e em empate o Postgres
        // devolve ordem arbitrária, que muda entre consultas. O lote é fatia por POSIÇÃO (slice offset/limit)
        // e a leitura é paginada (range): sem desempate, o mesmo lead caía em dois lotes e recebia duas vezes
        // (campanha 3206272b, 14/10/2026: 67 envios para 50 telefones). Mesmo critério de leadListQuery.js.
        .order("id", { ascending: true });
    } else {
      query = client
        .from("lead_import_items")
        .select("id, import_id, client_id, lead_id, telefone, normalized_data, created_at")
        .eq("client_id", clientId)
        .eq("imported", true)
        .not("telefone", "is", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true }); // desempate: ver comentário acima (lote por posição)

      if (Array.isArray(importId)) {
        // Selecao de varias planilhas na tela de disparo: uma campanha pode
        // apontar para mais de uma base importada.
        if (importId.length > 0) query = query.in("import_id", importId);
      } else if (importId && importId !== "__all__") {
        if (importId.includes(",")) {
          const ids = importId.split(",").map((id) => id.trim()).filter(Boolean);
          if (ids.length > 0) query = query.in("import_id", ids);
        } else {
          query = query.eq("import_id", importId);
        }
      }
    }

    // Optimization: If no segmentation, no exclude, and limit <= PAGE_SIZE, we can just fetch one page.
    if (limit && Number.isInteger(limit) && limit > 0 && !segmentation && !excludeDispatchId && !excludeCampaignId && (!offset || offset === 0) && limit <= PAGE_SIZE) {
      query = query.limit(limit);
      const { data, error } = await query;
      if (error) throw error;
      allData = data || [];
      hasMore = false;
      break;
    }

    const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
    if (error) throw error;

    if (!data || data.length === 0) {
      hasMore = false;
    } else {
      allData = allData.concat(data);
      if (data.length < PAGE_SIZE) {
        hasMore = false;
      } else {
        from += PAGE_SIZE;
      }
    }
  }

  const leads = Array.from(
    new Map(
      (allData || [])
        .map((item) => {
          const isCrm = importId === "__crm__";
          const normalizedData = isCrm
            ? item
            : (item.normalized_data && typeof item.normalized_data === "object" ? item.normalized_data : {});

          return {
            id: item.id,
            import_id: isCrm ? "__crm__" : item.import_id,
            client_id: item.client_id,
            lead_id: isCrm ? item.id : (item.lead_id || null),
            telefone: sanitizePhone(item.telefone),
            normalized_data: normalizedData,
            nome: normalizeString(isCrm ? item.nome : normalizedData.nome),
            tipo_cliente: normalizeString(isCrm ? item.tipo_cliente : normalizedData.tipo_cliente),
            faixa_consumo: normalizeString(isCrm ? item.faixa_consumo : normalizedData.faixa_consumo),
            cidade: normalizeString(isCrm ? item.cidade : normalizedData.cidade),
            estado: normalizeString(isCrm ? item.estado : normalizedData.estado),
            status: normalizeString(isCrm ? item.status : normalizedData.status),
            data_hora: normalizeIsoDate(isCrm ? item.created_at : normalizedData.data_hora),
            qualificacao: normalizeString(isCrm ? item.qualificacao : normalizedData.qualificacao),
            created_at: item.created_at,
          };
        })
        .filter((item) => !!item.telefone)
        .filter((item) => segMatcher(item))
        .map((item) => [item.telefone, item])
    ).values()
  );

  // Definição da janela do lote: quando limit/offset são especificados (campanhas divididas em lotes),
  // os candidatos deste lote são exatamente a fatia [offset, offset + limit).
  // Quando não há limite (ex.: ocorrência de campanha recorrente cobrindo o público inteiro), cobre todos.
  let batchLeads = leads;
  if (limit && Number.isInteger(limit) && limit > 0) {
    const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    batchLeads = batchLeads.slice(start, start + limit);
  }

  // Deduplicação por campanha (excludeCampaignId): remove leads que já foram enviados ou estão em processamento
  // em qualquer lote anterior da mesma campanha (evita re-envio e calcula pendentes reais).
  if (excludeCampaignId) {
    const { data: touchedRows, error: touchedError } = await client
      .from("campaign_dispatch_runs")
      .select("lead_id, phone, status")
      .eq("campaign_id", excludeCampaignId)
      .in("status", ["sent", "claimed"]);
    if (touchedError) {
      throw touchedError;
    }
    const touchedLeadIds = new Set(
      (touchedRows || [])
        .map((row) => row.lead_id)
        .filter((id) => id != null)
    );
    const touchedPhones = new Set(
      (touchedRows || [])
        .map((row) => normalizeString(row.phone).replace(/\D/g, ""))
        .filter(Boolean)
    );
    if (touchedLeadIds.size > 0 || touchedPhones.size > 0) {
      batchLeads = batchLeads.filter((lead) => {
        if (lead.id && touchedLeadIds.has(lead.id)) return false;
        const normPhone = normalizeString(lead.telefone).replace(/\D/g, "");
        if (normPhone && touchedPhones.has(normPhone)) return false;
        return true;
      });
    }
  }

  // Defeito A / Elegibilidade por disparo: remove da fila todo lead que JÁ tem registro
  // neste disparo (qualquer status: claimed/sent/failed/skipped/invalid_number) → já tocado = fora.
  // Escopo é POR DISPARO (excludeDispatchId), restrito aos alvos DESTE lote.
  if (excludeDispatchId) {
    const { data: touchedRows, error: touchedError } = await client
      .from("campaign_dispatch_runs")
      .select("lead_id, phone")
      .eq("dispatch_id", excludeDispatchId);
    if (touchedError) {
      throw touchedError;
    }
    const touchedLeadIds = new Set(
      (touchedRows || [])
        .map((row) => row.lead_id)
        .filter((id) => id != null)
    );
    const touchedPhones = new Set(
      (touchedRows || [])
        .map((row) => normalizeString(row.phone).replace(/\D/g, ""))
        .filter(Boolean)
    );
    if (touchedLeadIds.size > 0 || touchedPhones.size > 0) {
      batchLeads = batchLeads.filter((lead) => {
        if (lead.id && touchedLeadIds.has(lead.id)) return false;
        const normPhone = normalizeString(lead.telefone).replace(/\D/g, "");
        if (normPhone && touchedPhones.has(normPhone)) return false;
        return true;
      });
    }
  }

  return batchLeads;
}

/**
 * Monta a lista de telefones a gravar em `campaigns.phones` (os usados no disparo Evolution).
 * Prioriza o resumo do dispatch (mesmos valores do payload HTTP) para manter `campaigns.phones`
 * alinhado mesmo que os objetos lead usem nomes de campo alternativos ou normalização diferente.
 */
export function resolveCampaignPhonesForRow(leads, dispatchSummary) {
  const fromSummary = Array.isArray(dispatchSummary?.successPhones)
    ? dispatchSummary.successPhones.filter((p) => typeof p === "string" && p.trim())
    : [];
  const fromLeads = Array.isArray(leads)
    ? leads
      .map((lead) => lead?.telefone || lead?.phone || lead?.number)
      .filter((p) => typeof p === "string" && p.trim())
    : [];

  return [...new Set(
    [...fromLeads, ...fromSummary]
      .map(String)
      .filter((p) => /^\+?\d{8,15}$/.test(p.replace(/[\s\-().]/g, "")))
  )];
}

export function buildCampaignWebhookPayload({ campaign, clientName, leads, triggerSource = "manual" }) {
  const analyticsMeta = normalizeCampaignAnalyticsMeta(campaign.analytics_meta);
  const message = normalizeString(analyticsMeta.message);
  const image = analyticsMeta.image && typeof analyticsMeta.image === "object" ? analyticsMeta.image : null;

  return {
    source: "vexocrm",
    action: "campaign_dispatch",
    triggerSource,
    campaignId: campaign.id,
    campaignName: campaign.name,
    userId: campaign.created_by_uid || null,
    requestedBy: {
      uid: campaign.created_by_uid || null,
      email: campaign.created_by_email || null,
    },
    requestedAt: new Date().toISOString(),
    scheduledFor: campaign.scheduled_for || null,
    client: { id: campaign.client_id, name: clientName },
    importId: campaign.import_id || null,
    limit: campaign.limit_per_run,
    segmentation: analyticsMeta.segmentation || null,
    message,
    image,
    media: image
      ? {
          kind: "image",
          name: image.name || "campanha",
          mimeType: image.type || "image/jpeg",
          size: image.size || null,
          dataUrl: image.dataUrl || null,
        }
      : null,
    total: leads.length,
    phones: leads.map((lead) => lead.telefone),
    leads: leads.map((lead) => ({
      id: lead.id,
      telefone: lead.telefone,
      nome: lead.nome,
      cidade: lead.cidade,
      estado: lead.estado,
      status: lead.status,
      tipo_cliente: lead.tipo_cliente,
      faixa_consumo: lead.faixa_consumo,
      qualificacao: lead.qualificacao,
      data_hora: lead.data_hora,
      created_at: lead.created_at,
    })),
  };
}

export async function insertCampaignDispatchLog({
  campaign,
  status,
  triggerSource,
  message = null,
  payload = null,
  n8nResponse = null,
  error = null,
  totalLeads = null,
  webhookStatus = null,
}) {
  if (!supabase || !campaign?.id) return;

  const { error: insertError } = await supabase.from("campaign_dispatch_logs").insert({
    campaign_id: campaign.id,
    client_id: campaign.client_id,
    status,
    trigger_source: triggerSource,
    message,
    total_leads: totalLeads,
    webhook_status: webhookStatus,
    payload,
    n8n_response: n8nResponse,
    error_message: error,
  });

  if (insertError && !isMissingSchemaError(insertError)) {
    console.error("campaign dispatch log insert error:", insertError);
  }
}

export function canCampaignBeDispatched(status) {
  return ["active", "draft", "scheduled", "failed"].includes(normalizeString(status));
}

export async function claimCampaignForDispatch(campaign, triggerSource) {
  const now = new Date().toISOString();
  const analyticsMeta = normalizeCampaignAnalyticsMeta(campaign.analytics_meta);
  const processingMeta = {
    ...analyticsMeta,
    dispatch: {
      ...normalizeCampaignAnalyticsMeta(analyticsMeta.dispatch),
      status: "processing",
      triggerSource,
      startedAt: now,
      updatedAt: now,
      error: null,
    },
  };

  let { data, error } = await supabase
    .from("campaigns")
    .update({
      status: "processing",
      analytics_meta: processingMeta,
    })
    .eq("id", campaign.id)
    .is("last_triggered_at", null)
    .in("status", ["active", "draft", "scheduled", "failed"])
    .select("id, name, client_id, import_id, limit_per_run, webhook_url, webhook_token, status, scheduled_for, last_triggered_at, archived_at, created_by_uid, created_by_email, analytics_meta")
    .maybeSingle();

  if (error && isMissingSchemaError(error)) {
    const fallback = await supabase
      .from("campaigns")
      .update({ status: "processing" })
      .eq("id", campaign.id)
      .is("last_triggered_at", null)
      .in("status", ["active", "draft", "scheduled", "failed"])
      .select("id, name, client_id, import_id, limit_per_run, webhook_url, webhook_token, status, scheduled_for, last_triggered_at, archived_at, created_by_uid, created_by_email")
      .maybeSingle();
    data = fallback.data ? { ...fallback.data, analytics_meta: processingMeta } : fallback.data;
    error = fallback.error;
  }

  if (error) {
    throw error;
  }

  if (!data) {
    const lockError = new Error("Campaign is already processing or already sent");
    lockError.statusCode = 409;
    lockError.code = "CAMPAIGN_ALREADY_LOCKED";
    throw lockError;
  }

  await insertCampaignDispatchLog({
    campaign: data,
    status: "processing",
    triggerSource,
    message: "Campanha entrou em processamento.",
  });

  return data;
}

export async function markCampaignDispatchFailed(campaign, { triggerSource, error, webhookStatus = null }) {
  const now = new Date().toISOString();
  const analyticsMeta = normalizeCampaignAnalyticsMeta(campaign.analytics_meta);
  const errorMessage = error instanceof Error ? error.message : String(error);
  const nextMeta = {
    ...analyticsMeta,
    dispatch: {
      ...normalizeCampaignAnalyticsMeta(analyticsMeta.dispatch),
      status: "failed",
      triggerSource,
      error: errorMessage,
      failedAt: now,
      updatedAt: now,
      webhookStatus,
    },
  };

  let { error: updateError } = await supabase
    .from("campaigns")
    .update({
      status: "failed",
      analytics_meta: nextMeta,
    })
    .eq("id", campaign.id);

  if (updateError && isMissingSchemaError(updateError)) {
    const fallback = await supabase
      .from("campaigns")
      .update({ status: "failed" })
      .eq("id", campaign.id);
    updateError = fallback.error;
  }

  if (updateError) {
    console.error("campaign failed state update error:", updateError);
  }

  await insertCampaignDispatchLog({
    campaign,
    status: "failed",
    triggerSource,
    message: "Falha ao disparar campanha.",
    error: errorMessage,
    webhookStatus,
  });
}

export async function executeCampaignDispatch(campaign, { triggerSource = "manual" } = {}) {
  if (!supabase) {
    throw new Error("Database is not configured");
  }

  if (!campaign) {
    const error = new Error("Campaign not found");
    error.statusCode = 404;
    error.code = "CAMPAIGN_NOT_FOUND";
    throw error;
  }

  if (!canCampaignBeDispatched(campaign.status)) {
    const error = new Error(`Campaign cannot be dispatched from status ${campaign.status}`);
    error.statusCode = 400;
    error.code = "CAMPAIGN_NOT_DISPATCHABLE";
    throw error;
  }

  if (campaign.archived_at) {
    const error = new Error("Campaign is archived");
    error.statusCode = 400;
    error.code = "CAMPAIGN_ARCHIVED";
    throw error;
  }

  const claimedCampaign = await claimCampaignForDispatch(campaign, triggerSource);
  const analyticsMeta = normalizeCampaignAnalyticsMeta(claimedCampaign.analytics_meta);
  const leads = await buildDispatchLeads({
    clientId: claimedCampaign.client_id,
    importId: claimedCampaign.import_id || null,
    limit: claimedCampaign.limit_per_run,
    segmentation: analyticsMeta.segmentation || null,
  });

  if (leads.length === 0) {
    const error = new Error("No leads found for this campaign");
    error.statusCode = 404;
    error.code = "NO_DISPATCH_LEADS";
    await markCampaignDispatchFailed(claimedCampaign, { triggerSource, error });
    throw error;
  }

  const clientName = await getClientName(claimedCampaign.client_id);

  // Campaign dispatch uses the same Evolution pipeline as POST /api/campaigns/direct-dispatch:
  // - URL/token from tenant settings (resolveDispatchWebhookSettings), optionally cached on the row.
  // - Per-lead execution via dispatchCampaignSequence: step order, delayAfterSeconds between steps,
  //   leadDelaySeconds between leads, waitForReply / reply timeouts from analytics_meta.dispatchOptions.
  // Always use the same Evolution endpoint as direct dispatch (tenant settings), not the global n8n webhook env.
  const dispatchSettings = await resolveCampaignDispatchSettings(claimedCampaign.client_id, claimedCampaign);
  const { webhookUrl, webhookToken } = dispatchSettings;
  logCampaignDispatch("info", "settings_resolved", {
    clientId: claimedCampaign.client_id,
    campaignId: claimedCampaign.id,
    campaignName: claimedCampaign.name,
    triggerSource,
    mode: "campaign_dispatch",
    ...getSafeDispatchSettingsLog(dispatchSettings),
    usingCachedCampaignSettings: dispatchSettings.usingCachedCampaignSettings,
    tenantSettingsSource: dispatchSettings.tenantSettingsSource,
  });
  if (!webhookUrl) {
    const error = new Error("Configure uma URL ativa de disparo Evolution para esta empresa");
    error.statusCode = 400;
    error.code = "EVOLUTION_SETTINGS_MISSING";
    await markCampaignDispatchFailed(claimedCampaign, { triggerSource, error });
    throw error;
  }

  try {
    await checkEvolutionInstanceHealth({
      webhookUrl,
      webhookToken,
      context: {
        clientId: claimedCampaign.client_id,
        campaignId: claimedCampaign.id,
        campaignName: claimedCampaign.name,
        triggerSource,
        mode: "campaign_dispatch",
      },
    });
  } catch (error) {
    await markCampaignDispatchFailed(claimedCampaign, {
      triggerSource,
      error,
      webhookStatus: error?.statusCode || 502,
    });
    throw error;
  }

  const stepPlan = getCampaignStepPlan(claimedCampaign.analytics_meta);
  const meta = stepPlan.analyticsMeta;
  const waitForReply = stepPlan.shouldUseReplyFlow;
  const keepCampaignProcessing = waitForReply;
  const leadsToDispatch = leads;
  const immediateSteps = waitForReply ? stepPlan.immediateSteps : stepPlan.enabledSteps;
  const firstReplyStepIndex = waitForReply ? (stepPlan.replySteps[0]?.index ?? null) : null;

  // Instrumentacao do lado da ESCRITA. Ate aqui so a leitura logava, entao
  // "progresso sem waitForReply" era indistinguivel de "nunca foi gravado".
  logCampaignReplyFlow("info", "step_plan", {
    clientId: claimedCampaign.client_id,
    campaignId: claimedCampaign.id,
    shouldUseReplyFlow: stepPlan.shouldUseReplyFlow,
    enabledSteps: stepPlan.enabledSteps.length,
    immediateSteps: immediateSteps.length,
    replySteps: stepPlan.replySteps.length,
    firstReplyStepIndex,
    dispatchOptionsWaitForReply: meta.dispatchOptions?.waitForReply ?? null,
  });

  if (waitForReply && immediateSteps.length === 0) {
    const error = new Error("Campanhas com resposta avancada precisam de pelo menos um passo imediato antes da resposta.");
    error.statusCode = 400;
    error.code = "CAMPAIGN_REPLY_FLOW_INVALID";
    await markCampaignDispatchFailed(claimedCampaign, { triggerSource, error });
    throw error;
  }

  let dispatchSummary = null;
  let webhookStatus = null;
  try {
    const { summary } = await dispatchCampaignSequence({
      webhookUrl,
      webhookToken,
      leads: leadsToDispatch,
      analyticsMeta: {
        ...meta,
        sequence: immediateSteps,
      },
      transformStepText: async ({ text, lead }) => {
        const trackLinksOption = claimedCampaign?.track_links ?? meta?.dispatchOptions?.trackLinks ?? true;
        return prepareCampaignStepText({
          text,
          clientId: claimedCampaign.client_id,
          leadId: lead?.id || null,
          campaignId: claimedCampaign.id,
          trackLinks: trackLinksOption,
        });
      },
      context: {
        campaign: {
          id: claimedCampaign.id,
          name: claimedCampaign.name,
          mode: "campaign_dispatch",
          triggerSource,
        },
        client: { id: claimedCampaign.client_id, name: clientName },
      },
      onLeadDispatched: async ({ lead, phone, sentAt, lastStep, lastStepIndex }) => {
        if (waitForReply) {
          await markCampaignLeadWaitingReply({
            clientId: claimedCampaign.client_id,
            lead,
            phone,
            campaign: claimedCampaign,
            step: lastStep,
            stepIndex: Number.isInteger(lastStepIndex) ? lastStepIndex : immediateSteps.length - 1,
            totalSteps: stepPlan.enabledSteps.length,
            dispatchedAt: sentAt || new Date().toISOString(),
            nextStepIndex: firstReplyStepIndex,
            status: "aguardando_usuario",
          });
        } else {
          // Campanha sem resposta: marcar como "em_atendimento" e depois "finalizado"
          await updateLeadConversationState({
            clientId: claimedCampaign.client_id,
            phone,
            statusConversa: "finalizado",
            ultimaInteracaoBot: sentAt || new Date().toISOString(),
          });
          if (lead?.id) {
            const progressPatch = {
              campaignId: claimedCampaign.id,
              campaignName: claimedCampaign.name || null,
              leadName: normalizeString(lead?.nome) || null,
              status: "finalizado",
              leadStatus: "sequencia_concluida",
              currentStepIndex: Number.isInteger(lastStepIndex) ? lastStepIndex : immediateSteps.length - 1,
              nextStepIndex: null,
              totalSteps: stepPlan.enabledSteps.length,
              updatedAt: sentAt || new Date().toISOString(),
              completedAt: sentAt || new Date().toISOString(),
            };
            await updateLeadImportItemCampaignProgress({
              clientId: claimedCampaign.client_id,
              leadImportItemId: lead.id,
              campaignId: claimedCampaign.id,
              progressPatch,
              statusConversa: "finalizado",
              ultimaInteracaoBot: sentAt || new Date().toISOString(),
            });
          }
        }
      },
    });
    dispatchSummary = summary;

    // Antibloqueio: o freio do lote (lista ruim, falhas seguidas) ou o chip restrito parou o envio. A campanha fica
    // 'failed' com o motivo na tela; o aviso no WhatsApp já saiu no motor de envio.
    if (summary.freio) {
      const error = new Error(summary.freio.motivo);
      error.statusCode = 409;
      error.code = "EVOLUTION_TRIGGER_FAILED";
      await markCampaignDispatchFailed(claimedCampaign, { triggerSource, error, webhookStatus: 409 });
      throw error;
    }

    if (summary.successCount <= 0) {
      const firstReason = summary.failures[0]?.reason || "Evolution dispatch returned no successful sends";
      const error = new Error(firstReason);
      error.statusCode = 502;
      error.code = "EVOLUTION_TRIGGER_FAILED";
      await markCampaignDispatchFailed(claimedCampaign, { triggerSource, error, webhookStatus: 502 });
      throw error;
    }
    webhookStatus = 200;
  } catch (error) {
    if (error?.code !== "EVOLUTION_TRIGGER_FAILED") {
      await markCampaignDispatchFailed(claimedCampaign, { triggerSource, error, webhookStatus });
    }
    throw error;
  }

  const auditPayload = buildCampaignWebhookPayload({
    campaign: claimedCampaign,
    clientName,
    leads: leadsToDispatch,
    triggerSource,
  });
  const completedAt = new Date().toISOString();
  const nextAnalyticsMeta = {
    ...analyticsMeta,
    dispatch: {
      ...normalizeCampaignAnalyticsMeta(analyticsMeta.dispatch),
      status: keepCampaignProcessing ? "processing" : "sent",
      triggerSource,
      total: leadsToDispatch.length,
      successCount: dispatchSummary?.successCount ?? null,
      failureCount: dispatchSummary?.failureCount ?? null,
      webhookStatus,
      provider: "evolution",
      evolutionSummary: null,
      n8nResponse: null,
      sentAt: completedAt,
      updatedAt: completedAt,
    },
  };

  const phonesForRow = resolveCampaignPhonesForRow(leadsToDispatch, dispatchSummary);

  let { error: updateError } = await supabase
    .from("campaigns")
    .update({
      status: keepCampaignProcessing ? "processing" : "sent",
      last_triggered_at: completedAt,
      scheduled_for: null,
      phones: phonesForRow,
      analytics_meta: nextAnalyticsMeta,
    })
    .eq("id", campaign.id);

  if (updateError && isMissingSchemaError(updateError)) {
    const fallback = await supabase
      .from("campaigns")
      .update({
        status: keepCampaignProcessing ? "processing" : "sent",
        last_triggered_at: completedAt,
        scheduled_for: null,
        phones: phonesForRow,
      })
      .eq("id", campaign.id);
    updateError = fallback.error;
  }

  if (updateError) {
    throw updateError;
  }

  await insertCampaignDispatchLog({
    campaign: claimedCampaign,
    status: keepCampaignProcessing ? "processing" : "sent",
    triggerSource,
    message: keepCampaignProcessing
      ? "Campanha iniciou o fluxo com espera por resposta do lead."
      : "Campanha enviada via Evolution com sucesso.",
    payload: auditPayload,
    n8nResponse: dispatchSummary && typeof dispatchSummary === "object"
      ? JSON.stringify(dispatchSummary).slice(0, 8000)
      : null,
    totalLeads: leadsToDispatch.length,
    webhookStatus,
  });

  return {
    success: true,
    campaignId: claimedCampaign.id,
    campaignName: claimedCampaign.name,
    webhookUrl,
    total: leadsToDispatch.length,
    phones: auditPayload.phones,
    payload: auditPayload,
    n8nResponse: null,
  };
}

// ---- reply (fundido por ciclo dispatch<->reply, ver nota acima) ----

export async function startNextCampaignLeadInQueue({ campaign, clientId, repliedAt = null }) {
  if (!supabase || !campaign?.id || !clientId) {
    return { started: false, reason: "missing_context" };
  }

  const analyticsMeta = normalizeCampaignAnalyticsMeta(campaign.analytics_meta || {});
  const steps = analyticsMeta.sequence.filter((step) => step.enabled);
  if (analyticsMeta.dispatchOptions?.waitForReply !== true || steps.length === 0) {
    return { started: false, reason: "campaign_not_wait_for_reply" };
  }

  // Campanha parada não inicia ninguém; com lotes, só inicia se ainda houver lote vivo (campaign/replyGuard.js).
  // A GD 1 mandou mensagem fria a 3 contatos do Caio em 26/11 com todos os lotes pausados ou concluídos.
  if (isCampaignStopped(campaign.status)) {
    logCampaignReplyFlow("info", "queue_blocked_campaign_stopped", { clientId, campaignId: campaign.id, status: campaign.status });
    return { started: false, reason: "campaign_stopped" };
  }
  {
    const { data: lotes, error: lotesError } = await supabase
      .from("campaign_dispatches")
      .select("status")
      .eq("campaign_id", campaign.id);
    if (lotesError && !isMissingSchemaError(lotesError)) {
      // Sem saber o estado dos lotes, não inicia envio frio (nunca libera no escuro). Tabela de lotes ausente (banco sem
      // o sistema de lotes) = campanha sem lotes, como antes.
      console.error("[campaigns] proximo da fila recusado: lotes ilegiveis", { campaignId: campaign.id, error: lotesError.message });
      return { started: false, reason: "lots_unreadable" };
    }
    // F6 (03/12/2026), UM MOTOR SÓ: campanha com lotes manda aberturas SÓ pelos lotes. Antes a fila também mandava uma
    // abertura fria ao próximo lead a cada resposta, em paralelo com os lotes e sem recibo (campaign_dispatch_runs):
    // 14 dias até 03/12, Container LED 23, Terço 1 32, Nous 9 aberturas a mais, fora da conta dos lotes, da cota
    // planejada e da Auditoria. A fila continua só para campanha sem nenhum lote (o jeito antigo de campanha).
    const listaDeLotes = lotesError ? [] : lotes || [];
    if (listaDeLotes.length > 0) {
      logCampaignReplyFlow("info", "queue_off_campaign_uses_lots", { clientId, campaignId: campaign.id, lotes: listaDeLotes.length });
      return { started: false, reason: "campaign_uses_lots" };
    }
    if (!queueAllowedByLots(listaDeLotes.map((l) => l.status))) {
      logCampaignReplyFlow("info", "queue_blocked_no_live_lot", { clientId, campaignId: campaign.id });
      return { started: false, reason: "no_live_lot" };
    }
  }

  // Sem origem, buildDispatchLeads devolveria a base inteira de planilhas. Mesma regra dos outros pontos de lote
  // (__crm__ e "todas" passam), para nao virar recusa silenciosa de campanha de CRM com espera-resposta.
  if (!resolveCampaignImportSelectionStrict(campaign)) {
    console.error("[campaigns] proximo da fila recusado: campanha_sem_origem", { campaignId: campaign.id, clientId });
    return { started: false, reason: "campaign_without_source" };
  }

  // FREIO 1 — janela de envio. Iniciar o próximo lead é uma mensagem fria para quem nunca falou com a gente: fora do
  // horário do tenant ela não sai (29/10/2026: 15 de 47 leads iniciados pela fila em 7 dias saíram fora da janela). O
  // bloqueio NÃO perde o lead e NÃO deixa a campanha parada em silêncio: grava o adiamento (campaign_queue_deferrals) e o
  // agendador retoma quando a janela abrir. Nada foi reivindicado ainda, então não há claim a devolver.
  const janela = await evaluateQueueSendWindow(clientId);
  if (!janela.open) {
    await deferQueue(pgDatabasePool, {
      campaignId: campaign.id,
      clientId,
      reason: DEFERRAL_REASON.WINDOW,
      retryAfter: janela.retryAfter,
    });
    logCampaignReplyFlow("info", "queue_deferred_send_window", {
      clientId,
      campaignId: campaign.id,
      retryAfter: janela.retryAfter.toISOString(),
    });
    return { started: false, reason: "outside_send_window", deferred: true };
  }

  // CERCA INTENCIONAL — NÃO REMOVER NEM TORNAR NULA ACHANDO QUE É RESÍDUO (SPEC 17, dívida DT-001 em
  // docs/DIVIDAS-TECNICAS.md). O limit_per_run da CAMPANHA (o 50 padrão, ou o tamanho do lote) limita aqui quais leads a
  // fila pode iniciar. Esta fila inicia o próximo lead quando uma resposta conclui o anterior, FORA do agendador de
  // lotes: sem claim, sem cota do chip, sem janela de envio. Sem a cerca, concluir uma resposta poderia iniciar qualquer
  // lead da base que ainda não recebeu. Lote em si NÃO usa mais este valor (resolveDispatchLeadLimit).
  const allLeads = await buildDispatchLeads({
    clientId,
    importId: campaign.import_id || null,
    limit: campaign.limit_per_run,
    segmentation: analyticsMeta.segmentation || null,
  });

  const { data: importItems, error: importItemsError } = await supabase
    .from("lead_import_items")
    .select("id, telefone, normalized_data")
    .eq("client_id", clientId)
    .eq("import_id", campaign.import_id || null);

  if (importItemsError) throw importItemsError;
  const itemByPhone = new Map(
    (importItems || [])
      .map((item) => [sanitizePhone(item.telefone), item])
      .filter(([phone]) => Boolean(phone))
  );

  // F6a (03/12/2026): quem já tem envio registrado em QUALQUER lote desta campanha (run sent/claimed) não é candidato, mesmo
  // sem andamento no JSON. O andamento já sumiu de gente que recebeu (Terço 3, 26/11: gravação concorrente do JSON apagou a
  // chave de 53 pessoas); a fila, que só olhava o andamento, via essas pessoas como "nunca contatadas" e mandava a abertura
  // de novo. Leitura falhou: não inicia ninguém (nunca libera no escuro).
  let jaRecebeu;
  try {
    jaRecebeu = await findLeadsAlreadyReachedInCycle(pgDatabasePool, {
      campaignId: campaign.id,
      dispatchId: "00000000-0000-0000-0000-000000000000",
      occurrence: null,
    });
  } catch (err) {
    if (isMissingSchemaError(err) || String(err?.code) === "42P01") {
      // Banco sem o sistema de lotes (tabela ausente): não há envio de lote a respeitar, como antes.
      jaRecebeu = { phones: new Set(), leadIds: new Set() };
    } else {
      console.error("[campaigns] proximo da fila recusado: envios da campanha ilegiveis", { campaignId: campaign.id, error: err?.message || err });
      return { started: false, reason: "runs_unreadable" };
    }
  }
  const recebeuEmLote = (lead) => {
    const digits = String(lead?.telefone || "").replace(/\D/g, "");
    return (
      (lead?.id && jaRecebeu.leadIds.has(String(lead.id))) ||
      (digits && (jaRecebeu.phones.has(digits) || phoneSpellingsOf(digits).some((g) => jaRecebeu.phones.has(String(g).replace(/\D/g, "")))))
    );
  };

  const candidates = allLeads.filter((lead) => {
    if (recebeuEmLote(lead)) return false;
    const phone = sanitizePhone(lead.telefone);
    const item = itemByPhone.get(phone);
    const progress = extractCampaignProgress(item?.normalized_data || {}, campaign.id);
    return Object.keys(progress).length === 0 || isStaleQueueClaim(progress);
  });

  if (candidates.length === 0) {
    logCampaignReplyFlow("info", "queue_no_next_lead", {
      clientId,
      campaignId: campaign.id,
    });
    return { started: false, reason: "no_next_lead" };
  }

  const dispatchSettings = await resolveCampaignDispatchSettings(clientId, campaign);
  const { webhookUrl, webhookToken } = dispatchSettings;
  logCampaignDispatch("info", "settings_resolved", {
    clientId,
    campaignId: campaign.id,
    mode: "campaign_queue_progression",
    ...getSafeDispatchSettingsLog(dispatchSettings),
    usingCachedCampaignSettings: dispatchSettings.usingCachedCampaignSettings,
    tenantSettingsSource: dispatchSettings.tenantSettingsSource,
  });
  if (!webhookUrl) throw new Error("Configure uma URL ativa de disparo Evolution para esta empresa");
  await checkEvolutionInstanceHealth({
    webhookUrl,
    webhookToken,
    context: {
      clientId,
      campaignId: campaign.id,
      mode: "campaign_queue_progression",
    },
  });

  const firstStep = steps[0];

  // CLAIM ANTES DE ENVIAR (29/10/2026, campanha a1df2aa2: mesmo passo, mesmo telefone, duas respostas 201). O progresso só
  // era gravado depois do envio; duas execuções concorrentes escolhiam o mesmo lead e as duas enviavam. O claim grava um
  // progresso provisório num UPDATE condicional (queueClaim.js): só uma execução ganha, a outra cai no próximo candidato.
  // Lead sem item na planilha (fila de CRM) não tem onde guardar o claim: segue como antes.
  let nextLead = null;
  let targetItem = null;
  let claimed = false;
  for (const candidate of candidates) {
    // FREIO 3 — opt-out, ANTES do claim: quem saiu da lista nunca é reivindicado nem enviado, e a fila segue para o próximo.
    // Não é adiamento: o lead não volta (a próxima rodada o pula de novo). Erro de leitura = pula nesta rodada (nunca libera).
    let optOut = false;
    try {
      optOut = await isPhoneOptedOut(pgDatabasePool, { clientId, phone: candidate.telefone });
    } catch (err) {
      optOut = true;
      console.error("[campaigns] falha ao checar opt-out do candidato da fila; pulado nesta rodada:", err?.message || err);
    }
    if (optOut) {
      logCampaignReplyFlow("info", "queue_skipped_opt_out", { clientId, campaignId: campaign.id, phone: maskPhoneForLog(candidate.telefone) });
      continue;
    }
    const item = itemByPhone.get(sanitizePhone(candidate.telefone)) || null;
    if (!item?.id) {
      nextLead = candidate;
      break;
    }
    const won = await claimQueueLead(pgDatabasePool, {
      clientId,
      campaignId: campaign.id,
      leadImportItemId: item.id,
      phone: candidate.telefone,
    });
    if (won) {
      nextLead = candidate;
      targetItem = item;
      claimed = true;
      break;
    }
    logCampaignReplyFlow("info", "queue_claim_lost", {
      clientId,
      campaignId: campaign.id,
      phone: maskPhoneForLog(candidate.telefone),
    });
  }

  if (!nextLead) {
    logCampaignReplyFlow("info", "queue_no_next_lead", {
      clientId,
      campaignId: campaign.id,
    });
    return { started: false, reason: "no_next_lead" };
  }

  const releaseClaim = async () => {
    if (!claimed) return;
    claimed = false;
    await releaseQueueLead(pgDatabasePool, {
      clientId,
      campaignId: campaign.id,
      leadImportItemId: targetItem.id,
    }).catch((err) => {
      console.error("[campaigns] falha ao devolver o claim da fila:", err?.message || err);
    });
  };

  const clientName = await getClientName(clientId);

  // FREIO 2 — cota diária do chip que envia, a MESMA do lote (campaignQuotaGate). Reserva 1 mensagem antes de enviar; se
  // esgotou, o dispatchCampaignSequence não envia e devolve allChipsExhausted. A fila para no chip da campanha (o rodízio
  // entre chips do lote é PR 3, depois de extraído para um módulo compartilhado).
  const quotaGate = await buildQuotaGateForWebhook({
    clientId,
    webhookUrl,
    pool: pgDatabasePool,
    getInstances: getLeadClientEvolutionInstances,
    getSettings: getLeadClientN8nSettings,
  });

  let summary;
  try {
    ({ summary } = await dispatchCampaignSequence({
    webhookUrl,
    webhookToken,
    quotaGate,
    leads: [nextLead],
    analyticsMeta: {
      ...analyticsMeta,
      sequence: [firstStep],
      dispatchOptions: {
        ...analyticsMeta.dispatchOptions,
        waitForReply: false,
        leadDelaySeconds: 0,
      },
    },
    transformStepText: async ({ text, lead }) => {
      const trackLinksOption = campaign?.track_links ?? analyticsMeta?.dispatchOptions?.trackLinks ?? true;
      return prepareCampaignStepText({
        text,
        clientId,
        leadId: lead?.id || null,
        campaignId: campaign.id,
        trackLinks: trackLinksOption,
      });
    },
    context: {
      campaign: {
        id: campaign.id,
        name: campaign.name,
        mode: "campaign_queue_progression",
      },
      client: { id: clientId, name: clientName },
    },
    waitForReplyMode: "block_next_lead",
    // Este caminho nao cria run (nao ha lote): sem isto o envio ficava sem nenhum registro.
    onStepDispatched: async ({ phone, step, sentText, stepIndex, sentAt, instanceName }) => {
      try {
        await appendLeadMessage({
          clientId,
          campaignId: campaign.id,
          leadId: null,
          phone,
          senderType: "bot",
          direction: "outbound",
          messageText: sentText || step.text || step.message || step.caption || "",
          deliveredAt: sentAt || new Date().toISOString(),
          messageTimestamp: sentAt || new Date().toISOString(),
          instanceName: instanceName || null,
          meta: {
            source: "campaign_queue",
            stepId: step.id,
            stepType: step.type,
            stepOrder: step.order ?? stepIndex + 1,
          },
        });
      } catch (err) {
        console.warn("[campaign-queue] falha ao gravar lead_messages do passo:", err?.message || err);
      }
    },
    }));
  } catch (error) {
    await releaseClaim();
    throw error;
  }

  // Cota esgotada: nada foi enviado. Devolve o claim (o lead continua elegível) e adia até o dia seguinte.
  if (summary.allChipsExhausted) {
    await releaseClaim();
    await deferQueue(pgDatabasePool, {
      campaignId: campaign.id,
      clientId,
      reason: DEFERRAL_REASON.QUOTA,
      retryAfter: nextDayWindowOpening(new Date(), janela.config),
    });
    logCampaignReplyFlow("info", "queue_deferred_chip_quota", { clientId, campaignId: campaign.id, chip: summary.exhaustedChipName || null });
    return { started: false, reason: "chip_quota_exhausted", deferred: true, summary };
  }

  // Nada entregue: devolve o claim, o lead continua elegível. Entregue: o progresso real sobrescreve o provisório.
  if (summary.successCount === 0) await releaseClaim();
  if (summary.successCount > 0) await clearQueueDeferral(pgDatabasePool, campaign.id);

  if (summary.successCount > 0 && targetItem?.id) {
    logCampaignReplyFlow("info", "queue_next_lead_started", {
      clientId,
      campaignId: campaign.id,
      phone: maskPhoneForLog(nextLead.telefone),
      stepId: firstStep?.id || null,
      stepType: firstStep?.type || null,
    });
    await markCampaignLeadWaitingReply({
      clientId,
      lead: { id: targetItem.id, nome: nextLead.nome },
      phone: sanitizePhone(nextLead.telefone),
      campaign,
      step: firstStep,
      stepIndex: 0,
      totalSteps: steps.length,
      dispatchedAt: new Date().toISOString(),
      userRepliedAt: repliedAt || undefined,
    });
  }

  return {
    started: summary.successCount > 0,
    phone: sanitizePhone(nextLead.telefone),
    summary,
  };
}

export function extractCampaignProgress(rawNormalizedData = {}, campaignId = null) {
  const data = rawNormalizedData && typeof rawNormalizedData === "object" ? rawNormalizedData : {};
  const state = data.campaign_progress && typeof data.campaign_progress === "object"
    ? data.campaign_progress
    : {};

  if (!campaignId) return state;
  return state[campaignId] && typeof state[campaignId] === "object" ? state[campaignId] : {};
}

export function mergeCampaignProgress(rawNormalizedData = {}, campaignId, progressPatch = {}) {
  const data = rawNormalizedData && typeof rawNormalizedData === "object" ? rawNormalizedData : {};
  const campaignProgress =
    data.campaign_progress && typeof data.campaign_progress === "object"
      ? { ...data.campaign_progress }
      : {};
  const current =
    campaignProgress[campaignId] && typeof campaignProgress[campaignId] === "object"
      ? campaignProgress[campaignId]
      : {};

  campaignProgress[campaignId] = {
    ...current,
    ...progressPatch,
  };

  return {
    ...data,
    campaign_progress: campaignProgress,
  };
}

// Andamento gravado por chave, atômico (campaign/progressSql.js): duas campanhas no mesmo lead não se apagam mais.
async function patchImportItemProgressSql({ clientId, leadImportItemId, campaignId, progressPatch, statusConversa, ultimaInteracaoBot, ultimaInteracaoUsuario }) {
  const { patch, remover } = splitProgressPatch(progressPatch);
  const params = [clientId, leadImportItemId, campaignId, JSON.stringify(patch), remover];
  const sets = [`normalized_data = ${sqlPatchCampaignProgress("normalized_data", "$3", "$4", "$5")}`];
  for (const [coluna, valor] of [["status_conversa", statusConversa], ["ultima_interacao_bot", ultimaInteracaoBot], ["ultima_interacao_usuario", ultimaInteracaoUsuario]]) {
    if (valor !== undefined) {
      params.push(valor);
      sets.push(`${coluna} = $${params.length}`);
    }
  }
  const { rows } = await pgDatabasePool.query(
    `UPDATE public.lead_import_items SET ${sets.join(", ")}
      WHERE client_id = $1 AND id::text = $2::text
      RETURNING id, normalized_data, status_conversa, ultima_interacao_bot, ultima_interacao_usuario`,
    params
  );
  return rows[0] || null;
}

export async function updateLeadImportItemCampaignProgress({
  clientId,
  leadImportItemId,
  campaignId,
  progressPatch = {},
  statusConversa = undefined,
  ultimaInteracaoBot = undefined,
  ultimaInteracaoUsuario = undefined,
}) {
  if (!supabase || !clientId || !leadImportItemId || !campaignId) return null;

  // Postgres direto (produção): gravação atômica por chave. Erro de schema (coluna de conversa ausente em deploy
  // antigo): cai no caminho antigo, que trata isso.
  if (pgDatabasePool) {
    try {
      const linha = await patchImportItemProgressSql({ clientId, leadImportItemId, campaignId, progressPatch, statusConversa, ultimaInteracaoBot, ultimaInteracaoUsuario });
      if (linha) return linha;
      // Nenhum item com esse id: destinatário da base CRM (o id é de public.leads).
      return updateCrmLeadCampaignProgress({ clientId, leadId: leadImportItemId, campaignId, progressPatch });
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;
    }
  }

  const { data: item, error: fetchError } = await supabase
    .from("lead_import_items")
    .select("id, normalized_data")
    .eq("client_id", clientId)
    .eq("id", leadImportItemId)
    .maybeSingle();

  if (fetchError) throw fetchError;
  // Destinatário da base CRM (campanha com origem "__crm__"): o id é de public.leads, não de lead_import_items. Até
  // 13/11/2026 a gravação parava aqui sem erro e sem gravar nada, e a resposta do lead nunca encontrava a espera: caía no
  // agente em vez de receber o próximo passo (Container LED, Black Friday). O progresso desse lead mora em leads.dados.
  if (!item) return updateCrmLeadCampaignProgress({ clientId, leadId: leadImportItemId, campaignId, progressPatch });

  const updatePayload = {
    normalized_data: mergeCampaignProgress(item.normalized_data || {}, campaignId, progressPatch),
  };
  if (statusConversa !== undefined) updatePayload.status_conversa = statusConversa;
  if (ultimaInteracaoBot !== undefined) updatePayload.ultima_interacao_bot = ultimaInteracaoBot;
  if (ultimaInteracaoUsuario !== undefined) updatePayload.ultima_interacao_usuario = ultimaInteracaoUsuario;

  const { data: updated, error: updateError } = await supabase
    .from("lead_import_items")
    .update(updatePayload)
    .eq("client_id", clientId)
    .eq("id", leadImportItemId)
    .select("id, normalized_data, status_conversa, ultima_interacao_bot, ultima_interacao_usuario")
    .maybeSingle();

  if (updateError && isMissingSchemaError(updateError)) {
    logCampaignReplyFlow("warn", "conversation_columns_missing_import_item_fallback", {
      clientId,
      leadImportItemId,
      campaignId,
      error: updateError.message || updateError.code || "missing_schema",
    });
    const fallback = await supabase
      .from("lead_import_items")
      .update({ normalized_data: updatePayload.normalized_data })
      .eq("client_id", clientId)
      .eq("id", leadImportItemId)
      .select("id, normalized_data")
      .maybeSingle();

    if (fallback.error) throw fallback.error;
    return fallback.data
      ? {
          ...fallback.data,
          status_conversa: null,
          ultima_interacao_bot: null,
          ultima_interacao_usuario: null,
        }
      : null;
  }

  if (updateError) throw updateError;
  return updated;
}

// Progresso de campanha de um lead da base CRM, em public.leads.dados.campaign_progress (mesmo formato do
// normalized_data.campaign_progress da planilha). Devolve a linha no formato de item de planilha, ou null se o lead não existe.
async function updateCrmLeadCampaignProgress({ clientId, leadId, campaignId, progressPatch }) {
  // Postgres direto: mesma gravação atômica por chave em leads.dados (ver sqlPatchCampaignProgress).
  if (pgDatabasePool) {
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!UUID.test(String(leadId || ""))) return null; // id que não é uuid: não é lead do CRM
    try {
      const { patch, remover } = splitProgressPatch(progressPatch);
      const { rows } = await pgDatabasePool.query(
        `UPDATE public.leads SET dados = ${sqlPatchCampaignProgress("dados", "$3", "$4", "$5")}
          WHERE client_id = $1 AND id = $2::uuid
          RETURNING id, dados`,
        [clientId, leadId, campaignId, JSON.stringify(patch), remover]
      );
      if (!rows[0]) return null;
      return { id: rows[0].id, normalized_data: rows[0].dados, status_conversa: null, ultima_interacao_bot: null, ultima_interacao_usuario: null };
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;
      return null;
    }
  }
  const { data: lead, error } = await supabase
    .from("leads")
    .select("id, dados")
    .eq("client_id", clientId)
    .eq("id", leadId)
    .maybeSingle();
  if (error) {
    // id que não é uuid ou tabela sem a coluna: não é lead do CRM, nada a gravar.
    if (String(error.code) === "22P02" || isMissingSchemaError(error)) return null;
    throw error;
  }
  if (!lead) return null;
  const dados = mergeCampaignProgress(lead.dados || {}, campaignId, progressPatch);
  const { error: updateError } = await supabase
    .from("leads")
    .update({ dados })
    .eq("client_id", clientId)
    .eq("id", leadId);
  if (updateError) throw updateError;
  return { id: lead.id, normalized_data: dados, status_conversa: null, ultima_interacao_bot: null, ultima_interacao_usuario: null };
}

async function finalizeAllPhoneRowsForCampaign({ clientId, phone, campaignId, progressPatch = {} }) {
  if (!supabase || !clientId || !phone || !campaignId) return;
  const phoneVariants = buildPhoneLookupVariants(phone);
  if (phoneVariants.length === 0) return;

  try {
    const { data: items } = await supabase
      .from("lead_import_items")
      .select("id, normalized_data")
      .eq("client_id", clientId)
      .in("telefone", phoneVariants);
    for (const row of items || []) {
      const existing = extractCampaignProgress(row?.normalized_data || {}, campaignId);
      if (existing && Object.keys(existing).length > 0 && existing.status !== "finalizado") {
        await updateLeadImportItemCampaignProgress({
          clientId,
          leadImportItemId: row.id,
          campaignId,
          progressPatch: { ...existing, ...progressPatch, status: "finalizado", nextStepIndex: null },
          statusConversa: "finalizado",
        }).catch(() => {});
      }
    }
  } catch {
    // fallback gracioso
  }

  try {
    const { data: crmRows } = await supabase
      .from("leads")
      .select("id, dados")
      .eq("client_id", clientId)
      .in("telefone", phoneVariants);
    for (const lead of crmRows || []) {
      const existing = extractCampaignProgress(lead?.dados || {}, campaignId);
      if (existing && Object.keys(existing).length > 0 && existing.status !== "finalizado") {
        await updateCrmLeadCampaignProgress({
          clientId,
          leadId: lead.id,
          campaignId,
          progressPatch: { ...existing, ...progressPatch, status: "finalizado", nextStepIndex: null },
        }).catch(() => {});
      }
    }
  } catch {
    // fallback gracioso
  }
}

export async function updateLeadConversationState({
  clientId,
  phone,
  statusConversa,
  ultimaInteracaoBot = undefined,
  ultimaInteracaoUsuario = undefined,
}) {
  if (!supabase || !clientId || !phone || !statusConversa) return;

  const leadUpdatePayload = { status_conversa: statusConversa };
  if (ultimaInteracaoBot !== undefined) leadUpdatePayload.ultima_interacao_bot = ultimaInteracaoBot;
  if (ultimaInteracaoUsuario !== undefined) leadUpdatePayload.ultima_interacao_usuario = ultimaInteracaoUsuario;

  const { error } = await supabase
    .from(leadsTableName(clientId))
    .update(leadUpdatePayload)
    .eq("client_id", clientId)
    .in("telefone", phoneSpellingsOf(phone));

  if (error && isMissingSchemaError(error)) {
    logCampaignReplyFlow("warn", "conversation_columns_missing_leads_fallback", {
      clientId,
      phone: maskPhoneForLog(phone),
      statusConversa,
      error: error.message || error.code || "missing_schema",
    });
    return;
  }

  if (error) throw error;
}

/**
 * Coerce campaign timestamps from Postgres (Date) or JSON/API (string) into a stable string
 * for localeCompare-based sorting. Plain Date objects do not implement localeCompare.
 */
export function toComparableCampaignTimestamp(value) {
  if (value == null || value === "") return "";
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? "" : value.toISOString();
  }
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string") return value;
  return String(value);
}

/**
 * JSON/Postgres may yield step indexes as strings; Number.isInteger("2") is false and would skip reply continuation.
 */
export function normalizeCampaignPendingStepIndex(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isFinite(n) || Number.isNaN(n)) return null;
  const intVal = Math.trunc(n);
  return intVal >= 0 ? intVal : null;
}

/**
 * Resolve a sequência de passos eficaz para a progressão por resposta.
 * Se o lote congelado tiver passos, mas a campanha ao vivo tiver sido expandida com mais etapas (ex: adicionou Porta 2,
 * imagem, fechador na edição) ou o próximo passo do lead já ultrapassar o lote congelado, a régua atualizada da campanha
 * prevalece. Se a campanha ao vivo tiver sido encurtada, preserva os passos do lote original (caso Container LED).
 */
export function resolveEffectiveCampaignSequence(loteSteps, liveSteps, nextStepIndex = null) {
  const hasLoteSteps = Array.isArray(loteSteps) && loteSteps.length > 0;
  const hasLiveSteps = Array.isArray(liveSteps) && liveSteps.length > 0;
  if (!hasLoteSteps) return hasLiveSteps ? liveSteps : [];
  if (!hasLiveSteps) return loteSteps;

  const nextIdx = normalizeCampaignPendingStepIndex(nextStepIndex);
  if (liveSteps.length > loteSteps.length || (nextIdx !== null && nextIdx >= loteSteps.length)) {
    return liveSteps;
  }

  // O lote guarda a ESTRUTURA (quantos passos, quais existiam quando saiu o passo 1), não o conteúdo. Passo que ainda
  // existe na campanha (mesmo id) sai com o conteúdo editado: tipo, texto, link, imagem, variações, botões. Antes a cópia
  // do lote vencia inteira e a edição era ignorada: o passo trocado para "Link / Página" com a URL do Instagram saía só
  // com a legenda antiga (Advocacia Almeida, 26/11/2026). Passo removido da campanha continua vindo do lote.
  const liveById = new Map();
  for (const step of liveSteps) {
    const id = step && step.id !== undefined && step.id !== null ? String(step.id).trim() : "";
    if (id) liveById.set(id, step);
  }
  return loteSteps.map((step) => {
    const id = step && step.id !== undefined && step.id !== null ? String(step.id).trim() : "";
    return (id && liveById.get(id)) || step;
  });
}

export function resolveMatchedImportItemForCampaign(importItems, campaign) {
  if (!Array.isArray(importItems) || importItems.length === 0) return null;

  // A.1: Casamento direto por progresso como fonte primária.
  // Se uma linha duplicada do MESMO telefone já concluiu esta campanha/lote (finalizado/erro),
  // ela prevalece sobre linhas duplicadas órfãs que tenham ficado presas em aguardando_usuario,
  // exceto quando há um novo dispatchId iniciado DEPOIS da conclusão anterior.
  const completedItem = importItems.find((item) => {
    const p = extractCampaignProgress(item.normalized_data || {}, campaign.id);
    return p && (p.status === "finalizado" || p.status === "erro" || Boolean(p.completedAt));
  });

  const withReplyProgress = importItems.find((item) => {
    const p = extractCampaignProgress(item.normalized_data || {}, campaign.id);
    return (
      p &&
      p.waitForReply === true &&
      (p.status === "aguardando_usuario" || p.status === "pendente" || p.status === "aguardando_resposta") &&
      normalizeCampaignPendingStepIndex(p.nextStepIndex) !== null
    );
  });

  if (completedItem && withReplyProgress) {
    const compProg = extractCampaignProgress(completedItem.normalized_data || {}, campaign.id) || {};
    const waitProg = extractCampaignProgress(withReplyProgress.normalized_data || {}, campaign.id) || {};
    const compTs = toComparableCampaignTimestamp(compProg.completedAt || compProg.lastReplyAt || compProg.updatedAt);
    const waitTs = toComparableCampaignTimestamp(waitProg.startedAt || waitProg.dispatchedAt || waitProg.updatedAt);
    const isNewerDistinctBatch =
      Boolean(waitProg.dispatchId) &&
      Boolean(compProg.dispatchId) &&
      String(waitProg.dispatchId) !== String(compProg.dispatchId) &&
      Boolean(waitTs) &&
      Boolean(compTs) &&
      waitTs > compTs;
    return isNewerDistinctBatch ? withReplyProgress : completedItem;
  }

  if (withReplyProgress) return withReplyProgress;
  if (completedItem) return completedItem;

  // Depois qualquer item que tenha progresso registrado para esta campanha.
  const withAnyProgress = importItems.find((item) => {
    const p = extractCampaignProgress(item.normalized_data || {}, campaign.id);
    return p && Object.keys(p).length > 0;
  });
  if (withAnyProgress) return withAnyProgress;

  // A.2: Suporte a analytics_meta.importIds e campaign.import_id.
  const targetImportIds = new Set();
  const directImportId = normalizeString(campaign.import_id);
  if (directImportId) targetImportIds.add(directImportId);

  const metaImportIds = campaign.analytics_meta?.importIds;
  if (Array.isArray(metaImportIds)) {
    for (const id of metaImportIds) {
      const norm = normalizeString(id);
      if (norm) targetImportIds.add(norm);
    }
  }

  if (targetImportIds.size > 0) {
    const byImport = importItems.filter((item) => {
      const norm = normalizeString(item.import_id);
      return norm && targetImportIds.has(norm);
    });
    if (byImport.length > 0) return byImport[0];
    return null;
  }

  return importItems[0] || null;
}

export async function findCampaignReplyMatches({ clientId, phone }) {
  if (!supabase || !clientId || !phone) {
    return {
      phone,
      importIds: [],
      matches: [],
      waitForReplyMatches: [],
      processingWaitForReplyMatches: [],
      activePeriodCampaign: null,
    };
  }

  const phoneVariants = buildPhoneLookupVariants(phone);
  if (phoneVariants.length === 0) {
    return {
      phone,
      importIds: [],
      matches: [],
      waitForReplyMatches: [],
      processingWaitForReplyMatches: [],
      activePeriodCampaign: null,
    };
  }

  const now = new Date().toISOString();

  let [importItemsResult, campaignsResult] = await Promise.all([
    supabase
      .from("lead_import_items")
      .select("id, import_id, normalized_data, status_conversa, ultima_interacao_bot, ultima_interacao_usuario, created_at")
      .eq("client_id", clientId)
      .in("telefone", phoneVariants)
      .order("created_at", { ascending: false }),
    supabase
      .from("campaigns")
      .select("id, name, client_id, import_id, status, scheduled_for, last_triggered_at, archived_at, phones, analytics_meta, starts_at, ends_at, chatbot_prompt_type, mode, campaign_prompt_id")
      .eq("client_id", clientId)
      .is("archived_at", null),
  ]);

  if (importItemsResult.error && isMissingSchemaError(importItemsResult.error)) {
    logCampaignReplyFlow("warn", "conversation_columns_missing_reply_match_fallback", {
      clientId,
      phone: maskPhoneForLog(phone),
      error: importItemsResult.error.message || importItemsResult.error.code || "missing_schema",
    });
    const fallback = await supabase
      .from("lead_import_items")
      .select("id, import_id, normalized_data, created_at")
      .eq("client_id", clientId)
      .in("telefone", phoneVariants)
      .order("created_at", { ascending: false });

    importItemsResult = {
      ...fallback,
      data: (fallback.data || []).map((item) => ({
        ...item,
        status_conversa: null,
        ultima_interacao_bot: null,
        ultima_interacao_usuario: null,
      })),
    };
  }

  if (importItemsResult.error) throw importItemsResult.error;
  if (campaignsResult.error) throw campaignsResult.error;

  // Leads da base CRM com este telefone: campanha com origem "__crm__" guarda o progresso em leads.dados (ver
  // updateCrmLeadCampaignProgress). Entram depois dos itens de planilha. Falha aqui não derruba o casamento por planilha.
  let crmItems = [];
  try {
    const { data: crmLeads, error: crmError } = await supabase
      .from("leads")
      .select("id, nome, dados, created_at")
      .eq("client_id", clientId)
      .in("telefone", phoneVariants);
    if (crmError) throw crmError;
    crmItems = (crmLeads || [])
      .filter((lead) => lead?.dados && typeof lead.dados === "object" && lead.dados.campaign_progress)
      .map((lead) => ({
        id: lead.id,
        import_id: null,
        normalized_data: { ...lead.dados, nome: lead.dados?.nome || lead.nome || null },
        status_conversa: null,
        ultima_interacao_bot: null,
        ultima_interacao_usuario: null,
        created_at: lead.created_at,
      }));
  } catch (err) {
    logCampaignReplyFlow("warn", "reply_match_crm_leads_unavailable", {
      clientId,
      phone: maskPhoneForLog(phone),
      error: err?.message || String(err),
    });
  }

  // Roteiro proprio do disparo mais recente de cada campanha. A copia isolada vive em
  // campaign_dispatches.campaign_prompt_id; quem responde deve ser atendido pelo roteiro
  // DAQUELE disparo, nao pelo da campanha (que pode ter sido editado depois).
  // Coluna ausente (deploy antigo) ou erro: cai no roteiro da campanha, sem quebrar.
  const promptDoDisparoPorCampanha = {};
  try {
    const { data: disparos } = await supabase
      .from("campaign_dispatches")
      .select("campaign_id, campaign_prompt_id, created_at")
      .eq("client_id", clientId)
      .not("campaign_prompt_id", "is", null)
      .order("created_at", { ascending: false });
    for (const linha of disparos || []) {
      if (linha.campaign_id && !promptDoDisparoPorCampanha[linha.campaign_id]) {
        promptDoDisparoPorCampanha[linha.campaign_id] = linha.campaign_prompt_id;
      }
    }
  } catch {
    /* sem coluna ou consulta indisponivel: o roteiro da campanha assume */
  }

  const importIds = Array.from(
    new Set(
      (importItemsResult.data || [])
        .map((item) => normalizeString(item.import_id))
        .filter(Boolean)
    )
  );
  const importItems = [...(importItemsResult.data || []), ...crmItems];

  // Passos do LOTE que enviou o passo 1. O lote envia pela cópia dos passos gravada nele (campaign_dispatches.steps) e o
  // progresso do lead guarda o dispatchId. A decisão "ainda há passo a enviar?" tem de olhar essa cópia: a sequência da
  // campanha pode ter sido editada depois do lote (menos passos, ou sem o passo "depois da resposta"), e contar por ela
  // tirava a resposta do fluxo da campanha e a entregava ao agente (Container LED, 12/11/2026). Sem cópia no lote, vale a
  // sequência da campanha, como antes. Falha de leitura: também vale a da campanha (nunca derruba o webhook).
  const passosDoLote = new Map();
  const dispatchIdsDoProgresso = new Set();
  for (const item of importItems) {
    const todos = extractCampaignProgress(item?.normalized_data || {});
    for (const prog of Object.values(todos || {})) {
      const id = normalizeString(prog?.dispatchId);
      if (id) dispatchIdsDoProgresso.add(id);
    }
  }
  if (dispatchIdsDoProgresso.size > 0) {
    try {
      const { data: lotes, error: lotesError } = await supabase
        .from("campaign_dispatches")
        .select("id, campaign_id, steps")
        .eq("client_id", clientId)
        .in("id", Array.from(dispatchIdsDoProgresso));
      if (lotesError) throw lotesError;
      for (const lote of lotes || []) {
        if (Array.isArray(lote.steps) && lote.steps.length > 0) {
          passosDoLote.set(String(lote.id), { campaignId: String(lote.campaign_id), steps: lote.steps });
        }
      }
    } catch (err) {
      logCampaignReplyFlow("warn", "reply_match_dispatch_steps_unavailable", {
        clientId,
        phone: maskPhoneForLog(phone),
        error: err?.message || String(err),
      });
    }
  }

  const matches = (campaignsResult.data || [])
    .map((campaign) => {
      const analyticsMeta = normalizeCampaignAnalyticsMeta(campaign.analytics_meta || {});
      const campaignImportIds = new Set();
      if (campaign.import_id) {
        const direct = normalizeString(campaign.import_id);
        if (direct) campaignImportIds.add(direct);
      }
      if (Array.isArray(analyticsMeta.importIds)) {
        for (const id of analyticsMeta.importIds) {
          const norm = normalizeString(id);
          if (norm) campaignImportIds.add(norm);
        }
      }

      const storedPhones = Array.isArray(campaign.phones)
        ? campaign.phones.map((value) => sanitizePhone(value)).filter(Boolean)
        : [];
      const phoneSet = new Set(storedPhones);
      const matchedByStoredPhones = phoneVariants.some((variant) => phoneSet.has(variant));
      const matchedByImportId = importIds.some((id) => campaignImportIds.has(id));
      const matchedImportItem = resolveMatchedImportItemForCampaign(importItems, campaign);

      const progress = extractCampaignProgress(matchedImportItem?.normalized_data || {}, campaign.id);
      const hasProgress = Boolean(progress && Object.keys(progress).length > 0);

      const lote = passosDoLote.get(normalizeString(progress?.dispatchId) || "");
      const nextStepIdx = normalizeCampaignPendingStepIndex(progress?.nextStepIndex);
      const effectiveSequence = resolveEffectiveCampaignSequence(
        lote && lote.campaignId === String(campaign.id) ? lote.steps : null,
        campaign.analytics_meta?.sequence,
        nextStepIdx
      );
      const effectiveMeta = normalizeCampaignAnalyticsMeta({
        ...(campaign.analytics_meta || {}),
        sequence: effectiveSequence,
      });

      const stepPlan = getCampaignStepPlan(effectiveMeta || {});
      const hasAfterReplySteps = (stepPlan.replySteps || []).length > 0;
      // "A campanha fica com a resposta deste lead" (entra em waitForReplyMatches; o agente não responde por cima). NÃO é
      // "o envio espera": isso é do passo (stepPlan.shouldUseReplyFlow / sequenceWaitsForReply, F4). Continua ligado por
      // dispatchOptions.waitForReply ("Só enviar os passos" e fila antiga) e por ter andamento; sai na F6.
      const isWaitForReply =
        effectiveMeta.dispatchOptions?.waitForReply === true ||
        hasAfterReplySteps ||
        progress?.waitForReply === true;

      const steps = stepPlan.enabledSteps || [];
      const hasStepsRemaining = nextStepIdx !== null && nextStepIdx < steps.length;
      const isStatusWaiting =
        progress?.status === "aguardando_usuario" ||
        progress?.status === "pendente" ||
        progress?.status === "aguardando_resposta" ||
        progress?.status === "enviando_proximas_etapas";

      const isTerminalProgress =
        progress?.status === "finalizado" ||
        progress?.status === "erro" ||
        Boolean(progress?.completedAt);

      const hasPendingProgress =
        hasProgress &&
        !isTerminalProgress &&
        hasStepsRemaining &&
        (isStatusWaiting || hasStepsRemaining);

      // A.1: Casamento direto por progresso como fonte primária
      const matchedByProgress = Boolean(hasProgress);

      // A.4: Elimina o return null prematuro da linha 1220.
      if (!matchedByProgress && !matchedByStoredPhones && !matchedByImportId) {
        return null;
      }

      // Verifica se a campanha está no período ativo (starts_at <= now <= ends_at)
      const startsAt = campaign.starts_at ? new Date(campaign.starts_at) : null;
      const endsAt = campaign.ends_at ? new Date(campaign.ends_at) : null;
      const nowDate = new Date(now);
      const isInActivePeriod =
        (!startsAt || nowDate >= startsAt) &&
        (!endsAt || nowDate <= endsAt);

      return {
        id: campaign.id,
        name: campaign.name,
        clientId: campaign.client_id,
        importId: campaign.import_id || null,
        status: campaign.status || null,
        scheduledFor: campaign.scheduled_for || null,
        lastTriggeredAt: campaign.last_triggered_at || null,
        waitForReply: isWaitForReply,
        hasPendingProgress,
        // Com progresso de um lote que guardou os passos, é a sequência DELE: quem lê o match (webhook de entrada,
        // continueCampaignLeadFromReply) decide o próximo passo pela mesma régua do envio.
        analyticsMeta: effectiveMeta,
        isInActivePeriod,
        mode: campaign.mode || null,
        // Roteiro do agente: o do DISPARO manda; sem ele, cai no da campanha.
        // Disparo antigo tem campaign_prompt_id nulo em campaign_dispatches e continua
        // usando o da campanha — nenhum comportamento existente muda.
        campaignPromptId: promptDoDisparoPorCampanha[campaign.id] || campaign.campaign_prompt_id || null,
        chatbotPromptType: campaign.chatbot_prompt_type || null,
        startsAt: campaign.starts_at || null,
        endsAt: campaign.ends_at || null,
        matchSource: matchedByProgress
          ? "progress"
          : matchedByStoredPhones && matchedByImportId
          ? "phones_and_import"
          : matchedByStoredPhones
          ? "phones"
          : "import",
        leadImportItem: matchedImportItem
          ? {
            id: matchedImportItem.id,
            importId: matchedImportItem.import_id || null,
            nome: normalizeString(matchedImportItem.normalized_data?.nome) || null,
            // A continuação monta o lead a partir daqui: sem os dados da planilha, {{campo}} do passo seguinte fica sem valor
            // e a trava de variável segura o envio.
            normalized_data: matchedImportItem.normalized_data || null,
            statusConversa: matchedImportItem.status_conversa || null,
            ultimaInteracaoBot: matchedImportItem.ultima_interacao_bot || null,
            ultimaInteracaoUsuario: matchedImportItem.ultima_interacao_usuario || null,
            progress,
          }
          : null,
      };
    })
    .filter(Boolean)
    .sort((left, right) => {
      // 1. Quem tem progresso pendente REAL (aguardando resposta para enviar próximo passo) TEM PRIORIDADE MÁXIMA!
      const leftPending = left.hasPendingProgress ? 0 : 1;
      const rightPending = right.hasPendingProgress ? 0 : 1;
      if (leftPending !== rightPending) return leftPending - rightPending;

      // Se ambos tiverem progresso pendente, a campanha com atualização/envio mais recente vence:
      if (left.hasPendingProgress && right.hasPendingProgress) {
        const leftUpdated = toComparableCampaignTimestamp(left.leadImportItem?.progress?.updatedAt || left.lastTriggeredAt);
        const rightUpdated = toComparableCampaignTimestamp(right.leadImportItem?.progress?.updatedAt || right.lastTriggeredAt);
        if (leftUpdated !== rightUpdated) return rightUpdated.localeCompare(leftUpdated);
      }

      // 2. Campanhas em período ativo vêm depois
      if (left.isInActivePeriod !== right.isInActivePeriod) return left.isInActivePeriod ? -1 : 1;

      const leftScore = left.status === "processing" ? 0 : left.waitForReply ? 1 : 2;
      const rightScore = right.status === "processing" ? 0 : right.waitForReply ? 1 : 2;
      if (leftScore !== rightScore) return leftScore - rightScore;
      const leftDate = toComparableCampaignTimestamp(left.lastTriggeredAt || left.scheduledFor);
      const rightDate = toComparableCampaignTimestamp(right.lastTriggeredAt || right.scheduledFor);
      return rightDate.localeCompare(leftDate);
    });

  // Se o telefone já concluiu uma campanha mais recente (ex: respondeu hoje à Campanha 10),
  // campanhas antigas que ficaram em aguardando_usuario no passado (Campanhas 1..9) são superadas
  // e não disparam em cascata uma por mensagem futura do contato.
  let latestCompletedTs = "";
  for (const m of matches) {
    const p = m.leadImportItem?.progress;
    if (p && (p.status === "finalizado" || p.status === "erro" || Boolean(p.completedAt))) {
      const ts = toComparableCampaignTimestamp(p.completedAt || p.lastReplyAt || p.updatedAt || m.lastTriggeredAt);
      if (ts && ts > latestCompletedTs) latestCompletedTs = ts;
    }
  }
  if (latestCompletedTs) {
    for (const m of matches) {
      if (m.hasPendingProgress) {
        const p = m.leadImportItem?.progress || {};
        const startTs = toComparableCampaignTimestamp(p.startedAt || p.dispatchedAt || p.updatedAt || m.lastTriggeredAt);
        if (!startTs || startTs <= latestCompletedTs) {
          m.hasPendingProgress = false;
          m.supersededByCompletedCampaign = true;
        }
      }
    }
  }

  const waitForReplyMatches = matches.filter((campaign) => (campaign.waitForReply && !campaign.supersededByCompletedCampaign) || campaign.hasPendingProgress);
  const processingWaitForReplyMatches = matches.filter((campaign) => campaign.hasPendingProgress === true);

  // Campanha com período ativo que contém este telefone — define qual prompt usar
  const activePeriodCampaign = matches.find((c) => c.isInActivePeriod) || null;

  // F3: leitura dupla. Compara o andamento achado pelo JSON com campaign_lead_state (phone_canon) e registra
  // divergência. Não muda nenhuma decisão; nunca lança.
  await compararAndamentoComTabela({ clientId, phone, matches });

  return {
    phone,
    importIds,
    matches,
    waitForReplyMatches,
    processingWaitForReplyMatches,
    activePeriodCampaign,
  };
}

/**
 * Trava por CICLO para impedir que o passo 1 seja repetido para um lead que já
 * está com a régua em andamento (waitForReply / aguardando_usuario) no mesmo ciclo:
 * - Para lote avulso: o lead não repete o passo 1 dentro da MESMA sequência em andamento.
 * - Para ocorrência recorrente: cada ocorrência é um ciclo NOVO; progresso de ocorrência anterior NÃO bloqueia.
 */
export function isLeadBlockedByActiveCycleProgress({ progress, occurrence, campaignId, dispatchId }) {
  if (!progress || typeof progress !== "object") return false;
  if (progress.campaignId && campaignId && progress.campaignId !== campaignId) return false;

  const isPendingOrWaiting =
    progress.waitForReply === true &&
    (progress.status === "aguardando_usuario" || progress.status === "pendente");

  if (!isPendingOrWaiting) return false;

  // Campanha recorrente: cada ocorrência é um ciclo NOVO
  if (occurrence?.isOccurrence) {
    const currentOccurrenceAt = occurrence.occurrenceAt
      ? toComparableCampaignTimestamp(occurrence.occurrenceAt)
      : null;
    const progressOccurrenceAt = progress.occurrenceAt
      ? toComparableCampaignTimestamp(progress.occurrenceAt)
      : null;

    // Se o progresso é de uma ocorrência anterior (ou sem occurrenceAt registrado):
    // é um ciclo NOVO, o progresso anterior NÃO bloqueia!
    if (!progressOccurrenceAt || !currentOccurrenceAt || progressOccurrenceAt !== currentOccurrenceAt) {
      return false;
    }
    // Mesma ocorrência já em andamento: bloqueia repetição do passo 1 no mesmo ciclo
    return true;
  }

  // Lote avulso (não recorrente):
  // O lead não repete o passo 1 dentro da MESMA sequência em andamento
  return true;
}

/**
 * Quem JÁ recebeu (ou está recebendo agora) em OUTRO lote da mesma campanha, no MESMO ciclo.
 *
 * Ciclo é a mesma noção de isLeadBlockedByActiveCycleProgress / readOccurrenceInfo (commit 40b3c6b):
 * - ocorrência recorrente: o ciclo é a ocorrência (recurrence_occurrence_at). Quem recebeu na ocorrência anterior
 *   PODE receber nesta — a recorrente manda de propósito para as mesmas pessoas a cada ocorrência;
 * - lote avulso: o ciclo é o conjunto dos lotes avulsos da campanha (recurrence_occurrence_at nulo). Sem coluna de
 *   "execução", não há como separar lotes salvos juntos de lotes salvos depois; para reenviar a mesma campanha às
 *   mesmas pessoas, duplica-se a campanha.
 *
 * Existe porque o lote é fatia por POSIÇÃO e a exclusão por dispatch_id só enxerga o próprio lote: com um lead novo
 * entrando entre um lote e outro, a fatia desliza e o lead da fronteira recebia de novo no lote seguinte.
 * A exclusão por dispatch_id continua valendo, como segunda camada.
 *
 * Conta 'sent' e 'claimed' (claimed = outro lote está enviando agora). Falha, número inválido e pulado não contam:
 * essa pessoa não recebeu.
 *
 * @returns {Promise<{ phones: Set<string>, leadIds: Set<string> }>}
 */
export async function findLeadsAlreadyReachedInCycle(pool, { campaignId, dispatchId, occurrence }) {
  const vazio = { phones: new Set(), leadIds: new Set() };
  if (!pool || !campaignId || !dispatchId) return vazio;
  const recorte = occurrence?.isOccurrence && occurrence.occurrenceAt
    ? "AND d.recurrence_occurrence_at = $3::timestamptz"
    : "AND d.recurrence_occurrence_at IS NULL";
  const params = occurrence?.isOccurrence && occurrence.occurrenceAt
    ? [campaignId, dispatchId, occurrence.occurrenceAt]
    : [campaignId, dispatchId];
  const sql = (comRecorte) => `
    SELECT r.phone, r.lead_id
      FROM public.campaign_dispatch_runs r
      JOIN public.campaign_dispatches d ON d.id = r.dispatch_id
     WHERE (r.campaign_id = $1 OR d.campaign_id = $1)
       AND r.dispatch_id <> $2
       AND r.status IN ('sent', 'claimed')
       ${comRecorte ? recorte : ""}`;
  let rows;
  try {
    ({ rows } = await pool.query(sql(true), params));
  } catch (err) {
    // Schema anterior à recorrência (sem recurrence_occurrence_at): não existe ocorrência, todo lote é avulso.
    if (String(err?.code) !== "42703") throw err;
    ({ rows } = await pool.query(sql(false), [campaignId, dispatchId]));
  }
  const phones = new Set();
  const leadIds = new Set();
  for (const row of rows || []) {
    const digits = normalizeString(row.phone).replace(/\D/g, "");
    if (digits) {
      phones.add(digits);
      if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
        phones.add(digits.slice(2));
      } else if (digits.length === 10 || digits.length === 11) {
        phones.add(`55${digits}`);
      }
    }
    if (row.lead_id) leadIds.add(String(row.lead_id));
  }
  return { phones, leadIds };
}

export async function markCampaignLeadWaitingReply({
  clientId,
  lead,
  phone,
  campaign,
  step,
  stepIndex,
  totalSteps,
  dispatchedAt,
  nextStepIndex = undefined,
  status = undefined,
  userRepliedAt = undefined,
  dispatchId = undefined,
  occurrenceAt = undefined,
}) {
  if (!supabase || !clientId || !phone) return;

  const hasNextStep =
    nextStepIndex !== undefined
      ? Number.isInteger(nextStepIndex) && nextStepIndex >= 0
      : Number.isInteger(stepIndex) && Number.isInteger(totalSteps) && stepIndex < totalSteps - 1;
  const normalizedStatus = status || (hasNextStep ? "aguardando_usuario" : "finalizado");
  const statusConversa = normalizedStatus === "finalizado" ? "finalizado" : "aguardando_usuario";
  const storedUserTimestamp = userRepliedAt || undefined;
  const progressPatch = campaign?.id
    ? {
      campaignId: campaign.id,
      campaignName: campaign.name || null,
      leadName: normalizeString(lead?.nome) || null,
      waitForReply: true,
      currentStepIndex: stepIndex,
      currentStepOrder: step?.order ?? stepIndex + 1,
      currentStepId: step?.id || null,
      nextStepIndex: hasNextStep ? (nextStepIndex ?? stepIndex + 1) : null,
      totalSteps,
      status: normalizedStatus,
      leadStatus:
        normalizedStatus === "finalizado"
          ? "sequencia_concluida"
          : "aguardando_resposta",
      updatedAt: dispatchedAt,
      completedAt: normalizedStatus === "finalizado" ? dispatchedAt : null,
      lastReplyAt: userRepliedAt || null,
      dispatchId: dispatchId || null,
      occurrenceAt: occurrenceAt || null,
    }
    : null;

  if (lead?.id && campaign?.id && progressPatch) {
    // Payload exato que vai para normalized_data.progress — e o que a leitura
    // (findCampaignReplyMatches) exige com waitForReply true + aguardando_usuario.
    logCampaignReplyFlow("info", "progress_write", {
      clientId,
      campaignId: campaign.id,
      leadImportItemId: lead.id,
      waitForReply: progressPatch.waitForReply,
      status: progressPatch.status,
      nextStepIndex: progressPatch.nextStepIndex,
      totalSteps: progressPatch.totalSteps,
      statusConversa,
    });
    await updateLeadImportItemCampaignProgress({
      clientId,
      leadImportItemId: lead.id,
      campaignId: campaign.id,
      progressPatch,
      statusConversa,
      ultimaInteracaoBot: dispatchedAt,
      ultimaInteracaoUsuario: storedUserTimestamp,
    });
  } else {
    const updatePayload = {
      status_conversa: statusConversa,
      ultima_interacao_bot: dispatchedAt,
    };
    if (storedUserTimestamp !== undefined) {
      updatePayload.ultima_interacao_usuario = storedUserTimestamp;
    }
    const { error } = await supabase
      .from("lead_import_items")
      .update(updatePayload)
      .eq("client_id", clientId)
      .in("telefone", phoneSpellingsOf(phone));
    if (error) throw error;
  }

  await updateLeadConversationState({
    clientId,
    phone,
    statusConversa,
    ultimaInteracaoBot: dispatchedAt,
    ultimaInteracaoUsuario: storedUserTimestamp,
  });

  // Jornada R4: a pergunta que ficou pendente tem "sem resposta em N dias"? Arma o prazo (ou apaga). Só campanha com
  // ramos; nunca lança.
  if (campaign?.id) {
    await armarPrazoDaResposta({ campaign, phone, nextStepIndex: progressPatch?.nextStepIndex ?? null, sentAt: dispatchedAt });
  }
}

export function buildCampaignAutomationHeaders(token) {
  const headers = { "Content-Type": "application/json" };
  if (token) {
    headers.apikey = token;
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function callCampaignQualificationWebhook({
  clientId,
  campaign,
  lead,
  phone,
  repliedAt,
  replyPayload = {},
  summary = null,
}) {
  const settings = resolveEnvCampaignQualificationWebhookSettings(clientId);
  if (!settings?.webhookUrl || settings.invalid) {
    return {
      called: false,
      ok: false,
      skipped: true,
      reason: settings?.invalid ? "invalid_webhook_url" : "missing_webhook_url",
      source: settings?.source || "missing",
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);
  const payload = {
    action: "campaign_sequence_completed",
    source: "vexocrm",
    clientId,
    campaign: {
      id: campaign?.id || null,
      name: campaign?.name || null,
      importId: campaign?.import_id || null,
    },
    lead: {
      id: lead?.id || null,
      name: normalizeString(lead?.nome || lead?.name) || null,
      phone,
    },
    reply: {
      repliedAt,
      text:
        normalizeString(replyPayload?.message || replyPayload?.text || replyPayload?.body || replyPayload?.data?.message?.conversation) ||
        null,
      raw: replyPayload || null,
    },
    sequence: {
      status: "sequencia_concluida",
      summary,
    },
  };

  try {
    logCampaignReplyFlow("info", "n8n_qualification_started", {
      clientId,
      campaignId: campaign?.id || null,
      phone: maskPhoneForLog(phone),
      source: settings.source,
    });

    const response = await fetch(settings.webhookUrl, {
      method: "POST",
      headers: buildCampaignAutomationHeaders(settings.webhookToken),
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = await response.text();

    if (!response.ok) {
      throw new Error(body ? `HTTP ${response.status}: ${body.slice(0, 500)}` : `HTTP ${response.status}`);
    }

    logCampaignReplyFlow("info", "n8n_qualification_finished", {
      clientId,
      campaignId: campaign?.id || null,
      phone: maskPhoneForLog(phone),
      status: response.status,
    });

    return {
      called: true,
      ok: true,
      skipped: false,
      status: response.status,
      body: body || null,
      source: settings.source,
    };
  } catch (error) {
    const reason =
      error?.name === "AbortError"
        ? "Timeout ao chamar webhook de qualificacao n8n."
        : error instanceof Error
          ? error.message
          : "Falha ao chamar webhook de qualificacao n8n.";
    logCampaignReplyFlow("warn", "n8n_qualification_failed", {
      clientId,
      campaignId: campaign?.id || null,
      phone: maskPhoneForLog(phone),
      reason,
    });
    return {
      called: true,
      ok: false,
      skipped: false,
      reason,
      source: settings.source,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Executa a passagem de bastão (transbordo / handoff ativo) entre chips de campanha.
 * - Chip A (Batedor): envia mensagem de aviso (ponte).
 * - Delay humanizado (4s, ou reduzido em teste).
 * - Chip B (Fechador): envia mensagem de abertura humanizada e assume o atendimento.
 * - Idempotente: jamais dispara duas vezes para o mesmo lead.
 */
export async function executeCampaignChipHandoff({
  clientId,
  campaign,
  lead,
  phone,
  repliedAt = new Date().toISOString(),
  chipA = {},
  dispatchSettings = {},
  progress = {},
  leadImportItemId = null,
  leadImportItem = null,
  delayMs = undefined,
  dispatchId = null,
}) {
  if (!supabase || !clientId || !phone || !campaign?.id) {
    return { executed: false, reason: "missing_context" };
  }

  const resolvedDispatchId = dispatchId || progress?.dispatchId || null;
  const analyticsMeta = campaign.analytics_meta || {};
  const dispatchOptions = analyticsMeta.dispatchOptions || {};

  // 1. Verificar se dispatchOptions.handoffEnabled === true e se há chips fechadores configurados
  const targetChipIds = (
    Array.isArray(dispatchOptions.handoffChipIds) && dispatchOptions.handoffChipIds.length > 0
      ? dispatchOptions.handoffChipIds
      : dispatchOptions.handoffChipId
      ? [dispatchOptions.handoffChipId]
      : []
  ).map((id) => normalizeString(id)).filter(Boolean);

  if (!dispatchOptions.handoffEnabled || targetChipIds.length === 0) {
    return { executed: false, reason: "handoff_not_enabled" };
  }

  // 2. Distribuição determinística (Round-Robin) entre os chips fechadores
  let rawLeadIndex = progress?.leadIndex ?? progress?.index ?? leadImportItem?.order ?? null;
  if (rawLeadIndex === null || isNaN(Number(rawLeadIndex))) {
    const digits = String(phone || "").replace(/\D/g, "");
    rawLeadIndex = digits ? Number(digits.slice(-4)) : 0;
  }
  // Vez exata (05/12/2026): o chip fechador com menos bastões nesta campanha; a posição do lead fica só de reserva.
  const targetChipIndex = await escolherChipDoBastao({
    pool: pgDatabasePool,
    campaignId: campaign.id,
    chipIds: targetChipIds,
    fallbackIndex: Math.abs(Number(rawLeadIndex) || 0) % targetChipIds.length,
  });
  const targetHandoffChipId = targetChipIds[targetChipIndex];

  if (!targetHandoffChipId) {
    return { executed: false, reason: "missing_handoff_chip_id" };
  }

  // 3. Checar idempotência: verificar se progress.handoffCompleted já é true para este lead
  if (progress.handoffCompleted === true || progress.handoff_completed === true) {
    return { executed: false, reason: "handoff_already_completed", handoffCompleted: true };
  }

  // Obter dados do lead para substituição de placeholders
  const leadDataForPlaceholders = {
    ...(leadImportItem?.normalized_data || {}),
    ...(lead || {}),
    telefone: phone,
    phone,
    nome: normalizeString(progress.leadName) || normalizeString(lead?.nome) || normalizeString(leadImportItem?.nome) || "cliente",
  };

  const chipAName =
    chipA.name ||
    dispatchSettings.selectedEvolutionInstanceName ||
    dispatchSettings.instanceName ||
    "Evolution";
  const chipAWebhookUrl = chipA.dispatch_webhook_url || dispatchSettings.webhookUrl || null;
  const chipAWebhookToken = chipA.dispatch_webhook_token || dispatchSettings.webhookToken || null;

  // Buscar a instância correspondente a handoffChipId via getLeadClientEvolutionInstances(clientId)
  const instances = await getLeadClientEvolutionInstances(clientId).catch(() => []);
  const targetLower = targetHandoffChipId.toLowerCase();
  const chipB = (instances || []).find((i) => {
    const slug = extractEvolutionInstanceSlug(i.dispatch_webhook_url);
    return (
      String(i.id).toLowerCase() === targetLower ||
      String(i.name || "").toLowerCase() === targetLower ||
      (slug && slug.toLowerCase() === targetLower)
    );
  });

  if (!chipB) {
    console.warn("[campaign-handoff] Chip B (handoffChipId) não encontrado entre as instâncias do tenant", {
      clientId,
      campaignId: campaign.id,
      phone: maskPhoneForLog(phone),
      handoffChipId: targetHandoffChipId,
    });
    if (leadImportItemId) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId,
        campaignId: campaign.id,
        progressPatch: {
          handoffFailed: true,
          handoffError: "Instância de destino do handoff não encontrada",
          handoffAttemptedAt: new Date().toISOString(),
          handoffTargetChipId: targetHandoffChipId,
        },
      });
    }
    return { executed: false, reason: "chip_b_not_found" };
  }

  // Validar a saúde da instância do Chip B (checkEvolutionInstanceHealth)
  try {
    if (chipB.dispatch_webhook_url) {
      await checkEvolutionInstanceHealth({
        webhookUrl: chipB.dispatch_webhook_url,
        webhookToken: chipB.dispatch_webhook_token,
        context: {
          clientId,
          campaignId: campaign.id,
          campaignName: campaign.name,
          mode: "campaign_handoff_opener",
        },
      });
    }
  } catch (healthErr) {
    console.warn("[campaign-handoff] Chip B desconectado ou com falha de health check:", healthErr?.message || healthErr);
    if (leadImportItemId) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId,
        campaignId: campaign.id,
        progressPatch: {
          handoffFailed: true,
          handoffError: `Chip B desconectado: ${healthErr?.message || healthErr}`,
          handoffAttemptedAt: new Date().toISOString(),
          handoffTargetChipId: targetHandoffChipId,
        },
      });
    }
    return { executed: false, reason: "chip_b_disconnected", error: healthErr?.message || String(healthErr) };
  }

  // Passo 1 do Handoff (Chip A - Disparo):
  // Se houver handoffBridgingText, enviar pelo webhook do Chip A (chip receptor original)
  // e registrar em lead_messages com senderType: 'bot', instanceName: chipA.name, meta: { is_handoff_bridge: true }
  let bridgingSent = false;
  const rawBridging = dispatchOptions.handoffBridgingText;
  if (rawBridging && typeof rawBridging === "string" && rawBridging.trim()) {
    const bridgingText = applyMessagePlaceholders(rawBridging, leadDataForPlaceholders, phone);
    if (chipAWebhookUrl) {
      const bridgePayload = {
        source: "vexocrm",
        provider: "evolution",
        type: "text",
        number: phone,
        text: bridgingText,
        txt: bridgingText,
        message: bridgingText,
        title: bridgingText,
        description: bridgingText,
        options: { delay: 1000, presence: "composing" },
        campaign: { id: campaign.id, name: campaign.name, mode: "campaign_handoff_bridge" },
        client: { id: clientId },
      };
      await postEvolutionPayload(chipAWebhookUrl, chipAWebhookToken, bridgePayload);
      bridgingSent = true;
    }

    await appendLeadMessage({
      clientId,
      campaignId: campaign.id,
      dispatchId: resolvedDispatchId,
      leadId: lead?.id || null,
      phone,
      senderType: "bot",
      direction: "outbound",
      messageText: bridgingText,
      deliveredAt: new Date().toISOString(),
      messageTimestamp: new Date().toISOString(),
      instanceName: chipAName,
      meta: {
        is_handoff_bridge: true,
        // lote que iniciou a conversa (progresso do lead) — com vários lotes da mesma campanha, diz de qual veio
        dispatchId: resolvedDispatchId,
        transferred_to_chip: chipB.name,
        transferred_to_chip_id: chipB.id,
        source_campaign_id: campaign.id,
      },
    });
  }

  // Delay Humanizado: Aguardar setTimeout de 4000ms (4 segundos)
  const defaultDelay = process.env.NODE_ENV === "test" ? 10 : 4000;
  const waitMs = typeof delayMs === "number" ? delayMs : defaultDelay;
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  // Passo 2 do Handoff (Chip B - Fechador):
  // Formatar o handoffOpenerText substituindo as variáveis do lead (applyMessagePlaceholders)
  const rawOpener =
    dispatchOptions.handoffOpenerText ||
    "Olá {{nome}}! Minha equipe me passou seu contato sobre nosso evento/campanha. Como posso te ajudar?";
  const openerText = applyMessagePlaceholders(rawOpener, leadDataForPlaceholders, phone);

  // Disparar o payload pelo webhook do Chip B usando postEvolutionPayload
  if (chipB.dispatch_webhook_url) {
    const openerPayload = {
      source: "vexocrm",
      provider: "evolution",
      type: "text",
      number: phone,
      text: openerText,
      txt: openerText,
      message: openerText,
      title: openerText,
      description: openerText,
      options: { delay: 1500, presence: "composing" },
      campaign: { id: campaign.id, name: campaign.name, mode: "campaign_handoff_opener" },
      client: { id: clientId },
    };
    await postEvolutionPayload(chipB.dispatch_webhook_url, chipB.dispatch_webhook_token, openerPayload);
  }

  // Registrar no banco em lead_messages
  await appendLeadMessage({
    clientId,
    campaignId: campaign.id,
    dispatchId: resolvedDispatchId,
    leadId: lead?.id || null,
    phone,
    direction: "outbound",
    senderType: "bot",
    instanceName: chipB.name,
    messageText: openerText,
    deliveredAt: new Date().toISOString(),
    messageTimestamp: new Date().toISOString(),
    meta: {
      is_handoff_opener: true,
      dispatchId: resolvedDispatchId,
      source_campaign_id: campaign.id,
      transferred_from_chip: chipAName,
      transferred_to_chip: chipB.name,
    },
  });

  // Atualização de Progresso
  const handoffAt = new Date().toISOString();
  if (leadImportItemId) {
    await updateLeadImportItemCampaignProgress({
      clientId,
      leadImportItemId,
      campaignId: campaign.id,
      progressPatch: {
        handoffCompleted: true,
        handoffAt,
        handoffTargetChipId: targetHandoffChipId,
        handoffTargetChipName: chipB.name,
        handoffTargetChipIndex: targetChipIndex,
        handoffChipsCount: targetChipIds.length,
      },
    });
  }

  // Distribuição de leads ligada: o lead passa a ser do dono do chip que recebeu o bastão (handoffOwner.js).
  const chipAInstance = (instances || []).find((i) => {
    const nome = String(chipAName || "").toLowerCase();
    if (!nome) return false;
    const slug = extractEvolutionInstanceSlug(i.dispatch_webhook_url);
    return String(i.name || "").toLowerCase() === nome || (slug && slug.toLowerCase() === nome);
  });
  const newOwner = await darLeadAoDonoDoBastao({
    pool: pgDatabasePool,
    clientId,
    chipBId: chipB.id,
    chipAId: chipAInstance?.id || null,
    phoneVariants: [phone, ...Array.from(buildPhoneLookupVariants(phone) || [])],
  });

  // Atualizar na tabela leads o campo assigned_chip: chipB.name e lead_temperature: 'quente'
  try {
    const phoneVariants = Array.from(buildPhoneLookupVariants(phone) || [phone]);
    const leadTable = leadsTableName(clientId);
    let { error: leadUpdateError } = await supabase
      .from(leadTable)
      .update({
        assigned_chip: chipB.name,
        lead_temperature: "QUENTE",
      })
      .eq("client_id", clientId)
      .in("telefone", phoneVariants);

    if (leadUpdateError) {
      if (String(leadUpdateError.message).includes("assigned_chip") || leadUpdateError.code === "42703") {
        await supabase
          .from(leadTable)
          .update({
            lead_temperature: "QUENTE",
          })
          .eq("client_id", clientId)
          .in("telefone", phoneVariants);
      }
    }
  } catch (leadErr) {
    console.warn("[campaign-handoff] Falha ao atualizar lead com assigned_chip:", leadErr?.message || leadErr);
  }

  return {
    executed: true,
    handoffCompleted: true,
    transferredFrom: chipAName,
    transferredTo: chipB.name,
    targetChipId: chipB.id,
    targetChipIndex,
    totalHandoffChips: targetChipIds.length,
    newOwner,
    bridgingSent,
    openerSent: true,
  };
}

// Trava atômica em memória para impedir que webhooks concorrentes disparem o mesmo passo duplicado
const replyDispatchLocks = new Map();
const REPLY_DISPATCH_LOCK_TTL_MS = 10_000;

// Ramos por resposta (Jornada R3): o ponto onde o lead está, o ramo que ele escolheu e por que acabou vão também para
// as colunas de campaign_lead_state (F2, #371), que o gatilho do espelho não toca. Melhor esforço: a fonte continua
// sendo o andamento (JSON); falha aqui nunca segura o envio.
async function gravarRamoNoEstado({ campaignId, phone, currentNode = null, branchTaken = null, endReason = null }) {
  if (!pgDatabasePool || !campaignId || !phone) return;
  try {
    await pgDatabasePool.query(
      `UPDATE public.campaign_lead_state
          SET current_node = COALESCE($3, current_node),
              branch_taken = COALESCE($4, branch_taken),
              end_reason = COALESCE($5, end_reason)
        WHERE campaign_id = $1::uuid AND phone_canon = public.vexo_phone_canon($2)`,
      [String(campaignId), String(phone), currentNode, branchTaken, endReason]
    );
  } catch (err) {
    logCampaignReplyFlow("warn", "reply_branch_state_write_failed", { campaignId, erro: err?.message || String(err) });
  }
}

/**
 * Prazo "sem resposta em N dias" do lead nesta campanha (Jornada R4): wait_until em campaign_lead_state, que o ciclo
 * campaign/prazoResposta.js lê. null apaga (o lead respondeu, a campanha acabou para ele, ou o trecho não tem prazo).
 * Melhor esforço: nunca lança.
 */
export async function gravarPrazoDaResposta({ campaignId, phone, waitUntil = null }) {
  if (!pgDatabasePool || !campaignId || !phone) return;
  try {
    await pgDatabasePool.query(
      `UPDATE public.campaign_lead_state SET wait_until = $3::timestamptz
        WHERE campaign_id = $1::uuid AND phone_canon = public.vexo_phone_canon($2)`,
      [String(campaignId), String(phone), waitUntil]
    );
  } catch (err) {
    logCampaignReplyFlow("warn", "reply_timeout_write_failed", { campaignId, erro: err?.message || String(err) });
  }
}

/** Depois de um envio: arma o prazo da pergunta que ficou pendente (ou apaga, se ela não tem prazo). */
export async function armarPrazoDaResposta({ campaign, phone, nextStepIndex, sentAt }) {
  try {
    const steps = getCampaignStepPlan(campaign?.analytics_meta || campaign?.analyticsMeta || {}).enabledSteps || [];
    if (!sequenceHasBranches(steps)) return;
    const days = nextStepIndex === null || nextStepIndex === undefined ? null : pendingReplyTimeoutDays(steps, { nextStepIndex });
    const base = Date.parse(sentAt || "") || Date.now();
    await gravarPrazoDaResposta({
      campaignId: campaign?.id,
      phone,
      waitUntil: days ? new Date(base + days * 86_400_000).toISOString() : null,
    });
  } catch (err) {
    logCampaignReplyFlow("warn", "reply_timeout_arm_failed", { campaignId: campaign?.id, erro: err?.message || String(err) });
  }
}

/**
 * "Outra coisa" (Jornada R3): o lead respondeu algo que não é nenhuma das opções. Nada sai; a IA de atendimento ou a
 * aba Conversas atende. O andamento guarda desde quando ele está conversando: a partir daí só a mensagem exata com o
 * número da opção volta ao ramo (decisão do Conrado, 03/12). Não mexe em status, updatedAt nem nextStepIndex.
 * Nunca lança.
 */
export async function markCampaignLeadConversando({ clientId, campaignId, leadImportItemId, phone, progress = {}, at, askingStepId = null }) {
  try {
    if (leadImportItemId && !progress?.conversandoDesde) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId,
        campaignId,
        progressPatch: { conversandoDesde: at || new Date().toISOString() },
        ultimaInteracaoUsuario: at || undefined,
      });
    }
    await gravarRamoNoEstado({ campaignId, phone, currentNode: askingStepId });
    await gravarPrazoDaResposta({ campaignId, phone, waitUntil: null }); // respondeu: o lembrete não sai mais
    return true;
  } catch (err) {
    logCampaignReplyFlow("warn", "reply_other_mark_failed", { clientId, campaignId, erro: err?.message || String(err) });
    return false;
  }
}

export async function continueCampaignLeadFromReply({ clientId, phone, repliedAt, campaignMatch, replyPayload = {} }) {
  if (!supabase || !clientId || !phone || !campaignMatch?.id) {
    return { continued: false, reason: "missing_context" };
  }
  // Prazo "sem resposta em N dias" vencido (Jornada R4, campaign/prazoResposta.js): o lead NÃO respondeu. Mesmo caminho
  // de envio (chip do lote, cota, janela, trava de etapa já enviada), mas nada grava que ele respondeu.
  const isTimeout = replyPayload?.trigger === "timeout";
  const userInteractionAt = isTimeout ? undefined : repliedAt;
  const userReplyAt = isTimeout ? campaignMatch?.leadImportItem?.progress?.lastReplyAt ?? null : repliedAt;

  // Opt-out: quem pediu para sair não recebe o próximo passo, nem tem o progresso mexido. O envio em si confere de novo
  // (dispatchCampaignSequence); aqui é para sair antes de qualquer escrita. Erro de leitura = não continua (nunca libera).
  try {
    if (await isPhoneOptedOut(pgDatabasePool, { clientId, phone })) {
      logCampaignReplyFlow("info", "reply_progression_skipped_opt_out", { clientId, campaignId: campaignMatch.id, phone: maskPhoneForLog(phone) });
      return { continued: false, reason: "opt_out" };
    }
  } catch (err) {
    console.error("[continueCampaignLeadFromReply] falha ao checar opt-out; passo não enviado:", err?.message || err);
    return { continued: false, reason: "opt_out_check_failed" };
  }

  // Trava de concorrência por lead e campanha
  const sanitizedPhone = String(phone).replace(/\D/g, "");
  const lockKey = `${clientId}:${campaignMatch.id}:${sanitizedPhone}`;
  const nowMs = Date.now();
  const existingLockTime = replyDispatchLocks.get(lockKey);
  if (existingLockTime && nowMs - existingLockTime < REPLY_DISPATCH_LOCK_TTL_MS) {
    console.warn("[continueCampaignLeadFromReply] Concorrência bloqueada: lead já está processando avanço de passo", {
      clientId,
      campaignId: campaignMatch.id,
      phone: maskPhoneForLog(phone),
      elapsedMs: nowMs - existingLockTime,
    });
    return { continued: false, reason: "concurrent_reply_in_progress" };
  }
  replyDispatchLocks.set(lockKey, nowMs);

  if (replyDispatchLocks.size > 1000) {
    for (const [k, ts] of replyDispatchLocks.entries()) {
      if (nowMs - ts > 60_000) replyDispatchLocks.delete(k);
    }
  }

  try {
    let { data: campaign, error: fetchError } = await supabase
      .from("campaigns")
      .select("id, name, client_id, import_id, webhook_url, webhook_token, status, analytics_meta")
      .eq("id", campaignMatch.id)
      .maybeSingle();

    if (fetchError && isMissingSchemaError(fetchError)) {
      const fallback = await supabase
        .from("campaigns")
        .select("id, name, client_id, import_id, webhook_url, webhook_token, status")
        .eq("id", campaignMatch.id)
        .maybeSingle();
      campaign = fallback.data ? { ...fallback.data, analytics_meta: campaignMatch.analyticsMeta || {} } : fallback.data;
      fetchError = fallback.error;
    }

    if (fetchError) {
      throw fetchError;
    }
    if (!campaign) {
      return { continued: false, reason: "campaign_not_found" };
    }

    // Campanha ENCERRADA (cancelada, arquivada): interrompe. Pausada segue: pausar para as aberturas, não a etapa de quem
    // já recebeu o passo 1 e respondeu (Advocacia Almeida, 02/12/2026). Regra em campaign/replyGuard.js, PAUSAR x ENCERRAR.
    const isEnded = isCampaignEnded(campaign.status) || isCampaignEnded(campaignMatch?.status);

    if (isEnded) {
      console.log("[continueCampaignLeadFromReply] Campanha encerrada — interrompendo avanço de lead:", {
        clientId,
        campaignId: campaign.id,
        campaignName: campaign.name,
        status: campaign.status,
      });
      return { continued: false, reason: "campaign_ended" };
    }

  const leadImportItem = campaignMatch.leadImportItem || null;
  const progress = leadImportItem?.progress || {};
  const nextIdxBase = normalizeCampaignPendingStepIndex(progress.nextStepIndex);
  const matchStepPlan = getCampaignStepPlan(campaignMatch.analyticsMeta || {});
  const matchSteps = matchStepPlan.enabledSteps || [];
  const hasStepsRemaining = nextIdxBase !== null && nextIdxBase < matchSteps.length;

  const isStatusWaiting =
    progress.status === "aguardando_usuario" ||
    progress.status === "pendente" ||
    progress.status === "aguardando_resposta" ||
    progress.status === "enviando_proximas_etapas" ||
    !progress.status;
  const isTerminalProgress =
    progress.status === "finalizado" ||
    progress.status === "erro" ||
    Boolean(progress.completedAt);

  // F4: o lead tem etapa a receber quando o andamento não acabou e aponta uma próxima etapa. Quem decide se ela espera
  // a resposta é o passo (sequenceWaitsForReply / triggerMode "after_reply"), não progress.waitForReply: todo
  // andamento é gravado com true (markCampaignLeadWaitingReply; 1.356 de 1.356 em produção em 03/12), então ele nunca
  // decidiu nada aqui. Nem dispatchOptions.waitForReply, que hoje quer dizer "a campanha fica com a resposta".
  const hasPendingProgress =
    Boolean(progress) &&
    !isTerminalProgress &&
    (isStatusWaiting || hasStepsRemaining) &&
    nextIdxBase !== null;

  if (!hasPendingProgress) {
    return { continued: false, reason: "lead_not_waiting_reply" };
  }

  // Resolução do lote (dispatchId) e leitura do snapshot congelado (steps e dispatch_options)
  let dispatchId = progress?.dispatchId || null;
  if (!dispatchId && pgDatabasePool) {
    try {
      const phoneVariants = Array.from(buildPhoneLookupVariants(phone) || [phone]);
      const { rows } = await pgDatabasePool.query(
        `SELECT dispatch_id FROM public.campaign_dispatch_runs
         WHERE campaign_id = $1 AND phone = ANY($2::text[]) AND dispatch_id IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`,
        [campaign.id, phoneVariants]
      );
      if (rows?.[0]?.dispatch_id) {
        dispatchId = rows[0].dispatch_id;
      }
    } catch {
      // fallback gracioso
    }
  }

  let dispatchSnapshot = null;
  if (dispatchId) {
    try {
      let { data: dispRec, error: dispErr } = await supabase
        .from("campaign_dispatches")
        .select("id, status, steps, dispatch_options, evolution_instance_id")
        .eq("id", dispatchId)
        .maybeSingle();
      if (dispErr && (dispErr.code === "42703" || String(dispErr.message || "").includes("dispatch_options"))) {
        console.error(
          `[continueCampaignLeadFromReply:schema-fallback] 🚨 ALERTA CRÍTICO: Coluna 'dispatch_options' ausente na tabela 'campaign_dispatches' (erro 42703) ao consultar lote '${dispatchId}'. A régua está executando sem snapshot de opções porque a migration 20261024150000 não foi aplicada no banco! Retentando select degradado sem dispatch_options.`
        );
        const retry = await supabase
          .from("campaign_dispatches")
          .select("id, status, steps, evolution_instance_id")
          .eq("id", dispatchId)
          .maybeSingle();
        dispRec = retry.data;
      }
      if (dispRec) dispatchSnapshot = dispRec;
    } catch (err) {
      console.warn("[continueCampaignLeadFromReply] failed to load dispatch snapshot:", err?.message || err);
    }
  }

  // Trava do envio liberado pela resposta (campaign/replyGuard.js): campanha encerrada, chip do lote apagado,
  // resposta que chega mais de 7 dias depois do passo 1, ou mensagem de robô (fatura, cobrança, resposta automática).
  // Nada é escrito no progresso: o lead continua esperando e uma resposta de gente, dentro do prazo, ainda libera.
  {
    let lotChipExists = null;
    const lotChipId = normalizeString(dispatchSnapshot?.evolution_instance_id);
    if (lotChipId) {
      try {
        const chips = await getLeadClientEvolutionInstances(clientId);
        lotChipExists = Array.isArray(chips) ? chips.some((chip) => String(chip?.id) === lotChipId) : null;
      } catch {
        lotChipExists = null; // leitura falhou: não dá para afirmar que o chip sumiu
      }
    }
    let firstSentAt = null;
    if (pgDatabasePool) {
      try {
        const phoneVariants = Array.from(buildPhoneLookupVariants(phone) || [phone]);
        const { rows } = await pgDatabasePool.query(
          `SELECT min(coalesce(sent_at, created_at)) AS first_sent_at FROM public.campaign_dispatch_runs
           WHERE campaign_id::text = $1 AND phone = ANY($2::text[]) AND status = 'sent'`,
          [String(campaign.id), phoneVariants]
        );
        firstSentAt = rows?.[0]?.first_sent_at ? new Date(rows[0].first_sent_at).toISOString() : null;
      } catch {
        firstSentAt = null;
      }
    }
    const guard = evaluateReplyContinuation({
      campaign,
      lot: dispatchSnapshot,
      lotChipExists,
      progress: firstSentAt ? { ...progress, firstSentAt } : progress,
      inbound: readInboundShape(replyPayload),
    });
    // Prazo vencido não é resposta: a regra dos 7 dias (resposta velha) não se aplica (o prazo vai até 6 dias).
    if (!guard.allowed && !(isTimeout && guard.reason === "reply_too_old")) {
      logCampaignReplyFlow("info", "reply_progression_blocked", {
        clientId,
        campaignId: campaign.id,
        dispatchId: dispatchSnapshot?.id || dispatchId || null,
        phone: maskPhoneForLog(phone),
        reason: guard.reason,
      });
      return { continued: false, reason: guard.reason };
    }
  }

  const liveCampaignMeta = campaign.analytics_meta || {};
  const effectiveSequence = resolveEffectiveCampaignSequence(
    dispatchSnapshot?.steps,
    liveCampaignMeta.sequence,
    nextIdxBase
  );
  const effectiveMeta = {
    ...liveCampaignMeta,
    sequence: effectiveSequence,
    dispatchOptions: {
      ...(liveCampaignMeta.dispatchOptions || {}),
      ...(dispatchSnapshot?.dispatch_options || {}),
    },
  };

  const stepPlan = getCampaignStepPlan(effectiveMeta);
  const analyticsMeta = stepPlan.analyticsMeta;
  const steps = stepPlan.enabledSteps;
  const replySteps = stepPlan.replySteps || [];
  const shouldUseReplyFlow = stepPlan.shouldUseReplyFlow || replySteps.length > 0;
  if (!shouldUseReplyFlow) {
    return { continued: false, reason: "campaign_not_waiting_reply" };
  }

  // RAMOS POR RESPOSTA (Jornada R3): numa campanha com opções, a resposta escolhe o trecho que sai. Sem nenhum passo
  // com opções, branchDecision é "linear" e tudo abaixo segue exatamente como antes.
  const branched = sequenceHasBranches(steps);
  const replyText = String(replyPayload?.message ?? replyPayload?.text ?? "");
  const branchDecision = branched || isTimeout
    ? decideBranchReply(steps, progress, replyText, { buttonId: replyPayload?.buttonId || null, trigger: isTimeout ? "timeout" : null })
    : { kind: "linear", index: nextIdxBase };
  if (branchDecision.kind === "none") {
    return { continued: false, reason: "timeout_sem_caminho", campaignId: campaign.id, campaignName: campaign.name };
  }
  // O lead respondeu: o lembrete "sem resposta em N dias" desta pergunta não sai mais (o próximo envio arma outro).
  if (!isTimeout) await gravarPrazoDaResposta({ campaignId: campaign.id, phone, waitUntil: null });
  const branchTaken = branchDecision.option ? branchDecision.option.label || branchDecision.option.id : null;
  if (branched) {
    logCampaignReplyFlow("info", "reply_branch_decision", {
      clientId,
      campaignId: campaign.id,
      phone: maskPhoneForLog(phone),
      kind: branchDecision.kind,
      askingStepId: branchDecision.asking?.step?.id || null,
      optionId: branchDecision.option?.id || null,
      how: branchDecision.how || null,
      nextStepIndex: branchDecision.index ?? null,
    });
  }
  if (branchDecision.kind === "other") {
    await markCampaignLeadConversando({
      clientId,
      campaignId: campaign.id,
      leadImportItemId: leadImportItem?.id || null,
      phone,
      progress,
      at: repliedAt,
      askingStepId: branchDecision.asking?.step?.id || null,
    });
    return { continued: false, reason: "reply_other", route: "other", campaignId: campaign.id, campaignName: campaign.name };
  }
  if (branchDecision.kind === "end" && branchDecision.end === "close") {
    // "Não" (ou outra opção que encerra): acaba SÓ esta campanha para o lead, sem enviar nada e sem bastão. Não é opt-out
    // da empresa (decisão do Conrado, 03/12); frase de opt-out explícita continua indo antes, pelo optOutCapture.
    const closePatch = {
      ...progress,
      status: "finalizado",
      leadStatus: isTimeout ? "sem_resposta" : "sem_interesse",
      nextStepIndex: null,
      waitingStepId: null,
      conversandoDesde: null,
      branchTaken,
      endReason: isTimeout ? "encerrado" : "sem_interesse",
      updatedAt: repliedAt,
      lastReplyAt: userReplyAt,
      completedAt: repliedAt,
    };
    if (leadImportItem?.id) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId: leadImportItem.id,
        campaignId: campaign.id,
        progressPatch: closePatch,
        statusConversa: "finalizado",
        ultimaInteracaoUsuario: userInteractionAt,
      });
    }
    await finalizeAllPhoneRowsForCampaign({ clientId, phone, campaignId: campaign.id, progressPatch: closePatch });
    await updateLeadConversationState({ clientId, phone, statusConversa: "finalizado", ultimaInteracaoUsuario: userInteractionAt });
    await gravarRamoNoEstado({ campaignId: campaign.id, phone, currentNode: branchDecision.asking?.step?.id || null, branchTaken, endReason: isTimeout ? "encerrado" : "sem_interesse" });
    await gravarPrazoDaResposta({ campaignId: campaign.id, phone, waitUntil: null });
    const closeFinalization = await maybeFinalizeCampaignAfterReply({ campaignId: campaign.id, clientId });
    return {
      continued: false,
      finalized: true,
      reason: "reply_branch_end",
      end: "close",
      campaignFinalized: closeFinalization.finalized === true,
      campaignId: campaign.id,
      campaignName: campaign.name,
    };
  }
  // Opção que leva a um ramo: o trecho começa no passo de destino. Opção "falar com alguém" (fim com bastão): nada a
  // enviar, cai no fim com bastão logo abaixo (remainingSteps vazio).
  const branchHandoffNow = branchDecision.kind === "end" && branchDecision.end === "handoff";
  const nextStepIndex = branchDecision.kind === "goto" ? branchDecision.index : nextIdxBase;

  if (nextStepIndex >= steps.length) {
    if (leadImportItem?.id) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId: leadImportItem.id,
        campaignId: campaign.id,
        progressPatch: {
          ...progress,
          status: "finalizado",
          nextStepIndex: null,
          updatedAt: repliedAt,
          lastReplyAt: userReplyAt,
        },
        statusConversa: "finalizado",
        ultimaInteracaoUsuario: userInteractionAt,
      });
    }
    await updateLeadConversationState({
      clientId,
      phone,
      statusConversa: "finalizado",
      ultimaInteracaoUsuario: userInteractionAt,
    });
    return { continued: false, reason: "campaign_already_complete", finalized: true, campaignId: campaign.id };
  }

  let sendingEvolutionInstanceId = null;
  // Fonte 1: Instância receptora do webhook de resposta (resolvida canonicamente)
  const incomingInstance = normalizeString(replyPayload.instance || replyPayload.instanceName || replyPayload.instance_name);
  if (incomingInstance) {
    try {
      const { chip: resolvedChip } = await resolveInstanceIdentifier({
        clientId,
        identifier: incomingInstance,
        pool: pgDatabasePool,
      });
      if (resolvedChip?.id) {
        sendingEvolutionInstanceId = resolvedChip.id;
      }
    } catch {
      // fallback manual caso a busca lance exceção
    }

    // Caso não encontre por resolveInstanceIdentifier, busca manual em instances
    if (!sendingEvolutionInstanceId) {
      const instances = await getLeadClientEvolutionInstances(clientId).catch(() => []);
      const incomingLower = incomingInstance.toLowerCase();
      const matched = (instances || []).find((i) => {
        const slug = extractEvolutionInstanceSlug(i.dispatch_webhook_url);
        return (
          String(i.id).toLowerCase() === incomingLower ||
          String(i.name || "").toLowerCase() === incomingLower ||
          (slug && slug.toLowerCase() === incomingLower)
        );
      });
      if (matched?.id) sendingEvolutionInstanceId = matched.id;
    }
  }

  // Fonte 2: O lote original do lead (se ainda não resolvido)
  if (!sendingEvolutionInstanceId && (dispatchSnapshot?.evolution_instance_id || dispatchId || progress?.dispatchId)) {
    if (dispatchSnapshot?.evolution_instance_id) {
      sendingEvolutionInstanceId = dispatchSnapshot.evolution_instance_id;
    } else {
      const { data: disp } = await supabase
        .from("campaign_dispatches")
        .select("evolution_instance_id")
        .eq("id", dispatchId || progress.dispatchId)
        .maybeSingle();
      if (disp?.evolution_instance_id) sendingEvolutionInstanceId = disp.evolution_instance_id;
    }
  }

  // Fonte 3: Configuração da própria campanha
  if (!sendingEvolutionInstanceId) {
    const campaignChipId = normalizeString(
      effectiveMeta?.dispatchOptions?.evolutionInstanceId ||
      campaign.analytics_meta?.dispatchOptions?.evolutionInstanceId
    );
    if (campaignChipId) sendingEvolutionInstanceId = campaignChipId;
  }

  // Fonte 4: Histórico de envio do lead nesta campanha (com busca cobrindo variações do 9º dígito)
  if (!sendingEvolutionInstanceId && pgDatabasePool) {
    const phoneVariants = Array.from(buildPhoneLookupVariants(phone) || [phone]);
    const runRes = await pgDatabasePool.query(
      `SELECT evolution_instance_id FROM public.campaign_dispatch_runs
       WHERE campaign_id = $1 AND phone = ANY($2::text[]) AND evolution_instance_id IS NOT NULL
       ORDER BY created_at DESC LIMIT 1`,
      [campaign.id, phoneVariants]
    ).catch(() => ({ rows: [] }));
    if (runRes.rows[0]?.evolution_instance_id) {
      sendingEvolutionInstanceId = runRes.rows[0].evolution_instance_id;
    }
  }

  logCampaignDispatch("info", "reply_continuation_chip_resolved", {
    clientId,
    campaignId: campaign.id,
    phone: maskPhoneForLog(phone),
    incomingInstance,
    sendingEvolutionInstanceId: sendingEvolutionInstanceId || null,
  });

  const campaignWithChip = {
    ...campaign,
    analytics_meta: {
      ...effectiveMeta,
      ...(sendingEvolutionInstanceId
        ? {
            dispatchOptions: {
              ...(effectiveMeta?.dispatchOptions || {}),
              evolutionInstanceId: sendingEvolutionInstanceId,
            },
          }
        : {}),
    },
  };

  if (!sendingEvolutionInstanceId) {
    // TRAVA DE SEGURANÇA ESTRITA: Se o chip receptor não puder ser determinado de forma alguma, NÃO dispare por outro chip aleatório
    console.error("[campaign-dispatch] Abortando continuação: chip receptor não identificado para evitar envio por chip trocado", {
      clientId,
      phone: maskPhoneForLog(phone),
      incomingInstance,
    });
    return { continued: false, reason: "ambiguous_chip_recipient" };
  }

  const dispatchSettings = await resolveCampaignDispatchSettings(clientId, campaignWithChip);

  // Trava anti-troca de chip: garante que resolveCampaignDispatchSettings não caiu em fallback para outro chip
  if (sendingEvolutionInstanceId && dispatchSettings.selectedEvolutionInstanceId && dispatchSettings.selectedEvolutionInstanceId !== sendingEvolutionInstanceId) {
    console.error("[campaign-dispatch] Abortando continuação: configurações resolveram para chip diferente do receptor", {
      clientId,
      phone: maskPhoneForLog(phone),
      expectedChip: sendingEvolutionInstanceId,
      resolvedChip: dispatchSettings.selectedEvolutionInstanceId,
    });
    return { continued: false, reason: "chip_mismatch_guard" };
  }
  const { webhookUrl, webhookToken } = dispatchSettings;
  logCampaignDispatch("info", "settings_resolved", {
    clientId,
    campaignId: campaign.id,
    campaignName: campaign.name,
    mode: "campaign_reply_continuation",
    ...getSafeDispatchSettingsLog(dispatchSettings),
    usingCachedCampaignSettings: dispatchSettings.usingCachedCampaignSettings,
    tenantSettingsSource: dispatchSettings.tenantSettingsSource,
  });
  if (!webhookUrl) {
    throw new Error("Configure uma URL ativa de disparo Evolution para esta empresa");
  }
  await checkEvolutionInstanceHealth({
    webhookUrl,
    webhookToken,
    context: {
      clientId,
      campaignId: campaign.id,
      campaignName: campaign.name,
      mode: "campaign_reply_continuation",
    },
  });

  const lead = {
    ...(leadImportItem?.normalized_data || {}),
    ...(leadImportItem || {}),
    id: leadImportItem?.id || null,
    telefone: phone,
    phone,
    nome: normalizeString(progress.leadName) || normalizeString(leadImportItem?.nome) || normalizeString(leadImportItem?.normalized_data?.nome) || "cliente",
    normalized_data: {
      ...(leadImportItem?.normalized_data || {}),
    },
  };

  const remainingReplyEntries = branchHandoffNow
    ? []
    : steps
      .map((step, index) => ({ step, index }))
      .filter((entry) => entry.index >= nextStepIndex);
  const remainingSteps = remainingReplyEntries.map((entry) => entry.step);
  const finalStepEntry = remainingReplyEntries[remainingReplyEntries.length - 1] || null;
  const finalStep = finalStepEntry?.step || null;
  const finalStepIndex = finalStepEntry?.index ?? nextStepIndex;

  const sequenceRequiresSchedulingLink = remainingSteps.some((step) => {
    const texts = [
      step.text,
      step.message,
      step.caption,
      step.linkUrl,
      step.url,
      ...(Array.isArray(step.textVariants) ? step.textVariants : []),
    ].filter(Boolean);
    return texts.some((t) => /\{\{\s*(?:scheduling_link|schedulinglink|link|agendamento)\s*\}\}/i.test(t)) || Boolean(step.linkUrl || step.url);
  });

  let currentSchedulingLink =
    normalizeString(lead.scheduling_link) ||
    normalizeString(lead.normalized_data?.scheduling_link) ||
    normalizeString(lead.link) ||
    normalizeString(lead.normalized_data?.link);

  if (currentSchedulingLink && (currentSchedulingLink.includes("{{") || currentSchedulingLink.includes("}}"))) {
    currentSchedulingLink = "";
  }

  if ((sequenceRequiresSchedulingLink || !currentSchedulingLink) && !currentSchedulingLink) {
    let resolvedSchedulingLink = null;

    // 1. Buscar link ativo em crm_consultant_schedules para o clientId
    if (pgDatabasePool) {
      try {
        const consultantRes = await pgDatabasePool.query(
          "SELECT scheduling_link FROM public.crm_consultant_schedules WHERE client_id = $1 AND active = true ORDER BY name ASC",
          [clientId]
        );
        const activeConsultantLinks = (consultantRes?.rows || [])
          .map((r) => r.scheduling_link)
          .filter((link) => Boolean(normalizeString(link)) && !link.includes("{{"));

        if (activeConsultantLinks.length > 0) {
          resolvedSchedulingLink = activeConsultantLinks[0];
        }
      } catch (dbErr) {
        console.warn("[campaign-dispatch] Erro ao buscar agenda de consultores na continuação:", dbErr?.message || dbErr);
      }
    }

    // 2. Se não houver consultores cadastrados, usar fallback inteligente:
    // a) Link da campanha ou de algum step (DESDE QUE não seja um placeholder cru como {{scheduling_link}})
    if (!resolvedSchedulingLink) {
      const rawCampaignLink =
        normalizeString(campaign.link) ||
        normalizeString(campaign.link_url) ||
        normalizeString(campaign.linkUrl) ||
        normalizeString(campaign.analytics_meta?.link) ||
        normalizeString(campaign.analytics_meta?.linkUrl) ||
        normalizeString(effectiveMeta?.link) ||
        normalizeString(effectiveMeta?.linkUrl);
      if (rawCampaignLink && !rawCampaignLink.includes("{{")) {
        resolvedSchedulingLink = rawCampaignLink;
      } else {
        const stepLink = remainingSteps
          .map((s) => s.linkUrl || s.url)
          .find((l) => Boolean(normalizeString(l)) && !l.includes("{{"));
        if (stepLink) {
          resolvedSchedulingLink = stepLink;
        }
      }
    }

    // b) Link do WhatsApp do chip de fechamento (handoffChipId / chipB) (https://wa.me/...)
    if (!resolvedSchedulingLink) {
      const analyticsMetaObj = campaign.analytics_meta || campaign.analyticsMeta || effectiveMeta || {};
      const dispatchOptionsObj = analyticsMetaObj.dispatchOptions || {};
      const targetHandoffChipId = normalizeString(
        campaign.handoff_chip_id ||
        campaign.handoffChipId ||
        analyticsMetaObj.handoffChipId ||
        analyticsMetaObj.handoff_chip_id ||
        dispatchOptionsObj.handoffChipId ||
        (Array.isArray(dispatchOptionsObj.handoffChipIds) ? dispatchOptionsObj.handoffChipIds[0] : "")
      );

      if (targetHandoffChipId) {
        try {
          const instances = await getLeadClientEvolutionInstances(clientId).catch(() => []);
          const targetLower = targetHandoffChipId.toLowerCase();
          const chipB = (instances || []).find((i) => {
            const slug = extractEvolutionInstanceSlug(i.dispatch_webhook_url);
            return (
              String(i.id).toLowerCase() === targetLower ||
              String(i.name || "").toLowerCase() === targetLower ||
              (slug && slug.toLowerCase() === targetLower)
            );
          });
          const rawChipPhone = chipB?.phone || chipB?.number || chipB?.telefone || null;
          if (rawChipPhone) {
            const cleanChipPhone = String(rawChipPhone).replace(/\D/g, "");
            if (cleanChipPhone) {
              resolvedSchedulingLink = `https://wa.me/${cleanChipPhone}`;
            }
          }
        } catch {
          // ignore fallback lookup errors
        }
      }
    }

    // c) Link institucional da GD
    if (!resolvedSchedulingLink) {
      resolvedSchedulingLink = "https://mktgeracaodigital.com.br";
    }

    if (resolvedSchedulingLink) {
      lead.scheduling_link = resolvedSchedulingLink;
      if (!lead.normalized_data) lead.normalized_data = {};
      lead.normalized_data.scheduling_link = resolvedSchedulingLink;
      if (leadImportItem) {
        if (!leadImportItem.normalized_data) leadImportItem.normalized_data = {};
        leadImportItem.normalized_data.scheduling_link = resolvedSchedulingLink;
      }
      // Só troca o link que continua com variável sem valor PARA ESTE LEAD. Link montado com campo da planilha
      // (ex.: https://site/{{pagina}}) é do lead e não pode virar o link genérico.
      const linkSemValor = (u) => /\{\{|\}\}/.test(applyMessagePlaceholders(u, lead, phone));
      for (const step of remainingSteps) {
        if (step.linkUrl && step.linkUrl.includes("{{") && linkSemValor(step.linkUrl)) {
          step.linkUrl = resolvedSchedulingLink;
        }
        if (step.url && step.url.includes("{{") && linkSemValor(step.url)) {
          step.url = resolvedSchedulingLink;
        }
      }
    }
  }

  if (remainingSteps.length === 0) {
    if (branched) {
      await gravarRamoNoEstado({
        campaignId: campaign.id,
        phone,
        currentNode: branchDecision.asking?.step?.id || null,
        branchTaken,
        endReason: branchHandoffNow ? "handoff" : null,
      });
    }
    if (leadImportItem?.id) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId: leadImportItem.id,
        campaignId: campaign.id,
        progressPatch: {
          ...progress,
          status: "finalizado",
          nextStepIndex: null,
          updatedAt: repliedAt,
          lastReplyAt: userReplyAt,
          completedAt: repliedAt,
          ...(branched
            ? { waitingStepId: null, conversandoDesde: null, branchTaken, ...(branchHandoffNow ? { endReason: "handoff" } : {}) }
            : {}),
        },
        statusConversa: "finalizado",
        ultimaInteracaoUsuario: userInteractionAt,
      });
    }
    await updateLeadConversationState({
      clientId,
      phone,
      statusConversa: "finalizado",
      ultimaInteracaoUsuario: userInteractionAt,
    });
    const handoff = await executeCampaignChipHandoff({
      clientId,
      campaign: campaignWithChip,
      lead,
      phone,
      repliedAt,
      chipA: { name: dispatchSettings.selectedEvolutionInstanceName || dispatchSettings.instanceName },
      dispatchSettings,
      progress,
      leadImportItemId: leadImportItem?.id || null,
      leadImportItem,
      dispatchId: dispatchId || progress?.dispatchId || null,
    });
    const campaignFinalization = await maybeFinalizeCampaignAfterReply({ campaignId: campaign.id, clientId });
    return {
      continued: false,
      finalized: true,
      campaignFinalized: campaignFinalization.finalized === true,
      campaignId: campaign.id,
      campaignName: campaign.name,
      sentStepIndex: null,
      remainingSteps: 0,
      handoff,
      summary: { successCount: 0, failureCount: 0, successPhones: [], failures: [], warnings: [], completedCampaign: true },
    };
  }

  // Trava idempotente contra re-disparo da mesma etapa (ex: contato com linhas duplicadas ou bypass sem item_id)
  const firstRemainingStepId = remainingSteps[0]?.id ? String(remainingSteps[0].id) : null;
  if (pgDatabasePool && firstRemainingStepId) {
    try {
      const phoneVariants = Array.from(buildPhoneLookupVariants(phone) || [phone]);
      const effectiveDispId = dispatchId || progress?.dispatchId ? String(dispatchId || progress.dispatchId) : null;
      const { rows: dupStepRows } = await pgDatabasePool.query(
        `SELECT 1 FROM public.lead_messages
         WHERE client_id = $1
           AND campaign_id = $2
           AND phone = ANY($3::text[])
           AND direction = 'outbound'
           AND meta->>'source' = 'campaign_reply_progression'
           AND meta->>'stepId' = $4
           AND ($5::text IS NULL OR dispatch_id = $5 OR meta->>'dispatchId' = $5)
         LIMIT 1`,
        [clientId, String(campaign.id), phoneVariants, firstRemainingStepId, effectiveDispId]
      );
      if (dupStepRows && dupStepRows.length > 0) {
        logCampaignReplyFlow("warn", "reply_step_already_dispatched_idempotent_abort", {
          clientId,
          campaignId: campaign.id,
          phone: maskPhoneForLog(phone),
          stepId: firstRemainingStepId,
          dispatchId: effectiveDispId,
        });
        await finalizeAllPhoneRowsForCampaign({
          clientId,
          phone,
          campaignId: campaign.id,
          progressPatch: { updatedAt: repliedAt, lastReplyAt: userReplyAt, completedAt: repliedAt },
        });
        return { continued: false, finalized: true, reason: "step_already_dispatched_for_lead" };
      }
    } catch {
      // fallback gracioso se coluna/tabela não existir em mock
    }
  }

  // PORTÃO DA RESPOSTA (PR 10b do untangle): até aqui o próximo passo saía sem janela e sem cota. Janela: a escolha do
  // tenant para respostas fora do horário (campaign/sendGate.js). Recusado: nada sai e o progresso NÃO anda; a próxima
  // mensagem do lead tenta de novo.
  let replySettings = null;
  let replySettingsUnreadable = false;
  try {
    replySettings = await getLeadClientN8nSettings(clientId);
  } catch (err) {
    replySettingsUnreadable = true;
    console.error("[campaign-reply] configuração de envio ilegível; passo segurado:", err?.message || err);
  }
  const replyGate = evaluateReplySendGate({ now: new Date(), settings: replySettings, settingsUnreadable: replySettingsUnreadable });
  if (!replyGate.allowed) {
    logCampaignReplyFlow("info", "reply_step_held_by_send_gate", {
      clientId,
      campaignId: campaign.id,
      phone: maskPhoneForLog(phone),
      nextStepIndex,
      code: replyGate.code,
    });
    return { continued: false, finalized: false, held: true, reason: replyGate.code, campaignId: campaign.id, campaignName: campaign.name };
  }

  // Cota do chip que envia, a MESMA do lote e da fila (campaignQuotaGate): a resposta também gasta e respeita o teto do dia.
  const replyQuotaGate = await buildQuotaGateForWebhook({
    clientId,
    webhookUrl,
    pool: pgDatabasePool,
    getInstances: getLeadClientEvolutionInstances,
    getSettings: getLeadClientN8nSettings,
  });

  logCampaignReplyFlow("info", "reply_received_advancing_sequence", {
    clientId,
    campaignId: campaign.id,
    phone: maskPhoneForLog(phone),
    nextStepIndex,
    remainingSteps: remainingSteps.map((step) => ({
      id: step.id,
      order: step.order,
      type: step.type,
      triggerMode: step.triggerMode || "immediate",
    })),
  });

  if (leadImportItem?.id) {
    await updateLeadImportItemCampaignProgress({
      clientId,
      leadImportItemId: leadImportItem.id,
      campaignId: campaign.id,
      progressPatch: {
        ...progress,
        status: "enviando_proximas_etapas",
        leadStatus: "enviando_proximas_etapas",
        nextStepIndex,
        updatedAt: repliedAt,
        lastReplyAt: userReplyAt,
      },
      statusConversa: "em_atendimento",
      ultimaInteracaoUsuario: userInteractionAt,
    });
  }

  let lastDispatchedStep = null;
  let lastDispatchedOriginalIndex = null;
  let lastDispatchedAt = null;

  const { summary } = await dispatchCampaignSequence({
    webhookUrl,
    webhookToken,
    quotaGate: replyQuotaGate,
    leads: [lead],
    analyticsMeta: {
      ...analyticsMeta,
      sequence: remainingSteps,
      dispatchOptions: {
        ...analyticsMeta.dispatchOptions,
        leadDelaySeconds: 0,
        waitForReply: false,
      },
    },
    transformStepText: async ({ text, lead: l }) => {
      const trackLinksOption = campaign?.track_links ?? analyticsMeta?.dispatchOptions?.trackLinks ?? true;
      return prepareCampaignStepText({
        text,
        clientId,
        leadId: (l || lead)?.id || null,
        campaignId: campaign.id,
        trackLinks: trackLinksOption,
      });
    },
    context: {
      campaign: {
        id: campaign.id,
        name: campaign.name,
        mode: "campaign_reply_progression",
      },
      client: { id: clientId, name: await getClientName(clientId) },
    },
    onStepDispatched: async ({ step, sentText, stepIndex, sentAt, instanceName, activeChip }) => {
      const originalStepIndex = nextStepIndex + stepIndex;
      lastDispatchedStep = step;
      lastDispatchedOriginalIndex = originalStepIndex;
      lastDispatchedAt = sentAt;
      logCampaignReplyFlow("info", "reply_step_sent", {
        clientId,
        campaignId: campaign.id,
        phone: maskPhoneForLog(phone),
        stepId: step.id,
        stepType: step.type,
        originalStepIndex,
      });

      try {
        const chipName = activeChip?.instanceId || activeChip?.instanceName || instanceName || dispatchSettings?.instanceName || null;
        const mediaUrl = step.mediaUrl || step.media_url || step.image?.url || step.image?.dataUrl || null;
        const isImageStep = step.type === "image" || Boolean(mediaUrl);
        const contentType = step.type === "audio" ? "audio" : isImageStep ? "image" : (step.contentType || step.content_type || (step.type === "link" ? "link" : "text"));
        const stepCaption = step.caption || step.image?.caption || "";
        let linkText = step.message || step.text || "";
        if (step.type === "link" || step.linkUrl) {
          const lUrl = step.linkUrl || step.url || "";
          if (lUrl && !linkText.includes(lUrl)) {
            linkText = linkText ? `${linkText}\n\n${lUrl}` : lUrl;
          }
        }
        const messageText = sentText || linkText || stepCaption || (step.type === "audio" ? `[Áudio: ${step.audio?.name || "áudio da campanha"}]` : isImageStep ? (step.image?.name ? `[Imagem: ${step.image.name}]` : "[Imagem da Campanha]") : "");

        await appendLeadMessage({
          clientId,
          campaignId: campaign.id,
          dispatchId: dispatchId || progress?.dispatchId || null,
          leadId: null,
          phone,
          senderType: "bot",
          direction: "outbound",
          messageText,
          media_url: mediaUrl,
          mediaUrl,
          content_type: contentType,
          contentType,
          deliveredAt: sentAt || new Date().toISOString(),
          messageTimestamp: sentAt || new Date().toISOString(),
          instanceName: chipName,
          meta: {
            source: "campaign_reply_progression",
            // lote que iniciou esta conversa (gravado no progresso desde 40b3c6b)
            dispatchId: dispatchId || progress?.dispatchId || null,
            stepId: step.id,
            stepType: step.type,
            stepOrder: step.order ?? originalStepIndex + 1,
            mediaUrl,
            media_url: mediaUrl,
            contentType,
            content_type: contentType,
          },
        });
      } catch (err) {
        console.error("[campaign-reply] ERRO CRÍTICO ao gravar lead_messages do passo na continuação:", err?.message || err, {
          clientId,
          campaignId: campaign.id,
          phone: maskPhoneForLog(phone),
          stepId: step.id,
        });
      }

      if (leadImportItem?.id) {
        await updateLeadImportItemCampaignProgress({
          clientId,
          leadImportItemId: leadImportItem.id,
          campaignId: campaign.id,
          progressPatch: {
            ...progress,
            status: "enviando_proximas_etapas",
            leadStatus: "enviando_proximas_etapas",
            currentStepIndex: originalStepIndex,
            currentStepOrder: step.order ?? originalStepIndex + 1,
            currentStepId: step.id || null,
            nextStepIndex: originalStepIndex < steps.length - 1 ? originalStepIndex + 1 : null,
            updatedAt: sentAt,
            lastReplyAt: userReplyAt,
          },
          statusConversa: "em_atendimento",
          ultimaInteracaoBot: sentAt,
          ultimaInteracaoUsuario: userInteractionAt,
        });
      }
    },
  });

  let finalizationWarning = null;
  let nextLeadStart = { started: false, reason: "not_attempted" };

  // Cota do chip esgotada: nada saiu. Não é erro do lead: o progresso volta ao que era (não vira "erro", não puxa o
  // próximo lead da fila) e a próxima mensagem dele tenta de novo, já no dia seguinte da cota se for o caso.
  if (summary.allChipsExhausted && summary.successCount <= 0) {
    logCampaignReplyFlow("warn", "reply_step_held_chip_quota", {
      clientId,
      campaignId: campaign.id,
      phone: maskPhoneForLog(phone),
      nextStepIndex,
      chip: summary.exhaustedChipName || null,
    });
    if (leadImportItem?.id) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId: leadImportItem.id,
        campaignId: campaign.id,
        progressPatch: { ...progress, updatedAt: repliedAt, lastReplyAt: userReplyAt },
        statusConversa: "em_atendimento",
        ultimaInteracaoUsuario: userInteractionAt,
      });
    }
    return {
      continued: false,
      finalized: false,
      held: true,
      reason: "chip_quota_exhausted",
      campaignId: campaign.id,
      campaignName: campaign.name,
      summary,
    };
  }

  if (summary.failureCount > 0 || summary.successCount <= 0) {
    const firstFailure = summary.failures?.[0] || null;
    const failedStepEntry = firstFailure?.stepId
      ? remainingReplyEntries.find((entry) => entry.step.id === firstFailure.stepId)
      : remainingReplyEntries[0];
    const failedStepIndex = failedStepEntry?.index ?? nextStepIndex;
    const failureReason = firstFailure?.reason || "Falha ao enviar proximas etapas da campanha.";

    logCampaignReplyFlow("warn", "reply_sequence_failed_for_lead", {
      clientId,
      campaignId: campaign.id,
      phone: maskPhoneForLog(phone),
      failedStepIndex,
      reason: failureReason,
    });

    if (leadImportItem?.id) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId: leadImportItem.id,
        campaignId: campaign.id,
        progressPatch: {
          ...progress,
          status: "erro",
          leadStatus: "erro",
          nextStepIndex: null,
          failedStepIndex,
          updatedAt: new Date().toISOString(),
          lastReplyAt: userReplyAt,
          errorMessage: failureReason,
        },
        statusConversa: "em_atendimento",
        ultimaInteracaoUsuario: userInteractionAt,
      });
    }

    let campaignFinalizationAfterError = { finalized: false };
    try {
      nextLeadStart = await startNextCampaignLeadInQueue({ campaign, clientId, repliedAt });
      if (!nextLeadStart.started) {
        campaignFinalizationAfterError = await maybeFinalizeCampaignAfterReply({ campaignId: campaign.id, clientId });
      }
    } catch (error) {
      finalizationWarning =
        error instanceof Error
          ? error.message
          : "Falha ao iniciar o proximo lead apos erro na sequencia atual.";
    }

    return {
      continued: false,
      finalized: false,
      campaignFinalized: campaignFinalizationAfterError.finalized === true,
      campaignId: campaign.id,
      campaignName: campaign.name,
      sentStepIndex: nextStepIndex,
      remainingSteps: remainingSteps.length,
      nextLeadStart,
      summary: {
        ...summary,
        warnings: finalizationWarning
          ? [
              ...(summary.warnings || []),
              { phone, stepId: failedStepEntry?.step?.id || null, stepType: failedStepEntry?.step?.type || null, reason: finalizationWarning },
            ]
          : summary.warnings,
      },
    };
  }

  const actuallySentStepIndex = Number.isInteger(lastDispatchedOriginalIndex)
    ? lastDispatchedOriginalIndex
    : nextStepIndex;
  const actuallySentStep = lastDispatchedStep || remainingSteps[0] || null;
  // Campanha com ramos: o que vem depois do trecho é do grafo (afterSegment), não do índice seguinte, que pode ser o
  // começo de OUTRO ramo. Trecho cortado no meio (desligamento): segue do passo seguinte, como antes.
  const segmentPlan =
    branched && actuallySentStepIndex >= segmentEndIndex(steps, nextStepIndex) ? afterSegment(steps, nextStepIndex) : null;
  const hasMoreStepsAhead = segmentPlan ? segmentPlan.nextStepIndex !== null : actuallySentStepIndex < steps.length - 1;
  const pendingNextStepIndex = segmentPlan ? segmentPlan.nextStepIndex : hasMoreStepsAhead ? actuallySentStepIndex + 1 : null;
  const segmentEndReason = segmentPlan?.end === "close" ? "encerrado" : segmentPlan?.end === "handoff" ? "handoff" : null;
  const newProgressStatus = hasMoreStepsAhead ? "aguardando_usuario" : "finalizado";
  const newLeadStatus = hasMoreStepsAhead ? "aguardando_resposta" : "sequencia_concluida";
  const finalizedCurrentLead = summary.successCount > 0 && !hasMoreStepsAhead;

  if (summary.successCount > 0 && leadImportItem?.id) {
    try {
      await markCampaignLeadWaitingReply({
        clientId,
        lead: { id: leadImportItem.id, nome: lead.nome },
        phone,
        campaign: campaignWithChip,
        step: actuallySentStep,
        stepIndex: actuallySentStepIndex,
        totalSteps: steps.length,
        dispatchedAt: lastDispatchedAt || new Date().toISOString(),
        nextStepIndex: pendingNextStepIndex,
        status: newProgressStatus,
        userRepliedAt: userInteractionAt,
        dispatchId: dispatchId || progress?.dispatchId || null,
      });
    } catch (error) {
      finalizationWarning =
        error instanceof Error
          ? error.message
          : "Falha ao salvar o progresso da campanha apos envio bem-sucedido.";
    }
    if (branched) {
      try {
        await updateLeadImportItemCampaignProgress({
          clientId,
          leadImportItemId: leadImportItem.id,
          campaignId: campaign.id,
          progressPatch: {
            waitingStepId: segmentPlan?.waitingStepId ?? null,
            conversandoDesde: null,
            ...(branchTaken ? { branchTaken } : {}),
            ...(segmentEndReason ? { endReason: segmentEndReason } : {}),
          },
        });
      } catch (error) {
        finalizationWarning = error instanceof Error ? error.message : "Falha ao salvar o ramo do lead.";
      }
    }
  }
  if (branched && summary.successCount > 0) {
    await gravarRamoNoEstado({
      campaignId: campaign.id,
      phone,
      currentNode: segmentPlan?.waitingStepId || actuallySentStep?.id || null,
      branchTaken,
      endReason: segmentEndReason,
    });
  }

  let n8nQualification = { called: false, skipped: true, reason: hasMoreStepsAhead ? "has_more_steps" : "lead_not_finalized" };
  let handoff = { executed: false, skipped: true, reason: hasMoreStepsAhead ? "has_more_steps" : "lead_not_finalized" };
  if (finalizedCurrentLead) {
    // Ramo que termina em "encerra" (then: "close", Jornada R3): acaba sem bastão. O resto do fim é igual.
    handoff = segmentPlan?.end === "close"
      ? { executed: false, skipped: true, reason: "branch_close" }
      : await executeCampaignChipHandoff({
        clientId,
        campaign: campaignWithChip,
        lead,
        phone,
        repliedAt,
        chipA: { name: dispatchSettings.selectedEvolutionInstanceName || dispatchSettings.instanceName },
        dispatchSettings,
        progress,
        leadImportItemId: leadImportItem?.id || null,
        leadImportItem,
        dispatchId: dispatchId || progress?.dispatchId || null,
      });

    n8nQualification = await callCampaignQualificationWebhook({
      clientId,
      campaign,
      lead,
      phone,
      repliedAt,
      replyPayload,
      summary,
    });

    const finalPatch = {
      status: "finalizado",
      leadStatus: n8nQualification.ok ? "qualificado_em_n8n" : "sequencia_concluida",
      nextStepIndex: null,
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      n8nQualification,
    };
    if (leadImportItem?.id) {
      await updateLeadImportItemCampaignProgress({
        clientId,
        leadImportItemId: leadImportItem.id,
        campaignId: campaign.id,
        progressPatch: finalPatch,
        statusConversa: "finalizado",
      });
    }
    await finalizeAllPhoneRowsForCampaign({
      clientId,
      phone,
      campaignId: campaign.id,
      progressPatch: finalPatch,
    });
  }

  let campaignFinalization = { finalized: false };
  if (finalizedCurrentLead) {
    try {
      nextLeadStart = await startNextCampaignLeadInQueue({ campaign, clientId, repliedAt });
      if (!nextLeadStart.started) {
        campaignFinalization = await maybeFinalizeCampaignAfterReply({ campaignId: campaign.id, clientId });
      }
    } catch (error) {
      finalizationWarning =
        error instanceof Error
          ? error.message
          : "Falha ao iniciar o proximo lead ou finalizar a campanha apos envio bem-sucedido.";
    }
  }

  if (finalizationWarning) {
    summary.warnings.push({
      phone,
      stepId: actuallySentStep?.id || null,
      stepType: actuallySentStep?.type || null,
      reason: finalizationWarning,
    });
  }

    return {
      continued: summary.successCount > 0,
      finalized: finalizedCurrentLead,
      campaignFinalized: campaignFinalization.finalized === true,
      campaignId: campaign.id,
      campaignName: campaign.name,
      sentStepIndex: actuallySentStepIndex,
      nextStepIndex: pendingNextStepIndex,
      remainingSteps: Math.max(steps.length - (actuallySentStepIndex + 1), 0),
      nextLeadStart,
      n8nQualification,
      handoff,
      summary,
    };
  } finally {
    replyDispatchLocks.delete(lockKey);
  }
}

export async function maybeFinalizeCampaignAfterReply({ campaignId, clientId, triggerSource = "reply_webhook" }) {
  if (!supabase || !campaignId || !clientId) return { finalized: false, reason: "missing_context" };

  const { data: campaign, error: campaignError } = await supabase
    .from("campaigns")
    .select("id, name, client_id, import_id, status, phones, analytics_meta")
    .eq("id", campaignId)
    .eq("client_id", clientId)
    .maybeSingle();

  if (campaignError) throw campaignError;
  if (!campaign) return { finalized: false, reason: "campaign_not_found" };
  if (campaign.status !== "processing") return { finalized: false, reason: "campaign_not_processing" };

  // Fila adiada por um freio (janela, cota): há leads ainda não iniciados que o fechamento não enxerga (ele só conta quem
  // já tem progresso de espera). Encerrar aqui daria a campanha por concluída com a fila parada no meio.
  if (await hasQueueDeferral(pgDatabasePool, campaign.id)) return { finalized: false, reason: "queue_deferred" };

  let query = supabase
    .from("lead_import_items")
    .select("id, telefone, normalized_data")
    .eq("client_id", clientId)
    .not("telefone", "is", null);

  if (campaign.import_id) {
    query = query.eq("import_id", campaign.import_id);
  } else {
    const phones = Array.isArray(campaign.phones)
      ? campaign.phones.map((value) => sanitizePhone(value)).filter(Boolean)
      : [];
    if (phones.length === 0) return { finalized: false, reason: "campaign_without_target_phones" };
    query = query.in("telefone", phones);
  }

  const { data: items, error: itemsError } = await query;
  if (itemsError) throw itemsError;

  const relevantItems = (items || []).filter((item) => {
    const progress = extractCampaignProgress(item.normalized_data || {}, campaign.id);
    return progress && typeof progress === "object" && progress.waitForReply === true;
  });

  if (relevantItems.length === 0) {
    return { finalized: false, reason: "campaign_without_progress_items" };
  }

  const hasPendingItems = relevantItems.some((item) => {
    const progress = extractCampaignProgress(item.normalized_data || {}, campaign.id);
    if (Object.keys(progress).length === 0) return true;
    const terminalStatus = progress.status === "finalizado" || progress.status === "erro";
    return !terminalStatus || progress.nextStepIndex !== null;
  });

  if (hasPendingItems) {
    return { finalized: false, reason: "campaign_has_pending_leads" };
  }

  const completedAt = new Date().toISOString();
  const analyticsMeta = normalizeCampaignAnalyticsMeta(campaign.analytics_meta || {});
  const nextAnalyticsMeta = {
    ...analyticsMeta,
    dispatch: {
      ...normalizeCampaignAnalyticsMeta(analyticsMeta.dispatch),
      status: "sent",
      triggerSource,
      sentAt: completedAt,
      updatedAt: completedAt,
    },
  };

  let { error: updateError } = await supabase
    .from("campaigns")
    .update({
      status: "sent",
      last_triggered_at: completedAt,
      scheduled_for: null,
      analytics_meta: nextAnalyticsMeta,
    })
    .eq("id", campaign.id)
    .eq("client_id", clientId);

  if (updateError && isMissingSchemaError(updateError)) {
    const fallback = await supabase
      .from("campaigns")
      .update({
        status: "sent",
        last_triggered_at: completedAt,
        scheduled_for: null,
      })
      .eq("id", campaign.id)
      .eq("client_id", clientId);
    updateError = fallback.error;
  }

  if (updateError) throw updateError;

  await insertCampaignDispatchLog({
    campaign,
    status: "sent",
    triggerSource,
    message: "Campanha finalizada apos ultima resposta do lead.",
    totalLeads: relevantItems.length,
  });

  return { finalized: true, campaignId: campaign.id, completedAt };
}

export async function hasCampaignLeadReplied({ clientId, lead, phone, dispatchedAt }) {
  if (!supabase || !clientId || !phone) return false;

  const dispatchedDate = new Date(dispatchedAt);
  const repliedStatuses = ["em_atendimento", "finalizado"];
  const queries = [
    supabase
      .from("lead_import_items")
      .select("id, status_conversa, ultima_interacao_usuario")
      .eq("client_id", clientId)
      .in("telefone", phoneSpellingsOf(phone))
      .limit(1),
    supabase
      .from(leadsTableName(clientId))
      .select("id, status_conversa, ultima_interacao_usuario")
      .eq("client_id", clientId)
      .in("telefone", phoneSpellingsOf(phone))
      .limit(1),
  ];

  if (lead?.id) {
    queries.push(
      supabase
        .from("lead_import_items")
        .select("id, status_conversa, ultima_interacao_usuario")
        .eq("id", lead.id)
        .eq("client_id", clientId)
        .limit(1)
    );
  }

  const results = await Promise.all(queries);
  const error = results.find((result) => result.error)?.error;
  if (error && isMissingSchemaError(error)) {
    logCampaignReplyFlow("warn", "conversation_columns_missing_lead_reply_check_fallback", {
      clientId,
      phone: maskPhoneForLog(phone),
      error: error.message || error.code || "missing_schema",
    });
    return false;
  }
  if (error) throw error;

  const rows = results.flatMap((result) => result.data || []);

  return rows.some((row) => {
    if (repliedStatuses.includes(row.status_conversa)) return true;
    if (!row.ultima_interacao_usuario) return false;

    const userDate = new Date(row.ultima_interacao_usuario);
    return !Number.isNaN(userDate.getTime()) && userDate >= dispatchedDate;
  });
}
