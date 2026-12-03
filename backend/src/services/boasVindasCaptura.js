// Boas-vindas de quem preenche formulário de produto (03/12/2026).
//
// O lead que chega pela porta pública de captura com um formulário de produto (CAPTURE_FORMS[*].boasVindas) entra na
// campanha "Boas-vindas · <produto>" do próprio motor de campanhas (campaigns + campaign_dispatches, o agendador de
// lotes). Nada de agendador novo: a sequência (texto, link, mídia, intervalos) é a Jornada da campanha, editada na tela.
//
// Inscrever = duas escritas:
//   1. o telefone entra na planilha de origem da campanha (lead_import_items), uma vez só por planilha;
//   2. um lote "Boas-vindas automática" fica agendado para agora (ou reaproveita o que já está esperando).
// O motor faz o resto: janela de envio, cota do chip (passou da cota, o lote pausa e retoma sozinho no dia seguinte),
// opt-out, quem já recebeu nesta campanha, e para a sequência do lead que respondeu (dispatchOptions.stopOnLeadReply).
//
// Interruptor: só inscreve se existir UMA campanha com o nome do produto, ATIVA, cujo chip seja o do formulário (Zap
// Vendas). Pausada, rascunho, arquivada, chip diferente, sem planilha própria: o lead continua salvo, nada é enviado e o
// motivo sai no log "[boasVindas]". Falha aqui nunca derruba a captura.
import { toCanonicalPhone, phoneSpellingsOf } from "./canonicalPhone.js";
import { parseEvolutionWebhookEndpoint } from "./evolution.js";
import { maskPhoneForLog } from "./tenant.js";
import { isAutoResumablePause } from "./pauseReason.js";

/** Nome da campanha de cada produto. A campanha é criada na tela (ou pelo agente de rascunho) com este nome exato. */
// O Kit tem campanha própria: a Jornada dele leva o link do Kit Madrugada logo depois do texto.
export const BOAS_VINDAS_CAMPANHAS = Object.freeze({
  "turno-zero-kit": "Boas-vindas · Turno Zero Kit",
  "turno-zero": "Boas-vindas · Turno Zero",
  "agenda-cheia": "Boas-vindas · Agenda Cheia",
  painel: "Boas-vindas · Painel",
});

/** Nome dos lotes criados aqui. Só lote com este nome (e a marca stopOnLeadReply) é reaproveitado. */
export const BOAS_VINDAS_LOTE_NOME = "Boas-vindas automática";

/** Opções gravadas no lote: a sequência do lead para quando ele responde. */
export const BOAS_VINDAS_DISPATCH_OPTIONS = Object.freeze({ stopOnLeadReply: true });

const nada = (motivo, extra = {}) => ({ inscrito: false, motivo, ...extra });

function chipIdsDaCampanha(analyticsMeta) {
  const opcoes = analyticsMeta?.dispatchOptions && typeof analyticsMeta.dispatchOptions === "object" ? analyticsMeta.dispatchOptions : {};
  const ids = new Set();
  if (Array.isArray(opcoes.dispatchChipIds)) {
    for (const id of opcoes.dispatchChipIds) if (id) ids.add(String(id).trim().toLowerCase());
  }
  if (opcoes.evolutionInstanceId) ids.add(String(opcoes.evolutionInstanceId).trim().toLowerCase());
  return [...ids].filter(Boolean);
}

function planilhaUnicaDaCampanha(campaign) {
  const meta = campaign?.analytics_meta || {};
  if (meta.importSource === "__crm__" || meta.importSource === "__all__") return null;
  if (Array.isArray(meta.importIds) && meta.importIds.length > 0) {
    return meta.importIds.length === 1 ? String(meta.importIds[0]) : null;
  }
  const unica = String(campaign?.import_id || "").trim();
  return unica && unica !== "__crm__" && unica !== "__all__" && !unica.includes(",") ? unica : null;
}

/**
 * Inscreve o lead na boas-vindas do produto do formulário.
 * @param {import("pg").Pool} pool
 * @param {{ clientId: string, phone: string, fullName?: string|null, email?: string|null, form: object|null, now?: Date }} params
 * @returns {Promise<{ inscrito: boolean, motivo: string, campanhaId?: string, loteId?: string, loteNovo?: boolean }>}
 */
export async function inscreverNaBoasVindas(pool, { clientId, phone, fullName = null, email = null, form, now = new Date() }) {
  const boasVindas = form?.boasVindas;
  if (!boasVindas) return nada("formulario_sem_boas_vindas");
  if (!pool) return nada("sem_banco");

  const nomeCampanha = BOAS_VINDAS_CAMPANHAS[boasVindas.produto];
  if (!nomeCampanha) return nada("produto_desconhecido");

  const telefone = toCanonicalPhone(phone);
  if (!telefone) return nada("telefone_invalido");

  // 1. Interruptor: a campanha do produto existe, é uma só e está ATIVA.
  const { rows: campanhas } = await pool.query(
    `SELECT id, name, status, import_id, analytics_meta
       FROM public.campaigns
      WHERE client_id = $1 AND name = $2 AND archived_at IS NULL
      ORDER BY created_at DESC`,
    [clientId, nomeCampanha]
  );
  if (campanhas.length === 0) return nada("campanha_nao_criada");
  const ativas = campanhas.filter((c) => String(c.status || "").trim().toLowerCase() === "active");
  if (ativas.length === 0) return nada("campanha_desligada");
  if (ativas.length > 1) return nada("campanha_duplicada");
  const campanha = ativas[0];

  // 2. Chip: todos os chips configurados na campanha têm de ser o chip do formulário (Zap Vendas).
  const chipIds = chipIdsDaCampanha(campanha.analytics_meta);
  if (chipIds.length === 0) return nada("campanha_sem_chip", { campanhaId: campanha.id });
  const { rows: chips } = await pool.query(
    `SELECT id, dispatch_webhook_url, active
       FROM public.lead_client_evolution_instances
      WHERE client_id = $1 AND lower(id::text) = ANY($2::text[])`,
    [clientId, chipIds]
  );
  const chipsCertos = chips.filter(
    (c) => c.active !== false && parseEvolutionWebhookEndpoint(c.dispatch_webhook_url)?.instance === boasVindas.chip
  );
  if (chips.length !== chipIds.length || chipsCertos.length !== chipIds.length) {
    return nada("chip_da_campanha_nao_e_o_do_formulario", { campanhaId: campanha.id });
  }
  const chipDoLote = chipsCertos[0].id;

  // 3. Planilha própria: uma só, da mesma empresa. Tudo o que estiver nela recebe a boas-vindas.
  const planilhaId = planilhaUnicaDaCampanha(campanha);
  if (!planilhaId) return nada("campanha_sem_planilha_propria", { campanhaId: campanha.id });
  const { rows: planilhas } = await pool.query(
    `SELECT id FROM public.lead_imports WHERE id::text = $1 AND client_id = $2`,
    [planilhaId, clientId]
  );
  if (planilhas.length === 0) return nada("planilha_de_outra_empresa_ou_apagada", { campanhaId: campanha.id });

  // 4. O telefone entra na planilha uma vez só. Já estava: já foi inscrito antes (o motor não repete por campanha).
  const dados = {
    nome: fullName || "",
    telefone,
    email: email || null,
    origem: "formulario",
    formulario: form.key || null,
  };
  const { rows: itens } = await pool.query(
    `INSERT INTO public.lead_import_items
       (import_id, client_id, row_number, telefone, lead_id, imported, skip_reason, raw_data, normalized_data)
     SELECT $1::uuid, $2::text,
            COALESCE((SELECT MAX(row_number) FROM public.lead_import_items WHERE import_id = $1::uuid), 1) + 1,
            $3::text, NULL, true, NULL, $4::jsonb, $4::jsonb
      WHERE NOT EXISTS (
        SELECT 1 FROM public.lead_import_items WHERE import_id = $1::uuid AND telefone = ANY($5::text[])
      )
     RETURNING id`,
    [planilhaId, clientId, telefone, JSON.stringify(dados), phoneSpellingsOf(telefone)]
  );
  if (itens.length === 0) return nada("ja_inscrito", { campanhaId: campanha.id });

  // 5. Lote: reaproveita o lote automático que ainda vai rodar (agendado, ou pausado por janela/cota, que volta sozinho).
  // O público do lote é montado na hora de rodar, então o lead novo já entra nele. Lote rodando não vê o lead novo:
  // nasce outro, e a trava de chip faz os dois saírem um depois do outro.
  const { rows: lotes } = await pool.query(
    `SELECT id, status, error_message
       FROM public.campaign_dispatches
      WHERE campaign_id = $1 AND client_id = $2 AND name = $3
        AND status IN ('scheduled', 'paused')
        AND dispatch_options->>'stopOnLeadReply' = 'true'
      ORDER BY created_at DESC`,
    [campanha.id, clientId, BOAS_VINDAS_LOTE_NOME]
  );
  const esperando = lotes.find((l) => l.status === "scheduled" || isAutoResumablePause(l));
  if (esperando) {
    return { inscrito: true, motivo: "lote_existente", campanhaId: campanha.id, loteId: esperando.id, loteNovo: false };
  }

  const { rows: novo } = await pool.query(
    `INSERT INTO public.campaign_dispatches
       (campaign_id, client_id, name, steps, dispatch_options, trigger_type, scheduled_at, evolution_instance_id, status,
        limit_per_run, "offset", target_count)
     VALUES ($1, $2, $3, '[]'::jsonb, $4::jsonb, 'scheduled', $5, $6, 'scheduled', NULL, 0, NULL)
     RETURNING id`,
    [campanha.id, clientId, BOAS_VINDAS_LOTE_NOME, JSON.stringify(BOAS_VINDAS_DISPATCH_OPTIONS), now.toISOString(), chipDoLote]
  );
  return { inscrito: true, motivo: "lote_novo", campanhaId: campanha.id, loteId: novo[0]?.id || null, loteNovo: true };
}

/** Versão para a rota: nunca lança, sempre loga uma linha com o desfecho. */
export async function inscreverNaBoasVindasComLog(pool, params) {
  const alvo = `${maskPhoneForLog(params?.phone)} (${params?.form?.key || "sem formulário"})`;
  try {
    const r = await inscreverNaBoasVindas(pool, params);
    if (r.inscrito) {
      console.log(`[boasVindas] ${alvo} inscrito na campanha ${r.campanhaId}, lote ${r.loteId} (${r.motivo})`);
    } else {
      console.warn(`[boasVindas] ${alvo} NÃO inscrito: ${r.motivo}. Lead salvo, nada enviado.`);
    }
    return r;
  } catch (err) {
    console.error(`[boasVindas] ${alvo} falha ao inscrever; lead salvo, nada enviado:`, err?.message || err);
    return nada("erro", { erro: err?.message || String(err) });
  }
}
