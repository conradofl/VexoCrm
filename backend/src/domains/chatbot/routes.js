// backend/src/domains/chatbot/routes.js
// Movimento puro (extraído de registerAllDomainRoutes.js): rotas de import de leads
// outlier (n8n), viewer de conversas WhatsApp (chats/messages), prompts customizados,
// chatbot-templates, chatbot hardcoded (Outlier Qualification) e seu webhook/teste/
// kanban/extração de briefing. Corpo dos handlers idêntico ao original — só muda de
// onde vêm as dependências (deps em vez de routeDeps destructure inline).
//
// appendLeadMessage e isGroupJid vêm de createLeadMessaging/shared/leadMessaging.js —
// mesmo mecanismo usado hoje em registerAllDomainRoutes.js (que continua com sua própria
// invocação da factory para as rotas de campaigns que ficam lá) — sem duplicar a função.

import { createLeadMessaging, isGroupJid } from "../shared/leadMessaging.js";
import { processarRespostaBriefingNoWhatsApp } from "../../services/gdBriefingReminderService.js";
import { summarizeChatWithAI } from "../leads/chatInsight.js";
import { saveLeadAgreement } from "../../services/leadAgreement.js";
import { applyCorsHeaders } from "../../services/corsPolicy.js";
import { normalizeHttpUrl } from "../../services/tenant.js";
import { upsertLeadByPhone, isRealName } from "../../services/leadUpsert.js";
import {
  extractCommercialProfileFromChat,
  syncExtractedFieldsToLead,
} from "../../services/leadAiFieldExtractor.js";
import { buildPhoneLookupVariants } from "../../services/leadImport.js";
import { OutlierQualificationBot } from "../../hardcoded-chatbot-outlier.js";
import {
  resolveEvolutionInstanceOwner,
  resolveInstanceIdentifier,
  fetchMediaBase64FromEvolution,
  sendMediaMessageViaEvolution,
  deleteMessageViaEvolution,
  fetchProfilePictureUrlViaEvolution,
} from "../../services/evolution.js";
import {
  getMediaBuffer,
  saveMediaBuffer,
  deriveExtensionFromMimetype,
} from "../../services/storage.js";
import { SQL_CANONICAL_PHONE, variantesDeBuscaPorTelefone } from "../../services/canonicalPhone.js";
import {
  juntarMensagensDoLid,
  lidDoIdentificador,
  mapaDeLidTemTelefone,
  registrarLidDoWebhook,
  telefoneDoLidConhecido,
  telefoneRealDoLid,
} from "../../services/lidMap.js";
import { listarAlertasDeChip } from "../../services/chipAlerts.js";
import { isDeviceTypedMessage, registerSystemSentFromResponse } from "../../services/systemSentMessages.js";
import { isPhoneOptedOut } from "../../services/optOut.js";
import { captureOptOutFromInbound } from "../../services/optOutCapture.js";
import { SQL_HOJE_CHAT_FILTER } from "../../services/remindersHelper.js";
import { cancelFollowupCadenceOnTakeover, cancelFollowupCadenceOnReply } from "../../services/followupExitGuard.js";
import { registerFollowupReply } from "../../services/followupReplyHook.js";
import { reclassifyLeadFromMessages } from "../../services/funnelService.js";
import { generateSpeechAudio, resolveVoiceDecision } from "../../services/voiceService.js";
import { sendAgentLibraryAudio } from "../../audioLibrary/agentAudio.js";

import {
  CHAT_STATE_PERSONAL,
  SQL_ACTIVE_OR_NUMBER_CHANGE,
  SQL_AUTOMATION_MATCH,
  SQL_NUMBER_CHANGE_MATCH,
} from "../../services/inboxSqlMatchers.js";
import {
  ARRIVED_NOW_MINUTES,
  fetchInboxCounts,
  fetchWorkStatePage,
  isStatementTimeout,
  isWorkStateTab,
  loadWorkStateContext,
  withStatementTimeout,
  WORK_STATE_QUERY_TIMEOUT_MS,
} from "../../services/inboxWorkState.js";
import { campaignPhonesSql, listInboxCampaigns, parseCampaignFilter } from "../../services/inboxCampaignFilter.js";

import { classifyConversation } from "../../services/whatsappChatClassifier.js";
import { isHeloisaActive, isHeloisaAuthorizedSender, isHeloisaAuthorizedSenderAsync, processarMensagemHeloisa, avisarPedidoAtrasado } from "../goclaw/heloisaEngine.js";
import { agruparPedido } from "../goclaw/wandinhaConversa.js";
import { getChatMemory } from "../../hardcoded-chatbot.js";
import { defaultLlmModel, providerOfModelId } from "../../services/llmModels.js";
import {
  bufferMessage,
  resolveMessageContent,
  processBatch,
  isFirstCampaignReply,
  extractBriefingWithAI,
  LLM_MODELS,
  getLlmProviderStatus,
} from "../../chatbot-ai-engine.js";
import {
  persistChatbotProgress,
  determineSPINPhase,
  qualifyLead,
  trackInvalidResponse,
} from "../../hardcoded-chatbot-persistence.js";
import { parseStoredHistorico } from "../../leads-outlier-schema.js";
import { resolveInboundAgentConfig, buildSpinInstruction, fireInboundCompletionWebhook, isPersonalInstance } from "../../services/inboundAgent.js";
import {
  shouldIgnoreInboundEvent,
  resolveInboundEventName,
  isFromMe,
  resolveMessageId,
} from "../../services/inboundGuard.js";
import {
  finalizarEntradas,
  liberarConversa,
  marcarConversaEmAndamento,
  marcarEnviando,
  motivoDeRecusa,
  registrarEntrada,
  registrarHandlerDeEntrada,
} from "../../services/agentInboundRecovery.js";
import { idadeRealMs, marcarMensagemBarrada, mensagemAtrasada } from "../../services/inboundAge.js";

// Empresas cujos chips a Heloísa atende (as mesmas de obterInstanciaWhatsAppAtiva no heloisaEngine).
const EMPRESAS_DA_HELOISA = new Set(["geracao-digital", "vexo-adm"]);
// Estados que a tela pode gravar numa conversa (CHECK de whatsapp_chat_states.state).
const CHAT_STATES = ["ativa", "automacao", "arquivada", "lixeira", CHAT_STATE_PERSONAL];

// Tempo limite do envio pela Evolution. Sem ele, um fetch pendurado segurava o lote (e a conversa) para sempre.
const ENVIO_EVOLUTION_TIMEOUT_MS = 20_000;
import {
  resolveInboundScope,
  shouldEngageInbound,
  shouldCampaignKindChipEngage,
  INBOUND_SCOPE_ALL,
} from "../../services/inboundEngagementPolicy.js";
import { resolveSdrTarget, resolveTenantSdrNumbers, normalizeSdrNumber } from "../../services/sdrTarget.js";
import { resolveCampaignAgent, AGENTE_CAMPANHA, AGENTE_NENHUM } from "../../services/campaignAgentRouting.js";
import { validateOutboundMessage } from "../../services/jsonExtractor.js";
import { getCampaignStepPlan, normalizeCampaignAnalyticsMeta } from "../../campaign-outbound.js";
import { markCampaignLeadConversando, normalizeCampaignPendingStepIndex } from "../../campaign/dispatch.js";
import { decideBranchReply, sequenceHasBranches } from "../../campaign/replyBranch.js";
import { pickCampaignAwaitingReply } from "../../campaign/replyRouting.js";
import { enfileirarEtapaAtrasada } from "../../campaign/etapaAtrasadaFila.js";
import { registrarIdadeDaEntrada } from "../../services/inboundDelayAlert.js";
import { parseSimulationState } from "./simulationState.js";

function isTerminalCampaignProgressState(progress) {
  if (!progress || typeof progress !== "object") return false;
  const keys = Object.keys(progress);
  if (keys.length === 0) return false;
  if (progress.status === "finalizado" || progress.status === "erro" || Boolean(progress.completedAt)) {
    return true;
  }
  return normalizeCampaignPendingStepIndex(progress.nextStepIndex) === null;
}

export async function resolvePendingCampaignRunForPhone({
  clientId,
  phone,
  campaignReplyContext,
  pgDatabasePool,
  supabase,
}) {
  if (!clientId || !phone) return null;

  // 1. Prioridade A: Se findCampaignReplyMatches já encontrou match com progresso ativo pendente
  if (campaignReplyContext?.waitForReplyMatches && campaignReplyContext.waitForReplyMatches.length > 0) {
    for (const candidate of campaignReplyContext.waitForReplyMatches) {
      if (!candidate || candidate.status === "pausada" || candidate.supersededByCompletedCampaign) continue;
      const stepPlan = getCampaignStepPlan(candidate.analyticsMeta || {});
      if (!stepPlan.shouldUseReplyFlow) continue;
      const steps = stepPlan.enabledSteps || [];
      const currentProgress = candidate.leadImportItem?.progress || {};
      if (isTerminalCampaignProgressState(currentProgress)) continue;
      const nextIdx = normalizeCampaignPendingStepIndex(currentProgress.nextStepIndex);
      if (nextIdx !== null && nextIdx < steps.length) {
        return {
          ...candidate,
          leadImportItem: {
            ...(candidate.leadImportItem || {}),
            id: candidate.leadImportItem?.id || null,
            progress: {
              ...currentProgress,
              waitForReply: true,
              status: currentProgress.status || "aguardando_usuario",
              nextStepIndex: nextIdx,
            },
          },
        };
      }
    }
  }

  // 2. Prioridade B: Consulta campaign_dispatch_runs para este telefone (somente campanhas ativas não arquivadas)
  const phoneVariants = Array.from(buildPhoneLookupVariants(phone) || [phone]);
  if (phoneVariants.length === 0) return null;

  let pendingRun = null;
  if (pgDatabasePool) {
    try {
      const { rows } = await pgDatabasePool.query(
        `SELECT r.id AS run_id, r.dispatch_id, r.campaign_id, r.phone, r.lead_id, r.lead_import_item_id, r.status, r.sent_at,
                c.id AS camp_id, c.name AS camp_name, c.client_id, c.analytics_meta, c.status AS camp_status, c.mode AS camp_mode, c.archived_at
         FROM public.campaign_dispatch_runs r
         JOIN public.campaigns c ON c.id = r.campaign_id
         WHERE r.client_id = $1
           AND r.phone = ANY($2::text[])
           AND r.status = 'sent'
           AND c.archived_at IS NULL
           AND COALESCE(LOWER(c.status), '') NOT IN ('pausada', 'cancelled', 'draft')
         ORDER BY r.sent_at DESC
         LIMIT 1`,
        [clientId, phoneVariants]
      );
      if (rows && rows.length > 0) {
        const candidateRow = rows[0];
        const rowStatus = String(candidateRow.camp_status || "").toLowerCase();
        if (!candidateRow.archived_at && !["pausada", "cancelled", "draft"].includes(rowStatus)) {
          pendingRun = candidateRow;
        }
      }
    } catch (err) {
      console.warn("[resolvePendingCampaignRunForPhone] pool error:", err?.message || err);
    }
  }

  if (!pendingRun && supabase) {
    try {
      const { data: runs } = await supabase
        .from("campaign_dispatch_runs")
        .select("id, dispatch_id, campaign_id, phone, lead_id, lead_import_item_id, status, sent_at")
        .eq("client_id", clientId)
        .in("phone", phoneVariants)
        .eq("status", "sent")
        .order("sent_at", { ascending: false })
        .limit(1);

      if (runs && runs.length > 0) {
        const run = runs[0];
        const { data: camp } = await supabase
          .from("campaigns")
          .select("id, name, client_id, analytics_meta, status, mode, archived_at")
          .eq("id", run.campaign_id)
          .maybeSingle();
        const campStatus = String(camp?.status || "").toLowerCase();
        if (camp && !camp.archived_at && !["pausada", "cancelled", "draft"].includes(campStatus)) {
          pendingRun = {
            run_id: run.id,
            dispatch_id: run.dispatch_id,
            campaign_id: run.campaign_id,
            phone: run.phone,
            lead_id: run.lead_id,
            lead_import_item_id: run.lead_import_item_id,
            status: run.status,
            sent_at: run.sent_at,
            camp_id: camp.id,
            camp_name: camp.name,
            client_id: camp.client_id,
            analytics_meta: camp.analytics_meta,
            camp_status: camp.status,
            camp_mode: camp.mode,
          };
        }
      }
    } catch (err) {
      console.warn("[resolvePendingCampaignRunForPhone] supabase error:", err?.message || err);
    }
  }

  if (pendingRun) {
    const analyticsMeta = normalizeCampaignAnalyticsMeta(pendingRun.analytics_meta || {});
    const stepPlan = getCampaignStepPlan(analyticsMeta);
    if (stepPlan.shouldUseReplyFlow) {
      const steps = stepPlan.enabledSteps || [];
      if (steps.length > 1) {
        const campId = String(pendingRun.camp_id);
        const dispatchId = pendingRun.dispatch_id ? String(pendingRun.dispatch_id) : null;

        // Trava A: Verifica em lead_messages se a progressão por resposta já foi disparada para este lote/campanha
        if (pgDatabasePool) {
          try {
            const { rows: alreadySentRows } = await pgDatabasePool.query(
              `SELECT 1 FROM public.lead_messages
               WHERE client_id = $1
                 AND campaign_id = $2
                 AND phone = ANY($3::text[])
                 AND direction = 'outbound'
                 AND meta->>'source' = 'campaign_reply_progression'
                 AND ($4::text IS NULL OR dispatch_id = $4 OR meta->>'dispatchId' = $4)
               LIMIT 1`,
              [clientId, campId, phoneVariants, dispatchId]
            );
            if (alreadySentRows && alreadySentRows.length > 0) {
              return null;
            }
          } catch {
            // fallback gracioso se coluna/tabela não existir em mock
          }
        }

        // Trava B: Verifica progresso real em lead_import_items e leads.dados antes de assumir nextStepIndex: 1
        let resolvedItemId = pendingRun.lead_import_item_id || pendingRun.lead_id || null;
        let resolvedProgress = null;
        const progressSnapshots = [];

        if (pgDatabasePool) {
          try {
            const { rows: itemRows } = await pgDatabasePool.query(
              `SELECT id, normalized_data FROM public.lead_import_items
               WHERE client_id = $1 AND (telefone = ANY($2::text[]) OR ($3::text IS NOT NULL AND id::text = $3))`,
              [clientId, phoneVariants, pendingRun.lead_import_item_id ? String(pendingRun.lead_import_item_id) : null]
            );
            for (const r of itemRows || []) {
              const p = r?.normalized_data?.campaign_progress?.[campId];
              if (p && typeof p === "object") progressSnapshots.push({ id: r.id, progress: p });
            }
          } catch {
            // fallback gracioso
          }
          try {
            const { rows: leadRows } = await pgDatabasePool.query(
              `SELECT id, dados FROM public.leads
               WHERE client_id = $1 AND (telefone = ANY($2::text[]) OR ($3::text IS NOT NULL AND id::text = $3))`,
              [clientId, phoneVariants, pendingRun.lead_id ? String(pendingRun.lead_id) : null]
            );
            for (const r of leadRows || []) {
              const p = r?.dados?.campaign_progress?.[campId];
              if (p && typeof p === "object") progressSnapshots.push({ id: r.id, progress: p });
            }
          } catch {
            // fallback gracioso
          }
        }

        if (progressSnapshots.length === 0 && supabase && resolvedItemId) {
          try {
            const { data: item } = await supabase
              .from("lead_import_items")
              .select("id, normalized_data")
              .eq("client_id", clientId)
              .eq("id", resolvedItemId)
              .maybeSingle();
            const p = item?.normalized_data?.campaign_progress?.[campId];
            if (p && typeof p === "object") progressSnapshots.push({ id: item.id, progress: p });
          } catch {
            // fallback gracioso
          }
        }

        for (const snap of progressSnapshots) {
          const sameOrUnsetDispatch = !dispatchId || !snap.progress.dispatchId || String(snap.progress.dispatchId) === dispatchId;
          if (sameOrUnsetDispatch && isTerminalCampaignProgressState(snap.progress)) {
            return null;
          }
          if (!resolvedProgress && normalizeCampaignPendingStepIndex(snap.progress.nextStepIndex) !== null) {
            resolvedItemId = snap.id || resolvedItemId;
            resolvedProgress = snap.progress;
          }
        }

        const effectiveNextIdx = resolvedProgress
          ? normalizeCampaignPendingStepIndex(resolvedProgress.nextStepIndex)
          : 1;
        if (effectiveNextIdx === null || effectiveNextIdx >= steps.length) {
          return null;
        }

        return {
          id: pendingRun.camp_id,
          name: pendingRun.camp_name,
          clientId,
          analyticsMeta,
          mode: pendingRun.camp_mode || "disparo",
          leadImportItem: {
            id: resolvedItemId,
            progress: {
              ...(resolvedProgress || {}),
              campaignId: pendingRun.camp_id,
              dispatchId: dispatchId || resolvedProgress?.dispatchId || null,
              waitForReply: true,
              status: resolvedProgress?.status || "aguardando_usuario",
              nextStepIndex: effectiveNextIdx,
            },
          },
        };
      }
    }
  }

  return null;
}
import {
  isWithinSendWindow,
  resolveSendWindowConfig,
} from "../../services/sendWindow.js";
import {
  evaluateAgentMuteGuards,
  resolveChatMuteState,
  clearAgentMuteIfExpired,
  touchAgentMuteClock,
  resolveAgentPauseExpiryDays,
  agentPauseExpiredSql,
  countTenantMutedToday,
  recordAgentMute,
  clearAgentMute,
  MUTE_SOURCE_MANUAL,
  isChatMarkedPersonal,
} from "../../services/agentMuteGuard.js";

import { describeUnrecognizedMessage, rawMessageKind } from "../../services/messageKind.js";
import { INSTANCIA_TESTE_GD } from "../../services/defaultInstances.js";
import { findConversationChip, replyChipUnavailableMessage, resolveReplyChip } from "../../services/inboxReplyChip.js";
import { conversationExists, parseNewConversationPhone, resolveNewConversationChip } from "../../services/inboxNewConversation.js";
import { mesclarDadosDoLead } from "../../campaign/progressSql.js";
import { isInternalOperatorAccess, isLeadOwnerRotationEnabled, scopeInboxChipAliases } from "../../services/leadOwnerRotation.js";

export function registerChatbotRoutes(app, deps) {
  const {
    ensureDb,
    getLeadClientEvolutionInstances,
    getLeadClientN8nSettings,
    internalErrorPayloadDetails,
    isMissingSchemaError,
    leadsTableName,
    maskPhoneForLog,
    MAX_LEADS_OUTLIER_BATCH,
    continueCampaignLeadFromReply,
    findCampaignReplyMatches,
    normalizeString,
    normalizeTenantKey,
    pgDatabasePool,
    requireAppViewAccess,
    requireFirebaseAuth,
    resolveAuthorizedClientId,
    resolveDispatchWebhookSettings,
    resolveInboundDispatchSettings,
    sanitizePhone,
    sendError,
    supabase,
    validateLeadsOutlierRecord,
    validateN8nInboundBearer,
  } = deps;

  const { appendLeadMessage } = createLeadMessaging({
    supabase,
    normalizeString,
    leadsTableName,
    isMissingSchemaError,
  });

  const lastKanbanDivergenceByTenant = new Map();

  // Garante colunas de mídia no lead_messages e executa retro-fill de imagens de forma idempotente e segura
  if (pgDatabasePool && process.env.NODE_ENV !== "test") {
    (async () => {
      try {
        // media_url/content_type (20261016180000) e leads.assigned_chip (20261017100000) vêm das migrations (untangle, DDL de runtime).
        // Retro-fill idempotente das mensagens de campanha sem media_url
        await pgDatabasePool.query(`
          UPDATE public.lead_messages lm
          SET 
            media_url = (
              SELECT COALESCE(step->'image'->>'dataUrl', step->'image'->>'url', step->>'mediaUrl', step->>'media_url')
              FROM public.campaigns c,
                   jsonb_array_elements(c.analytics_meta->'sequence') AS step
              WHERE c.id = lm.campaign_id
                AND (step->>'type' = 'image' OR step->'image'->>'dataUrl' IS NOT NULL OR step->'image'->>'url' IS NOT NULL OR step->>'mediaUrl' IS NOT NULL)
                AND COALESCE(step->'image'->>'dataUrl', step->'image'->>'url', step->>'mediaUrl', step->>'media_url') IS NOT NULL
              LIMIT 1
            ),
            content_type = 'image',
            meta = COALESCE(lm.meta, '{}'::jsonb) || jsonb_build_object(
              'mediaUrl', (
                SELECT COALESCE(step->'image'->>'dataUrl', step->'image'->>'url', step->>'mediaUrl', step->>'media_url')
                FROM public.campaigns c,
                     jsonb_array_elements(c.analytics_meta->'sequence') AS step
                WHERE c.id = lm.campaign_id
                  AND (step->>'type' = 'image' OR step->'image'->>'dataUrl' IS NOT NULL OR step->'image'->>'url' IS NOT NULL OR step->>'mediaUrl' IS NOT NULL)
                  AND COALESCE(step->'image'->>'dataUrl', step->'image'->>'url', step->>'mediaUrl', step->>'media_url') IS NOT NULL
                LIMIT 1
              ),
              'contentType', 'image'
            )
          WHERE lm.campaign_id IS NOT NULL
            AND lm.direction = 'outbound'
            AND lm.media_url IS NULL
            AND (
              lm.message_text LIKE '%Link de Acesso%' 
              OR lm.message_text LIKE '%mesa-de-negocios%'
              OR lm.message_text LIKE '%[Imagem%'
              OR lm.phone LIKE '%991008869%'
              OR lm.phone LIKE '%91008869%'
            )
            AND EXISTS (
              SELECT 1
              FROM public.campaigns c,
                   jsonb_array_elements(c.analytics_meta->'sequence') AS step
              WHERE c.id = lm.campaign_id
                AND (step->>'type' = 'image' OR step->'image'->>'dataUrl' IS NOT NULL OR step->'image'->>'url' IS NOT NULL OR step->>'mediaUrl' IS NOT NULL)
                AND COALESCE(step->'image'->>'dataUrl', step->'image'->>'url', step->>'mediaUrl', step->>'media_url') IS NOT NULL
            );
        `);
      } catch (err) {
        console.warn("[chatbot-schema] Aviso ao garantir media_url e retro-fill em lead_messages:", err?.message || err);
      }
    })();
  }

  // Todas as grafias em que o telefone de uma conversa pode estar gravado em lead_messages:
  // com e sem 9º dígito, com e sem "+", com e sem JID. Grupo mantém o JID intacto.
  function buildChatPhoneVariants(chatId, isGroup = false) {
    if (isGroup) return { cleanPhone: chatId, phoneVariants: [chatId] };
    const rawDigits = String(chatId).replace(/\D/g, "");
    const canonical = sanitizePhone(rawDigits || chatId);
    const cleanPhone = canonical || rawDigits || chatId;

    const baseSet = new Set([
      chatId,
      cleanPhone,
      rawDigits,
      ...buildPhoneLookupVariants(chatId),
      ...buildPhoneLookupVariants(rawDigits),
    ].filter(Boolean));

    if (rawDigits.startsWith("55")) {
      const ddd = rawDigits.slice(2, 4);
      if (rawDigits.length === 12) {
        const rest = rawDigits.slice(4);
        baseSet.add(`55${ddd}9${rest}`);
        baseSet.add(`+55${ddd}9${rest}`);
      } else if (rawDigits.length === 13 && rawDigits[4] === "9") {
        const rest = rawDigits.slice(5);
        baseSet.add(`55${ddd}${rest}`);
        baseSet.add(`+55${ddd}${rest}`);
      }
    }

    for (const v of Array.from(baseSet)) {
      if (!v.includes("@")) {
        baseSet.add(`${v}@s.whatsapp.net`);
        baseSet.add(`${v}@c.us`);
      }
    }
    return { cleanPhone, phoneVariants: Array.from(baseSet) };
  }

  // O que fica gravado na mensagem sobre a escolha do chip. Troca confirmada guarda de qual chip era a conversa e quem confirmou.
  function replyChipMeta(decision, req) {
    const meta = { replyChipReason: decision.reason };
    if (decision.reason === "confirmed_other") {
      meta.conversationChip = decision.conversationChip || null;
      meta.chipConfirmedBy = req.authAccess?.uid || req.authUser?.uid || null;
    }
    return meta;
  }

  // Chip da resposta manual (texto e mídia): o da conversa, ou 409 pedindo confirmação. Ver services/inboxReplyChip.js.
  // Devolve a instância escolhida, ou null depois de já ter respondido o erro.
  async function pickReplyChip(req, res, clientId, chatId) {
    const instances = await getLeadClientEvolutionInstances(clientId);
    const { phoneVariants } = buildChatPhoneVariants(chatId, isGroupJid(chatId));
    const conversationChip = await findConversationChip(pgDatabasePool.query.bind(pgDatabasePool), { clientId, phoneVariants });
    const decision = await resolveReplyChip({
      instances,
      conversationChip,
      confirmChipId: normalizeString(req.body?.confirmChipId) || null,
    });
    if (decision.ok) return decision;

    if (decision.code === "NO_ACTIVE_WHATSAPP_CHIP") {
      sendError(res, 400, "NO_ACTIVE_WHATSAPP_CHIP", "Não há nenhum chip WhatsApp ativo configurado para esta empresa.");
      return null;
    }
    sendError(res, 409, decision.code, replyChipUnavailableMessage(decision), {
      reason: decision.reason,
      conversationChip: decision.conversationChipName || decision.conversationChip || null,
      alternatives: decision.alternatives || [],
    });
    return null;
  }

  // Nova conversa: confere tudo ANTES de enviar. Devolve { cleanPhone, chipDecision } ou null depois
  // de já ter respondido (erro, ou "essa conversa já existe": 200 com existing, nada enviado).
  async function prepareNewConversation(req, res, clientId, rawPhone) {
    const phone = parseNewConversationPhone(rawPhone);
    if (!phone) {
      sendError(res, 422, "INVALID_PHONE", "Número inválido. Use DDD e número, por exemplo (34) 99999-0000.");
      return null;
    }
    const query = pgDatabasePool.query.bind(pgDatabasePool);
    const { phoneVariants } = buildChatPhoneVariants(phone, false);
    if (await conversationExists(query, { clientId, phoneVariants })) {
      res.status(200).json({ existing: true, chatId: phone });
      return null;
    }
    // Erro ao ler o opt-out NÃO libera o envio: sobe e a rota devolve erro.
    // O opt-out compara dígito a dígito: confere todas as grafias do número (com e sem 55, com e sem o 9).
    const spellings = [...new Set(phoneVariants.filter((v) => !v.includes("@")).map((v) => v.replace(/\D/g, "")).filter(Boolean))];
    let optedOut = false;
    for (const spelling of spellings) {
      if (await isPhoneOptedOut(pgDatabasePool, { clientId, phone: spelling })) {
        optedOut = true;
        break;
      }
    }
    if (optedOut) {
      sendError(res, 409, "CONTACT_OPTED_OUT", "Este número pediu para não receber mensagens. Nada foi enviado.");
      return null;
    }
    const chip = await resolveNewConversationChip({
      instances: await getLeadClientEvolutionInstances(clientId),
      chipId: normalizeString(req.body?.chipId) || null,
    });
    if (!chip.ok) {
      sendError(res, chip.code === "NO_ACTIVE_WHATSAPP_CHIP" ? 400 : 409, chip.code, chip.message);
      return null;
    }
    return { cleanPhone: phone, chipDecision: { instance: chip.instance, reason: "new_conversation", conversationChip: null } };
  }

  // Aceita um chip ou VÁRIOS separados por vírgula ("Chip A,Chip B") — o inbox
  // permite selecionar mais de um chip ao mesmo tempo. Devolve todos os aliases
  // (nome amigável, id e nome extraído da URL da Evolution) via helper único canônico.
  async function resolveInstanceNameAliases(clientId, rawInstanceName) {
    const { aliases } = await resolveInstanceIdentifier({
      clientId,
      identifier: rawInstanceName,
      pool: pgDatabasePool,
    });
    return aliases && aliases.length > 0 ? aliases : null;
  }

  // Distribuição de leads ligada (services/leadOwnerRotation.js): operador só vê as conversas do(s) chip(s) dele.
  // Qualquer outro perfil, ou distribuição desligada, recebe o filtro de chip que pediu, sem mudança.
  async function scopeChipsForOperator(req, clientId, requestedAliases) {
    return scopeInboxChipAliases({
      pool: pgDatabasePool,
      clientId,
      authAccess: req.authAccess,
      authUser: req.authUser,
      requestedAliases,
      loadInstances: getLeadClientEvolutionInstances,
      resolveAliases: (ids) => resolveInstanceNameAliases(clientId, ids),
    });
  }

  /**
   * Esta conversa ja teve briefing enviado?
   *
   * Dedup por CONVERSA, sem TTL. A guarda de mensagem duplicada
   * (services/inboundGuard.js) expira em 10 min e nao segura um ciclo mais
   * lento — foi assim que qualificacoes ANTIGAS voltaram a ser reenviadas.
   *
   * Erro de leitura devolve TRUE: na duvida, NAO reenviar. Alerta repetido em
   * loop custa mais que alerta perdido, e o SDR ainda ve a conversa na tela.
   */
  async function briefingJaEnviado(clientId, phone) {
    if (!supabase || !clientId || !phone) return false;
    try {
      const phoneVariants = buildPhoneLookupVariants(phone);
      const { data, error } = await supabase
        .from(leadsTableName(clientId))
        .select("dados")
        .eq("client_id", clientId)
        .in("telefone", phoneVariants.length > 0 ? phoneVariants : [phone])
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) {
        console.warn("[chatbot-webhook] falha ao checar briefing ja enviado:", error.message);
        return true;
      }
      return Boolean(data?.[0]?.dados?.briefing_enviado_em);
    } catch (err) {
      console.warn("[chatbot-webhook] falha ao checar briefing ja enviado:", err?.message || err);
      return true;
    }
  }

  /** Marca a conversa como notificada, para o proximo evento nao reenviar. */
  async function marcarBriefingEnviado(clientId, phone) {
    if (!supabase || !clientId || !phone) return;
    try {
      const phoneVariants = buildPhoneLookupVariants(phone);
      const { data } = await supabase
        .from(leadsTableName(clientId))
        .select("id, dados")
        .eq("client_id", clientId)
        .in("telefone", phoneVariants.length > 0 ? phoneVariants : [phone])
        .order("created_at", { ascending: false })
        .limit(1);
      const lead = data?.[0];
      if (!lead?.id) return;
      if (pgDatabasePool) {
        // Só a chave nova (sem regravar o dados lido antes e apagar andamento de campanha; campaign/progressSql.js).
        await mesclarDadosDoLead(pgDatabasePool, { clientId, leadId: lead.id, patch: { briefing_enviado_em: new Date().toISOString() } });
      } else {
        await supabase
          .from(leadsTableName(clientId))
          .update({ dados: { ...(lead.dados || {}), briefing_enviado_em: new Date().toISOString() } })
          .eq("id", lead.id)
          .eq("client_id", clientId);
      }
    } catch (err) {
      console.warn("[chatbot-webhook] falha ao marcar briefing enviado:", err?.message || err);
    }
  }

  /**
   * Manda a mesma mensagem para TODOS os numeros de SDR do tenant.
   *
   * Um numero que falha nao pode levar os outros junto: cada envio tem o proprio
   * try/catch e a falha e logada com o numero MASCARADO. Antes era um numero so
   * e um await solto — bastava a Evolution recusar para ninguem ser avisado.
   */
  async function enviarParaSdrs({ numeros, texto, evolutionUrl, evolutionHeaders, contexto = {} }) {
    const falhas = [];
    let enviados = 0;

    for (const numero of numeros) {
      try {
        const resposta = await fetch(evolutionUrl, {
          method: "POST",
          headers: evolutionHeaders,
          body: JSON.stringify({ number: numero, text: texto, message: texto }),
        });
        if (!resposta.ok) {
          const corpo = await resposta.text().catch(() => "");
          throw new Error(`HTTP ${resposta.status} ${corpo.slice(0, 120)}`);
        }
        registerSystemSentFromResponse(await resposta.text().catch(() => ""));
        enviados += 1;
      } catch (err) {
        falhas.push({ numero: maskPhoneForLog(numero), erro: err?.message || String(err) });
        console.error("[chatbot-webhook] falha ao notificar SDR", {
          ...contexto,
          sdr: maskPhoneForLog(numero),
          erro: err?.message || String(err),
        });
      }
    }

    return { enviados, falhas };
  }

  /**
   * Ja existe registro de lead com este telefone neste tenant?
   *
   * Em caso de erro devolve TRUE de proposito: falha de leitura nao pode
   * silenciar lead legitimo. Errar para o lado permissivo custa uma resposta
   * indevida; para o lado restritivo custa perder cliente que respondeu.
   */
  async function telefoneEhLeadConhecido(clientId, phone) {
    if (!supabase || !clientId || !phone) return false;
    try {
      const phoneVariants = buildPhoneLookupVariants(phone);
      const { data, error } = await supabase
        .from(leadsTableName(clientId))
        .select("id")
        .eq("client_id", clientId)
        .in("telefone", phoneVariants.length > 0 ? phoneVariants : [phone])
        .limit(1);

      if (error) {
        console.warn("[chatbot-webhook] falha ao checar lead conhecido:", error.message);
        return true;
      }
      return Array.isArray(data) && data.length > 0;
    } catch (err) {
      console.warn("[chatbot-webhook] falha ao checar lead conhecido:", err?.message || err);
      return true;
    }
  }

  // n8n / automação: insere leads no formato do chat outlier em `leads_outlier` (Bearer inbound por tenant).
  // O payload espelha colunas de `leads` (exceto tipo_cliente, faixa_consumo, cidade, estado) mais campos do chat.
  // Obrigatório: telefone, mensagem, finalizado, status_conversa. Temperatura: JSON `status` ou `lead_temperature` → BD `lead_temperature`; texto do pipeline CRM → `pipeline_status` → coluna `status`.
  app.post("/api/import-leads-outlier", async (req, res) => {
    if (!ensureDb(res)) return;

    try {
      const body = req.body || {};
      const rawList =
        body.leads ??
        body.records ??
        (body.lead != null ? [body.lead] : null) ??
        (body.record != null ? [body.record] : null);
      const items = Array.isArray(rawList) ? rawList : rawList != null ? [rawList] : [];

      if (items.length === 0) {
        sendError(res, 400, "INVALID_BODY", "Missing leads, records, lead, or record in body");
        return;
      }

      if (items.length > MAX_LEADS_OUTLIER_BATCH) {
        sendError(
          res,
          413,
          "PAYLOAD_TOO_LARGE",
          `Maximum ${MAX_LEADS_OUTLIER_BATCH} records per request`
        );
        return;
      }

      const clientId = normalizeTenantKey(body.client_id ?? body.clientId);
      if (!clientId) {
        sendError(res, 400, "INVALID_BODY", "Missing client_id");
        return;
      }

      if (!(await validateN8nInboundBearer(req, res, clientId))) {
        return;
      }

      const rows = [];
      for (let i = 0; i < items.length; i++) {
        const parsed = validateLeadsOutlierRecord(items[i], `items[${i}]`);
        if (parsed.error) {
          sendError(res, 400, "INVALID_BODY", parsed.error);
          return;
        }
        rows.push({ client_id: clientId, ...parsed.row });
      }

      const { data, error } = await supabase.from(leadsTableName(clientId)).insert(rows).select("id");

      if (error) {
        console.error("leads import insert error:", error);
        sendError(res, 500, "LEADS_OUTLIER_SAVE_FAILED", "Failed to save records", error.message);
        return;
      }

      res.status(201).json({
        success: true,
        count: rows.length,
        ids: data?.map((r) => r.id) || [],
      });
    } catch (error) {
      console.error("import-leads-outlier error:", error);
      sendError(res, 500, "INTERNAL_ERROR", "Internal server error", internalErrorPayloadDetails(error));
    }
  });
  // Entrada n8n: insert em `leads_outlier` (mesmo Bearer que outros imports; validação em validateLeadsOutlierRecord — ver import-leads-outlier).
  app.post("/api/import-lead-outlier-n8n", async (req, res) => {
    if (!ensureDb(res)) return;

    try {
      const body = req.body || {};
      const leadsRaw = body.leads ?? (body.lead ? [body.lead] : []);
      const leads = Array.isArray(leadsRaw) ? leadsRaw : [leadsRaw];

      if (leads.length === 0) {
        sendError(res, 400, "INVALID_BODY", "Missing lead or leads array in body");
        return;
      }

      if (leads.length > MAX_LEADS_OUTLIER_BATCH) {
        sendError(
          res,
          413,
          "PAYLOAD_TOO_LARGE",
          `Maximum ${MAX_LEADS_OUTLIER_BATCH} records per request`
        );
        return;
      }

      const clientId = normalizeTenantKey(body.client_id ?? body.clientId);
      if (!clientId) {
        sendError(res, 400, "INVALID_BODY", "Missing client_id");
        return;
      }

      if (!(await validateN8nInboundBearer(req, res, clientId))) {
        return;
      }

      const rows = [];
      for (let i = 0; i < leads.length; i++) {
        const parsed = validateLeadsOutlierRecord(leads[i], `leads[${i}]`);
        if (parsed.error) {
          sendError(res, 400, "INVALID_BODY", parsed.error);
          return;
        }
        rows.push({ client_id: clientId, ...parsed.row });
      }

      const { data, error } = await supabase.from(leadsTableName(clientId)).insert(rows).select("id");

      if (error) {
        console.error("leads import n8n insert error:", error);
        sendError(res, 500, "LEADS_OUTLIER_SAVE_FAILED", "Failed to save records", error.message);
        return;
      }

      res.json({ success: true, count: rows.length, ids: data?.map((item) => item.id) || [] });
    } catch (error) {
      console.error("import-lead-outlier-n8n error:", error);
      sendError(res, 500, "INTERNAL_ERROR", "Internal server error", internalErrorPayloadDetails(error));
    }
  });
  // GET /api/whatsapp/chip-alerts: chip conectado que recebe com mais de 30 min de atraso ou ficou mudo num horário em
  // que costuma receber (services/chipAlerts.js). Aparece em Conversas, Canais & Chips e no Diário do chip. Mesmo
  // portão e mesmo escopo de empresa de Conversas. Só leitura.
  app.get("/api/whatsapp/chip-alerts", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, normalizeString(req.query.clientId));
    if (!clientId) return;
    try {
      const chips = await getLeadClientEvolutionInstances(clientId).catch(() => []);
      res.json(await listarAlertasDeChip(pgDatabasePool, clientId, { chips: Array.isArray(chips) ? chips : [] }));
    } catch (err) {
      sendError(res, 500, "CHIP_ALERTS_FAILED", err instanceof Error ? err.message : "Failed");
    }
  });

  // Campanhas que já mandaram mensagem, para o filtro "Campanha" da coluna de Conversas.
  app.get("/api/whatsapp/chats/campaigns", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, normalizeString(req.query.clientId));
    if (!clientId) return;
    try {
      const items = await listInboxCampaigns((sql, params) => pgDatabasePool.query(sql, params), clientId);
      res.json({ items });
    } catch (err) {
      console.error("[whatsapp/chats/campaigns] Falha ao listar campanhas:", { message: err?.message, clientId });
      sendError(res, 500, "INBOX_CAMPAIGNS_FAILED", "Não foi possível carregar as campanhas.");
    }
  });

  app.get("/api/whatsapp/chats", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (_req, res) => {
    if (!ensureDb(res)) return;
    // Colunas de lead_messages (instance_name, contact_name, is_group...) e whatsapp_chat_states vêm das migrations
    // (20260801120001, 20260802100000, 20260827000000, 20261016180000, 20260901190000, 20260911120000). Até 26/11/2026 esta
    // rota rodava ALTER/CREATE (lock exclusivo em lead_messages) a cada chamada; saiu no untangle (DDL de runtime).

    try {
      const search = normalizeString(_req.query.search)?.toLowerCase() || "";
      const rawTab = normalizeString(_req.query.tab)?.toLowerCase() || "ativa";
      const rawLimit = Number.parseInt(String(_req.query.limit || "100"), 10);
      const rawOffset = Number.parseInt(String(_req.query.offset || "0"), 10);
      const limit = Number.isNaN(rawLimit) ? 20 : Math.min(Math.max(rawLimit, 1), 200);
      const offset = Number.isNaN(rawOffset) ? 0 : Math.max(rawOffset, 0);

      const userUid = _req.authAccess?.uid || _req.authUser?.uid || null;
      const userEmail = _req.authAccess?.email || _req.authUser?.email || null;
      const operatorIdentifiers = [userUid, userEmail].filter(Boolean);

      const requestedClientId = normalizeString(_req.query.clientId);
      const clientId = resolveAuthorizedClientId(_req, res, requestedClientId);
      if (!clientId) return;

      const rawInstanceName = normalizeString(_req.query.instanceName) || null;
      const instanceAliases = await scopeChipsForOperator(_req, clientId, await resolveInstanceNameAliases(clientId, rawInstanceName));
      const leadsTable = leadsTableName(clientId);

      // Filtro "Campanha" (inboxCampaignFilter.js): só conversas de quem recebeu a campanha.
      const campaignId = parseCampaignFilter(_req.query.campaignId);
      if (campaignId === undefined) {
        sendError(res, 400, "INVALID_CAMPAIGN_ID", "Campanha inválida.");
        return;
      }

      // Pausa manual vencida não aparece como pausada em lugar nenhum da tela: mesma
      // fonte do prazo e mesma expressão do portão (agentMuteGuard), inclusive no erro.
      const inboxTenantSettings = await getLeadClientN8nSettings(clientId).catch(() => null);
      const pauseExpiryDays = resolveAgentPauseExpiryDays(inboxTenantSettings);
      const pauseExpiredSql = agentPauseExpiredSql(pauseExpiryDays, "cs");

      // Abas de estado de trabalho (esperam, com_lead, robo, esfriaram). Com busca digitada a
      // rota continua buscando em tudo. Para qualquer outra aba NADA abaixo roda: a tela de
      // hoje não paga consulta que ela não usa.
      const useWorkState = !search && isWorkStateTab(rawTab);

      // Em quais chips o robô responde, pela mesma regra do portão do webhook (e do Dashboard).
      let robotInfo = { robotChips: [], byChip: {} };
      if (useWorkState) {
        ({ robotInfo } = await loadWorkStateContext(pgDatabasePool, clientId, {
          settings: inboxTenantSettings,
          loadInstances: getLeadClientEvolutionInstances,
        }));
      }
      const workStateOptions = {
        clientId,
        now: new Date(),
        robotChips: robotInfo.robotChips,
        chipAliases: instanceAliases,
        pauseExpiredSql,
        campaignId,
      };

      const queryParams = [clientId];

      let instanceFilter = "";
      if (instanceAliases && instanceAliases.length > 0) {
        queryParams.push(instanceAliases);
        const idx = queryParams.length;
        // Mensagem sem chip gravado não entra em chip nenhum (antes entrava em todos).
        instanceFilter = `AND instance_name = ANY(\$${idx})`;
      }

      let tabCondition = "";
      let searchFilter = "";
      // Lista antiga (busca, grupos, arquivadas...): o mesmo filtro de campanha, na conversa canônica.
      let campaignFilter = "";
      if (campaignId) {
        queryParams.push(campaignId);
        campaignFilter = `AND m.phone IN ${campaignPhonesSql(queryParams.length)}`;
      }

      if (search) {
        queryParams.push(`%${search}%`);
        const searchIdx = queryParams.length;
        // Número digitado de qualquer jeito ("(34) 98410-6585", sem o nono dígito, com 55): compara só os dígitos, com
        // e sem o nono dígito, no telefone da conversa e no telefone real de uma conversa salva pelo LID
        // (whatsapp_lid_map). Antes, só o texto cru era comparado e essas conversas não apareciam (19/11/2026).
        const formasDoNumero = variantesDeBuscaPorTelefone(search);
        let numeroFilter = "";
        if (formasDoNumero.length > 0) {
          queryParams.push(formasDoNumero.map((f) => `%${f}%`));
          const numIdx = queryParams.length;
          numeroFilter = `
          OR regexp_replace(COALESCE(m.phone, ''), '\\D', '', 'g') LIKE ANY($${numIdx}::text[])
          OR regexp_replace(COALESCE(m.raw_phone, ''), '\\D', '', 'g') LIKE ANY($${numIdx}::text[])`;
          // Só com a coluna phone no mapa (information_schema): sem ela, a busca inteira quebraria.
          if (await mapaDeLidTemTelefone(pgDatabasePool)) {
            numeroFilter += `
          OR split_part(m.raw_phone, '@', 1) IN (
            SELECT split_part(lb.lid, '@', 1) FROM public.whatsapp_lid_map lb
            WHERE regexp_replace(COALESCE(lb.phone, ''), '\\D', '', 'g') LIKE ANY($${numIdx}::text[])
          )`;
          }
        }
        // Busca ampla por nome, telefone canônico, telefone bruto, texto da mensagem ou pushName
        searchFilter = `AND (
          LOWER(COALESCE(l.nome, '')) LIKE $${searchIdx}
          OR m.phone LIKE $${searchIdx}
          OR m.raw_phone LIKE $${searchIdx}
          OR LOWER(COALESCE(m.message_text, '')) LIKE $${searchIdx}
          OR LOWER(COALESCE(m.contact_name, '')) LIKE $${searchIdx}
          OR LOWER(COALESCE(lm.contact_name, '')) LIKE $${searchIdx}${numeroFilter}
        ) AND COALESCE(cs.state, 'ativa') != 'lixeira'`;
      } else {
        if (rawTab === "grupos") {
          tabCondition = "AND m.is_group IS TRUE AND COALESCE(cs.state, 'ativa') != 'lixeira'";
        } else if (rawTab === "arquivada" || rawTab === "arquivadas") {
          tabCondition = "AND (m.is_group IS NOT TRUE) AND cs.state = 'arquivada'";
        } else if (rawTab === "pessoais" || rawTab === CHAT_STATE_PERSONAL) {
          // Contatos pessoais do celular do empresário (família, amigo, fornecedor): fora da fila e do Dashboard.
          tabCondition = `AND (m.is_group IS NOT TRUE) AND cs.state = '${CHAT_STATE_PERSONAL}'`;
        } else if (rawTab === "pausadas") {
          // Toda conversa com o agente pausado, em qualquer estado menos lixeira: a pausa
          // não expira sozinha, então esta aba é onde a conversa esquecida aparece.
          tabCondition = `AND (m.is_group IS NOT TRUE) AND cs.agent_muted_at IS NOT NULL AND NOT ${pauseExpiredSql} AND COALESCE(cs.state, 'ativa') != 'lixeira'`;
        } else if (rawTab === "automacao" || rawTab === "automacoes") {
          tabCondition = `AND (m.is_group IS NOT TRUE) AND (
            cs.state = 'automacao' OR (cs.state IS NULL AND ${SQL_AUTOMATION_MATCH("m.message_text")})
          ) AND NOT ${SQL_NUMBER_CHANGE_MATCH("m.message_text")}`;
        } else if (rawTab === "aguardando" || rawTab === "espera") {
          tabCondition = `AND (m.is_group IS NOT TRUE) AND (
            ${SQL_ACTIVE_OR_NUMBER_CHANGE("m", "cs")}
          ) AND m.direction = 'inbound' AND (
            cs.attended_at IS NULL OR cs.attended_at < m.effective_timestamp
          ) AND (
            cs.state IS NOT NULL OR NOT ${SQL_AUTOMATION_MATCH("m.message_text")} OR ${SQL_NUMBER_CHANGE_MATCH("m.message_text")}
          )`;
        } else if (rawTab === "minhas") {
          // Filtro estrito da aba Minhas: apenas leads atribuídos ao operador logado (sem a ponte de nulos)
          if (operatorIdentifiers.length > 0) {
            queryParams.push(operatorIdentifiers);
            const opIdx = queryParams.length;
            tabCondition = `AND (m.is_group IS NOT TRUE) AND l.assigned_to = ANY($${opIdx}) AND (
              ${SQL_ACTIVE_OR_NUMBER_CHANGE("m", "cs")}
            ) AND (
              cs.state IS NOT NULL OR NOT ${SQL_AUTOMATION_MATCH("m.message_text")} OR ${SQL_NUMBER_CHANGE_MATCH("m.message_text")}
            )`;
          } else {
            tabCondition = "AND 1=0";
          }
        } else if (rawTab === "hoje" || rawTab === "today") {
          // Aba "Hoje": conversas com pendências vencendo hoje ou já vencidas (lembretes pessoais e mensagens agendadas)
          const opList = operatorIdentifiers.length > 0 ? operatorIdentifiers : ["__NONE__"];
          queryParams.push(opList);
          const opIdx = queryParams.length;
          tabCondition = `AND COALESCE(cs.state, 'ativa') != 'lixeira' AND ${SQL_HOJE_CHAT_FILTER({ clientParam: "$1", operatorParam: `$${opIdx}` })}`;
        } else if (rawTab === "todas" || rawTab === "all") {
          // Aba "Todas": exibe absolutamente tudo (grupos, ativas, automações, arquivadas), exceto lixeira
          tabCondition = "AND COALESCE(cs.state, 'ativa') != 'lixeira'";
        } else {
          // Padrão: "fila" / "ativa" (exclui grupos, automações e arquivadas)
          tabCondition = `AND (m.is_group IS NOT TRUE) AND (
            ${SQL_ACTIVE_OR_NUMBER_CHANGE("m", "cs")}
          ) AND (
            cs.state IS NOT NULL OR NOT ${SQL_AUTOMATION_MATCH("m.message_text")} OR ${SQL_NUMBER_CHANGE_MATCH("m.message_text")}
          )`;
        }
      }

      // Mesmo mapeador para as abas antigas e para os estados de trabalho.
      const mapChatRow = (row) => {
        const timestampVal = row.effective_timestamp ? Math.floor(new Date(row.effective_timestamp).getTime() / 1000) : null;
        const hasLead = Boolean(row.lead_name || row.lead_origin || row.source_campaign_id);
        const classified = classifyConversation(row.message_text, { hasLeadInCrm: hasLead, hasHumanReply: false });

        const isGroup = row.is_group === true;
        const isNumberChange = classified.isNumberChange === true;
        const effectiveState = row.chat_state || (isGroup ? "ativa" : classified.state);
        const effectiveReason = row.chat_state_reason || (isNumberChange ? "Mudança de número informada pelo contato" : classified.reason);
        const effectiveSource = row.chat_state_source || (row.chat_state ? "manual" : "auto");

        return {
          id: row.phone_number,
          name: row.contact_name || row.profile_name || row.lead_name || row.phone_number,
          profilePic: row.profile_pic || null,
          isGroup,
          unreadCount: 0,
          timestamp: timestampVal,
          archived: effectiveState === "arquivada",
          state: effectiveState,
          stateReason: effectiveReason,
          stateSource: effectiveSource,
          isNumberChange,
          pinned: false,
          muted: false,
          attendedAt: row.chat_attended_at || null,
          attendedBy: row.chat_attended_by || null,
          agentMutedAt: row.agent_muted_at && row.agent_mute_expired !== true ? new Date(row.agent_muted_at).toISOString() : null,
          agentMutedReason: row.agent_muted_at && row.agent_mute_expired !== true ? row.agent_muted_reason || null : null,
          lastMessage: {
            id: row.id ? String(row.id) : null,
            body: row.message_text || "",
            fromMe: row.direction === "outbound",
            senderType: row.sender_type || (row.direction === "outbound" ? "agent" : "lead"),
            timestamp: timestampVal,
            type: "chat",
            meta: row.meta || null,
          },
          leadOrigin: row.lead_origin || null,
          sourceCampaignId: row.source_campaign_id || null,
          workState: row.work_state || null,
          waitingSince: row.last_in_at ? new Date(row.last_in_at).toISOString() : null,
          leadNeverSpoke: row.lead_never_spoke === true,
          leadChip: row.lead_chip || null,
        };
      };

      let total = 0;
      let items = [];
      let counts = { active: 0, awaiting: 0, automations: 0, groups: 0, archived: 0, personal: 0, paused: 0, myUnopened: 0 };
      let lastQueryInfo = { step: "init", sql: null, params: null };
      // Faixa "Chegaram agora" (inboxWorkState.js): só na primeira página das abas de trabalho e sem busca digitada.
      // Vem da mesma consulta dos contadores, então o polling de 12 s da primeira página já a mantém em dia.
      let arrivedNow = null;

      if (useWorkState) {
        // Contador e lista do estado saem da MESMA consulta-base (inboxWorkState.js), numa
        // conexão com teto de tempo. Falhou ou estourou o teto: a rota responde ERRO. Lista
        // vazia com 200 é indistinguível de "ninguém espera você" e foi o que escondeu a
        // lentidão da primeira versão.
        try {
          const work = await withStatementTimeout(pgDatabasePool, WORK_STATE_QUERY_TIMEOUT_MS, async (runInboxQuery) => {
            const inboxCounts = await fetchInboxCounts(runInboxQuery, {
              ...workStateOptions,
              arrivedNow: offset === 0 ? { leadsTable } : null,
            });
            const rows = await fetchWorkStatePage(runInboxQuery, { ...workStateOptions, state: rawTab, limit, offset, leadsTable });
            return { inboxCounts, rows };
          });
          counts.work = work.inboxCounts.work;
          counts.groups = work.inboxCounts.groups;
          counts.archived = work.inboxCounts.archived;
          counts.personal = work.inboxCounts.personal;
          counts.automations = work.inboxCounts.automations;
          counts.paused = work.inboxCounts.paused;
          total = work.inboxCounts.work?.[rawTab] || 0;
          items = work.rows.map(mapChatRow);
          if (work.inboxCounts.arrivedNow) {
            arrivedNow = {
              items: work.inboxCounts.arrivedNow.rows.map(mapChatRow),
              total: work.inboxCounts.arrivedNow.total,
              minutes: ARRIVED_NOW_MINUTES,
            };
          }
        } catch (workErr) {
          const timedOut = isStatementTimeout(workErr);
          console.error("[whatsapp/chats] Falha na consulta dos estados de trabalho:", {
            message: workErr?.message,
            code: workErr?.code,
            clientId,
            tab: rawTab,
            instanceName: rawInstanceName,
            timeoutMs: WORK_STATE_QUERY_TIMEOUT_MS,
            timedOut,
          });
          if (timedOut) {
            sendError(res, 503, "INBOX_QUERY_TIMEOUT", "A lista de conversas demorou demais para responder. Tente de novo em instantes.");
          } else {
            sendError(res, 500, "INBOX_QUERY_FAILED", "Não foi possível carregar a lista de conversas.");
          }
          return;
        }
      }

      if (!useWorkState) try {
        // 1. Apura contadores gerais para as abas
        const opIdentifiersForCount = operatorIdentifiers.length > 0 ? operatorIdentifiers : ["__NONE__"];
        const countInstanceFilter = instanceAliases && instanceAliases.length > 0 ? "AND instance_name = ANY($2)" : "";
        const countsParams = instanceAliases && instanceAliases.length > 0 ? [clientId, instanceAliases] : [clientId];
        countsParams.push(opIdentifiersForCount);
        const opParamIdx = countsParams.length;

        const countsQueryText = `
          WITH pre_canonical AS (
            SELECT
              ${SQL_CANONICAL_PHONE("phone")} as canonical_phone,
              COALESCE(message_timestamp, delivered_at, created_at) as effective_timestamp,
              direction,
              message_text,
              is_group
            FROM public.lead_messages
            WHERE client_id = $1 ${countInstanceFilter}
          ),
          latest_messages AS (
            SELECT DISTINCT ON (canonical_phone)
              canonical_phone as phone,
              direction,
              message_text,
              is_group,
              effective_timestamp
            FROM pre_canonical
            ORDER BY canonical_phone, effective_timestamp DESC NULLS LAST
          )
          SELECT
            COUNT(*) FILTER (WHERE m.is_group IS TRUE AND COALESCE(cs.state, 'ativa') != 'lixeira')::integer as groups_count,
            COUNT(*) FILTER (WHERE m.is_group IS NOT TRUE AND cs.state = 'arquivada')::integer as archived_count,
            COUNT(*) FILTER (WHERE m.is_group IS NOT TRUE AND cs.state = '${CHAT_STATE_PERSONAL}')::integer as personal_count,
            COUNT(*) FILTER (
              WHERE m.is_group IS NOT TRUE AND cs.agent_muted_at IS NOT NULL AND NOT ${pauseExpiredSql}
                AND COALESCE(cs.state, 'ativa') != 'lixeira'
            )::integer as paused_count,
            COUNT(*) FILTER (
              WHERE m.is_group IS NOT TRUE
                AND (cs.state = 'automacao' OR (cs.state IS NULL AND ${SQL_AUTOMATION_MATCH("m.message_text")}))
                AND NOT ${SQL_NUMBER_CHANGE_MATCH("m.message_text")}
            )::integer as automations_count,
            COUNT(*) FILTER (
              WHERE m.is_group IS NOT TRUE
                AND (${SQL_ACTIVE_OR_NUMBER_CHANGE("m", "cs")})
                AND (cs.state IS NOT NULL OR NOT ${SQL_AUTOMATION_MATCH("m.message_text")} OR ${SQL_NUMBER_CHANGE_MATCH("m.message_text")})
            )::integer as active_count,
            COUNT(*) FILTER (
              WHERE m.is_group IS NOT TRUE
                AND (${SQL_ACTIVE_OR_NUMBER_CHANGE("m", "cs")})
                AND m.direction = 'inbound'
                AND (cs.attended_at IS NULL OR cs.attended_at < m.effective_timestamp)
                AND (cs.state IS NOT NULL OR NOT ${SQL_AUTOMATION_MATCH("m.message_text")} OR ${SQL_NUMBER_CHANGE_MATCH("m.message_text")})
            )::integer as awaiting_count,
            COUNT(*) FILTER (
              WHERE m.is_group IS NOT TRUE
                AND l.assigned_to = ANY($${opParamIdx})
                AND (COALESCE(cs.state, 'ativa') = 'ativa')
                AND l.assigned_at IS NOT NULL
                AND (ucs.last_opened_at IS NULL OR ucs.last_opened_at < l.assigned_at)
            )::integer as my_unopened_count
          FROM latest_messages m
          LEFT JOIN public."${leadsTable}" l ON ${SQL_CANONICAL_PHONE("l.telefone")} = m.phone AND l.client_id = $1
          LEFT JOIN public.whatsapp_chat_states cs ON cs.client_id = $1 AND cs.phone = m.phone
          LEFT JOIN public.whatsapp_user_chat_states ucs ON ucs.client_id = $1 AND ucs.phone = m.phone AND ucs.user_id = ANY($${opParamIdx})
        `;
        lastQueryInfo = { step: "countsQuery (contadores das abas)", sql: countsQueryText, params: countsParams };
        const countsRes = await pgDatabasePool.query(countsQueryText, countsParams);
        const countsRow = countsRes.rows[0];
        if (countsRow) {
          counts = {
            active: countsRow.active_count || 0,
            awaiting: countsRow.awaiting_count || 0,
            automations: countsRow.automations_count || 0,
            groups: countsRow.groups_count || 0,
            archived: countsRow.archived_count || 0,
            personal: countsRow.personal_count || 0,
            paused: countsRow.paused_count || 0,
            myUnopened: countsRow.my_unopened_count || 0,
          };
        }

        // 2. Count total para a listagem atual
        const countQueryText = `
          WITH pre_canonical AS (
            SELECT
              ${SQL_CANONICAL_PHONE("phone")} as canonical_phone,
              phone as raw_phone,
              message_text,
              direction,
              contact_name,
              is_group,
              COALESCE(message_timestamp, delivered_at, created_at) as effective_timestamp
            FROM public.lead_messages
            WHERE client_id = $1 ${instanceFilter}
          ),
          latest_messages AS (
            SELECT DISTINCT ON (canonical_phone)
              canonical_phone as phone,
              raw_phone,
              message_text,
              direction,
              contact_name,
              is_group,
              effective_timestamp
            FROM pre_canonical
            ORDER BY canonical_phone, effective_timestamp DESC NULLS LAST
          )
          SELECT COUNT(*)::integer as total
          FROM latest_messages m
          LEFT JOIN public."${leadsTable}" l ON ${SQL_CANONICAL_PHONE("l.telefone")} = m.phone AND l.client_id = $1
          LEFT JOIN public.whatsapp_chat_states cs ON cs.client_id = $1 AND cs.phone = m.phone
          LEFT JOIN public.whatsapp_lid_map lm ON lm.lid = m.phone OR lm.lid = m.raw_phone
          WHERE 1=1
          ${tabCondition}
          ${searchFilter}
          ${campaignFilter}
        `;

        lastQueryInfo = { step: "countQuery (total da aba atual)", sql: countQueryText, params: queryParams };
        const countRes = await pgDatabasePool.query(countQueryText, queryParams);
        total = countRes.rows[0]?.total || 0;

        // 3. Query paginada de itens
        const queryParamsWithPaging = [...queryParams, limit, offset];
        const limitParamIdx = queryParams.length + 1;
        const offsetParamIdx = queryParams.length + 2;

        const queryText = `
          WITH pre_canonical AS (
            SELECT
              id,
              ${SQL_CANONICAL_PHONE("phone")} as canonical_phone,
              phone as raw_phone,
              message_text,
              direction,
              sender_type,
              delivered_at,
              created_at,
              message_timestamp,
              COALESCE(message_timestamp, delivered_at, created_at) as effective_timestamp,
              campaign_id,
              contact_name,
              is_group,
              meta
            FROM public.lead_messages
            WHERE client_id = $1 ${instanceFilter}
          ),
          latest_messages AS (
            SELECT DISTINCT ON (canonical_phone)
              id,
              canonical_phone as phone,
              raw_phone,
              message_text,
              direction,
              sender_type,
              delivered_at,
              created_at,
              message_timestamp,
              effective_timestamp,
              campaign_id,
              contact_name,
              is_group,
              meta
            FROM pre_canonical
            ORDER BY canonical_phone, effective_timestamp DESC NULLS LAST, id DESC
          )
          SELECT
            m.id,
            m.phone as phone_number,
            m.raw_phone,
            m.message_text,
            m.direction,
            m.sender_type,
            m.delivered_at,
            m.created_at,
            m.message_timestamp,
            m.effective_timestamp,
            m.campaign_id,
            m.contact_name,
            m.is_group,
            m.meta,
            lm.profile_pic,
            lm.contact_name as profile_name,
            l.nome as lead_name,
            l.lead_origin,
            l.source_campaign_id,
            cs.state as chat_state,
            cs.reason as chat_state_reason,
            cs.source as chat_state_source,
            cs.changed_by as chat_state_changed_by,
            cs.attended_at as chat_attended_at,
            cs.attended_by as chat_attended_by,
            cs.agent_muted_at,
            cs.agent_muted_reason,
            ${pauseExpiredSql} as agent_mute_expired
          FROM latest_messages m
          LEFT JOIN public."${leadsTable}" l ON ${SQL_CANONICAL_PHONE("l.telefone")} = m.phone AND l.client_id = $1
          LEFT JOIN public.whatsapp_chat_states cs ON cs.client_id = $1 AND cs.phone = m.phone
          LEFT JOIN public.whatsapp_lid_map lm ON lm.lid = m.phone OR lm.lid = m.raw_phone
          WHERE 1=1
          ${tabCondition}
          ${searchFilter}
          ${campaignFilter}
          ORDER BY m.effective_timestamp DESC NULLS LAST, m.id DESC
          LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}
        `;


        lastQueryInfo = { step: "queryText (itens paginados)", sql: queryText, params: queryParamsWithPaging };
        const result = await pgDatabasePool.query(queryText, queryParamsWithPaging);
        items = result.rows.map(mapChatRow);
      } catch (pgErr) {
        const safeParams = (lastQueryInfo.params || []).map((param) => {
          if (typeof param === "string" && search && param.toLowerCase().includes(search.toLowerCase())) {
            return "[TERMO_BUSCA_MASCARADO]";
          }
          return param;
        });

        const safeSql = lastQueryInfo.sql
          ? lastQueryInfo.sql.length > 500
            ? `${lastQueryInfo.sql.slice(0, 500)}... [truncado]`
            : lastQueryInfo.sql
          : null;

        console.error("[whatsapp/chats] Falha na consulta PostgreSQL no inbox:", {
          step: lastQueryInfo.step,
          message: pgErr?.message,
          code: pgErr?.code,
          detail: pgErr?.detail,
          hint: pgErr?.hint,
          clientId,
          tab: rawTab,
          hasSearch: Boolean(search),
          instanceName: rawInstanceName,
          instanceAliases,
          params: safeParams,
          sql: safeSql,
          stack: pgErr?.stack,
        });
      }

      res.json({
        items,
        total: total || items.length,
        counts,
        chipAgents: robotInfo.byChip,
        nextOffset: offset + items.length,
        hasMore: offset + items.length < (total || items.length),
        ...(arrivedNow ? { arrivedNow } : {}),
      });
    } catch (error) {
      console.error("[whatsapp/chats] Erro fatal no endpoint:", {
        message: error?.message,
        clientId: _req.query?.clientId,
        query: _req.query,
        stack: error?.stack,
      });
      res.json({ items: [], total: 0, counts: { active: 0, awaiting: 0, automations: 0, groups: 0, archived: 0, personal: 0, paused: 0 }, nextOffset: 0, hasMore: false });
    }
  });

  // POST /api/whatsapp/chats/state — altera o estado de uma conversa (ativa, automacao, arquivada, lixeira)
  app.post("/api/whatsapp/chats/state", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, req.body?.clientId);
    if (!clientId) return;

    const phone = sanitizePhone(req.body?.phone);
    const state = normalizeString(req.body?.state)?.toLowerCase();
    const reason = normalizeString(req.body?.reason) || null;

    if (!phone || !CHAT_STATES.includes(state)) {
      sendError(res, 400, "INVALID_BODY", "Telefone ou estado inválido");
      return;
    }

    try {
      const changedBy = req.user?.email || "user";
      await pgDatabasePool.query(
        `INSERT INTO public.whatsapp_chat_states (client_id, phone, state, reason, source, changed_by, updated_at)
         VALUES ($1, $2, $3, $4, 'manual', $5, now())
         ON CONFLICT (client_id, phone) DO UPDATE SET
           state = EXCLUDED.state,
           reason = EXCLUDED.reason,
           source = 'manual',
           changed_by = EXCLUDED.changed_by,
           updated_at = now()`,
        [clientId, phone, state, reason, changedBy]
      );
      res.json({ success: true, phone, state, reason });
    } catch (err) {
      console.error("[whatsapp/chats/state] erro:", err?.message || err);
      sendError(res, 500, "STATE_UPDATE_ERROR", err?.message || "Erro ao atualizar estado da conversa");
    }
  });

  // POST /api/whatsapp/chats/state/bulk — altera o estado de múltiplas conversas em lote
  app.post("/api/whatsapp/chats/state/bulk", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, req.body?.clientId);
    if (!clientId) return;

    const phones = Array.isArray(req.body?.phones) ? req.body.phones.map(sanitizePhone).filter(Boolean) : [];
    const state = normalizeString(req.body?.state)?.toLowerCase();
    const reason = normalizeString(req.body?.reason) || null;

    if (phones.length === 0 || !CHAT_STATES.includes(state)) {
      sendError(res, 400, "INVALID_BODY", "Lista de telefones ou estado inválido");
      return;
    }

    try {
      const changedBy = req.user?.email || "user";
      for (const phone of phones) {
        await pgDatabasePool.query(
          `INSERT INTO public.whatsapp_chat_states (client_id, phone, state, reason, source, changed_by, updated_at)
           VALUES ($1, $2, $3, $4, 'manual', $5, now())
           ON CONFLICT (client_id, phone) DO UPDATE SET
             state = EXCLUDED.state,
             reason = EXCLUDED.reason,
             source = 'manual',
             changed_by = EXCLUDED.changed_by,
             updated_at = now()`,
          [clientId, phone, state, reason, changedBy]
        );
      }
      res.json({ success: true, count: phones.length, state });
    } catch (err) {
      console.error("[whatsapp/chats/state/bulk] erro:", err?.message || err);
      sendError(res, 500, "BULK_STATE_UPDATE_ERROR", err?.message || "Erro ao atualizar estados em lote");
    }
  });

  // POST /api/whatsapp/chats/attend — marca conversa como atendida pontual (sai da Espera sem sair da Fila)
  app.post("/api/whatsapp/chats/attend", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, req.body?.clientId);
    if (!clientId) return;

    const phone = sanitizePhone(req.body?.phone);
    if (!phone) {
      sendError(res, 400, "INVALID_PHONE", "Telefone é obrigatório");
      return;
    }

    try {
      const attendedBy = req.user?.email || "user";
      await pgDatabasePool.query(
        `INSERT INTO public.whatsapp_chat_states (client_id, phone, state, attended_at, attended_by, source, updated_at)
         VALUES ($1, $2, 'ativa', now(), $3, 'manual', now())
         ON CONFLICT (client_id, phone) DO UPDATE SET
           attended_at = now(),
           attended_by = EXCLUDED.attended_by,
           updated_at = now()`,
        [clientId, phone, attendedBy]
      );

      // Cancelar cadências de follow-up ativas configuradas para saída em takeover humano
      await cancelFollowupCadenceOnTakeover({
        clientId,
        phone,
        queryFn: pgDatabasePool.query.bind(pgDatabasePool),
      }).catch((err) => {
        console.error("[whatsapp/chats/attend] erro ao cancelar cadência on takeover:", err?.message || err);
      });

      res.json({ success: true, phone, attended_at: new Date().toISOString(), attended_by: attendedBy });
    } catch (err) {
      console.error("[whatsapp/chats/attend] erro:", err?.message || err);
      sendError(res, 500, "ATTEND_ERROR", err?.message || "Erro ao marcar conversa como atendida");
    }
  });

  // POST /api/whatsapp/chats/unmute — reativa o agente na conversa (limpa agent_muted_at e agent_muted_reason)
  app.post("/api/whatsapp/chats/unmute", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, req.body?.clientId);
    if (!clientId) return;

    const phone = sanitizePhone(req.body?.phone);
    if (!phone) {
      sendError(res, 400, "INVALID_PHONE", "Telefone é obrigatório");
      return;
    }

    try {
      await clearAgentMute(pgDatabasePool, { clientId, phone });
      res.json({ success: true, phone });
    } catch (err) {
      console.error("[whatsapp/chats/unmute] erro:", err?.message || err);
      sendError(res, 500, "UNMUTE_ERROR", err?.message || "Erro ao reativar agente na conversa");
    }
  });

  // D3: resposta de gente pela tela de Conversas pausa o agente naquela conversa, só no
  // tenant que ligou agent_pause_on_device_reply (nasce desligada). Falha aqui não pode
  // derrubar o envio, que já saiu: só loga.
  // Pausa de GENTE (origem manual: botão, resposta pela tela ou pelo aparelho) e ainda no prazo. A pausa do classificador
  // (conversa não comercial) não entra aqui: ela já tem o portão próprio e não segura passo de campanha.
  async function conversaPausadaPorGente(clientId, phone) {
    try {
      const settings = await getLeadClientN8nSettings(clientId).catch(() => null);
      const estado = await resolveChatMuteState(pgDatabasePool, {
        clientId,
        phone,
        expiryDays: resolveAgentPauseExpiryDays(settings),
      });
      return estado?.source === MUTE_SOURCE_MANUAL && estado.expired !== true;
    } catch (err) {
      console.warn("[chatbot-webhook] falha ao conferir pausa de atendimento humano:", err?.message || err);
      return false;
    }
  }

  async function pauseAgentOnHumanReply(clientId, phone) {
    try {
      // Já pausada à mão: a resposta só empurra o prazo, com ou sem o D3. Regravar a
      // pausa reescreveria agent_muted_at ("pausado desde quando") a cada resposta.
      if (await touchAgentMuteClock(pgDatabasePool, { clientId, phone })) return;
      const settings = await getLeadClientN8nSettings(clientId);
      if (settings?.agent_pause_on_device_reply !== true) return;
      await recordAgentMute(pgDatabasePool, {
        clientId,
        phone,
        reason: "Atendimento humano",
        source: MUTE_SOURCE_MANUAL,
      });
    } catch (err) {
      console.warn("[whatsapp] erro ao pausar agente após resposta pela tela:", err?.message || err);
    }
  }

  // POST /api/whatsapp/chats/mute — pausa o agente na conversa por decisão de gente.
  // Não passa pelas travas do classificador nem conta no freio diário, e só sai pelo
  // "Reativar agente" (resposta fromMe não desfaz pausa manual).
  app.post("/api/whatsapp/chats/mute", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, req.body?.clientId);
    if (!clientId) return;

    const phone = sanitizePhone(req.body?.phone);
    if (!phone) {
      sendError(res, 400, "INVALID_PHONE", "Telefone é obrigatório");
      return;
    }

    try {
      await recordAgentMute(pgDatabasePool, {
        clientId,
        phone,
        reason: "Atendimento humano",
        source: MUTE_SOURCE_MANUAL,
      });
      res.json({ success: true, phone });
    } catch (err) {
      console.error("[whatsapp/chats/mute] erro:", err?.message || err);
      sendError(res, 500, "MUTE_ERROR", err?.message || "Erro ao pausar agente na conversa");
    }
  });

  // POST /api/whatsapp/chats/create-lead — cadastra contato inbound como lead no CRM
  app.post("/api/whatsapp/chats/create-lead", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, req.body?.clientId);
    if (!clientId) return;

    const phone = sanitizePhone(req.body?.phone);
    if (!phone) {
      sendError(res, 400, "INVALID_PHONE", "Telefone é obrigatório");
      return;
    }

    const contactName = isRealName(req.body?.name) ? normalizeString(req.body.name) : null;
    const leadSource = "inbound";

    try {
      // 1. Tentar pegar o nome e instância das mensagens se não veio no body
      let finalName = contactName;
      let msgInstanceName = req.body?.instanceName || null;
      const msgQuery = await pgDatabasePool.query(
        `SELECT contact_name, instance_name FROM public.lead_messages 
         WHERE client_id = $1 AND (${SQL_CANONICAL_PHONE("phone")} = $2 OR phone = $2)
         ORDER BY COALESCE(message_timestamp, delivered_at, created_at) DESC LIMIT 1`,
        [clientId, phone]
      );
      if (!finalName && msgQuery.rows[0]?.contact_name && isRealName(msgQuery.rows[0].contact_name)) {
        finalName = msgQuery.rows[0].contact_name;
      }
      if (!msgInstanceName && msgQuery.rows[0]?.instance_name) {
        msgInstanceName = msgQuery.rows[0].instance_name;
      }

      const assignedOwnerUid = await resolveEvolutionInstanceOwner({
        clientId,
        instanceName: msgInstanceName,
        pool: pgDatabasePool,
      });

      // 2. Upsert do lead na tabela public.leads
      await upsertLeadByPhone(pgDatabasePool, clientId, phone, {
        nome: finalName || null,
        phone: phone,
        lead_origin: leadSource,
        lead_source: leadSource,
        status: "NOVO",
        assigned_to: assignedOwnerUid || null,
        qualificacao: "Lead inbound cadastrado via WhatsApp",
        historico: `Lead cadastrado a partir do WhatsApp Inbox em ${new Date().toLocaleString("pt-BR")}`,
      });

      // 3. Buscar o lead criado para retornar completo
      const leadRes = await pgDatabasePool.query(
        `SELECT * FROM public.leads 
         WHERE client_id = $1 AND (${SQL_CANONICAL_PHONE("telefone")} = $2 OR phone = $2 OR telefone = $2) 
         ORDER BY updated_at DESC LIMIT 1`,
        [clientId, phone]
      );

      const createdLead = leadRes.rows[0];
      if (createdLead?.id) {
        try {
          await pgDatabasePool.query(
            `UPDATE public.lead_messages 
             SET lead_id = $1 
             WHERE client_id = $2 AND (${SQL_CANONICAL_PHONE("phone")} = $3 OR phone = $3)`,
            [createdLead.id, clientId, phone]
          );
        } catch (e) {
          console.warn("[create-lead] lead_messages update lead_id warning:", e?.message);
        }
      }

      res.json({
        ok: true,
        success: true,
        message: "Lead cadastrado com sucesso",
        lead: createdLead || { client_id: clientId, telefone: phone, nome: finalName, lead_source: leadSource, lead_origin: leadSource },
      });
    } catch (err) {
      console.error("[create-lead-from-chat] erro:", err?.message || err);
      sendError(res, 500, "CREATE_LEAD_ERROR", err?.message || "Erro ao cadastrar lead");
    }
  });

  // POST /api/whatsapp/chats/create-leads-bulk — cadastra múltiplos contatos inbound como leads em lote
  app.post("/api/whatsapp/chats/create-leads-bulk", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = resolveAuthorizedClientId(req, res, req.body?.clientId);
    if (!clientId) return;

    const items = Array.isArray(req.body?.items)
      ? req.body.items
      : Array.isArray(req.body?.phones)
      ? req.body.phones.map((p) => ({ phone: p }))
      : [];

    if (items.length === 0) {
      sendError(res, 400, "INVALID_BODY", "Lista de contatos/telefones é obrigatória");
      return;
    }

    try {
      let createdCount = 0;
      const leadSource = "inbound";

      for (const item of items) {
        const phone = sanitizePhone(item.phone || item.id);
        if (!phone) continue;

        let finalName = isRealName(item.name) ? normalizeString(item.name) : null;
        let itemInstanceName = item.instanceName || null;
        const msgQuery = await pgDatabasePool.query(
          `SELECT contact_name, instance_name FROM public.lead_messages 
           WHERE client_id = $1 AND (${SQL_CANONICAL_PHONE("phone")} = $2 OR phone = $2)
           ORDER BY COALESCE(message_timestamp, delivered_at, created_at) DESC LIMIT 1`,
          [clientId, phone]
        );
        if (!finalName && msgQuery.rows[0]?.contact_name && isRealName(msgQuery.rows[0].contact_name)) {
          finalName = msgQuery.rows[0].contact_name;
        }
        if (!itemInstanceName && msgQuery.rows[0]?.instance_name) {
          itemInstanceName = msgQuery.rows[0].instance_name;
        }
        const assignedOwnerUid = await resolveEvolutionInstanceOwner({
          clientId,
          instanceName: itemInstanceName,
          pool: pgDatabasePool,
        });

        await upsertLeadByPhone(pgDatabasePool, clientId, phone, {
          nome: finalName || null,
          phone: phone,
          lead_origin: leadSource,
          lead_source: leadSource,
          status: "NOVO",
          assigned_to: assignedOwnerUid || null,
          qualificacao: "Lead inbound cadastrado via WhatsApp (em lote)",
          historico: `Lead cadastrado em lote a partir do WhatsApp Inbox em ${new Date().toLocaleString("pt-BR")}`,
        });

        // Vincular mensagens ao lead cadastrado
        try {
          const leadRow = await pgDatabasePool.query(
            `SELECT id FROM public.leads 
             WHERE client_id = $1 AND (${SQL_CANONICAL_PHONE("telefone")} = $2 OR phone = $2 OR telefone = $2) 
             ORDER BY updated_at DESC LIMIT 1`,
            [clientId, phone]
          );
          if (leadRow.rows[0]?.id) {
            await pgDatabasePool.query(
              `UPDATE public.lead_messages 
               SET lead_id = $1 
               WHERE client_id = $2 AND (${SQL_CANONICAL_PHONE("phone")} = $3 OR phone = $3)`,
              [leadRow.rows[0].id, clientId, phone]
            );
          }
        } catch (e) {
          console.warn("[create-leads-bulk] lead_messages update lead_id warning:", e?.message);
        }

        createdCount++;
      }

      res.json({
        ok: true,
        success: true,
        count: createdCount,
        message: `${createdCount} leads cadastrados com sucesso`,
      });
    } catch (err) {
      console.error("[create-leads-bulk] erro:", err?.message || err);
      sendError(res, 500, "BULK_CREATE_LEAD_ERROR", err?.message || "Erro ao cadastrar leads em lote");
    }
  });

  app.post("/api/whatsapp/chats/read", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    const chatId = normalizeString(req.body?.chatId);
    if (!chatId) {
      sendError(res, 400, "INVALID_BODY", "Missing chatId");
      return;
    }
    res.json({ success: true, chatId });
  });

  app.post("/api/whatsapp/chats/:chatId/summarize", requireFirebaseAuth, async (req, res) => {
    try {
      const { chatId } = req.params;
      const { messages, contactName, clientId: requestedClientId } = req.body || {};
      const clientId = resolveAuthorizedClientId(req, res, requestedClientId) || requestedClientId;

      let messageTexts = Array.isArray(messages)
        ? messages.map((m) => (typeof m === "string" ? m : m?.body || "")).filter(Boolean)
        : [];

      const cleanPhone = String(chatId).replace(/\D/g, "");

      // Se o payload não tiver mensagens ou tiver poucas, busca as mensagens reais do banco
      if (messageTexts.length < 2 && cleanPhone && clientId && pgDatabasePool) {
        const phoneVariants = [cleanPhone, `+${cleanPhone}`, `${cleanPhone}@s.whatsapp.net`];
        const dbMsgs = await pgDatabasePool
          .query(
            `SELECT direction, message_text, sender_type, delivered_at
             FROM public.lead_messages
             WHERE client_id = $1 AND (phone = ANY($2) OR remote_jid = ANY($2))
             ORDER BY delivered_at ASC
             LIMIT 50`,
            [clientId, phoneVariants]
          )
          .catch(() => ({ rows: [] }));

        if (Array.isArray(dbMsgs?.rows) && dbMsgs.rows.length > 0) {
          const dbTexts = dbMsgs.rows
            .map((r) => {
              const who = r.direction === "outbound" ? "Empresa/Consultor" : (contactName || "Lead");
              const txt = (r.message_text || "").trim();
              return txt ? `${who}: ${txt}` : null;
            })
            .filter(Boolean);
          if (dbTexts.length > messageTexts.length) {
            messageTexts = dbTexts;
          }
        }
      }

      console.log(`[summarize-chat] Resumindo chat ${chatId} (${messageTexts.length} msgs) para client ${clientId}`);
      const insight = await summarizeChatWithAI(messageTexts, contactName || "Contato", {
        clientId,
        supabase,
        pool: pgDatabasePool,
      });

      if (!insight?.summary) {
        const errorReason = insight?.error || "A IA não retornou um resumo válido para o histórico fornecido.";
        const ehCota = /cota de ia|rate.?limit|tokens por minuto|TPM/i.test(String(errorReason));
        console.warn(`[summarize-chat] Falha na IA para o chat ${chatId} (client: ${clientId}): ${errorReason}`);
        // CORS aqui e responsabilidade do middleware cors(), que roda antes de
        // toda rota (server.js:427), com reforco em sendError/applyCorsHeaders.
        // Copia local numa rota so nao escala e refletia origem nao validada.
        applyCorsHeaders(res, req.headers?.origin);
        return res.status(ehCota ? 429 : 502).json({
          success: false,
          ...(ehCota ? { code: "LLM_QUOTA_EXCEEDED" } : {}),
          error: ehCota
            ? "Cota de IA esgotada — o resumo não foi gerado."
            : "Não foi possível gerar o resumo com IA no momento. Tente novamente.",
          reason: errorReason,
        });
      }

      const summaryText = insight.summary;

      // Atualiza no banco de dados SOMENTE quando o resumo REAL da IA foi gerado com sucesso
      if (cleanPhone && clientId && pgDatabasePool) {
        const last8 = cleanPhone.slice(-8);
        try {
          const leadRow = await pgDatabasePool.query(
            `SELECT id, dados FROM public.leads 
             WHERE client_id = $1 AND (
               telefone = $2 OR phone = $2 OR 
               telefone = $3 OR phone = $3 OR
               telefone LIKE $4 OR phone LIKE $4
             ) LIMIT 1`,
            [clientId, cleanPhone, `+${cleanPhone}`, `%${last8}`]
          );

          let updatedDados = leadRow?.rows?.[0]?.dados || {};
          if (insight?.acordo_sugerido) {
            updatedDados = saveLeadAgreement(updatedDados, insight.acordo_sugerido);
          }
          updatedDados.resumo_chat = summaryText;

          const updRes = await pgDatabasePool.query(
            `UPDATE public.leads 
             SET dados = $1,
                 raw_chat_summary = $2,
                 updated_at = NOW()
             WHERE client_id = $3 AND (
               telefone = $4 OR phone = $4 OR 
               telefone = $5 OR phone = $5 OR
               telefone LIKE $6 OR phone LIKE $6
             )`,
            [JSON.stringify(updatedDados), summaryText, clientId, cleanPhone, `+${cleanPhone}`, `%${last8}`]
          );

            if (!updRes || updRes.rowCount === 0) {
            await upsertLeadByPhone(pgDatabasePool, clientId, cleanPhone, {
              nome: contactName && contactName !== "não informado" ? contactName : null,
              phone: cleanPhone,
              raw_chat_summary: summaryText,
              dados: updatedDados,
              extracted_from_wa: true,
            }).catch((e) => console.warn("[summarize-chat] DB upsert warning:", e.message));
          }

          // Pilar 4: Extração semântica da conversa em background para preenchimento da ficha
          (async () => {
            try {
              const extracted = await extractCommercialProfileFromChat({
                messages: messageTexts,
                leadName: contactName,
              });
              if (extracted && Object.keys(extracted).length > 0) {
                await syncExtractedFieldsToLead(pgDatabasePool, {
                  phone: cleanPhone,
                  clientId,
                  extractedFields: extracted,
                });
              }
            } catch (extErr) {
              console.warn("[summarize-chat] Falha na extração de campos pela IA:", extErr?.message || extErr);
            }
          })();
        } catch (e) {
          console.warn("[summarize-chat] DB update warning:", e.message);
        }
      }

      res.json({
        success: true,
        summary: summaryText,
        priority: insight?.prioridade || "media",
        suggestedChannel: insight?.canalSugerido || "followup",
      });
    } catch (error) {
      console.error("[summarize-chat] Erro ao resumir conversa:", error);
      res.status(500).json({ error: "Falha ao gerar resumo com IA.", reason: error?.message });
    }
  });

  app.delete("/api/whatsapp/chats/clear", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    // Colunas de lead_messages (instance_name, contact_name, is_group...) e whatsapp_chat_states vêm das migrations
    // (20260801120001, 20260802100000, 20260827000000, 20261016180000, 20260901190000, 20260911120000). Até 26/11/2026 esta
    // rota rodava ALTER/CREATE (lock exclusivo em lead_messages) a cada chamada; saiu no untangle (DDL de runtime).

    try {
      const requestedClientId = normalizeString(req.query.clientId || req.body.clientId);
      const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
      if (!clientId) return;

      const rawInstanceName = normalizeString(req.query.instanceName || req.body.instanceName) || null;
      const instanceAliases = await scopeChipsForOperator(req, clientId, await resolveInstanceNameAliases(clientId, rawInstanceName));

      let queryText = `DELETE FROM public.lead_messages WHERE client_id = $1`;
      let queryParams = [clientId];

      if (instanceAliases && instanceAliases.length > 0) {
        queryText += ` AND instance_name = ANY($2)`;
        queryParams.push(instanceAliases);
      }

      const result = await pgDatabasePool.query(queryText, queryParams);
      res.json({ success: true, deletedCount: result.rowCount });
    } catch (error) {
      console.error("[whatsapp/chats] clear error:", error);
      sendError(res, 500, "CLEAR_FAILED", "Failed to clear chats");
    }
  });
  app.get("/api/whatsapp/messages", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;

    try {
      const chatId = normalizeString(req.query.chatId);
      const rawLimit = Number.parseInt(String(req.query.limit || "50"), 10);
      const limit = Number.isNaN(rawLimit) ? 50 : Math.min(Math.max(rawLimit, 1), 200);

      const requestedClientId = normalizeString(req.query.clientId);
      const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
      if (!clientId) return;

      const rawInstanceName = normalizeString(req.query.instanceName) || null;
      const instanceAliases = await scopeChipsForOperator(req, clientId, await resolveInstanceNameAliases(clientId, rawInstanceName));
      // Operador com a distribuição ligada: mensagem sem chip gravado também fica de fora (a regra abaixo deixa entrar
      // instance_name NULL, o que abriria a conversa do chip do colega pelo número).
      const chipFechado = Array.isArray(instanceAliases) && isInternalOperatorAccess(req.authAccess)
        && (await isLeadOwnerRotationEnabled(pgDatabasePool, clientId));

      if (!chatId) {
        sendError(res, 400, "INVALID_QUERY", "Missing chatId");
        return;
      }

      // Suporte unificado com e sem 9º dígito brasileiro (DDD > 30 e geral) e formatos com/sem JID.
      // Conversas de grupo mantêm o JID do grupo intacto ("...@g.us").
      const isGroup = isGroupJid(chatId) || chatId.endsWith("@g.us");
      const { cleanPhone, phoneVariants } = buildChatPhoneVariants(chatId, isGroup);

      const userUid = req.authAccess?.uid || req.authUser?.uid || null;

      // Se houver operador autenticado, registra a abertura da conversa para zerar o contador da aba Minhas
      if (userUid && cleanPhone) {
        pgDatabasePool.query(`
          INSERT INTO public.whatsapp_user_chat_states (client_id, user_id, phone, last_opened_at, created_at, updated_at)
          VALUES ($1, $2, $3, now(), now(), now())
          ON CONFLICT (client_id, user_id, phone) DO UPDATE SET
            last_opened_at = now(),
            updated_at = now()
        `, [clientId, userUid, cleanPhone]).catch((err) => {
          console.warn("[whatsapp/messages] Falha ao registrar last_opened_at:", err?.message || err);
        });
      }

      const queryParams = [clientId, phoneVariants, limit];

      let instanceFilter = "";
      if (instanceAliases && instanceAliases.length > 0) {
        queryParams.push(instanceAliases);
        const idx = queryParams.length;
        instanceFilter = chipFechado
          ? `AND instance_name = ANY(\$${idx})`
          : `AND (instance_name = ANY(\$${idx}) OR instance_name IS NULL)`;
      }

      const rawBefore = normalizeString(req.query.beforeTimestamp || req.query.before);
      let beforeFilter = "";
      if (rawBefore) {
        let beforeIso = null;
        const num = Number(rawBefore);
        if (!Number.isNaN(num) && num > 0) {
          const ms = num < 10000000000 ? num * 1000 : num;
          beforeIso = new Date(ms).toISOString();
        } else {
          const parsed = new Date(rawBefore);
          if (!Number.isNaN(parsed.getTime())) {
            beforeIso = parsed.toISOString();
          }
        }
        if (beforeIso) {
          queryParams.push(beforeIso);
          const idx = queryParams.length;
          beforeFilter = `AND COALESCE(message_timestamp, delivered_at, created_at) < $${idx}`;
        }
      }

      const rawAfter = normalizeString(req.query.afterTimestamp || req.query.after);
      let afterFilter = "";
      if (rawAfter) {
        let afterIso = null;
        const num = Number(rawAfter);
        if (!Number.isNaN(num) && num > 0) {
          const ms = num < 10000000000 ? num * 1000 : num;
          afterIso = new Date(ms).toISOString();
        } else {
          const parsed = new Date(rawAfter);
          if (!Number.isNaN(parsed.getTime())) {
            afterIso = parsed.toISOString();
          }
        }
        if (afterIso) {
          queryParams.push(afterIso);
          const idx = queryParams.length;
          afterFilter = `AND COALESCE(message_timestamp, delivered_at, created_at) > $${idx}`;
        }
      }

      let userHiddenFilter = "";
      let userClearedFilter = "";
      if (userUid) {
        queryParams.push(userUid);
        const userUidIdx = queryParams.length;
        userHiddenFilter = `AND NOT EXISTS (
          SELECT 1 FROM public.whatsapp_user_hidden_messages uhm
          WHERE uhm.client_id = $1 AND uhm.user_id = $${userUidIdx} AND uhm.message_id = lead_messages.id
        )`;

        if (cleanPhone) {
          queryParams.push(cleanPhone);
          const cleanPhoneIdx = queryParams.length;
          userClearedFilter = `AND NOT EXISTS (
            SELECT 1 FROM public.whatsapp_user_chat_states ucs
            WHERE ucs.client_id = $1 AND ucs.user_id = $${userUidIdx} AND ucs.phone = $${cleanPhoneIdx}
              AND ucs.cleared_at IS NOT NULL
              AND COALESCE(lead_messages.message_timestamp, lead_messages.delivered_at, lead_messages.created_at) <= ucs.cleared_at
          )`;
        }
      }

      const queryText = `
        SELECT
          id,
          phone,
          message_text,
          direction,
          delivered_at,
          created_at,
          message_timestamp,
          COALESCE(message_timestamp, delivered_at, created_at) as effective_timestamp,
          wa_message_id,
          sender_type,
          media_path,
          media_url,
          content_type,
          meta
        FROM public.lead_messages
        WHERE client_id = $1 AND phone = ANY($2)
          AND COALESCE(deleted_for_all, false) IS FALSE
          ${userHiddenFilter}
          ${userClearedFilter}
          ${instanceFilter} ${beforeFilter} ${afterFilter}
        ORDER BY COALESCE(message_timestamp, delivered_at, created_at) DESC NULLS LAST, id DESC
        LIMIT $3
      `;
      let result;
      try {
        result = await pgDatabasePool.query(queryText, queryParams);
      } catch (err) {
        if (err.code === "42703" || err.message?.includes("media_url") || err.message?.includes("content_type")) {
          const fallbackQueryText = queryText
            .replace("media_url,\n          content_type,", "")
            .replace("media_url, content_type,", "");
          result = await pgDatabasePool.query(fallbackQueryText, queryParams);
        } else {
          throw err;
        }
      }

      // Supressão de duplicatas históricas na leitura (reversível, sem apagar do banco):
      // 1. Linhas com o mesmo wa_message_id
      // 2. Linhas com mesma direção, mesmo texto (trim) e timestamp dentro de uma janela de 10s
      const dedupedRows = [];
      const seenWaIds = new Set();

      for (const row of result.rows) {
        if (row.wa_message_id && typeof row.wa_message_id === "string" && row.wa_message_id.trim()) {
          const waId = row.wa_message_id.trim();
          if (seenWaIds.has(waId)) {
            continue;
          }
          seenWaIds.add(waId);
        }

        const rowTime = new Date(row.effective_timestamp || row.message_timestamp || row.delivered_at || row.created_at || 0).getTime();
        const rowText = (row.message_text || "").trim();
        const rowDirection = row.direction || "";

        const isDuplicate = dedupedRows.some((existing) => {
          if (existing.direction !== rowDirection) return false;
          const existingText = (existing.message_text || "").trim();
          if (existingText !== rowText) return false;
          const existingTime = new Date(existing.effective_timestamp || existing.message_timestamp || existing.delivered_at || existing.created_at || 0).getTime();
          return Math.abs(rowTime - existingTime) <= 10000;
        });

        if (isDuplicate) {
          continue;
        }

        dedupedRows.push(row);
      }

      let items = dedupedRows.map((row) => {
        const timestampVal = row.effective_timestamp
          ? Math.floor(new Date(row.effective_timestamp).getTime() / 1000)
          : (row.created_at ? Math.floor(new Date(row.created_at).getTime() / 1000) : null);
        const text = row.message_text || "";
        const meta = row.meta || {};
        const metaMediaType = meta.mediaType || meta.messageType || null;
        const mediaUrl = row.media_url || meta.mediaUrl || meta.media_url || null;
        const contentType = row.content_type || meta.contentType || meta.content_type || (mediaUrl ? "image" : null);

        let deducedType = "chat";
        if (contentType === "image" || metaMediaType === "image" || mediaUrl || text.startsWith("[imagem") || text.startsWith("[image")) deducedType = "image";
        else if (contentType === "audio" || metaMediaType === "audio" || text.startsWith("[áudio]") || text.startsWith("[audio]")) deducedType = "audio";
        else if (contentType === "video" || metaMediaType === "video" || text.startsWith("[vídeo]") || text.startsWith("[video]")) deducedType = "video";
        else if (contentType === "document" || metaMediaType === "document" || text.startsWith("[documento]") || text.startsWith("[document]") || text.startsWith("[arquivo]")) deducedType = "document";
        else if (metaMediaType === "sticker" || text.startsWith("[sticker]")) deducedType = "sticker";

        const isMediaPrefix = deducedType !== "chat";
        const hasMedia = Boolean(row.media_path || mediaUrl) || isMediaPrefix;

        return {
          id: String(row.id),
          body: row.message_text || "",
          from: row.direction === "inbound" ? cleanPhone : "me",
          to: row.direction === "outbound" ? cleanPhone : "me",
          author: null,
          fromMe: row.direction === "outbound",
          timestamp: timestampVal,
          createdAt: row.created_at,
          messageTimestamp: row.message_timestamp,
          waMessageId: row.wa_message_id,
          mediaPath: row.media_path || null,
          mediaUrl,
          media_url: mediaUrl,
          contentType,
          content_type: contentType,
          meta,
          phone: row.phone,
          direction: row.direction,
          senderType: row.sender_type || (row.direction === "outbound" ? "agent" : "lead"),
          type: deducedType,
          hasMedia,
        };
      });

      const oldestRow = result.rows[result.rows.length - 1];
      const oldestTimestamp = oldestRow?.effective_timestamp
        ? new Date(oldestRow.effective_timestamp).toISOString()
        : (oldestRow?.created_at ? new Date(oldestRow.created_at).toISOString() : null);

      const newestRow = result.rows[0];
      const newestTimestamp = newestRow?.effective_timestamp
        ? new Date(newestRow.effective_timestamp).toISOString()
        : (newestRow?.created_at ? new Date(newestRow.created_at).toISOString() : null);

      res.json({
        items: items.reverse(),
        hasMore: result.rows.length === limit,
        oldestTimestamp,
        newestTimestamp,
      });
    } catch (error) {
      console.error("whatsapp database messages query error:", error);
      sendError(res, 500, "WHATSAPP_MESSAGES_FAILED", error instanceof Error ? error.message : "Failed to fetch messages from database");
    }
  });
  app.post("/api/whatsapp/messages", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;

    try {
      const chatId = normalizeString(req.body?.chatId);
      const body = normalizeString(req.body?.body);
      const requestedClientId = normalizeString(req.body?.clientId);

      const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
      if (!clientId) return;

      if (!chatId || !body) {
        sendError(res, 400, "INVALID_BODY", "Missing chatId or body");
        return;
      }

      // "Nova conversa": a empresa escreve primeiro. Mesmo envio e mesmo registro da resposta manual;
      // muda só o que é conferido antes (número, conversa já existente, opt-out, chip escolhido).
      const isNewConversation = req.body?.newConversation === true;
      let cleanPhone;
      let chipDecision;
      if (isNewConversation) {
        const prepared = await prepareNewConversation(req, res, clientId, chatId);
        if (!prepared) return;
        ({ cleanPhone, chipDecision } = prepared);
      } else {
        cleanPhone = sanitizePhone(chatId);
        // Chip da resposta: o da conversa. Chip da conversa indisponível devolve 409 e nada é enviado.
        chipDecision = await pickReplyChip(req, res, clientId, chatId);
        if (!chipDecision) return;
      }
      const activeInstance = chipDecision.instance;

      const webhookUrl = activeInstance.dispatch_webhook_url;
      const webhookToken = activeInstance.dispatch_webhook_token;

      // Guarda de saída obrigatória: impede envio de templates com {{...}} ou tags não substituídas
      const guard = validateOutboundMessage(body);
      if (!guard.valid) {
        console.error("[manual-chat] BLOQUEIO DE SEGURANÇA: Mensagem contém variável não substituída ou formato inválido. Envio cancelado!", {
          clientId,
          phone: cleanPhone,
          motivo: guard.reason,
          preview: body.slice(0, 100),
        });
        sendError(res, 400, "OUTBOUND_GUARD_BLOCKED", `Mensagem bloqueada pela guarda de segurança: ${guard.reason}`);
        return;
      }

      const hasUrl = /https?:\/\/[^\s]+/i.test(body);

      // Construct and send message payload to Evolution API
      const payload = {
        source: "vexocrm",
        provider: "evolution",
        type: "text",
        stepType: "text",
        number: cleanPhone,
        text: body,
        txt: body,
        message: body,
        linkPreview: hasUrl,
        generateHighQualityLinkPreview: hasUrl,
        options: {
          delay: 1200,
          presence: "composing",
          linkPreview: hasUrl,
          generateHighQualityLinkPreview: hasUrl,
        },
      };

      const headers = { "Content-Type": "application/json" };
      if (webhookToken) {
        headers.apikey = webhookToken;
        headers.Authorization = `Bearer ${webhookToken}`;
      }

      console.info("[manual-chat] dispatching manual response to Evolution API", {
        phone: cleanPhone,
        webhookUrl,
      });

      const response = await fetch(webhookUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      const responseText = await response.text();

      if (!response.ok) {
        throw new Error(responseText || `HTTP ${response.status}`);
      }
      registerSystemSentFromResponse(responseText);

      // Log sent message in the database
      // instanceName must be the Evolution API name (last URL path segment) to match
      // what the sync and webhook store in lead_messages.instance_name.
      const evoInstanceName = webhookUrl
        ? new URL(webhookUrl).pathname.split("/").filter(Boolean).pop() || activeInstance.name
        : activeInstance.name;

      await appendLeadMessage({
        clientId,
        phone: cleanPhone,
        senderType: "agent",
        direction: "outbound",
        messageText: body,
        deliveredAt: new Date().toISOString(),
        messageTimestamp: new Date().toISOString(),
        instanceName: evoInstanceName,
        meta: {
          source: "manual-inbox-reply",
          instanceId: activeInstance.id,
          ...replyChipMeta(chipDecision, req),
        },
      });

      await pauseAgentOnHumanReply(clientId, cleanPhone);

      const timestampVal = Math.floor(Date.now() / 1000);
      res.status(201).json({
        item: {
          id: `msg-${Date.now()}`,
          body,
          from: "me",
          to: cleanPhone,
          author: null,
          fromMe: true,
          timestamp: timestampVal,
          type: "chat",
          hasMedia: false,
          sentByChip: activeInstance.name || evoInstanceName,
        },
        // Nova conversa: o id canônico da conversa criada, para a tela abrir.
        ...(isNewConversation ? { chatId: cleanPhone } : {}),
      });
    } catch (error) {
      console.error("whatsapp database send message error:", error);
      sendError(res, 500, "WHATSAPP_SEND_FAILED", error instanceof Error ? error.message : "Failed to send message via Evolution API");
    }
  });

  // ─── ENDPOINTS DE MÍDIA WHATSAPP (Preservação R2 + Cascata Evolution 20d) ───

  // GET /api/whatsapp/media/:waMessageId (e alias /api/media/:messageId)
  // Cascata: Memória LRU -> Cloudflare R2 -> Evolution API (janela de 20 dias)
  const handleGetMedia = async (req, res) => {
    if (!ensureDb(res)) return;

    try {
      const waMessageId = normalizeString(req.params.waMessageId || req.params.messageId);
      if (!waMessageId) {
        sendError(res, 400, "INVALID_QUERY", "Missing waMessageId");
        return;
      }

      const requestedClientId = normalizeString(req.query.clientId);
      const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
      if (!clientId) return;

      // Busca estritamente vinculada ao client_id e wa_message_id (ou id numérico)
      let row = null;
      const isNumericId = /^\d+$/.test(waMessageId);
      if (isNumericId) {
        const queryRes = await pgDatabasePool.query(
          `SELECT
             id, client_id, phone, instance_name, message_text, media_path, direction,
             sender_type, meta, created_at, message_timestamp, delivered_at,
             wa_message_id, campaign_id,
             COALESCE(message_timestamp, delivered_at, created_at) as effective_timestamp
           FROM public.lead_messages
           WHERE client_id = $1 AND (wa_message_id = $2 OR id = $3)
           LIMIT 1`,
          [clientId, waMessageId, BigInt(waMessageId)]
        );
        row = queryRes.rows[0] || null;
      } else {
        const queryRes = await pgDatabasePool.query(
          `SELECT
             id, client_id, phone, instance_name, message_text, media_path, direction,
             sender_type, meta, created_at, message_timestamp, delivered_at,
             wa_message_id, campaign_id,
             COALESCE(message_timestamp, delivered_at, created_at) as effective_timestamp
           FROM public.lead_messages
           WHERE client_id = $1 AND wa_message_id = $2
           LIMIT 1`,
          [clientId, waMessageId]
        );
        row = queryRes.rows[0] || null;
      }

      if (!row) {
        sendError(res, 404, "MEDIA_NOT_FOUND", "Mídia não encontrada para esta empresa");
        return;
      }

      const rawText = row.message_text || "";
      let mediaType = row.meta?.mediaType || row.meta?.messageType || null;
      if (!mediaType) {
        if (rawText.startsWith("[áudio]") || rawText.startsWith("[audio]")) mediaType = "audio";
        else if (rawText.startsWith("[imagem") || rawText.startsWith("[image")) mediaType = "image";
        else if (rawText.startsWith("[vídeo]") || rawText.startsWith("[video]")) mediaType = "video";
        else if (rawText.startsWith("[documento]") || rawText.startsWith("[document]") || rawText.startsWith("[arquivo]")) mediaType = "document";
        else if (rawText.startsWith("[sticker]")) mediaType = "sticker";
        else mediaType = "document";
      }

      let buffer = null;
      let contentType = null;
      let source = "unknown";

      // 1. Tenta recuperar do R2 / Cache em memória se tiver media_path
      if (row.media_path) {
        const storageResult = await getMediaBuffer(row.media_path);
        if (storageResult?.buffer) {
          buffer = storageResult.buffer;
          contentType = storageResult.contentType;
          source = storageResult.source;
        }
      }

      // 2. Se não encontrou no R2, verifica idade do registro. Se <= 20 dias, puxa da Evolution sob demanda
      const effectiveDate = new Date(row.effective_timestamp || row.created_at || Date.now());
      const ageMs = Date.now() - effectiveDate.getTime();
      const ageDays = ageMs / (1000 * 60 * 60 * 24);

      if (!buffer && ageDays <= 20) {
        let instance = row.instance_name;
        if (!instance) {
          const instances = await getLeadClientEvolutionInstances(clientId);
          instance = instances.find((i) => i.active && i.is_default)?.name || instances.find((i) => i.active)?.name;
        }

        if (instance) {
          const evoTargetId = row.wa_message_id || waMessageId;
          const evoRes = await fetchMediaBase64FromEvolution(instance, evoTargetId);
          if (evoRes?.base64) {
            buffer = Buffer.from(evoRes.base64, "base64");
            contentType = evoRes.mimetype || (
              mediaType === "audio" ? "audio/ogg" :
              mediaType === "image" ? "image/jpeg" :
              mediaType === "video" ? "video/mp4" :
              "application/octet-stream"
            );
            source = "evolution";

            // Se for áudio ou imagem, persiste no R2 assincronamente para as próximas requisições.
            // Decisão de produto (Conrado): figurinha fica fora do storage por decisão explícita de produto.
            if (mediaType === "audio" || mediaType === "image") {
              saveMediaBuffer({
                clientId,
                waMessageId: evoTargetId,
                buffer,
                mimetype: contentType,
                mediaType,
                messageTimestamp: row.effective_timestamp || row.message_timestamp || row.created_at || null,
              }).then((saveRes) => {
                if (saveRes?.mediaPath && pgDatabasePool) {
                  pgDatabasePool.query(
                    "UPDATE public.lead_messages SET media_path = $1 WHERE client_id = $2 AND id = $3",
                    [saveRes.mediaPath, clientId, row.id]
                  ).catch(() => {});
                }
              }).catch(() => {});
            }
          }
        }
      }

      // 2.5 Resgate da imagem da campanha vinculada caso não encontrada no R2 nem na Evolution
      const linkedCampaignId = row.campaign_id || row.meta?.campaign_id;
      if (!buffer && linkedCampaignId && pgDatabasePool) {
        try {
          const campRes = await pgDatabasePool.query(
            `SELECT analytics_meta FROM public.campaigns WHERE id = $1 LIMIT 1`,
            [linkedCampaignId]
          );
          const sequence = campRes.rows[0]?.analytics_meta?.sequence;
          if (Array.isArray(sequence)) {
            const imageStep = sequence.find((s) => s.type === "image" || s.image?.dataUrl || s.mediaUrl);
            const rawDataUrl = imageStep?.image?.dataUrl || imageStep?.mediaUrl || imageStep?.media_url;
            if (rawDataUrl && rawDataUrl.startsWith("data:image/")) {
              const parts = rawDataUrl.split(",");
              const mimeMatch = parts[0].match(/:(.*?);/);
              contentType = mimeMatch ? mimeMatch[1] : "image/jpeg";
              buffer = Buffer.from(parts[1], "base64");
              mediaType = "image";
              source = "campaign_cache";
            }
          }
        } catch (campErr) {
          console.warn("[media] Falha ao recuperar imagem da campanha vinculada:", campErr?.message);
        }
      }

      // 3. Verifica se expirou (> 20 dias e sem cópia persistida)
      const isExpired = !buffer && ageDays > 20;

      // Resposta em JSON (quando solicitado via query param ou Accept header)
      const wantsJson = req.query.format === "json" || (req.headers.accept && req.headers.accept.includes("application/json"));

      if (wantsJson) {
        if (isExpired) {
          return res.json({
            item: {
              waMessageId: row.wa_message_id || waMessageId,
              mediaType,
              mimeType: null,
              dataUrl: null,
              url: null,
              transcription: row.meta?.transcribed ? row.message_text : null,
              description: row.meta?.described ? row.message_text : null,
              fileName: null,
              expired: true,
            },
          });
        }

        if (!buffer) {
          return sendError(res, 404, "MEDIA_NOT_AVAILABLE", "Mídia temporariamente indisponível");
        }

        return res.json({
          item: {
            waMessageId: row.wa_message_id || waMessageId,
            mediaType,
            mimeType: contentType,
            dataUrl: `data:${contentType};base64,${buffer.toString("base64")}`,
            url: null,
            transcription: row.meta?.transcribed ? row.message_text : null,
            description: row.meta?.described ? row.message_text : null,
            fileName: `${row.wa_message_id || waMessageId}.${deriveExtensionFromMimetype(contentType)}`,
            expired: false,
            source,
          },
        });
      }

      // Resposta em binário direto (para tag <audio>, <img>, download)
      if (isExpired) {
        return sendError(res, 410, "MEDIA_EXPIRED", "Mídia expirada no WhatsApp (> 20 dias)");
      }

      if (!buffer) {
        return sendError(res, 404, "MEDIA_NOT_AVAILABLE", "Mídia temporariamente indisponível");
      }

      res.setHeader("Content-Type", contentType || "application/octet-stream");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("Content-Length", buffer.length);
      res.send(buffer);
    } catch (err) {
      console.error("[whatsapp-media] Erro ao buscar mídia:", err);
      sendError(res, 500, "MEDIA_FETCH_FAILED", err instanceof Error ? err.message : "Erro ao carregar mídia");
    }
  };

  app.get("/api/whatsapp/media/:waMessageId", requireFirebaseAuth, requireAppViewAccess("whatsapp"), handleGetMedia);
  app.get("/api/media/:messageId", requireFirebaseAuth, requireAppViewAccess("whatsapp"), handleGetMedia);

  // POST /api/whatsapp/messages/media — envio de mensagem com mídia pelo atendente
  app.post("/api/whatsapp/messages/media", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;

    try {
      const chatId = normalizeString(req.body?.chatId);
      const mediaType = normalizeString(req.body?.mediaType); // audio | image | video | document
      const base64 = req.body?.base64;
      const mimetype = normalizeString(req.body?.mimetype);
      const fileName = normalizeString(req.body?.fileName) || null;
      const caption = normalizeString(req.body?.caption) || "";
      const requestedClientId = normalizeString(req.body?.clientId);

      const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
      if (!clientId) return;

      if (!chatId || !mediaType || !base64) {
        sendError(res, 400, "INVALID_BODY", "Parâmetros obrigatórios ausentes (chatId, mediaType, base64)");
        return;
      }

      const validTypes = ["audio", "image", "video", "document"];
      if (!validTypes.includes(mediaType)) {
        sendError(res, 400, "INVALID_MEDIA_TYPE", `Tipo de mídia inválido. Suportados: ${validTypes.join(", ")}`);
        return;
      }

      const cleanPhone = sanitizePhone(chatId);
      const buffer = Buffer.from(base64, "base64");

      // Tetos de envio: 16 MB para áudio/imagem/vídeo, 50 MB para documentos
      const maxOutboundBytes = mediaType === "document" ? 50 * 1024 * 1024 : 16 * 1024 * 1024;
      if (buffer.length > maxOutboundBytes) {
        sendError(res, 400, "PAYLOAD_TOO_LARGE", `Arquivo excede o limite de ${Math.round(maxOutboundBytes / 1024 / 1024)} MB para envio`);
        return;
      }

      // Chip da resposta: o da conversa. Chip da conversa indisponível devolve 409 e nada é enviado.
      const chipDecision = await pickReplyChip(req, res, clientId, chatId);
      if (!chipDecision) return;
      const activeInstance = chipDecision.instance;

      const webhookUrl = activeInstance.dispatch_webhook_url;
      const evoInstanceName = webhookUrl
        ? new URL(webhookUrl).pathname.split("/").filter(Boolean).pop() || activeInstance.name
        : activeInstance.name;
      const webhookToken = activeInstance.dispatch_webhook_token;

      // Envia via Evolution API
      const evoResult = await sendMediaMessageViaEvolution({
        instanceName: evoInstanceName,
        number: cleanPhone,
        mediaType,
        base64,
        mimetype: mimetype || (mediaType === "audio" ? "audio/ogg" : mediaType === "image" ? "image/jpeg" : "application/octet-stream"),
        fileName,
        caption,
        webhookToken,
        baseUrl: webhookUrl ? new URL(webhookUrl).origin : null,
      });

      const waMessageId = evoResult?.waMessageId || `msg-${Date.now()}`;

      // Salva no R2 se for áudio ou imagem (preservação permanente)
      let savedMediaPath = null;
      if (mediaType === "audio" || mediaType === "image") {
        try {
          const nowIso = new Date().toISOString();
          const saveRes = await saveMediaBuffer({
            clientId,
            waMessageId,
            buffer,
            mimetype: mimetype || (mediaType === "audio" ? "audio/ogg" : "image/jpeg"),
            mediaType,
            messageTimestamp: nowIso,
          });
          savedMediaPath = saveRes?.mediaPath || null;
        } catch (storageErr) {
          console.warn("[whatsapp-media] Falha ao salvar mídia enviada no R2:", storageErr?.message || storageErr);
        }
      }

      const prefix = mediaType === "audio" ? "[áudio]" : mediaType === "image" ? "[imagem]" : mediaType === "video" ? "[vídeo]" : "[documento]";
      const messageText = caption ? `${prefix} ${caption}` : prefix;

      await appendLeadMessage({
        clientId,
        phone: cleanPhone,
        senderType: "agent",
        direction: "outbound",
        messageText,
        deliveredAt: new Date().toISOString(),
        messageTimestamp: new Date().toISOString(),
        instanceName: evoInstanceName,
        waMessageId,
        mediaPath: savedMediaPath,
        meta: {
          source: "manual-inbox-media",
          mediaType,
          messageType: mediaType,
          fileName,
          mimetype,
          caption: caption || null,
          instanceId: activeInstance.id,
          ...replyChipMeta(chipDecision, req),
        },
      });

      await pauseAgentOnHumanReply(clientId, cleanPhone);

      const timestampVal = Math.floor(Date.now() / 1000);
      res.status(201).json({
        success: true,
        item: {
          id: waMessageId,
          waMessageId,
          body: messageText,
          from: "me",
          to: cleanPhone,
          author: null,
          fromMe: true,
          timestamp: timestampVal,
          type: mediaType,
          hasMedia: true,
          mediaPath: savedMediaPath,
        },
      });
    } catch (err) {
      console.error("[whatsapp-media] Erro ao enviar mídia:", err);
      sendError(res, 500, "WHATSAPP_SEND_MEDIA_FAILED", err instanceof Error ? err.message : "Falha ao enviar mídia");
    }
  });

  // DELETE /api/whatsapp/messages/:id — Apagar mensagem (para mim vs para todos)
  app.delete("/api/whatsapp/messages/:id", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const { id } = req.params;
    const mode = normalizeString(req.query.mode || req.body?.mode) || "me"; // "me" | "everyone"
    const requestedClientId = normalizeString(req.query.clientId || req.body?.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    const userUid = req.authAccess?.uid || req.authUser?.uid;
    if (!userUid) {
      return sendError(res, 401, "UNAUTHORIZED", "Usuário não autenticado");
    }

    if (!id) {
      return sendError(res, 400, "MISSING_ID", "ID da mensagem ausente");
    }

    try {
      // 1. Busca a mensagem no banco para validar existência e dados
      const msgRes = await pgDatabasePool.query(
        `SELECT id, client_id, phone, instance_name, direction, wa_message_id, created_at, message_timestamp
         FROM public.lead_messages
         WHERE client_id = $1 AND (id::text = $2 OR wa_message_id = $2)
         LIMIT 1`,
        [clientId, id]
      );

      const msg = msgRes.rows[0];
      if (!msg) {
        return sendError(res, 404, "MESSAGE_NOT_FOUND", "Mensagem não encontrada");
      }

      if (mode === "me") {
        // "Apagar para mim": insere em whatsapp_user_hidden_messages com UUID
        await pgDatabasePool.query(
          `INSERT INTO public.whatsapp_user_hidden_messages (client_id, user_id, message_id, hidden_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (client_id, user_id, message_id) DO NOTHING`,
          [clientId, userUid, msg.id]
        );
        return res.json({ success: true, mode: "me", messageId: msg.id });
      }

      if (mode === "everyone") {
        // "Apagar para todos": só pode se a mensagem for outbound (enviada pelo sistema/atendente)
        if (msg.direction !== "outbound") {
          return sendError(res, 400, "CANNOT_DELETE_INBOUND", "Apenas mensagens enviadas por você podem ser apagadas para todos");
        }

        if (!msg.wa_message_id) {
          // Sem wa_message_id, marca apenas no banco como deleted_for_all
          await pgDatabasePool.query(
            `UPDATE public.lead_messages
             SET deleted_for_all = true, deleted_at = now(), deleted_by = $1
             WHERE id = $2 AND client_id = $3`,
            [userUid, msg.id, clientId]
          );
          return res.json({ success: true, mode: "everyone", messageId: msg.id });
        }

        // Obtém a instância da Evolution para envio
        const evoInstanceName = msg.instance_name || await resolveEvolutionInstanceOwner({ clientId, dbPool: pgDatabasePool });
        const cleanPhone = sanitizePhone(msg.phone);
        const remoteJid = cleanPhone.includes("@") ? cleanPhone : `${cleanPhone}@s.whatsapp.net`;

        try {
          await deleteMessageViaEvolution({
            instanceName: evoInstanceName,
            waMessageId: msg.wa_message_id,
            remoteJid,
            fromMe: true,
          });
        } catch (evoErr) {
          console.warn("[whatsapp-messages] Erro ao deletar mensagem na Evolution:", evoErr.message || evoErr);
          return sendError(
            res,
            400,
            "EVOLUTION_DELETE_REJECTED",
            "O WhatsApp recusou a exclusão para todos (fora da janela de 48 horas permitida ou mensagem indisponível)."
          );
        }

        // Se a Evolution aceitou a exclusão no WhatsApp, marca deleted_for_all no banco
        await pgDatabasePool.query(
          `UPDATE public.lead_messages
           SET deleted_for_all = true, deleted_at = now(), deleted_by = $1
           WHERE id = $2 AND client_id = $3`,
          [userUid, msg.id, clientId]
        );

        return res.json({ success: true, mode: "everyone", messageId: msg.id });
      }

      return sendError(res, 400, "INVALID_MODE", "Modo de exclusão deve ser 'me' ou 'everyone'");
    } catch (err) {
      console.error("[whatsapp-messages] Erro ao apagar mensagem:", err);
      sendError(res, 500, "DELETE_FAILED", err.message || "Erro ao apagar mensagem");
    }
  });

  // POST /api/whatsapp/chats/:phone/clear — Limpar conversa da tela do operador logado
  app.post("/api/whatsapp/chats/:phone/clear", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const { phone } = req.params;
    const requestedClientId = normalizeString(req.query.clientId || req.body?.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    const userUid = req.authAccess?.uid || req.authUser?.uid;
    if (!userUid) {
      return sendError(res, 401, "UNAUTHORIZED", "Usuário não autenticado");
    }

    if (!phone) {
      return sendError(res, 400, "MISSING_PHONE", "Telefone ausente");
    }

    const cleanPhone = phone.includes("@") ? phone : sanitizePhone(phone);

    try {
      // Grava cleared_at no registro do usuário (não afeta os outros usuários e não deleta linhas de lead_messages)
      await pgDatabasePool.query(
        `INSERT INTO public.whatsapp_user_chat_states (client_id, user_id, phone, cleared_at, created_at, updated_at)
         VALUES ($1, $2, $3, now(), now(), now())
         ON CONFLICT (client_id, user_id, phone) DO UPDATE SET
           cleared_at = now(),
           updated_at = now()`,
        [clientId, userUid, cleanPhone]
      );

      res.json({ success: true, phone: cleanPhone, clearedAt: new Date().toISOString() });
    } catch (err) {
      console.error("[whatsapp-chats] Erro ao limpar conversa:", err);
      sendError(res, 500, "CLEAR_FAILED", err.message || "Erro ao limpar conversa");
    }
  });

  // GET /api/whatsapp/contact-profile-pic — Busca foto de perfil do contato via Evolution
  app.get("/api/whatsapp/contact-profile-pic", requireFirebaseAuth, requireAppViewAccess("whatsapp"), async (req, res) => {
    if (!ensureDb(res)) return;
    const phone = normalizeString(req.query.phone);
    const requestedClientId = normalizeString(req.query.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    if (!phone) {
      return sendError(res, 400, "MISSING_PHONE", "Telefone ausente");
    }

    const cleanPhone = sanitizePhone(phone);

    try {
      // 1. Tenta obter do cache em whatsapp_lid_map se já existir
      const mapRes = await pgDatabasePool.query(
        `SELECT profile_picture_url FROM public.whatsapp_lid_map WHERE lid = $1 OR phone = $1 LIMIT 1`,
        [cleanPhone]
      ).catch(() => ({ rows: [] }));

      if (mapRes.rows[0]?.profile_picture_url) {
        return res.json({ success: true, profilePictureUrl: mapRes.rows[0].profile_picture_url });
      }

      // 2. Busca na Evolution API
      const evoInstanceName = await resolveEvolutionInstanceOwner({ clientId, dbPool: pgDatabasePool });
      if (!evoInstanceName) {
        return res.json({ success: true, profilePictureUrl: null });
      }

      const picUrl = await fetchProfilePictureUrlViaEvolution({
        instanceName: evoInstanceName,
        number: cleanPhone,
      });

      // 3. Persiste se encontrou e tabela existir
      if (picUrl) {
        pgDatabasePool.query(
          `INSERT INTO public.whatsapp_lid_map (lid, phone, profile_picture_url, updated_at)
           VALUES ($1, $1, $2, now())
           ON CONFLICT (lid) DO UPDATE SET
             profile_picture_url = EXCLUDED.profile_picture_url,
             updated_at = now()`,
          [cleanPhone, picUrl]
        ).catch(() => {});
      }

      res.json({ success: true, profilePictureUrl: picUrl || null });
    } catch (err) {
      console.warn("[whatsapp] Falha ao buscar foto de perfil:", err?.message || err);
      res.json({ success: true, profilePictureUrl: null });
    }
  });

  // GET /api/prompts — lê prompt customizado de uma empresa por tipo
  app.get("/api/prompts", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = normalizeTenantKey(req.query?.clientId);
    const type = normalizeString(req.query?.type);
    if (!clientId) return sendError(res, 400, "INVALID_QUERY", "Missing clientId");
    if (!type || !["padrao", "extrato", "resumo"].includes(type)) {
      return sendError(res, 400, "INVALID_QUERY", "type must be padrao, extrato or resumo");
    }
    try {
      const { data, error } = await supabase
        .from("chatbot_prompts")
        .select("client_id, type, content, updated_at, updated_by_email")
        .eq("client_id", clientId)
        .eq("type", type)
        .maybeSingle();
      if (error) {
        if (isMissingSchemaError(error)) return sendError(res, 404, "NOT_FOUND", "Prompt not found");
        throw error;
      }
      if (!data) return res.json({ success: true, item: null });
      return res.json({
        success: true,
        item: {
          clientId: data.client_id,
          type: data.type,
          content: data.content,
          updatedAt: data.updated_at,
          updatedByEmail: data.updated_by_email,
        },
      });
    } catch (err) {
      sendError(res, 500, "PROMPT_FETCH_FAILED", err instanceof Error ? err.message : "Failed to fetch prompt");
    }
  });

  // PUT /api/prompts — salva/atualiza prompt customizado de uma empresa
  app.put("/api/prompts", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = normalizeTenantKey(body.clientId);
    const type = normalizeString(body.type);
    const content = typeof body.content === "string" ? body.content.trim() : null;
    if (!clientId) return sendError(res, 400, "INVALID_BODY", "Missing clientId");
    if (!type || !["padrao", "extrato", "resumo"].includes(type)) {
      return sendError(res, 400, "INVALID_BODY", "type must be padrao, extrato or resumo");
    }
    if (!content) return sendError(res, 400, "INVALID_BODY", "Missing content");
    try {
      const userEmail = normalizeString(req.authAccess?.email || req.authUser?.email) || null;
      const { data, error } = await supabase
        .from("chatbot_prompts")
        .upsert(
          { client_id: clientId, type, content, updated_at: new Date().toISOString(), updated_by_email: userEmail },
          { onConflict: "client_id,type" }
        )
        .select("client_id, type, content, updated_at, updated_by_email")
        .maybeSingle();
      if (error) throw error;
      return res.json({
        success: true,
        item: {
          clientId: data.client_id,
          type: data.type,
          content: data.content,
          updatedAt: data.updated_at,
          updatedByEmail: data.updated_by_email,
        },
      });
    } catch (err) {
      sendError(res, 500, "PROMPT_SAVE_FAILED", err instanceof Error ? err.message : "Failed to save prompt");
    }
  });
  // GET /api/chatbot-templates/builtins — templates built-in visíveis ao tenant.
  //
  // Antes filtrava client_id IS NULL e, quando nada voltava, devolvia uma lista
  // ESCRITA NO CÓDIGO com Áureo (Outlier) e Lara (Infinie). Como nenhum template
  // tem client_id nulo — outlier pertence a "outlier", infinie a "infinie" — a
  // consulta voltava vazia sempre e essas duas personas apareciam para todos os
  // tenants, mesmo depois de aqueles clientes saírem da carteira. Nada de
  // fallback fabricado: se não há built-in visível, a lista volta vazia.
  app.get("/api/chatbot-templates/builtins", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = normalizeTenantKey(req.query?.clientId);
    try {
      let query = supabase
        .from("chatbot_templates")
        .select("template_key, display_name, agent_name, client_id")
        .eq("is_builtin", true);

      // Built-in global (sem dono) ou built-in do próprio tenant.
      query = clientId
        ? query.or(`client_id.is.null,client_id.eq.${clientId}`)
        : query.is("client_id", null);

      const { data, error } = await query.order("created_at", { ascending: true });
      if (error) throw error;
      return res.json({ templates: data || [] });
    } catch (err) {
      console.error("[chatbot-templates] falha ao listar built-ins:", err?.message || err);
      return sendError(res, 500, "BUILTINS_FETCH_FAILED", err?.message || "Falha ao listar templates");
    }
  });

  // GET /api/chatbot-llm-models — lista modelos de LLM registrados e status dos provedores (API keys no servidor)
  // So oferece modelo de provedor com chave: o que nao pode ser chamado nao aparece na tela.
  // A escada ja descartava esses ids (filterLadderByProviderKey); agora o tenant nem consegue escolher.
  // providerStatus e so sim/nao por provedor: nenhuma chave sai daqui.
  app.get("/api/chatbot-llm-models", requireFirebaseAuth, async (req, res) => {
    const providerStatus = getLlmProviderStatus();
    return res.json({
      models: LLM_MODELS.filter((m) => providerStatus[m.provider] === true),
      defaultModel: defaultLlmModel(),
      providerStatus,
    });
  });

  // GET /api/chatbot-templates — lista templates (built-ins globais + do cliente)
  app.get("/api/chatbot-templates", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    const clientId = normalizeTenantKey(req.query?.clientId);
    if (!clientId) return sendError(res, 400, "MISSING_CLIENT_ID", "clientId is required");
    try {
      const { data, error } = await supabase
        .from("chatbot_templates")
        .select("*")
        .or(`client_id.is.null,client_id.eq.${clientId}`)
        .order("is_builtin", { ascending: false })
        .order("created_at", { ascending: true });
      if (error) throw error;
      return res.json({ templates: data || [] });
    } catch (err) {
      sendError(res, 500, "TEMPLATES_FETCH_FAILED", err instanceof Error ? err.message : "Failed to fetch templates");
    }
  });

  // PUT /api/chatbot-templates — cria ou atualiza template de cliente
  app.put("/api/chatbot-templates", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = normalizeTenantKey(body.clientId ?? body.client_id);
    const templateKey = normalizeString(body.templateKey ?? body.template_key);
    const displayName = normalizeString(body.displayName ?? body.display_name);
    const agentName = normalizeString(body.agentName ?? body.agent_name) ?? "";
    const agentRole = normalizeString(body.agentRole ?? body.agent_role) ?? "";
    const dataFields = Array.isArray(body.dataFields ?? body.data_fields) ? (body.dataFields ?? body.data_fields) : [];
    const requiredFields = Array.isArray(body.requiredFields ?? body.required_fields) ? (body.requiredFields ?? body.required_fields) : [];
    const classification = body.classification && typeof body.classification === "object" ? body.classification : { quente: "", morno: "", frio: "" };

    if (!clientId || !templateKey || !displayName) {
      return sendError(res, 400, "INVALID_BODY", "clientId, templateKey and displayName are required");
    }
    try {
      const { data, error } = await supabase
        .from("chatbot_templates")
        .upsert(
          {
            template_key: templateKey,
            client_id: clientId,
            display_name: displayName,
            agent_name: agentName,
            agent_role: agentRole,
            data_fields: dataFields,
            required_fields: requiredFields,
            classification,
            is_builtin: false,
            updated_at: new Date().toISOString(),
            updated_by_email: req.authAccess?.email ?? null,
          },
          { onConflict: "template_key,client_id" }
        )
        .select()
        .single();
      if (error) throw error;
      return res.json({ template: data });
    } catch (err) {
      sendError(res, 500, "TEMPLATE_SAVE_FAILED", err?.message || JSON.stringify(err) || "Failed to save template");
    }
  });

  // DELETE /api/chatbot-templates/:id — remove template (não permite deletar built-ins)
  app.delete("/api/chatbot-templates/:id", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    const id = normalizeString(req.params?.id);
    if (!id) return sendError(res, 400, "INVALID_PARAM", "Missing id");
    try {
      const { data: tmpl, error: fetchErr } = await supabase
        .from("chatbot_templates")
        .select("id, is_builtin")
        .eq("id", id)
        .maybeSingle();
      if (fetchErr) throw fetchErr;
      if (!tmpl) return sendError(res, 404, "NOT_FOUND", "Template not found");
      if (tmpl.is_builtin) return sendError(res, 403, "FORBIDDEN", "Cannot delete built-in templates");
      const { error } = await supabase.from("chatbot_templates").delete().eq("id", id);
      if (error) throw error;
      return res.json({ success: true });
    } catch (err) {
      sendError(res, 500, "TEMPLATE_DELETE_FAILED", err instanceof Error ? err.message : "Failed to delete template");
    }
  });
  /**
   * POST /api/hardcoded-chat
   * Processa mensagens para o chatbot hardcoded (ex: Outlier Qualification)
   * Body: { clientId, phone, message }
   */
  app.post("/api/hardcoded-chat", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = normalizeTenantKey(body.clientId ?? body.client_id);
    const phone = sanitizePhone(body.phone ?? body.telefone ?? body.number);
    const userMessage = normalizeString(body.message ?? body.text) || null;

    console.log("[hardcoded-chat] Request:", { clientId, phone: maskPhoneForLog(phone), hasMessage: !!userMessage });

    if (!clientId || !phone) {
      sendError(res, 400, "INVALID_BODY", "Missing clientId or phone");
      return;
    }
    if (!resolveAuthorizedClientId(req, res, clientId)) return;

    try {
      console.log("[hardcoded-chat] Initializing chatbot");
      // Instanciar chatbot (atualmente suporta apenas Outlier)
      const chatbot = new OutlierQualificationBot(clientId);

      // Processar mensagem
      let response;
      if (!userMessage) {
        // Iniciar conversa
        console.log("[hardcoded-chat] Initializing conversation");
        response = await chatbot.initializeChat(phone);
      } else {
        // Processar resposta
        console.log("[hardcoded-chat] Processing response");
        response = await chatbot.processResponse(phone, userMessage);
      }

      if (userMessage) {
        await appendLeadMessage({
          clientId,
          phone,
          senderType: "lead",
          direction: "inbound",
          messageText: userMessage,
          messageTimestamp: new Date().toISOString(),
          meta: { source: "hardcoded-chat-api" },
        });
      }

      console.log("[hardcoded-chat] Response status:", response.status);

      // Se houver erro na resposta, rastrear tentativa inválida
      if (response.status === "invalid_response" && userMessage) {
        await trackInvalidResponse({
          supabase,
          clientId,
          phone,
          stepId: response.retryStepId,
          response: userMessage,
          errorMessage: response.message,
        });
      }

      // Salvar progresso incrementalmente se conversa está ativa
      if (response.status !== "failed") {
        console.log("[hardcoded-chat] Getting chat memory");
        const memory = await getChatMemory(phone, clientId);
        console.log("[hardcoded-chat] Memory found:", !!memory);

        if (memory) {
          const spinPhase = determineSPINPhase(memory.currentStepId);
          const qualification = qualifyLead(memory.collectedData);
          const metrics = chatbot.generateMetrics(memory);

          console.log("[hardcoded-chat] Persisting progress");
          const persistResult = await persistChatbotProgress({
            supabase,
            clientId,
            phone,
            telefone: phone,
            currentStepId: memory.currentStepId,
            collectedData: memory.collectedData,
            conversationStatus: memory.status,
            spinFase: spinPhase,
            qualificationStatus: qualification,
            mensagem: response.message,
            isFinalized: response.status === "completed",
          });

          console.log("[hardcoded-chat] Persist result:", persistResult.success);

          if (!persistResult.success) {
            console.warn(
              "[hardcoded-chat] Failed to persist progress:",
              persistResult.error
            );
          }

          // Adicionar métricas à resposta
          response.metrics = metrics;
          response.leadId = persistResult.leadId || null;

          if (response.message) {
            await appendLeadMessage({
              clientId,
              phone,
              senderType: "bot",
              direction: "outbound",
              messageText: response.message,
              leadId: persistResult.leadId || null,
              engagementSignal: qualification,
              messageTimestamp: new Date().toISOString(),
              meta: {
                source: "hardcoded-chat-api",
                conversationStatus: memory.status || null,
                stepId: memory.currentStepId || null,
              },
            });
          }
        }
      }

      console.log("[hardcoded-chat] Sending response");
      res.json({
        success: response.status !== "failed",
        clientId,
        phone: maskPhoneForLog(phone),
        ...response,
      });
    } catch (error) {
      console.error("[hardcoded-chat] Error:", error);
      sendError(res, 500, "INTERNAL_ERROR", "Internal server error", internalErrorPayloadDetails(error));
    }
  });

  /**
   * POST /api/hardcoded-chat-webhook
   * Webhook para receber mensagens do WhatsApp via Evolution API
   * Integração com chatbot hardcoded
   */
  // Referência guardada para a varredura de órfãs (services/agentInboundRecovery.js), que reprocessa por este handler.
  let hardcodedChatWebhook = null;
  app.post("/api/hardcoded-chat-webhook", (hardcodedChatWebhook = async (req, res) => {
    const startTime = Date.now();
    const body = req.body && typeof req.body === "object" ? req.body : {};

    // Modo reprocessamento (services/agentInboundRecovery.js): a varredura de órfãs devolve aqui uma mensagem do lead que
    // já foi gravada e cujo processamento morreu no meio (restart do contêiner entre o 200 "buffering" e a resposta). Pula
    // o que já aconteceu na primeira passagem (deduplicação, gravação, Heloísa, follow-up, captura de opt-out,
    // classificação, reativação) e passa por TODOS os portões até o buffer, como uma mensagem nova.
    const reprocesso = req.__vexoReprocessamento || null;
    // Desfecho por mensagem do lead: toda saída sem resposta grava 'descartada' com o motivo; o buffer grava o resto.
    let entradaAtual = null; // { clientId, msgKey, phone }
    let entradaDaCampanha = null;
    // Passo de campanha (CAMINHO 1 e o desvio com chatbot desligado): o avanço NÃO é idempotente por mensagem
    // (continueCampaignLeadFromReply só tem trava em memória com prazo e anda o progresso depois de enviar). Por isso a
    // concessão não pode ficar em 'processando': uma reentrega depois do prazo andaria a campanha de novo.
    const finalizarEntradaDaCampanha = async (progression, erro = null) => {
      const e = entradaDaCampanha;
      entradaDaCampanha = null;
      if (!e) return;
      // Etapa segurada pela cota do chip (continueCampaignLeadFromReply devolve held/chip_quota_exhausted): antes ficava
      // esperando o lead escrever DE NOVO. Container LED, 30/11/2026 (domingo da Black Friday): 7 leads disseram "Bom dia",
      // "Ok", "Tá bom" com a cota esgotada e nenhum recebeu a etapa 2. Agora a resposta entra na fila da etapa atrasada
      // (campaign/etapaAtrasadaFila.js), que tenta a cada 3 min, na janela, até a cota liberar (ou a equipe responder antes).
      if (!erro && progression?.held && progression?.reason === "chip_quota_exhausted" && e.msgKey) {
        await enfileirarEtapaAtrasada(pgDatabasePool, { clientId: e.clientId, waMessageId: e.msgKey }).catch(() => {});
      }
      const status = erro ? "falhou" : progression?.continued ? "respondida" : "descartada";
      const motivo = erro ? `campanha: ${erro?.message || erro}`.slice(0, 200) : progression?.continued ? "passo_de_campanha" : `campanha: ${progression?.reason || "sem_avanco"}`;
      await finalizarEntradas({ pool: pgDatabasePool, clientId: e.clientId, chaves: [e.msgKey], status, motivo }).catch(() => {});
    };
    const gravarDesfecho = (status, motivo) => {
      if (!entradaAtual) return;
      const e = entradaAtual;
      entradaAtual = null;
      finalizarEntradas({ pool: pgDatabasePool, clientId: e.clientId, chaves: [e.msgKey], status, motivo }).catch(() => {});
      if (reprocesso) liberarConversa(e.clientId, e.phone);
    };

    const responder = (statusPayload, logExtra = {}) => {
      const duracaoMs = Date.now() - startTime;
      console.log(`[chatbot-webhook] HTTP 200 respondido em ${duracaoMs}ms`, {
        ...statusPayload,
        ...logExtra,
      });
      res.json({ success: true, ...statusPayload });
      // 'buffering' e o passo de campanha seguem processando depois da resposta HTTP: não são desfecho.
      const st = String(statusPayload?.status || "");
      if (st === "buffering") return;
      if (st.startsWith("campaign")) {
        if (reprocesso && entradaAtual) liberarConversa(entradaAtual.clientId, entradaAtual.phone);
        // O passo de campanha roda depois da resposta HTTP: o desfecho vem dele (finalizarEntradaDaCampanha).
        entradaDaCampanha = entradaAtual;
        entradaAtual = null;
        return;
      }
      gravarDesfecho("descartada", statusPayload?.motivo || st || statusPayload?.ignored || (statusPayload?.handled ? `handled_${statusPayload.handled}` : null));
    };

    // Guarda de loop. Roda ANTES de qualquer buffering, chamada de LLM ou envio.
    // Cobre tres casos: mensagem que nos mesmos enviamos (fromMe), eco de evento
    // que nao e mensagem de lead (o webhook e assinado tambem em SEND_MESSAGE) e
    // reprocessamento do mesmo id. Incidente real: o alerta de recontato do SDR
    // voltou como entrada e disparou outro alerta, 8 vezes.
    // Instrumentacao do caminho de entrada. Toda saida daqui para baixo LOGA o
    // motivo: tres rodadas de depuracao se perderam porque a mensagem do lead
    // sumia em silencio e nao dava para saber em qual descarte.
    const descartar = (motivo, extra = {}) => {
      const duracaoMs = Date.now() - startTime;
      console.log(`[chatbot-webhook] descartado (${duracaoMs}ms)`, { motivo, ...extra });
      res.json({ success: true, ignored: motivo });
      gravarDesfecho("descartada", motivo);
    };

    const eventoBruto = body?.event ?? body?.Event ?? body?.eventName ?? null;
    // Reprocessamento: a mensagem já passou por aqui uma vez (o id já está na memória de deduplicação, se o processo é o
    // mesmo), e só mensagem do lead chega pela varredura.
    // Empresa na chave da deduplicação: o mesmo messageId que sai de um chip do Vexo e chega em outro são duas
    // mensagens (19/11/2026, "Teste 3": vexo-adm -> Container LED 9499, a chegada era jogada fora).
    const empresaDaGuarda =
      normalizeTenantKey(body.clientId ?? body.client_id ?? req.query.clientId ?? req.query.client_id) || "outlier";
    const guarda = reprocesso
      ? { ignore: false, reason: null }
      : shouldIgnoreInboundEvent(body, Date.now(), { clientId: empresaDaGuarda });
    console.log("[chatbot-webhook] entrada", {
      evento: eventoBruto,
      eventoNormalizado: resolveInboundEventName(body) || null,
      fromMe: isFromMe(body),
      messageId: resolveMessageId(body) || null,
      passou: !guarda.ignore,
      motivo: guarda.reason,
    });
    if (guarda.ignore) {
      responder({ ignored: guarda.reason });
      return;
    }

    // Descarta mensagem de GRUPO/broadcast antes de qualquer lookup no banco ou chatbot.
    const rawRemoteJid = body.data?.key?.remoteJid ?? body.remoteJid ?? body.senderJid ?? null;
    const rawInstanceName = body.instance || body.instanceName || req.query.instanceName || req.query.instance || null;

    if (isGroupJid(rawRemoteJid)) {
      // Intercepta escolha de horários de briefing do cliente no grupo da GD
      try {
        const text =
          (typeof body.text === "string" && body.text.trim()) ||
          (typeof body.content === "string" && body.content.trim()) ||
          (typeof body.data?.message?.conversation === "string" && body.data.message.conversation.trim()) ||
          (typeof body.data?.message?.extendedTextMessage?.text === "string" && body.data.message.extendedTextMessage.text.trim()) ||
          (typeof body.message?.conversation === "string" && body.message.conversation.trim()) ||
          (typeof body.message?.extendedTextMessage?.text === "string" && body.message.extendedTextMessage.text.trim()) ||
          "";

        if (text) {
          const briefingRes = await processarRespostaBriefingNoWhatsApp({
            pool: pgDatabasePool,
            groupJid: rawRemoteJid,
            text,
            instanceName: rawInstanceName,
          });
          if (briefingRes && briefingRes.handled) {
            console.log(`[GD-Briefing] Escolha de briefing processada no grupo ${rawRemoteJid}`);
            return res.status(200).json({ status: "handled_gd_briefing" });
          }
        }
      } catch (err) {
        console.warn(`[GD-Briefing] Erro ao processar resposta de briefing em grupo:`, err.message);
      }

      descartar("group", { remoteJid: rawRemoteJid });
      return;
    }

    const explicitClientId = normalizeTenantKey(
      body.clientId ?? body.client_id ?? req.query.clientId ?? req.query.client_id
    );
    const clientId = explicitClientId || "outlier";

    // Conversa identificada por LID: a Evolution manda o telefone real em key.remoteJidAlt (ou senderPn). Usa o
    // telefone real e guarda o par LID -> telefone. Sem isso, LID de 15 dígitos era descartado como "missing_phone"
    // e LID de 14 dígitos virava um "telefone" que a busca de Conversas não achava (19/11/2026).
    const identificadorDaConversa =
      body.phone || body.telefone || body.remoteJid ||
      body.data?.key?.remoteJid || body.senderJid;
    const lidComTelefone = telefoneRealDoLid(body, identificadorDaConversa);
    // LID nunca vira telefone (25/11/2026): sem telefone real no payload, usa o já conhecido no mapa; sem nenhum, grava
    // pelo próprio "NNN@lid" e junta essas mensagens ao telefone real quando ele aparecer (services/lidMap.js).
    const lidDaConversa = lidDoIdentificador(identificadorDaConversa);
    let phone = lidDaConversa ? null : sanitizePhone(identificadorDaConversa);
    let lidSemTelefone = false;
    if (lidDaConversa) {
      if (lidComTelefone) phone = sanitizePhone(lidComTelefone.phone);
      if (phone) {
        await registrarLidDoWebhook(pgDatabasePool, { lid: lidDaConversa, phone });
      } else {
        const conhecido = await telefoneDoLidConhecido(pgDatabasePool, lidDaConversa);
        phone = conhecido ? sanitizePhone(conhecido) : null;
      }
      if (phone) {
        await juntarMensagensDoLid(pgDatabasePool, { clientId, lid: lidDaConversa, phone });
      } else {
        phone = lidDaConversa;
        lidSemTelefone = true;
      }
    }

    if (!phone) {
      const duracaoMs = Date.now() - startTime;
      console.log(`[chatbot-webhook] descartado (${duracaoMs}ms)`, { motivo: "missing_phone", clientId, remoteJid: rawRemoteJid });
      res.json({ success: false, error: "Missing phone" });
      return;
    }

    const { canonicalName, chip: matchedChip } = await resolveInstanceIdentifier({
      clientId,
      identifier: rawInstanceName,
      pool: pgDatabasePool,
    });
    const resolvedInstanceName = matchedChip ? canonicalName : null;
    const instanceName = resolvedInstanceName || rawInstanceName;

    const fromMe = isFromMe(body);

    // Detectar tipo e extrair conteúdo da mensagem (com pull sob demanda APENAS se passou nos filtros)
    let messageData = null;
    try {
      messageData = await resolveMessageContent(body, {
        clientId,
        instanceName,
        pgDatabasePool,
        fromMe,
        isGroup: false,
      });
    } catch (err) {
      console.error("[chatbot-webhook] resolveMessageContent error:", err?.message || err);
    }

    if (!messageData || !messageData.text) {
      descartar("empty_message", { type: messageData?.type, phone: maskPhoneForLog(phone) });
      return;
    }

    if (typeof messageData.text === "string" && messageData.text.trim().toLowerCase() === "unknown") {
      messageData.text = messageData.type === "image" ? "[Imagem]" : describeUnrecognizedMessage(body?.data?.message || body?.message);
    }

    // Atraso de entrega (Evolution -> Vexo), por instância: chegada menos a hora real da mensagem. Em 17/11/2026 quatro
    // instâncias entregavam com horas de atraso e nada no log mostrava isso (grep "atraso_entrega").
    if (!fromMe && !reprocesso) {
      const atrasoEntregaMs = idadeRealMs(messageData.messageTimestamp, startTime);
      if (atrasoEntregaMs !== null) {
        console.log("[chatbot-webhook] atraso_entrega", {
          clientId,
          instancia: instanceName || rawInstanceName || null,
          ms: atrasoEntregaMs,
          horaReal: messageData.messageTimestamp,
          chegada: new Date(startTime).toISOString(),
        });
        // Alerta no WhatsApp do Conrado quando a Evolution começa a entregar com atraso (services/inboundDelayAlert.js). Nunca lança.
        void registrarIdadeDaEntrada({ clientId, idadeMs: atrasoEntregaMs });
      }
    }

    // ── ETAPA 3: GRAVAÇÃO DA MENSAGEM (SEMPRE, INBOUND OU OUTBOUND/FROM_ME) ──
    // Se fromMe = true: gravada como direction "outbound" e senderType "device".
    // Se fromMe = false: gravada como direction "inbound" e senderType "lead".
    // Idempotência garantida via wa_message_id.
    if (!reprocesso) try {
      await appendLeadMessage({
        clientId,
        phone,
        senderType: fromMe ? "device" : "lead",
        direction: fromMe ? "outbound" : "inbound",
        messageText: messageData.text,
        mediaUrl: messageData.mediaUrl || messageData.media_url || null,
        contentType: messageData.contentType || messageData.content_type || (messageData.type === "image" ? "image" : null),
        meta: {
          source: fromMe ? "device-whatsapp-webhook" : "hardcoded-chat-webhook",
          messageType: messageData.type || null,
          // Tipo técnico do WhatsApp (ex.: "locationMessage"), para a tela nomear a mensagem sem adivinhar.
          rawType: rawMessageKind(body?.data?.message || body?.message),
          transcribed: messageData.transcribed === true,
          described: messageData.described === true,
          fromMe,
          ...(lidSemTelefone ? { lidSemTelefone: true, lid: phone } : {}),
        },
        instanceName,
        waMessageId: messageData.waMessageId || resolveMessageId(body) || null,
        messageTimestamp: messageData.messageTimestamp || new Date().toISOString(),
        mediaPath: messageData.mediaPath || null,
      });
    } catch (msgErr) {
      console.warn(`[chatbot-webhook] falha ao gravar mensagem ${fromMe ? "outbound/fromMe" : "inbound"} em lead_messages:`, msgErr?.message || msgErr);
    }

    // Contato só com LID, sem telefone conhecido: a mensagem já está gravada no Conversas, mas a IA e a campanha não
    // têm para onde responder (LID não é número). Antes, o LID de 14 dígitos seguia como "telefone" e o envio falhava.
    if (!fromMe && lidSemTelefone) {
      descartar("lid_sem_telefone", { clientId, instancia: instanceName || null });
      return;
    }

    // Desfecho por mensagem do lead (services/agentInboundRecovery.js): 'processando' até o fim, com este processo como
    // dono. Se o processo cair no meio, a varredura de órfãs acha a conversa sem resposta e reprocessa.
    const msgKeyDaEntrada = reprocesso?.msgKey || messageData.waMessageId || resolveMessageId(body) || null;
    if (!fromMe && explicitClientId && msgKeyDaEntrada) {
      if (!reprocesso) {
        // O caminho normal CONSULTA a concessão: mensagem já respondida, sendo enviada, sendo processada (pela varredura
        // ou por outro processo) ou no teto de tentativas não é processada de novo. Caso real: sincronização grava a
        // mensagem, a varredura responde, e o webhook atrasado da Evolution chega depois.
        const concessao = await registrarEntrada({ pool: pgDatabasePool, clientId, phone, msgKey: msgKeyDaEntrada, recebidaEm: new Date(startTime) });
        if (!concessao.concedida) {
          // entradaAtual fica vazio: o desfecho que a mensagem já tem (respondida, enviando...) não é sobrescrito.
          descartar(motivoDeRecusa(concessao.status, concessao.motivo), { clientId, phone: maskPhoneForLog(phone), estado: concessao.status, tentativas: concessao.attempts });
          return;
        }
      }
      entradaAtual = { clientId, msgKey: msgKeyDaEntrada, phone };
    }

    // ── INTERCEPTADOR WANDINHA (EX-HELOÍSA · COPILOTO EXECUTIVO WHATSAPP +553488370439) ──
    const lowerInst = String(instanceName || "").toLowerCase();
    const lowerRawInst = String(rawInstanceName || "").toLowerCase();
    const lowerChipName = String(matchedChip?.name || "").toLowerCase();
    const matchedChipDigits = String(matchedChip?.phone || "").replace(/\D/g, "");
    const senderLast8 = String(phone || "").replace(/\D/g, "").slice(-8);
    const chipLast8 = matchedChipDigits.length >= 8 ? matchedChipDigits.slice(-8) : "";

    const isWandinhaChip =
      lowerInst.includes("wandinha") ||
      lowerRawInst.includes("wandinha") ||
      lowerChipName.includes("wandinha") ||
      matchedChipDigits.endsWith("88370439");

    const isHeloisaTarget =
      isWandinhaChip ||
      lowerInst.includes("heloisa") ||
      lowerInst.includes("atende") ||
      lowerInst === INSTANCIA_TESTE_GD ||
      req.query?.lane === "wandinha" ||
      req.query?.lane === "heloisa" ||
      req.query?.agent === "wandinha" ||
      req.query?.agent === "heloisa";

    // Anti-loop: impede que o próprio número da Wandinha (+553488370439) acione a si mesma
    const isSelfBotEcho =
      (chipLast8 && senderLast8 === chipLast8) ||
      (isWandinhaChip && senderLast8 === "88370439");

    const isDirector =
      !isSelfBotEcho &&
      ((await isHeloisaAuthorizedSenderAsync(phone, pgDatabasePool)) || isHeloisaAuthorizedSender(phone));
    const hasHeloisaPrefix = /^([wv]andinha|helo[ií]sa|[!\/][wh])\b/i.test(messageData?.text || "");
    const isPersonal = !isWandinhaChip && (isPersonalInstance(instanceName) || isPersonalInstance(rawInstanceName));

    // Wandinha atende pelos chips autorizados da Vexo Adm / GD (EMPRESAS_DA_HELOISA).
    // Na instância dedicada (Wandinha GD +553488370439, vexo-adm-wandinha-gd, etc.), intercepta 100% das mensagens de diretor sem exigir prefixo.
    // Em chip comum/comercial, SÓ intercepta se houver prefixo explícito ("Wandinha", "!w", "/w", "Heloísa", "!h", "/h").
    const chipDaHeloisa = EMPRESAS_DA_HELOISA.has(String(clientId || "").toLowerCase());
    const deveInterceptarHeloisa =
      chipDaHeloisa &&
      !fromMe &&
      !isSelfBotEcho &&
      !isPersonal &&
      (
        (isHeloisaTarget && (isDirector || hasHeloisaPrefix)) ||
        (!isHeloisaTarget && hasHeloisaPrefix && isDirector)
      );

    if (reprocesso && deveInterceptarHeloisa) {
      descartar("heloisa_fora_da_varredura", { clientId, phone: maskPhoneForLog(phone) });
      return;
    }
    if (deveInterceptarHeloisa) {
      // Comando com mais de 30 min (fila solta pela Evolution depois de horas presa) não é executado.
      const comandoAtrasado = mensagemAtrasada(messageData.messageTimestamp);
      if (comandoAtrasado) {
        await marcarMensagemBarrada(pgDatabasePool, { clientId, waMessageId: msgKeyDaEntrada, motivo: "mensagem_atrasada" });
        descartar("heloisa_mensagem_atrasada", { clientId, phone: maskPhoneForLog(phone), idadeMin: comandoAtrasado.idadeMin });
        if (isDirector) void avisarPedidoAtrasado({ phone, instanceName, pool: pgDatabasePool }).catch((err) => console.error("[chatbot-webhook] aviso de atraso da Wandinha:", err?.message || err));
        return;
      }
      // Reação e figurinha não são pedido. Com histórico, um 👍 poderia fazer a IA repetir a última ação.
      if (messageData.type === "reaction" || messageData.type === "sticker") {
        descartar("heloisa_sem_pedido", { clientId, tipo: messageData.type });
        return;
      }
      const heloisaAtiva = await isHeloisaActive(pgDatabasePool);
      if (!heloisaAtiva) {
        console.log(`[chatbot-webhook] Wandinha está DESATIVADA no Painel de Controle. Mensagem de ${maskPhoneForLog(phone)} seguirá o fluxo padrão/humano.`);
      } else {
        const cleanText = hasHeloisaPrefix
          ? (messageData.text || "").replace(/^([wv]andinha|helo[ií]sa|[!\/][wh])[:,]?\s*/i, "").trim()
          : messageData.text;

        responder({ handled: "heloisa", agent: "wandinha", phone: maskPhoneForLog(phone) });

        // Telefone digitado e áudio explicando, mandados em sequência, são um pedido só (domains/goclaw/wandinhaConversa.js).
        agruparPedido({
          chave: String(phone).slice(-8), // o mesmo contato pode chegar com e sem o 9 (mapa de LID)
          id: msgKeyDaEntrada,
          item: {
            tipo: messageData.type,
            texto: cleanText,
            quando: Date.parse(messageData.messageTimestamp || "") || Date.now(),
            audioBase64: messageData.mediaBase64 || null,
            audioMimetype: messageData.mimetype || "audio/ogg",
            audioFalhou: messageData.transcriptionFailed === true,
          },
          processar: (pedido) => processarMensagemHeloisa({ phone, ...pedido, instanceName: instanceName || null, pool: pgDatabasePool }),
        });
        return;
      }
    }

    // Resposta do lead para a cadência de follow-up. Só mensagem do lead (não fromMe)
    // e só com tenant explícito: o fallback "outlier" acima não pode cancelar nada.
    // Também no reprocessamento: se a primeira passagem morreu antes daqui, a resposta do lead nunca cancelou a cadência.
    if (!fromMe && explicitClientId && pgDatabasePool) {
      await registerFollowupReply({
        tenantId: explicitClientId,
        phone,
        text: messageData.text,
        waMessageId: messageData.waMessageId || resolveMessageId(body) || null,
        instanceName,
        queryFn: pgDatabasePool.query.bind(pgDatabasePool),
      });
    }

    // Captura do pedido de saída (services/optOutCapture.js): palavra sozinha, ou "não tenho interesse" em mensagem curta.
    // Só mensagem DIGITADA pelo lead, com empresa explícita (o fallback "outlier" não grava nada). Áudio transcrito e
    // imagem descrita ficam de fora: o texto é da máquina, não do lead. Roda ANTES do portão de opt-out, mais abaixo,
    // para que a própria mensagem do pedido já não receba próximo passo nem resposta do agente. Nunca lança.
    // Também no reprocessamento: "sair" nunca recebe resposta do agente, nem quando a varredura devolve a mensagem.
    if (!fromMe && explicitClientId && pgDatabasePool && messageData?.text && messageData.transcribed !== true && messageData.described !== true) {
      await captureOptOutFromInbound(pgDatabasePool, {
        clientId: explicitClientId,
        phone,
        text: messageData.text,
        waMessageId: messageData.waMessageId || resolveMessageId(body) || null,
        getTenantSettings: getLeadClientN8nSettings,
      });
    }

    // Classificação semântica automática para mensagens inbound
    if (!reprocesso && !fromMe && messageData?.text && pgDatabasePool) {
      reclassifyLeadFromMessages({
        pool: pgDatabasePool,
        clientId,
        phone,
        messages: [messageData.text],
      }).then(async (result) => {
        if (result.updated) {
          console.info(`[auto-funnel] Lead ${phone} transitou: ${result.previousStage} ➔ ${result.newStage} (${result.reason})`);
          // Se transitou para buyer, cancela follow-up ativo
          if (result.newStage === "buyer") {
            await cancelFollowupCadenceOnReply({ tenantId: clientId, phone, queryFn: pgDatabasePool.query.bind(pgDatabasePool) });
          }
        }
      }).catch((err) => {
        console.warn("[auto-funnel] Erro ao reclassificar lead inbound:", err.message);
      });
    }

    // Auto-reativação e manutenção de estados:
    // 1. Arquivada + qualquer mensagem nova -> volta para ativa
    // 2. Automação + mensagem que casa com padrão -> PERMANECE em automacao
    // 3. Automação + mensagem livre (não casa) ou resposta no celular (fromMe) -> volta para ativa
    try {
      if (pgDatabasePool && phone && !reprocesso) {
        // 1. Desarquiva se estava arquivada
        await pgDatabasePool.query(
          `UPDATE public.whatsapp_chat_states
             SET state = 'ativa',
                 reason = 'Reativada automaticamente por nova mensagem',
                 source = 'auto',
                 updated_at = now()
           WHERE client_id = $1 AND phone = $2 AND state = 'arquivada'`,
          [clientId, phone]
        );

        // 2. Classifica a mensagem para decidir o estado de automação
        const classified = classifyConversation(messageData?.text || "", { hasHumanReply: fromMe });
        if (fromMe || classified.state === "ativa" || classified.isNumberChange) {
          // Mensagem humana livre, resposta no aparelho pelo consultor ou mudança de número: volta para ativa
          await pgDatabasePool.query(
            `UPDATE public.whatsapp_chat_states
               SET state = 'ativa',
                   reason = $3,
                   source = 'auto',
                   updated_at = now()
             WHERE client_id = $1 AND phone = $2 AND state = 'automacao'`,
            [
              clientId,
              phone,
              classified.isNumberChange
                ? "Mudança de número informada pelo contato"
                : fromMe
                ? "Reativada por resposta manual no aparelho"
                : "Reativada por mensagem humana livre",
            ]
          );
        } else {
          // Mensagem recebida ainda é robô/menu/URA: permanece em automação e atualiza motivo
          await pgDatabasePool.query(
            `UPDATE public.whatsapp_chat_states
               SET reason = $3,
                   updated_at = now()
             WHERE client_id = $1 AND phone = $2 AND state = 'automacao'`,
            [clientId, phone, classified.reason || "Automação / Robô detectado"]
          );
        }

        // 3. Se um humano responder manualmente pelo celular (fromMe), o silenciamento DO CLASSIFICADOR
        //    se desfaz sozinho. Pausa manual (botão) só sai pelo "Reativar agente".
        // Mensagem do aparelho com mais de 30 min (fila solta pela Evolution) não mexe no agente agora.
        if (fromMe && !mensagemAtrasada(messageData.messageTimestamp)) {
          await clearAgentMute(pgDatabasePool, { clientId, phone, onlyClassifier: true }).catch((err) => {
            console.warn("[chatbot-webhook] erro ao limpar silenciamento do agente com resposta manual (fromMe):", err?.message || err);
          });
          // Pausa manual: o contato da equipe empurra o prazo de expiração e não desfaz a pausa.
          await touchAgentMuteClock(pgDatabasePool, { clientId, phone }).catch((err) => {
            console.warn("[chatbot-webhook] erro ao empurrar prazo da pausa manual (fromMe):", err?.message || err);
          });
        }
      }
    } catch (reactivateErr) {
      console.warn("[chatbot-webhook] erro ao auto-reativar conversa:", reactivateErr?.message || reactivateErr);
    }

    // Se for mensagem fromMe (digitada pelo consultor no celular ou eco de envio),
    // a gravação no Conversas já foi realizada com sucesso — NUNCA aciona IA ou campanha!
    if (fromMe) {
      console.log("[chatbot-webhook] mensagem outbound do aparelho gravada no Conversas (sem acionamento de IA)", {
        clientId,
        phone: maskPhoneForLog(phone),
        waMessageId: messageData.waMessageId || resolveMessageId(body) || null,
      });
      responder({ saved: "outbound_from_me" });
      // Resposta digitada no aparelho pausa o agente, igual à resposta pela tela (mesma pausa, mesmo prazo, mesmo
      // "Reativar"), quando a empresa ligou "Pausar o agente quando a equipe responder". Eco de envio do próprio sistema
      // (agente, campanha, follow-up, recontato, tela) não pausa: decide pelo id registrado no envio, nunca pelo prefixo.
      // Roda depois da resposta à Evolution: a segunda conferência espera alguns segundos.
      if (explicitClientId && pgDatabasePool) {
        const pausaLigada = (await getLeadClientN8nSettings(clientId).catch(() => null))?.agent_pause_on_device_reply === true;
        const waIdDoEco = messageData.waMessageId || resolveMessageId(body) || null;
        // Digitada no aparelho há mais de 30 min (chegou atrasada pela Evolution): não pausa agora.
        const doAparelhoAtrasada = mensagemAtrasada(messageData.messageTimestamp);
        if (pausaLigada && !doAparelhoAtrasada && (await isDeviceTypedMessage(pgDatabasePool, { clientId, waMessageId: waIdDoEco }))) {
          await pauseAgentOnHumanReply(clientId, phone);
        }
      }
      return;
    }

    // ── PORTÃO DE OPT-OUT ──
    // Quem pediu para sair não recebe o próximo passo de campanha (CAMINHO 1) nem resposta do agente de IA (CAMINHO 2).
    // A mensagem já foi gravada (ETAPA 3) e a cadência de follow-up já foi tratada: o operador continua vendo a conversa e
    // pode responder à mão. Erro de leitura = robô calado nesta mensagem (nunca libera).
    if (pgDatabasePool) {
      let optedOut = false;
      try {
        optedOut = await isPhoneOptedOut(pgDatabasePool, { clientId, phone });
      } catch (optErr) {
        optedOut = true;
        console.error("[chatbot-webhook] falha ao checar opt-out; robô não responde a esta mensagem:", optErr?.message || optErr);
      }
      if (optedOut) {
        responder({ status: "skipped_opt_out" }, { clientId, phone: maskPhoneForLog(phone) });
        return;
      }
    }

    // ── PORTÃO DE IDADE (services/inboundAge.js) ──
    // A Evolution chegou a entregar lotes com horas de atraso (17/11/2026: Tinge Brasil 44 h, Container LED 4,7 h de
    // mediana) e eles eram respondidos como novos. Mensagem com mais de 30 min de idade REAL não recebe resposta do
    // agente nem passo de campanha: fica marcada e aparece em "Esperam você" com o motivo, sem pausar o agente. Tudo que
    // rodou antes (gravação, concessão, follow-up, captura de opt-out) continua valendo. Sem hora na mensagem: passa.
    // A barreira é aplicada SÓ onde o robô agiria (passo de campanha ou IA). Se antes disso outro portão já encerra
    // (robô desligado, chip sem agente, SDR, pausa), vale aquele motivo e a conversa não ganha o selo "Chegou atrasada"
    // (18/11/2026: Tinge Brasil, robô desligado, ganhava o selo).
    const atrasada = mensagemAtrasada(messageData.messageTimestamp);
    const barrarSeAtrasada = async () => {
      if (!atrasada) return false;
      await marcarMensagemBarrada(pgDatabasePool, { clientId, waMessageId: msgKeyDaEntrada, motivo: "mensagem_atrasada" });
      descartar("mensagem_atrasada", { clientId, phone: maskPhoneForLog(phone), idadeMin: atrasada.idadeMin, instancia: instanceName || null });
      return true;
    };
    // Etapa de CAMPANHA atrasada não é descartada: entra na fila (campaign/etapaAtrasadaFila.js) e sai aos poucos, na
    // janela de envio, pelo mesmo caminho da resposta. O agente continua sem responder mensagem atrasada.
    const enfileirarEtapaSeAtrasada = async () => {
      if (!atrasada) return false;
      await enfileirarEtapaAtrasada(pgDatabasePool, { clientId, waMessageId: msgKeyDaEntrada });
      return barrarSeAtrasada();
    };

    // ── ETAPA 4: CAMPAIGN ROUTING (AVANÇA PASSO DE CAMPANHA, SE HOUVER) ──
    // Se o lead respondeu a uma campanha com passo pós-resposta (waitForReply),
    // avança o fluxo da campanha INDEPENDENTEMENTE do agente de IA estar ligado ou desligado.
    let chatbotPromptTypeOverride = null; // "campanha" | "padrao" | null
    let activeCampaignForLead = null;
    let campaignPromptIdOverride = null;
    let temCampanhaParaEsteTelefone = false;
    let activeWaitCampaignToDispatch = null;
    let campaignReplyContext = null;

    try {
      campaignReplyContext = await findCampaignReplyMatches({ clientId, phone });

      // Regra em campaign/replyRouting.js (mesma de antes; a retomada das respostas barradas usa a mesma).
      let activeWaitCampaign = pickCampaignAwaitingReply(campaignReplyContext);

      activeCampaignForLead = campaignReplyContext.activePeriodCampaign;
      temCampanhaParaEsteTelefone = (campaignReplyContext.matches?.length ?? 0) > 0;

      // Por que este lead caiu (ou nao) no fluxo de resposta.
      const candidato = activeWaitCampaign || campaignReplyContext.waitForReplyMatches?.[0] || campaignReplyContext.matches?.[0] || null;
      const progressoConsultado = candidato?.leadImportItem?.progress ?? null;
      console.log("[campaign-routing] contexto", {
        clientId,
        phone: maskPhoneForLog(phone),
        campanhasCasadas: campaignReplyContext.matches.length,
        comWaitForReply: campaignReplyContext.waitForReplyMatches.length,
        emProcessamento: campaignReplyContext.processingWaitForReplyMatches.length,
        campanhaCandidata: candidato?.id ?? null,
        matchSource: candidato?.matchSource ?? null,
        leadImportItemId: candidato?.leadImportItem?.id ?? null,
        temProgresso: progressoConsultado !== null,
        progressWaitForReply: progressoConsultado?.waitForReply ?? null,
        progressStatus: progressoConsultado?.status ?? null,
        progressNextStepIndex: progressoConsultado?.nextStepIndex ?? null,
        periodoAtivo: activeCampaignForLead?.id ?? null,
      });

      if (activeWaitCampaign) {
        // Lead aguardando resposta de disparo com waitForReply: avalia se há próximo passo a enviar
        const stepPlan = getCampaignStepPlan(activeWaitCampaign.analyticsMeta || {});
        const steps = stepPlan.enabledSteps || [];
        const progress = activeWaitCampaign.leadImportItem?.progress || {};
        const nextStepIndex = normalizeCampaignPendingStepIndex(progress.nextStepIndex);
        const hasRemainingSteps = nextStepIndex !== null && nextStepIndex < steps.length;

        // Ramos por resposta (Jornada R3): numa campanha com opções, resposta que não é nenhuma delas ("quanto custa?")
        // não manda passo: segue para a IA ou para Conversas, com esta campanha como a do lead. Campanha sem opções: nada
        // muda. continueCampaignLeadFromReply decide de novo (rede de segurança para o desvio e a fila atrasada).
        const decisaoDoRamo =
          hasRemainingSteps && sequenceHasBranches(steps) ? decideBranchReply(steps, progress, messageData?.text || "") : null;
        if (decisaoDoRamo?.kind === "other") {
          console.log("[campaign-routing] resposta_outra_coisa", {
            clientId,
            phone: maskPhoneForLog(phone),
            campaignId: activeWaitCampaign.id,
            perguntaId: decisaoDoRamo.asking?.step?.id || null,
          });
          activeCampaignForLead = activeCampaignForLead || activeWaitCampaign;
          await markCampaignLeadConversando({
            clientId,
            campaignId: activeWaitCampaign.id,
            leadImportItemId: activeWaitCampaign.leadImportItem?.id || null,
            phone,
            progress,
            at: new Date().toISOString(),
            askingStepId: decisaoDoRamo.asking?.step?.id || null,
          });
        } else if (hasRemainingSteps) {
          activeWaitCampaignToDispatch = activeWaitCampaign;
        } else {
          // Se a sequência de disparos acabou e a campanha possui modo "agente", aciona o prompt da campanha
          const waitCampaignIsAgente = activeWaitCampaign.mode === "agente";
          if (waitCampaignIsAgente && activeCampaignForLead) {
            campaignPromptIdOverride = activeCampaignForLead.campaignPromptId || null;
            if (!campaignPromptIdOverride) {
              console.warn("[campaign-routing] campanha agente sem campaignPromptId — usando prompt padrão de atendimento", {
                clientId, campaignId: activeWaitCampaign.id,
              });
              chatbotPromptTypeOverride = "padrao";
            } else {
              chatbotPromptTypeOverride = "campanha";
              console.log("[campaign-routing] wait_for_reply_agente_prompt", {
                clientId, phone: maskPhoneForLog(phone),
                campaignId: activeWaitCampaign.id, campaignPromptId: campaignPromptIdOverride,
              });
            }
          } else {
            responder({ status: "skipped_disparo_only" }, { clientId, phone: maskPhoneForLog(phone) });
            return;
          }
        }
      }

      // Se NÃO for disparo de próximo passo de campanha (activeWaitCampaignToDispatch é null):
      if (!activeWaitCampaignToDispatch) {
        if (activeCampaignForLead) {
          const escolha = resolveCampaignAgent(activeCampaignForLead);
          if (escolha.agente === AGENTE_NENHUM || escolha.bloqueado) {
            console.log("[campaign-routing] campanha configurada como Sem IA (apenas passos) — IA bloqueada:", {
              clientId,
              phone: maskPhoneForLog(phone),
              campaignId: activeCampaignForLead.id,
              campaignName: activeCampaignForLead.name,
              porque: escolha.porque,
            });
            responder({ status: "skipped_disparo_only", motivo: "campanha_sem_ia" }, { clientId, phone: maskPhoneForLog(phone) });
            return;
          }
          if (escolha.agente === "atendimento") {
            const chipInboundConfig = await resolveInboundAgentConfig({ supabase, clientId, instanceName }).catch(() => null);
            const chipHasExplicitAgent = Boolean(chipInboundConfig && chipInboundConfig.enabled && chipInboundConfig.agentKind !== "campanha");
            if (!chipHasExplicitAgent) {
              console.log("[campaign-routing] campanha sem roteiro próprio e chip sem agente inbound próprio — skipped_disparo_only:", {
                clientId,
                phone: maskPhoneForLog(phone),
                instanceName,
                campaignId: activeCampaignForLead.id,
              });
              responder({ status: "skipped_disparo_only", motivo: "lead_campanha_sem_agente_inbound" }, { clientId, phone: maskPhoneForLog(phone) });
              return;
            }
          }
          campaignPromptIdOverride = escolha.campaignPromptId;
          chatbotPromptTypeOverride = escolha.agente === AGENTE_CAMPANHA && escolha.campaignPromptId ? "campanha" : "padrao";
          if (escolha.configuracaoIncompleta) {
            console.warn("[campaign-routing] campanha marcada como agente SEM roteiro — caindo no atendimento padrão", {
              clientId, campaignId: activeCampaignForLead.id,
            });
          }
          console.log("[campaign-routing] agente escolhido", {
            clientId, phone: maskPhoneForLog(phone),
            agente: escolha.agente,
            porque: escolha.porque,
            campaignId: activeCampaignForLead.id,
            campaignName: activeCampaignForLead.name,
            campaignPromptId: escolha.campaignPromptId,
            mode: activeCampaignForLead.mode || null,
            endsAt: activeCampaignForLead.endsAt,
          });
        } else {
          // Bloqueio rigoroso: se o chip for pessoal ou se for lead de campanha sem IA explicitamente habilitada no chip,
          // NUNCA atribuir agente: "atendimento". O fluxo deve retornar com skipped_disparo_only e encerrar.
          const isPersonal = isPersonalInstance(instanceName) || isPersonalInstance(rawInstanceName) || isPersonalInstance(matchedChip?.name);
          if (isPersonal) {
            console.log("[campaign-routing] chip pessoal sem IA — skipped_disparo_only:", {
              clientId,
              phone: maskPhoneForLog(phone),
              instanceName,
            });
            responder({ status: "skipped_disparo_only", motivo: "chip_pessoal_sem_ia" }, { clientId, phone: maskPhoneForLog(phone) });
            return;
          }

          if (temCampanhaParaEsteTelefone) {
            const chipInboundConfig = await resolveInboundAgentConfig({ supabase, clientId, instanceName }).catch(() => null);
            const chipHasExplicitAgent = Boolean(chipInboundConfig && chipInboundConfig.enabled && chipInboundConfig.agentKind !== "campanha");
            if (!chipHasExplicitAgent) {
              console.log("[campaign-routing] lead de campanha sem campanha ativa casada e chip sem agente inbound próprio — skipped_disparo_only:", {
                clientId,
                phone: maskPhoneForLog(phone),
                instanceName,
                campanhasCasadas: campaignReplyContext?.matches?.length ?? 0,
              });
              responder({ status: "skipped_disparo_only", motivo: "lead_campanha_sem_agente_inbound" }, { clientId, phone: maskPhoneForLog(phone) });
              return;
            }
          }

          console.log("[campaign-routing] agente escolhido", {
            clientId, phone: maskPhoneForLog(phone),
            agente: "atendimento",
            porque: "nenhuma campanha ativa para este telefone",
          });
        }
      }
    } catch (err) {
      console.warn("[chatbot-webhook] campaign routing check failed, continuing normal flow:", err.message);
    }

    // ── CAMINHO 1: DISPARO DO PRÓXIMO PASSO DE CAMPANHA (EXCLUSÃO MÚTUA ESTREITA) ──
    // Conversa pausada por gente (tela ou aparelho): nada automático responde, nem o próximo passo da campanha.
    if (activeWaitCampaignToDispatch && (await conversaPausadaPorGente(clientId, phone))) {
      responder({ status: "skipped_human_pause", motivo: "atendimento_humano" }, { clientId, phone: maskPhoneForLog(phone) });
      return;
    }
    if (activeWaitCampaignToDispatch && (await enfileirarEtapaSeAtrasada())) return;
    if (activeWaitCampaignToDispatch) {
      // 1. Responde 200 IMEDIATAMENTE ao Evolution (evita timeout e retry)
      responder({ status: "campaign_step_dispatched" }, {
        clientId,
        phone: maskPhoneForLog(phone),
        campaignId: activeWaitCampaignToDispatch.id,
      });

      // 2. Executa avanço da campanha e envio do passo de forma assíncrona fora do ciclo HTTP
      (async () => {
        try {
          const itemId = activeWaitCampaignToDispatch.leadImportItem?.id;
          const { isFirst } = await isFirstCampaignReply({
            itemId,
            campaignId: activeWaitCampaignToDispatch.id,
            supabase,
          });

          if (isFirst) {
            console.log("[campaign-routing] wait_for_reply_step_first", {
              clientId, phone: maskPhoneForLog(phone),
              campaignId: activeWaitCampaignToDispatch.id,
              campaignName: activeWaitCampaignToDispatch.name,
            });

            await supabase
              .from(leadsTableName(clientId))
              .update({
                lead_origin: "campaign",
                source_campaign_id: activeWaitCampaignToDispatch.id,
                source_campaign_name: activeWaitCampaignToDispatch.name || null,
                lead_source: "campanha",
              })
              .eq("client_id", clientId)
              .in("telefone", buildPhoneLookupVariants(phone))
              .catch((err) => console.warn("[chatbot-webhook] campaign lead_origin update failed:", err?.message || err));
          } else {
            console.log("[campaign-routing] wait_for_reply_step subsequent", {
              clientId, phone: maskPhoneForLog(phone),
              campaignId: activeWaitCampaignToDispatch.id,
              campaignName: activeWaitCampaignToDispatch.name,
            });
          }

          const progression = await continueCampaignLeadFromReply({
            clientId,
            phone,
            repliedAt: new Date().toISOString(),
            campaignMatch: activeWaitCampaignToDispatch,
            replyPayload: {
              ...body,
              instance: body.instance || body.instanceName || body.instance_name || req.params?.instanceName || null,
              message: messageData?.text || "",
            },
          });

          console.log("[campaign-routing] campaign_progression", {
            clientId,
            campaignId: activeWaitCampaignToDispatch.id,
            phone: maskPhoneForLog(phone),
            continued: progression.continued,
            finalized: progression.finalized,
            campaignFinalized: progression.campaignFinalized,
            reason: progression.reason,
          });
          await finalizarEntradaDaCampanha(progression);
        } catch (err) {
          await finalizarEntradaDaCampanha(null, err);
          console.error("[campaign-routing] ERRO CRÍTICO no avanço de passo de campanha:", {
            clientId,
            phone: maskPhoneForLog(phone),
            campaignId: activeWaitCampaignToDispatch.id,
            etapa: "continueCampaignLeadFromReply",
            error: err?.message || err,
            stack: err?.stack,
          });
        }
      })();

      // Retorna para garantir que o buffer e o chatbot IA NUNCA rodem neste turno
      return;
    }

    // ── CAMINHO 2: CHATBOT / AGENTE IA (INBOUND OU AGENTE DE CAMPANHA) ──
    // Trava rígida 1: Chip pessoal NUNCA responde com IA de atendimento
    const chipAtual = String(instanceName || rawInstanceName || matchedChip?.name || "").trim();
    if (isPersonalInstance(chipAtual) || isPersonalInstance(instanceName) || isPersonalInstance(rawInstanceName) || isPersonalInstance(matchedChip?.name)) {
      descartar("chip_pessoal_sem_ia", { clientId, instanceName, rawInstanceName });
      return;
    }

    // SÓ AQUI CONSULTA SE O AGENTE DE IA ESTÁ HABILITADO.
    let tenantSettingsReadFailed = false;
    const tenantSettings = await getLeadClientN8nSettings(clientId).catch((err) => {
      tenantSettingsReadFailed = true;
      console.error("[chatbot-webhook] falha ao ler settings do tenant", {
        clientId,
        error: err?.message || String(err),
      });
      return null;
    });

    // Agente inbound configurado na tela "Agente IA → Inbound", por NUMERO.
    // "Um agente por chip, com função declarada" — regras explícitas:
    //
    // 1. Chip COM agente próprio: obedece ao agente (inboundConfig.enabled).
    //    O chatbot_enabled global do tenant NÃO bloqueia chip com agente próprio.
    // 2. Chip SEM agente próprio (inboundConfig null): segue o chatbot global
    //    do tenant (chatbot_enabled). Se chatbot_enabled === false, descarta.
    // 3. Chip com função 'campanha': chip de disparo não faz atendimento espontâneo
    //    (shouldCampaignKindChipEngage).
    const inboundConfig = await resolveInboundAgentConfig({ supabase, clientId, instanceName }).catch((err) => {
      console.warn("[chatbot-webhook] falha ao resolver agente inbound:", err?.message || err);
      return null;
    });

    if (inboundConfig && !inboundConfig.enabled) {
      descartar("inbound_disabled", { clientId, instanceName });
      return;
    }

    // Regra 1: Chip com função 'campanha' só responde se houver campanha ativa casada
    if (inboundConfig) {
      const decisaoChipCampanha = shouldCampaignKindChipEngage({
        agentKind: inboundConfig.agentKind,
        hasCampaignMatch: Boolean(activeCampaignForLead),
      });
      if (!decisaoChipCampanha.engage) {
        descartar(decisaoChipCampanha.reason, { clientId, instanceName });
        return;
      }
    } else {
      // Se este lead veio de campanha mas o chip não tem agente próprio inbound, descarta para não herdar IA geral
      if (temCampanhaParaEsteTelefone) {
        descartar("inbound_disabled", { clientId, instanceName, motivo: "lead_campanha_sem_agente_inbound" });
        return;
      }

      // Chip SEM agente próprio: depende do chatbot global do tenant
      if (tenantSettings && tenantSettings.chatbot_enabled === false) {
        // Frente B: Antes de descartar, verifica se o telefone tem run de campanha aguardando resposta
        const pendingCampaignMatch = await resolvePendingCampaignRunForPhone({
          clientId,
          phone,
          campaignReplyContext,
          pgDatabasePool,
          supabase,
        });

        if (pendingCampaignMatch && (await conversaPausadaPorGente(clientId, phone))) {
          responder({ status: "skipped_human_pause", motivo: "atendimento_humano" }, { clientId, phone: maskPhoneForLog(phone) });
          return;
        }
        if (pendingCampaignMatch && (await enfileirarEtapaSeAtrasada())) return;
        if (pendingCampaignMatch) {
          console.log("[campaign-routing] bypass chatbot_disabled: lead tem campanha aguardando resposta", {
            clientId,
            phone: maskPhoneForLog(phone),
            campaignId: pendingCampaignMatch.id,
          });

          // Responde 200 à Evolution imediatamente
          responder(
            {
              ok: true,
              status: "campaign_step_dispatched",
              matched_campaign: {
                id: pendingCampaignMatch.id,
                name: pendingCampaignMatch.name,
                reason: "campaign_run_waiting_reply_bypass",
              },
            },
            {
              clientId,
              phone: maskPhoneForLog(phone),
              campaignId: pendingCampaignMatch.id,
            }
          );

          // Executa avanço da campanha em background
          (async () => {
            try {
              const progressionDesvio = await continueCampaignLeadFromReply({
                clientId,
                phone,
                repliedAt: new Date().toISOString(),
                campaignMatch: pendingCampaignMatch,
                replyPayload: {
                  ...body,
                  instance: body.instance || body.instanceName || body.instance_name || req.params?.instanceName || null,
                  message: messageData?.text || "",
                },
              });
              await finalizarEntradaDaCampanha(progressionDesvio);
            } catch (err) {
              await finalizarEntradaDaCampanha(null, err);
              console.error("[campaign-routing] ERRO no avanço de passo por bypass de chatbot_disabled:", err);
            }
          })();

          return;
        }

        descartar("chatbot_disabled", { clientId, phone: maskPhoneForLog(phone) });
        return;
      }

      // Chips explicitamente vinculados ao chatbot do tenant (aba Configuracoes).
      const chipsDoChatbot = Array.isArray(tenantSettings?.chatbot_instances)
        ? tenantSettings.chatbot_instances.map((v) => String(v ?? "").trim()).filter(Boolean)
        : [];
      if (chipsDoChatbot.length > 0) {
        const allTenantInstances = (await getLeadClientEvolutionInstances(clientId).catch(() => [])) || [];
        const aliasesDoChip = (await resolveInstanceNameAliases(clientId, chipAtual).catch(() => null)) || [];
        const nomesDoChipAtual = new Set([chipAtual, ...aliasesDoChip].filter(Boolean));

        const nomesMarcadosExpandidos = new Set(chipsDoChatbot);
        for (const inst of allTenantInstances) {
          const urlName = inst.dispatch_webhook_url?.split("/").filter(Boolean).pop();
          if (chipsDoChatbot.includes(inst.id) || chipsDoChatbot.includes(inst.name) || (urlName && chipsDoChatbot.includes(urlName))) {
            if (inst.id) nomesMarcadosExpandidos.add(inst.id);
            if (inst.name) nomesMarcadosExpandidos.add(inst.name);
            if (urlName) nomesMarcadosExpandidos.add(urlName);
          }
        }

        const vinculado = Array.from(nomesDoChipAtual).some((nome) => nomesMarcadosExpandidos.has(nome));
        if (!chipAtual || !vinculado) {
          descartar("chip_nao_vinculado", {
            clientId,
            chipAtual: chipAtual || null,
            aliasesDoChipAtual: Array.from(nomesDoChipAtual),
            chipsMarcados: chipsDoChatbot,
          });
          return;
        }
      }
    }

    // Quem o chatbot pode atender. Escopo padrão ('leads_only') só engaja lead conhecido do tenant ou campanha.
    const pauseExpiryDays = resolveAgentPauseExpiryDays(tenantSettingsReadFailed ? null : tenantSettings);
    let muteState = await resolveChatMuteState(pgDatabasePool, { clientId, phone, expiryDays: pauseExpiryDays });
    if (muteState?.expired) {
      const limpou = await clearAgentMuteIfExpired(pgDatabasePool, { clientId, phone, expiryDays: pauseExpiryDays }).catch((err) => {
        console.warn("[chatbot-webhook] erro ao limpar pausa vencida:", err?.message || err);
        return false;
      });
      if (limpou) {
        console.log("[chatbot-webhook] pausa de atendimento humano expirou", {
          clientId,
          phone: maskPhoneForLog(phone),
          diasSemContato: muteState.daysSinceHuman,
          expiryDays: pauseExpiryDays,
        });
        muteState = null;
      } else {
        // A equipe falou com o lead entre a leitura e a limpeza: vale o estado de agora.
        muteState = await resolveChatMuteState(pgDatabasePool, { clientId, phone, expiryDays: pauseExpiryDays });
      }
    }
    const agentMutedSource = muteState?.source ?? null;
    const isAgentMuted = agentMutedSource !== null;
    const conversaPessoal = await isChatMarkedPersonal(pgDatabasePool, { clientId, phone });
    const escopoInbound = resolveInboundScope(tenantSettings);
    const telefoneEhSdr = resolveTenantSdrNumbers(tenantSettings).includes(normalizeSdrNumber(phone));
    if (isAgentMuted || conversaPessoal || escopoInbound !== INBOUND_SCOPE_ALL || telefoneEhSdr) {
      const leadConhecido = (telefoneEhSdr || isAgentMuted || conversaPessoal) ? false : await telefoneEhLeadConhecido(clientId, phone);
      const decisao = shouldEngageInbound({
        scope: escopoInbound,
        isKnownLead: leadConhecido,
        hasCampaignMatch: temCampanhaParaEsteTelefone,
        isSdrNumber: telefoneEhSdr,
        isAgentMuted,
        agentMutedSource,
        isPersonal: conversaPessoal,
      });
      if (!decisao.engage) {
        descartar(decisao.reason, {
          clientId,
          phone: maskPhoneForLog(phone),
          escopo: escopoInbound,
          isKnownLead: leadConhecido,
          hasCampaignMatch: temCampanhaParaEsteTelefone,
          isSdrNumber: telefoneEhSdr,
          isAgentMuted,
          agentMutedSource,
          isPersonal: conversaPessoal,
        });
        return;
      }
    }

    // Último portão antes da IA: aqui o robô de fato responderia.
    if (await barrarSeAtrasada()) return;

    // Responde imediatamente ao Evolution (evita timeout)
    responder({ status: "buffering" }, { clientId, phone: maskPhoneForLog(phone) });
    // Daqui em diante o desfecho é do buffer (lote inteiro), e a conversa fica "em andamento": a varredura não pega.
    messageData.__msgKey = entradaAtual?.msgKey || null;
    // Medição da resposta conta da HORA REAL da mensagem (não da chegada ao Vexo): é o que o lead sente.
    messageData.__recebidaEm = reprocesso?.horaReal || Date.parse(messageData.messageTimestamp || "") || startTime;
    messageData.__origem = reprocesso ? "varredura" : "webhook";
    entradaAtual = null;
    marcarConversaEmAndamento(clientId, phone, messageData.__origem);

    console.log("[chatbot-webhook] Buffering", {
      clientId,
      type: messageData.type,
      phone: maskPhoneForLog(phone),
      preview: messageData.text.slice(0, 60),
    });

    bufferMessage(clientId, phone, messageData, async (messages) => {
      const chavesDoLote = messages.map((m) => m?.__msgKey).filter(Boolean);
      const recebidaEm = Math.min(...messages.map((m) => Number(m?.__recebidaEm) || Date.now()));
      const origemDoLote = messages.some((m) => m?.__origem === "varredura") ? "varredura" : "webhook";
      const desfecho = { status: "descartada", motivo: "sem_envio" };
      const diagnosticoIa = {};
      try {

          // modelOverride só vale na autochamada interna (domains/campaigns/routes.js, fetch em localhost). Vindo da rede,
          // o webhook não tem autenticação e o corpo não pode escolher o modelo.
          const chamadaLocal = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress);
          const chatbotModel = (chamadaLocal && body.modelOverride) || tenantSettings?.chatbot_model;
          const promptType = chatbotPromptTypeOverride || "padrao";
          const aiResponse = await processBatch({
            clientId,
            phone,
            messages,
            supabase,
            model: chatbotModel,
            promptType,
            campaignPromptId: campaignPromptIdOverride,
            llmModel: inboundConfig?.model || null,
            inboundPrompt: inboundConfig?.prompt || null,
            inboundSpinInstruction: inboundConfig ? buildSpinInstruction(inboundConfig.spinFields) : "",
            instanceName,
            companyId: inboundConfig?.companyId || null,
            instructionsConsolidated: inboundConfig?.instructionsConsolidated || false,
            diagnostico: diagnosticoIa,
          });

          // Verificação de intenção não-comercial com as 5 travas de segurança
          if (aiResponse?.nao_comercial === true) {
            const dailyMutedCount = await countTenantMutedToday(pgDatabasePool, clientId);
            const guardDecision = evaluateAgentMuteGuards({
              lead: aiResponse._existingLead,
              hasCampaignMatch: temCampanhaParaEsteTelefone,
              dailyMutedCount,
              dailyLimit: 20,
            });

            if (guardDecision.canMute) {
              console.log("[chatbot-webhook] conversa marcada como nao_comercial — silenciando agente", {
                clientId,
                phone: maskPhoneForLog(phone),
                reason: aiResponse.motivo_nao_comercial || "Conversa não-comercial",
              });
              await recordAgentMute(pgDatabasePool, {
                clientId,
                phone,
                reason: aiResponse.motivo_nao_comercial || "Conversa não-comercial",
              });
              // Aborta o envio da resposta: o robô não qualifica nem responde a conversa pessoal/engano
              desfecho.motivo = "nao_comercial";
              return;
            } else {
              console.warn("[chatbot-webhook] IA detectou conversa nao_comercial, mas trava de seguranca bloqueou silenciamento:", {
                clientId,
                phone: maskPhoneForLog(phone),
                blockedBy: guardDecision.blockedBy,
                iaReason: aiResponse.motivo_nao_comercial,
              });
            }
          }

          if (!aiResponse?.mensagem || !String(aiResponse.mensagem).trim()) {
            console.warn("[chatbot-webhook] Resposta ausente ou vazia — nenhum envio realizado.", {
              clientId,
              phone: maskPhoneForLog(phone),
              motivo: diagnosticoIa.motivo || null,
            });
            // IA que falhou em todas as tentativas (ou devolveu vazio) NÃO some: fica 'falhou' e a varredura tenta de novo.
            if (diagnosticoIa.motivo === "falha_ia" || diagnosticoIa.motivo === "resposta_vazia") {
              desfecho.status = "falhou";
            }
            desfecho.motivo = diagnosticoIa.motivo || "resposta_ausente";
            return;
          }

          // GUARDA DE SAÍDA OBRIGATÓRIA: impede vazamento de JSON cru ou chaves internas para o lead
          const outboundGuard = validateOutboundMessage(aiResponse.mensagem);
          if (!outboundGuard.valid) {
            console.error("[chatbot-webhook] BLOQUEIO DE SEGURANÇA: Resposta contém JSON cru ou chave interna vazada. Envio cancelado!", {
              clientId,
              phone: maskPhoneForLog(phone),
              motivo: outboundGuard.reason,
              preview: aiResponse.mensagem.slice(0, 100),
            });
            return;
          }

          // Janela de Horário Permitido: Checa se o tenant desativou o toggle "Agente responde fora da janela"
          const sendWindowConfig = resolveSendWindowConfig(tenantSettings);
          if (!sendWindowConfig.agentRepliesOutsideWindow && !isWithinSendWindow(new Date(), sendWindowConfig)) {
            console.info("[chatbot-webhook] Resposta do agente bloqueada: fora da janela de envio e toggle 'Agente responde fora da janela' está desativado", {
              clientId,
              phone: maskPhoneForLog(phone),
              sendWindowConfig: {
                start: sendWindowConfig.start,
                end: sendWindowConfig.end,
                timezone: sendWindowConfig.timezone,
              },
            });
            desfecho.motivo = "fora_da_janela";
            return;
          }

          // Bloco 3: Nunca responder por chip diferente do que recebeu.
          // Quando resolvedInstanceName existir, é ele e ponto.
          // Quando NÃO existir: NÃO responder e registrar erro com o identificador recebido.
          const targetInstance = resolvedInstanceName;
          if (!targetInstance) {
            console.error("[chatbot] resposta NAO enviada: instancia_nao_reconhecida", {
              clientId,
              phone: maskPhoneForLog(phone),
              identificadorRecebido: rawInstanceName || null,
              motivo: "instancia_nao_reconhecida",
            });
            return;
          }

          const dispatchSettings = await resolveInboundDispatchSettings({ clientId, instanceName: targetInstance });
          const { webhookUrl: evolutionUrl, webhookToken: evolutionToken } = dispatchSettings;

          if (!evolutionUrl) {
            // Nunca falhar em silencio: o log diz QUAIS fontes foram consultadas e o
            // que veio vazio em cada uma.
            console.error("[chatbot-webhook] resposta NAO enviada: sem URL da Evolution", {
              clientId,
              instanceName: instanceName || null,
              phone: maskPhoneForLog(phone),
              source: dispatchSettings.source,
              tentativas: dispatchSettings.tentativas,
            });
            return;
          }

          console.log("[chatbot-webhook] enviando resposta", {
            clientId,
            source: dispatchSettings.source,
            instanceName: dispatchSettings.instanceName || null,
          });

          const evolutionHeaders = { "Content-Type": "application/json" };
          if (evolutionToken) {
            evolutionHeaders.apikey = evolutionToken;
            evolutionHeaders.Authorization = `Bearer ${evolutionToken}`;
          }

          // Marco 4: Mensageria Multimodal — Modo de Voz ('disabled' | 'mirror' | 'always')
          const voiceMode = tenantSettings?.chatbot_voice_mode || "disabled";
          const voiceId = tenantSettings?.chatbot_voice_id || "nova";
          const voiceSpeed = Number(tenantSettings?.chatbot_voice_speed || 1.0);

          const leadSentAudio = Array.isArray(messages) && messages.some((m) => m?.type === "audio" || m?.media_type === "audio");
          // Biblioteca de Áudios: o agente escolheu um áudio gravado pela empresa
          // neste turno. Áudio da biblioteca vence a voz sintética — o texto sai
          // como texto e o áudio gravado vai logo depois.
          const libraryAudio = aiResponse._audio || null;
          const shouldSendVoice = !libraryAudio && resolveVoiceDecision({ voiceMode, leadSentAudio });

          // A IA leva segundos: a equipe pode ter respondido nesse meio tempo. Confere a pausa de gente de novo no
          // instante de enviar (vale para a resposta do agente e para a mensagem de recontato).
          if (await conversaPausadaPorGente(clientId, phone)) {
            console.log("[chatbot-webhook] resposta da IA descartada: equipe assumiu a conversa enquanto a IA pensava", {
              clientId,
              phone: maskPhoneForLog(phone),
            });
            return;
          }

          // Daqui em diante o lead pode receber. 'enviando' fica gravado ANTES do fetch: se o processo cair ou o envio
          // lançar no meio, a mensagem NÃO é reenviada sozinha (vai para "Esperam você" com o motivo).
          await marcarEnviando({ pool: pgDatabasePool, clientId, chaves: chavesDoLote });
          desfecho.status = "enviando";
          desfecho.motivo = "envio_sem_confirmacao";
          let sentViaVoice = false;
          let textDelivered = false;
          let outboundWaId = null;

          if (shouldSendVoice) {
            console.log("[chatbot-webhook] Modo de voz ativado:", {
              clientId,
              voiceMode,
              voiceId,
              voiceSpeed,
              leadSentAudio,
            });

            const speech = await generateSpeechAudio({
              text: aiResponse.mensagem,
              voice: voiceId,
              speed: voiceSpeed,
            });

            if (speech?.base64) {
              try {
                const evoBaseUrl = normalizeHttpUrl(process.env.EVOLUTION_API_URL) || (evolutionUrl ? new URL(evolutionUrl).origin : null);
                const voiceRes = await sendMediaMessageViaEvolution({
                  instanceName: targetInstance,
                  number: phone,
                  mediaType: "audio",
                  base64: speech.base64,
                  mimetype: speech.mimetype,
                  webhookToken: evolutionToken,
                  baseUrl: evoBaseUrl,
                });

                if (voiceRes?.success) {
                  sentViaVoice = true;
                  outboundWaId = voiceRes.waMessageId || null;
                  console.log("[chatbot-webhook] Áudio PTT enviado com sucesso ao WhatsApp", {
                    phone: maskPhoneForLog(phone),
                    waMessageId: outboundWaId,
                  });
                } else {
                  console.warn("[chatbot-webhook] Falha no retorno da Evolution para áudio, ativando Fallback de Ouro em texto");
                }
              } catch (sendVoiceErr) {
                console.warn("[chatbot-webhook] Erro ao enviar áudio via Evolution, ativando Fallback de Ouro em texto:", sendVoiceErr.message);
              }
            } else {
              console.warn("[chatbot-webhook] Síntese de voz retornou nulo (provedor de TTS indisponível), ativando Fallback de Ouro em texto");
            }
          }

          // Fallback de Ouro: Envia em texto se não for voz ou se a tentativa de voz falhou
          if (!sentViaVoice) {
            const evolutionResponse = await fetch(evolutionUrl, {
              method: "POST",
              headers: evolutionHeaders,
              signal: AbortSignal.timeout(ENVIO_EVOLUTION_TIMEOUT_MS),
              body: JSON.stringify({
                number: phone,
                text: aiResponse.mensagem,
                message: aiResponse.mensagem,
                options: {
                  delay: 2500,
                  presence: "composing",
                },
              }),
            });

            if (evolutionResponse.ok) {
              textDelivered = true;
              console.log("[chatbot-webhook] Sent to WhatsApp (texto)", {
                phone: maskPhoneForLog(phone),
                status: aiResponse.status_conversa,
                classificacao: aiResponse.classificacao,
              });

              try {
                const evoData = await evolutionResponse.json();
                outboundWaId = evoData?.key?.id || evoData?.data?.key?.id || evoData?.messageId || null;
                registerSystemSentFromResponse(evoData);
              } catch {
                // Ignora erro de parsing de json caso resposta seja texto
              }
            } else {
              const errText = await evolutionResponse.text();
              console.error("[chatbot-webhook] Evolution send failed:", evolutionResponse.status, errText.slice(0, 200));
            }
          }

          await appendLeadMessage({
            clientId,
            phone,
            senderType: "bot",
            direction: "outbound",
            messageText: aiResponse.mensagem,
            engagementSignal: aiResponse.classificacao || null,
            meta: {
              source: "hardcoded-chat-webhook",
              model: chatbotModel,
              conversationStatus: aiResponse.status_conversa || null,
              finalized: aiResponse.finalizado === true,
              recontact: aiResponse._recontato === true,
              classificacao: aiResponse.classificacao || null,
              dados: aiResponse.dados || {},
              spinFase: aiResponse.spin_fase || null,
              isVoice: sentViaVoice,
              voiceId: sentViaVoice ? voiceId : null,
            },
            instanceName: targetInstance,
            waMessageId: outboundWaId,
            messageTimestamp: new Date().toISOString(),
          });
          const entregue = textDelivered || sentViaVoice;
          desfecho.status = entregue ? "respondida" : "falhou";
          desfecho.motivo = entregue ? null : "envio_evolution_falhou";
          // Uma linha por resposta: hora de entrada, hora do envio e o tempo total. A próxima reclamação de demora se mede
          // por aqui (grep "tempo_resposta").
          console.log("[chatbot-webhook] tempo_resposta", {
            clientId,
            phone: maskPhoneForLog(phone),
            origem: origemDoLote,
            mensagens: messages.length,
            recebidaEm: new Date(recebidaEm).toISOString(),
            enviadaEm: new Date().toISOString(),
            ms: Date.now() - recebidaEm,
            entregue,
          });

          // Áudio da biblioteca: só DEPOIS do texto entregue (texto antes do
          // áudio; se o texto não saiu, áudio solto não faz sentido). Um envio
          // só, sem nova tentativa, com tempo limite — e não conta na cota do
          // chip (cota é da campanha). sendAgentLibraryAudio não lança.
          if (libraryAudio && textDelivered) {
            const evoBaseUrlForAudio =
              normalizeHttpUrl(process.env.EVOLUTION_API_URL) || (evolutionUrl ? new URL(evolutionUrl).origin : null);
            const audioResult = await sendAgentLibraryAudio({
              db: pgDatabasePool,
              clientId,
              companyId: inboundConfig?.companyId || null,
              phone,
              instanceName: targetInstance,
              apiKey: evolutionToken,
              baseUrl: evoBaseUrlForAudio,
              audioRef: libraryAudio,
              appendLeadMessage,
              model: chatbotModel,
            });
            console.log("[chatbot-webhook] áudio da biblioteca", {
              clientId,
              phone: maskPhoneForLog(phone),
              audio: libraryAudio.code,
              enviado: audioResult.sent,
              motivo: audioResult.reason,
            });
          }

          // PRECEDENCIA DO SDR, documentada porque ja gerou confusao:
          //
          // 1. Agente inbound com "Permitir Transferencia" DESLIGADO -> ninguem
          //    e notificado. E escolha explicita do usuario naquele numero e
          //    vence o padrao do tenant. Nao e falta de configuracao.
          // 2. Agente inbound com transferencia ligada -> numero do proprio
          //    agente; sem ele, cai no numero do tenant.
          // 3. Sem agente inbound -> numero do tenant.
          //
          // O motivo entra no log separado do numero: antes, transferencia
          // desligada e leitura falha apareciam as duas como "no SDR number
          // configured", com o numero salvo na tela.
          // excludeNumbers fecha o ciclo pelo outro lado: o alerta nunca vai
          // para o telefone da propria conversa.
          const sdr = await resolveSdrTarget({
            inboundConfig,
            tenantSettings,
            tenantSettingsReadFailed,
            excludeNumbers: [phone],
            // Rodizio: decisao por LEAD, nao por mensagem — leadId fixa o
            // dono no lead (leads.dados.sdr_rotation_owner), pra todo aviso
            // seguinte deste mesmo lead ir pro mesmo numero.
            mode: tenantSettings?.sdr_distribution === "rodizio" ? "rodizio" : "todos",
            leadId: aiResponse._existingLead?.id || null,
            clientId,
            supabase,
            pool: pgDatabasePool,
          });
          if (sdr.excluded?.length > 0) {
            console.warn("[chatbot-webhook] destino de SDR excluido para nao fechar loop", {
              clientId,
              excluidos: sdr.excluded.map(maskPhoneForLog),
            });
          }
          // Lista, nao numero unico: a mesma configuracao do tenant serve aos
          // dois agentes.
          const temSdr = sdr.numbers.length > 0;

          // Recontato: lead finalizado voltou a falar — avisa SDR sem gerar novo briefing
          if (aiResponse._recontato) {
            if (temSdr && evolutionUrl) {
              try {
                const dados = aiResponse.dados || {};
                const interesse = dados.interesse || "Não informado";
                const horario = dados.melhor_horario ? ` (preferência: ${dados.melhor_horario})` : "";
                const recontatoMsg = [
                  `🔔 *Lead recontato — já qualificado anteriormente*`,
                  `📱 Número: ${phone}`,
                  `🏠 Interesse: ${interesse}`,
                  `🌡️ Temperatura: ${aiResponse.classificacao || "não classificada"}${horario}`,
                  `\nLead entrou em contato novamente após ter sido qualificado. Mensagem de reconhecimento enviada.`,
                  `Recomendado: entrar em contato ativo agora.`,
                ].join("\n");

                const entrega = await enviarParaSdrs({
                  numeros: sdr.numbers,
                  texto: recontatoMsg,
                  evolutionUrl,
                  evolutionHeaders,
                  contexto: { clientId, tipo: "recontato" },
                });
                console.log("[chatbot-webhook] alerta de recontato enviado ao SDR", {
                  clientId, phone: maskPhoneForLog(phone),
                  enviados: entrega.enviados, falhas: entrega.falhas.length,
                });
              } catch (err) {
                console.error("[chatbot-webhook] SDR recontact alert error:", err.message);
              }
            }
          }

          // Transferência por RAG (Etapa 5, Leva 2, Commit 3): o agente não
          // achou a resposta na base de conhecimento e marcou precisa_humano.
          // Reaproveita o MESMO sdr/temSdr já resolvido acima — não escreve
          // transferência nova, nem chama resolveSdrTarget de novo.
          if (aiResponse.precisa_humano === true) {
            if (temSdr && evolutionUrl) {
              try {
                const alertaMsg = [
                  `🔔 *Lead precisa de atendimento humano*`,
                  `📱 Número: ${phone}`,
                  `❓ O agente não encontrou a resposta na base de conhecimento e transferiu a conversa.`,
                ].join("\n");

                const entrega = await enviarParaSdrs({
                  numeros: sdr.numbers,
                  texto: alertaMsg,
                  evolutionUrl,
                  evolutionHeaders,
                  contexto: { clientId, tipo: "rag_transferencia" },
                });
                console.log("[chatbot-webhook] alerta de transferencia (RAG) enviado ao SDR", {
                  clientId, phone: maskPhoneForLog(phone),
                  enviados: entrega.enviados, falhas: entrega.falhas.length,
                });
              } catch (err) {
                console.error("[chatbot-webhook] SDR RAG transfer alert error:", err.message);
              }
            } else {
              console.warn("[chatbot-webhook] precisa_humano=true mas sem SDR configurado para alertar", {
                clientId,
                phone: maskPhoneForLog(phone),
              });
            }
          }

          // Webhook de finalizacao da tela do Inbound: dispara com os dados
          // coletados quando o atendimento fecha. Era um campo salvo e nunca usado.
          if (aiResponse.finalizado && !aiResponse._recontato && inboundConfig?.webhookUrl) {
            fireInboundCompletionWebhook({
              webhookUrl: inboundConfig.webhookUrl,
              clientId,
              phone,
              instanceName,
              dados: aiResponse.dados || {},
              classificacao: aiResponse.classificacao,
            }).catch(() => {});
          }

          // Finalizado pela primeira vez: gerar briefing completo e notificar SDR
          // Dedup do ALERTA por CONVERSA, nao por id de mensagem: a guarda do
          // inboundGuard tem TTL de 10 min e um loop mais lento que isso passa
          // por baixo dela. A marca fica no lead e nao expira — briefing sai uma
          // vez por qualificacao, e conversa ja notificada nao gera outro.
          if (aiResponse.finalizado && !aiResponse._recontato && !(await briefingJaEnviado(clientId, phone))) {
            if (temSdr && evolutionUrl) {
              try {
                // Tenta briefing via IA com prompt "extrato" do banco; fallback para determinístico
                const aiBriefing = await extractBriefingWithAI({
                  supabase,
                  clientId,
                  phone,
                  history: aiResponse._history || [],
                  collectedData: aiResponse._dados || aiResponse.dados || {},
                  classificacao: aiResponse.classificacao,
                  agentConfig: inboundConfig,
                });

                if (!aiBriefing) {
                  console.error("[chatbot-webhook] Briefing IA falhou — prompt 'extrato' não configurado para clientId:", clientId);
                }
                const briefingMsg = aiBriefing;

                if (briefingMsg) {
                  const entrega = await enviarParaSdrs({
                    numeros: sdr.numbers,
                    texto: briefingMsg,
                    evolutionUrl,
                    evolutionHeaders,
                    contexto: { clientId, tipo: "briefing" },
                  });
                  // Marca assim que ao menos um destino recebeu. Marcar mesmo
                  // com falha total esconderia a qualificacao para sempre.
                  if (entrega.enviados > 0) await marcarBriefingEnviado(clientId, phone);
                  console.log("[chatbot-webhook] briefing enviado ao SDR", {
                    clientId,
                    enviados: entrega.enviados,
                    falhas: entrega.falhas.length,
                    source: aiBriefing ? "ai" : "deterministic",
                  });
                }
              } catch (briefErr) {
                console.error("[chatbot-webhook] SDR briefing send error:", briefErr.message);
              }
            } else {
              console.log("[chatbot-webhook] conversa finalizada sem notificar SDR", {
                clientId,
                motivo: sdr.reason,
                // leitura_falhou NAO e "nao configurado": o numero pode existir
                // e a consulta ter falhado. Confundir os dois custou uma
                // investigacao inteira.
                temNumeroNoTenant: Boolean(tenantSettings?.sdr_whatsapp_number),
              });
            }
          }
        } catch (err) {
          console.error("[chatbot-webhook] processBatch error:", err.message);
          // Exceção DEPOIS de 'enviando' (fetch com erro ou tempo limite): o lead pode ter recebido. Não vira 'falhou'
          // (que a varredura reenviaria): fica como envio sem confirmação, logo abaixo.
          if (desfecho.status !== "enviando") {
            desfecho.status = "falhou";
            desfecho.motivo = `erro: ${err?.message || err}`.slice(0, 200);
          }
        } finally {
          liberarConversa(clientId, phone);
          if (desfecho.status === "enviando") {
            desfecho.status = "descartada";
            desfecho.motivo = "envio_sem_confirmacao";
            for (const chave of chavesDoLote) {
              await marcarMensagemBarrada(pgDatabasePool, { clientId, waMessageId: chave, motivo: "envio_sem_confirmacao" });
            }
          }
          await finalizarEntradas({
            pool: pgDatabasePool,
            clientId,
            chaves: chavesDoLote,
            status: desfecho.status,
            motivo: desfecho.motivo,
            totalMs: Date.now() - recebidaEm,
          });
        }
      },
      resolvedInstanceName || "sem-instancia"
    );
    }));
  registrarHandlerDeEntrada(hardcodedChatWebhook);
  /**
   * POST /api/chatbot-test — endpoint síncrono para simulador de conversa no painel
   * Processa a mensagem diretamente (sem buffer, sem Evolution) e retorna a resposta da IA.
   */
  /**
   * POST /api/chatbot-leads/reabrir  { clientId, phone }
   *
   * Destrava um lead preso em "finalizado". Ate aqui nao existia jeito nenhum
   * de reverter pela tela: um lead finalizado num teste ficava com o numero
   * inutilizado, recebendo a mesma frase de recontato para sempre.
   *
   * Escopo de tenant por resolveAuthorizedClientId — um tenant nao reabre lead
   * de outro. O filtro client_id vai TAMBEM no UPDATE, nao so na autorizacao.
   */
  app.post("/api/chatbot-leads/reabrir", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;

    try {
      const requestedClientId = normalizeString(req.body?.clientId);
      const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
      if (!clientId) return;

      const phone = sanitizePhone(req.body?.phone || req.body?.telefone);
      if (!phone) {
        sendError(res, 400, "INVALID_BODY", "Missing phone");
        return;
      }

      const leadsTable = leadsTableName(clientId);
      const phoneVariants = buildPhoneLookupVariants(phone);
      const { data: encontrados, error: readError } = await supabase
        .from(leadsTable)
        .select("id, dados, finalizado")
        .eq("client_id", clientId)
        .in("telefone", phoneVariants.length > 0 ? phoneVariants : [phone])
        .order("created_at", { ascending: false })
        .limit(1);

      if (readError) {
        console.error("[chatbot-leads] reabrir: falha ao ler lead:", readError.message);
        sendError(res, 500, "LEAD_READ_FAILED", "Falha ao ler o lead", readError.message);
        return;
      }

      const lead = encontrados?.[0] || null;
      if (!lead) {
        sendError(res, 404, "LEAD_NOT_FOUND", "Lead nao encontrado neste tenant");
        return;
      }

      const dados = lead.dados || {};
      const { error: updateError } = await supabase
        .from(leadsTable)
        .update({
          finalizado: false,
          status_conversa: "em_atendimento",
          dados: {
            ...dados,
            recontato_avisado_em: null,
            recontato_reaberto_em: new Date().toISOString(),
          },
        })
        .eq("id", lead.id)
        .eq("client_id", clientId);

      if (updateError) {
        console.error("[chatbot-leads] reabrir: falha ao gravar:", updateError.message);
        sendError(res, 500, "LEAD_REOPEN_FAILED", "Falha ao reabrir o lead", updateError.message);
        return;
      }

      console.log("[chatbot-leads] lead reaberto", {
        clientId,
        phone: maskPhoneForLog(phone),
        estavaFinalizado: lead.finalizado === true,
      });

      res.json({ success: true, reopened: true, wasFinalized: lead.finalizado === true });
    } catch (error) {
      console.error("[chatbot-leads] reabrir error:", error);
      sendError(res, 500, "INTERNAL_ERROR", "Internal server error", internalErrorPayloadDetails(error));
    }
  });

  app.post("/api/chatbot-test", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = normalizeTenantKey(body.clientId ?? body.client_id);
    const phone = sanitizePhone(body.phone) || "5500000000000";
    const message = normalizeString(body.message);

    if (!clientId) return sendError(res, 400, "MISSING_CLIENT_ID", "clientId obrigatório");
    if (!message) return sendError(res, 400, "MISSING_MESSAGE", "message obrigatório");

    // instanceName opcional: com ele o simulador testa o AGENTE INBOUND daquele
    // numero (prompt, modelo e SPIN da tela Inbound). Sem ele, testa o chatbot
    // do tenant, como antes.
    const instanceName = normalizeString(body.instanceName ?? body.instance) || null;
    // agentId: testa o agente pelo próprio id, sem precisar de chip vinculado
    // ("Testar antes de soltar" — criar, escrever prompt, testar, só então
    // amarrar ao chip). Tem prioridade sobre instanceName. Ao contrário de
    // instanceName (que sem casamento cai pro chatbot do tenant em silêncio),
    // um agentId que não resolve é erro do chamador — 404 sem rodar nada.
    const agentId = normalizeString(body.agentId) || null;
    // Memória do simulador vinda da tela. Com ela o motor roda em simulação e
    // não toca a tabela leads (antes: lead fantasma 5500000000000 por tenant).
    const memoria = parseSimulationState(body.simulacao);
    if (!memoria.ok) return sendError(res, 400, "INVALID_SIMULATION_STATE", memoria.problem);
    const simulationState = memoria.state;
    const isSimulation =
      simulationState !== null || body.isSimulation === true || body.noPersist === true || body.simulation === true;

    try {
      const tenantSettings = await getLeadClientN8nSettings(clientId).catch(() => null);
      const chatbotModel = tenantSettings?.chatbot_model;

      let inboundConfig = null;
      if (agentId) {
        inboundConfig = await resolveInboundAgentConfig({ supabase, clientId, agentId }).catch(() => null);
        if (!inboundConfig) {
          return sendError(res, 404, "AGENT_NOT_FOUND", "Agente não encontrado neste tenant");
        }
      } else if (instanceName) {
        inboundConfig = await resolveInboundAgentConfig({ supabase, clientId, instanceName }).catch(() => null);
      }

      // Permite testar prompt, modelo e campos SPIN diretamente no simulador antes de salvar
      const requestedLlmModel =
        (typeof body.llmModel === "string" && body.llmModel.trim()) ||
        (typeof body.model === "string" && body.model.trim()) ||
        inboundConfig?.model ||
        chatbotModel ||
        defaultLlmModel();

      const requestedPrompt =
        (typeof body.inboundPrompt === "string" && body.inboundPrompt.trim()) ||
        (typeof body.prompt === "string" && body.prompt.trim()) ||
        inboundConfig?.prompt ||
        null;

      const requestedSpinFields =
        Array.isArray(body.spinFields) && body.spinFields.length > 0
          ? body.spinFields
          : inboundConfig?.spinFields || null;
      const spinInstruction = requestedSpinFields
        ? buildSpinInstruction(requestedSpinFields)
        : "";

      // Se o usuário selecionou um modelo cujo provedor não possui chave no servidor, avisa claramente em vez de falhar silenciosamente
      if (requestedLlmModel) {
        const provider = providerOfModelId(requestedLlmModel);
        const providerStatus = getLlmProviderStatus();
        if (provider in providerStatus && !providerStatus[provider]) {
          const envVarNames = {
            gemini: "GEMINI_API_KEY (ou GOOGLE_API_KEY)",
            openai: "OPENAI_API_KEY",
            anthropic: "ANTHROPIC_API_KEY",
            groq: "GROQ_API_KEY",
          };
          return res.status(422).json({
            success: false,
            error: `Chave do provedor ${provider.toUpperCase()} não configurada`,
            reason: `O modelo "${requestedLlmModel}" está selecionado, mas a variável ${envVarNames[provider] || provider} não está configurada no servidor (EasyPanel). Como o prompt deste cliente possui mais de 7.000 tokens, os modelos da Groq recusam por limite de TPM (8.000 tokens por minuto). Adicione a variável GEMINI_API_KEY no EasyPanel para ativar o Gemini.`,
            code: "LLM_KEY_MISSING",
            provider,
          });
        }
      }

      const aiResponse = await processBatch({
        clientId,
        phone,
        messages: [{ text: message, type: "text" }],
        supabase,
        model: chatbotModel,
        promptType: "padrao",
        campaignPromptId: null,
        llmModel: requestedLlmModel,
        inboundPrompt: requestedPrompt,
        inboundSpinInstruction: spinInstruction,
        instanceName,
        companyId: inboundConfig?.companyId || null,
        instructionsConsolidated: Boolean(inboundConfig?.instructionsConsolidated || requestedPrompt),
        isSimulation,
        noPersist: isSimulation,
        simulationState,
      });

      if (!aiResponse?.mensagem) {
        // Dois motivos MUITO diferentes cabiam nesta mesma frase. Sem separar, o
        // dono lia "prompt nao configurado" quando o prompt estava certo e quem
        // falhou foi o modelo — e ia mexer no lugar errado.
        let motivo = aiResponse?.mensagemAusente
          ? "O modelo respondeu, mas sem texto na chave \"mensagem\". O prompt está configurado; a resposta é que veio fora do contrato."
          : "Prompt não configurado ou chatbot silenciado para este cliente.";

        if (aiResponse?._credencialInvalida?.length) {
          motivo = `Credencial inválida ou ausente no(s) provedor(es): ${aiResponse._credencialInvalida.join(", ")}. Verifique as chaves no EasyPanel.`;
        } else if (aiResponse?._falhaDetalhe) {
          motivo = `Falha na execução do modelo: ${aiResponse._falhaDetalhe}`;
        }

        // NUNCA retornar 502: proxies (Vercel) convertem 502 em HTML, quebrando o parsing do front e disparando fallback CORS
        return res.status(422).json({
          success: false,
          error: "Não foi possível gerar a resposta.",
          reason: motivo,
          code: aiResponse?._credencialInvalida?.length
            ? "LLM_CREDENTIAL_INVALID"
            : aiResponse?.mensagemAusente
              ? "MODEL_EMPTY_MESSAGE"
              : "CHATBOT_NOT_CONFIGURED",
          ...(aiResponse?._credencialInvalida?.length ? { provedores: aiResponse._credencialInvalida } : {}),
          detalhe: aiResponse?._falhaDetalhe || null,
        });
      }

      // A resposta saiu, mas pode nao ter sido GRAVADA. Sem este aviso, o dono ve
      // uma conversa aparentemente saudavel que reinicia sozinha no turno seguinte.
      const avisos = [];
      if (aiResponse._persistErro) {
        avisos.push(
          `A resposta foi gerada mas NÃO foi salva (${aiResponse._persistErro}). O histórico se perdeu: o próximo turno vai começar sem memória.`
        );
      }
      if (aiResponse._repetiuUltimaFala) {
        avisos.push(
          "Esta resposta é idêntica à anterior — sinal de que o histórico não chegou ao modelo."
        );
      }
      if (Array.isArray(aiResponse._credencialInvalida) && aiResponse._credencialInvalida.length > 0) {
        avisos.push(
          `Credencial inválida no provedor ${aiResponse._credencialInvalida.join(", ")}: esta resposta veio de outro provedor da escada. Troque a chave no EasyPanel.`
        );
      }

      res.json({
        success: true,
        response: aiResponse.mensagem,
        ...(avisos.length > 0 ? { avisos } : {}),
        meta: {
          classificacao: aiResponse.classificacao,
          spin_fase: aiResponse.spin_fase,
          finalizado: aiResponse.finalizado,
          nao_comercial: aiResponse.nao_comercial === true,
          motivo_nao_comercial: aiResponse.motivo_nao_comercial || null,
          agente: inboundConfig ? "inbound" : "tenant",
          dados: aiResponse.dados || {},
          contratoQuebrado: aiResponse.contratoQuebrado === true,
        },
        // Memória do próximo turno: a tela guarda e manda de volta.
        ...(simulationState ? { simulacao: { historico: aiResponse._history || [], dados: aiResponse._dados || {} } } : {}),
      });
    } catch (err) {
      console.error("[chatbot-test] Erro no simulador:", {
        clientId,
        phone,
        instanceName,
        error: err?.message || err,
      });
      const detail = err instanceof Error ? err.message : "Erro desconhecido ao simular resposta do modelo";

      // Cota estourada nao e "erro tecnico": e informacao de negocio. O dono
      // precisa saber que a IA parou por limite de plano, com o modelo e o teto,
      // para decidir se paga plano maior. Ate aqui isso chegava na tela como
      // "Failed to fetch" ou "Prompt nao configurado".
      if (err?.code === "LLM_QUOTA_EXCEEDED") {
        return res.status(429).json({
          success: false,
          error: "Cota de IA esgotada",
          reason: detail,
          code: "LLM_QUOTA_EXCEEDED",
          quota: {
            modelo: err.modelo ?? null,
            limiteTpm: err.limiteTpm ?? null,
            usadoTpm: err.usadoTpm ?? null,
            esperarSegundos: err.esperarSegundos ?? null,
          },
        });
      }

      // Retorna 422 em vez de 502 para evitar que Vercel intercepte e devolva HTML 502
      res.status(422).json({
        success: false,
        error: `Falha ao processar resposta do modelo: ${detail}`,
        reason: detail,
        code: "CHATBOT_TEST_FAILED",
      });
    }
  });

  /**
   * POST /api/chatbot/voice-preview
   * Gera uma amostra de áudio (síntese TTS) com a voz e velocidade especificadas
   * para permitir teste no painel antes de salvar as configurações.
   */
  app.post("/api/chatbot/voice-preview", requireFirebaseAuth, async (req, res) => {
    try {
      const { voice = "nova", speed = 1.0, text } = req.body || {};
      const sampleText = text && typeof text === "string" && text.trim()
        ? text.trim()
        : "Olá! Sou o assistente virtual da sua empresa. Como posso te ajudar hoje?";

      const speech = await generateSpeechAudio({
        text: sampleText,
        voice,
        speed,
      });

      if (!speech?.base64) {
        return res.status(502).json({
          success: false,
          error: "Não foi possível sintetizar a prévia de voz.",
        });
      }

      return res.json({
        success: true,
        audioBase64: speech.base64,
        mimetype: speech.mimetype,
        format: speech.format,
      });
    } catch (err) {
      console.error("[chatbot-voice-preview] Erro ao gerar prévia de áudio:", err.message);
      return res.status(500).json({
        success: false,
        error: "Falha interna ao gerar prévia de áudio.",
        reason: err.message,
      });
    }
  });

  /**
   * GET /api/hardcoded-chat-leads
   * Lista leads do chatbot hardcoded para o Kanban
   * Deriva o status a partir dos FATOS observados em lead_messages:
   * - Finalizados: finalizado = true ou status_conversa = 'finalizado'
   * - Em Atendimento: não finalizado E existe ao menos 1 mensagem do lead (inbound)
   * - Aguardando Resposta: não finalizado E existe mensagem nossa (outbound) E nenhuma do lead
   * - Ignorado (não aparece): nenhuma mensagem em nenhuma direção
   */
  app.get("/api/hardcoded-chat-leads", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;

    const clientId = normalizeTenantKey(req.query.clientId ?? req.query.client_id);
    const statusFilter = req.query.status || null; // em_atendimento | finalizado | aguardando_usuario | all

    if (!clientId) {
      sendError(res, 400, "INVALID_QUERY", "Missing clientId");
      return;
    }

    try {
      const leadsTable = leadsTableName(clientId);
      let rows = [];

      if (pgDatabasePool) {
        const queryText = `
          WITH message_stats AS (
            SELECT
              ${SQL_CANONICAL_PHONE("phone")} as canonical_phone,
              COUNT(*) FILTER (WHERE direction = 'outbound') as outbound_count,
              COUNT(*) FILTER (WHERE direction = 'inbound') as inbound_count,
              MAX(COALESCE(message_timestamp, delivered_at, created_at)) as last_message_at
            FROM public.lead_messages
            WHERE client_id = $1 AND phone NOT LIKE '%@g.us'
            GROUP BY ${SQL_CANONICAL_PHONE("phone")}
          ),
          latest_msg AS (
            SELECT DISTINCT ON (${SQL_CANONICAL_PHONE("phone")})
              ${SQL_CANONICAL_PHONE("phone")} as canonical_phone,
              message_text,
              direction,
              COALESCE(message_timestamp, delivered_at, created_at) as effective_timestamp
            FROM public.lead_messages
            WHERE client_id = $1 AND phone NOT LIKE '%@g.us'
            ORDER BY ${SQL_CANONICAL_PHONE("phone")}, COALESCE(message_timestamp, delivered_at, created_at) DESC NULLS LAST, id DESC
          )
          SELECT
            l.id,
            l.telefone,
            l.nome,
            l.status_conversa,
            l.finalizado,
            l.dados,
            COALESCE(l.mensagem, lm.message_text) as mensagem,
            l.lead_temperature,
            l.spin_fase,
            l.qualificacao,
            l.lead_score,
            l.created_at,
            COALESCE(ms.last_message_at, l.updated_at, l.created_at) as updated_at,
            l.lead_origin,
            l.source_campaign_id,
            l.source_campaign_name,
            l.lead_source,
            COALESCE(ms.outbound_count, 0)::integer as outbound_count,
            COALESCE(ms.inbound_count, 0)::integer as inbound_count
          FROM public."${leadsTable}" l
          LEFT JOIN message_stats ms ON ms.canonical_phone = ${SQL_CANONICAL_PHONE("l.telefone")}
          LEFT JOIN latest_msg lm ON lm.canonical_phone = ${SQL_CANONICAL_PHONE("l.telefone")}
          WHERE l.client_id = $1
            AND l.telefone IS NOT NULL
            AND (
              l.finalizado = true
              OR l.status_conversa = 'finalizado'
              OR COALESCE(ms.outbound_count, 0) > 0
              OR COALESCE(ms.inbound_count, 0) > 0
            )
          ORDER BY COALESCE(ms.last_message_at, l.updated_at, l.created_at) DESC NULLS LAST;
        `;
        const result = await pgDatabasePool.query(queryText, [clientId]);
        rows = result.rows || [];
      } else {
        const { data, error } = await supabase
          .from(leadsTable)
          .select("id, telefone, nome, status_conversa, finalizado, dados, mensagem, lead_temperature, spin_fase, qualificacao, lead_score, created_at, updated_at, lead_origin, source_campaign_id, source_campaign_name, lead_source")
          .eq("client_id", clientId);
        if (error) throw error;
        rows = data || [];
      }

      let divergenceCount = 0;
      const isDebugDivergences = process.env.DEBUG_KANBAN_DIVERGENCES === "true" || process.env.DEBUG_KANBAN_DIVERGENCES === "1";

      const allLeads = rows
        .map((row) => {
          const finalizado = Boolean(row.finalizado || row.status_conversa === "finalizado");
          const outboundCount = Number(row.outbound_count ?? (row.mensagem ? 1 : 0));
          const inboundCount = Number(row.inbound_count ?? 0);

          let derivedStatus = null;
          if (finalizado) {
            derivedStatus = "finalizado";
          } else if (inboundCount > 0) {
            derivedStatus = "em_atendimento";
          } else if (outboundCount > 0) {
            derivedStatus = "aguardando_usuario";
          } else if (row.status_conversa === "aguardando_usuario" || row.status_conversa === "em_atendimento") {
            derivedStatus = row.status_conversa;
          }

          if (!derivedStatus) {
            return null;
          }

          if (row.status_conversa && row.status_conversa !== derivedStatus) {
            divergenceCount++;
            if (isDebugDivergences) {
              console.warn(
                `[chatbot-kanban] Divergência detectada para lead ${row.id || "sem-id"} (${row.telefone}): status_conversa no banco = '${row.status_conversa}', fato derivado = '${derivedStatus}' (outbound=${outboundCount}, inbound=${inboundCount})`
              );
            }
          }

          const dados = typeof row.dados === "object" && row.dados !== null ? row.dados : {};
          const { _currentStepId, ...collectedData } = dados;

          return {
            id: row.id || `msg-${row.telefone}`,
            telefone: row.telefone,
            nome: row.nome || null,
            statusConversa: derivedStatus,
            finalizado,
            currentStepId: _currentStepId || null,
            collectedData,
            mensagem: row.mensagem || null,
            leadTemperature: row.lead_temperature || null,
            spinFase: row.spin_fase || null,
            qualificacao: row.qualificacao || null,
            leadScore: row.lead_score || null,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            leadOrigin: row.lead_origin || null,
            sourceCampaignId: row.source_campaign_id || null,
            sourceCampaignName: row.source_campaign_name || null,
            leadSource: row.lead_source || null,
          };
        })
        .filter(Boolean);

      const previousDivergenceCount = lastKanbanDivergenceByTenant.get(clientId);
      if (divergenceCount > 0 && divergenceCount !== previousDivergenceCount) {
        lastKanbanDivergenceByTenant.set(clientId, divergenceCount);
        console.info(`[chatbot-kanban] ${divergenceCount} divergências status_conversa vs fato derivado (${clientId})`);
      } else if (divergenceCount === 0 && previousDivergenceCount !== undefined && previousDivergenceCount !== 0) {
        lastKanbanDivergenceByTenant.set(clientId, 0);
        console.info(`[chatbot-kanban] 0 divergências status_conversa vs fato derivado (${clientId})`);
      }

      const filteredLeads = (statusFilter && statusFilter !== "all")
        ? allLeads.filter((l) => l.statusConversa === statusFilter)
        : allLeads;

      const kanban = {
        aguardando_usuario: allLeads.filter((l) => l.statusConversa === "aguardando_usuario"),
        em_atendimento: allLeads.filter((l) => l.statusConversa === "em_atendimento"),
        finalizado: allLeads.filter((l) => l.statusConversa === "finalizado"),
        total: allLeads.length,
      };

      res.json({ success: true, leads: filteredLeads, kanban });
    } catch (err) {
      console.error("[hardcoded-chat-leads] Error:", err);
      sendError(res, 500, "SERVER_ERROR", err.message);
    }
  });
  /**
   * POST /api/hardcoded-chat-extract
   * Extrai briefing de uma conversa finalizada
   * Útil para recuperar briefing de leads antigos
   */
  app.post("/api/hardcoded-chat-extract", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = normalizeTenantKey(body.clientId ?? body.client_id);
    const phone = sanitizePhone(body.phone ?? body.telefone);

    if (!clientId || !phone) {
      sendError(res, 400, "INVALID_BODY", "Missing clientId or phone");
      return;
    }
    if (!resolveAuthorizedClientId(req, res, clientId)) return;

    try {
      // Buscar conversa mais recente
      const phoneVariants = buildPhoneLookupVariants(phone);
      const { data: conversation, error } = await supabase
        .from(leadsTableName(clientId))
        .select("*")
        .eq("client_id", clientId)
        .in("telefone", phoneVariants.length > 0 ? phoneVariants : [phone])
        .eq("finalizado", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .single();

      if (error || !conversation) {
        sendError(res, 404, "NOT_FOUND", "No completed conversation found");
        return;
      }

      const parsedHistory = parseStoredHistorico(conversation.historico);
      const aiBriefing = await extractBriefingWithAI({
        supabase,
        clientId,
        phone,
        history: parsedHistory || [],
        collectedData: conversation.dados,
        classificacao: conversation.status,
      });

      if (!aiBriefing) {
        return sendError(res, 500, "BRIEFING_UNAVAILABLE", "Prompt 'extrato' não configurado ou IA indisponível");
      }

      res.json({ success: true, conversationId: conversation.id, briefing: aiBriefing, source: "ai" });
    } catch (error) {
      console.error("[hardcoded-extract] Error:", error);
      sendError(res, 500, "INTERNAL_ERROR", "Internal server error", internalErrorPayloadDetails(error));
    }
  });
}
