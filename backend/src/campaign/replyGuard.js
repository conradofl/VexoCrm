// Trava do envio automático que a resposta do lead libera (etapa "depois da resposta") e da fila que inicia o próximo
// lead quando uma sequência termina.
//
// Caso real (02/12/2026, GD, "GANHO DE SEGUIDORES – GD 1"): campanha de 06/11 com os lotes PAUSADOS e o chip do lote
// APAGADO continuou mandando a etapa 2 pelo número do Caio. O gatilho foi o robô de fatura da HS Consórcios (mensagem
// de modelo do WhatsApp oficial), 26 dias depois do passo 1. A única trava existente comparava o estado da campanha com
// "pausada", palavra que o banco nunca usa (o banco usa "active", "paused", "cancelled"...), então nada barrava.
//
// Regras (funções puras, testadas em test/campaignReplyGuard.test.js):
//  1. campanha ENCERRADA (cancelada ou arquivada) não envia;
//  2. (removida em 02/12/2026, ver abaixo) lote pausado ou cancelado NÃO barra mais;
//  3. lote cujo chip não existe mais não envia ("sem chip");
//  4. resposta que chega mais de REPLY_MAX_AGE_DAYS depois do passo 1 não libera etapa;
//  5. mensagem de robô (modelo do WhatsApp oficial, botões, resposta automática, boleto, cobrança) não conta como
//     resposta.

export const REPLY_MAX_AGE_DAYS = 7;

//
// PAUSAR x ENCERRAR (02/12/2026, tarde, Advocacia Almeida, "Terço de férias - Servidor Público - 3"): com as regras 1 e 2
// valendo para "pausada" e para lote parado, a Rose Mary recebeu a abertura às 14:29, a equipe pausou a campanha para
// mexer no intervalo (lotes antigos cancelados, novos criados pausados) e o "Sim" dela às 15:48 não liberou a etapa 2.
// Lote pausa sozinho por cota do chip, fim da janela ou chip caído, e editar a campanha cancela lotes: a etapa de quem JÁ
// está na conversa não pode depender disso. Regra desde então:
//  - PAUSAR (campanha "paused", lote pausado/cancelado) para as ABERTURAS (passo 1 para gente nova, fila do próximo lead);
//    quem já recebeu a abertura e responde dentro de REPLY_MAX_AGE_DAYS recebe a etapa seguinte;
//  - ENCERRAR (campanha "cancelled") ou ARQUIVAR para tudo, inclusive a etapa depois da resposta.
// O caso da GD 1 continua barrado pelas regras 3, 4 e 5 (chip apagado, 26 dias, robô de fatura).

const CAMPAIGN_STOPPED = new Set(["paused", "pausada", "cancelled", "cancelada", "archived", "arquivada", "failed"]);
const CAMPAIGN_ENDED = new Set(["cancelled", "cancelada", "archived", "arquivada"]);
const LOT_STOPPED = new Set(["paused", "pausado", "pausada", "cancelled", "cancelado", "cancelada"]);
const LOT_LIVE = new Set(["scheduled", "running", "processing"]);

const norm = (v) => String(v ?? "").trim().toLowerCase();

/** Campanha em estado que não pode ABRIR conversa nova (passo 1, fila do próximo lead). Pausada entra aqui. */
export function isCampaignStopped(status) {
  return CAMPAIGN_STOPPED.has(norm(status));
}

/** Campanha encerrada ou arquivada: nem a etapa depois da resposta sai. Pausada NÃO entra aqui. */
export function isCampaignEnded(status) {
  return CAMPAIGN_ENDED.has(norm(status));
}

/** Lote em estado que não pode enviar ABERTURA. Não barra a etapa depois da resposta (ver PAUSAR x ENCERRAR). */
export function isLotStopped(status) {
  return LOT_STOPPED.has(norm(status));
}

/**
 * A fila só pode iniciar lead novo se a campanha não tem lotes (campanha antiga, só fila) ou se ainda tem lote vivo
 * (agendado ou rodando). Com todos os lotes pausados, cancelados ou concluídos, quem manda é o lote: a fila não inventa
 * envio frio por fora (GD 1 mandou 3 mensagens frias em 26/11 com 9 lotes pausados e 1 concluído).
 */
export function queueAllowedByLots(lotStatuses) {
  const list = Array.isArray(lotStatuses) ? lotStatuses : [];
  if (list.length === 0) return true;
  return list.some((s) => LOT_LIVE.has(norm(s)));
}

// Tipos de mensagem que só empresa com WhatsApp oficial ou robô manda.
const AUTOMATED_MESSAGE_TYPES = new Set([
  "templatemessage",
  "hydratedtemplate",
  "hydratedfourrowtemplate",
  "interactivemessage",
  "buttonsmessage",
  "listmessage",
  "productmessage",
  "ordermessage",
  "paymentinvitemessage",
  "requestpaymentmessage",
]);

// Frases de robô, resposta automática e cobrança. Conferidas nos gatilhos reais da GD 1 (HS Consórcios, Serasa,
// Coopacredi). Gente respondendo "oi, tudo bem" não bate em nenhuma.
const AUTOMATED_TEXT_PATTERNS = [
  /canal oficial/i,
  /linha digit[aá]vel/i,
  /c[oó]digo de barras\s*:/i,
  /envio de (sua |seu )?(fatura|boleto)/i,
  /segue (o |a )?(seu |sua )?(boleto|fatura)/i,
  /vencimento\s*:/i,
  /\bdescadastrar\b/i,
  /mensagem autom[aá]tica/i,
  /resposta autom[aá]tica/i,
  /n[aã]o responda (a )?esta mensagem/i,
  /esta mensagem [eé] autom[aá]tica/i,
  /estou em atendimento.{0,80}(central|atender)/i,
  /no momento n[aã]o (estamos|podemos) (dispon[ií]veis|atender)/i,
  /fora do (nosso )?hor[aá]rio de atendimento/i,
  /nosso hor[aá]rio de atendimento/i,
  /d[ií]vida vinculada ao seu cpf/i,
  /limpa nome/i,
  /\bprotocolo\s*(n[ºo°.]|:|#)/i,
  /digite (o )?n[uú]mero da op[cç][aã]o/i,
];

/**
 * A mensagem que chegou é de robô? messageType/rawType vem do Evolution (data.messageType); texto é o que foi lido.
 */
export function isAutomatedInbound({ messageType, rawType, text } = {}) {
  for (const t of [messageType, rawType]) {
    if (AUTOMATED_MESSAGE_TYPES.has(norm(t))) return true;
  }
  const body = String(text ?? "");
  if (!body.trim()) return false;
  return AUTOMATED_TEXT_PATTERNS.some((re) => re.test(body));
}

/** Tipo e texto da mensagem que chegou, a partir do corpo do webhook do Evolution (ou do replyPayload montado). */
export function readInboundShape(payload = {}) {
  const data = payload?.data && typeof payload.data === "object" ? payload.data : {};
  const message = data?.message && typeof data.message === "object" ? data.message : {};
  const messageType = data.messageType || payload.messageType || null;
  const firstKey = Object.keys(message).find((k) => k !== "messageContextInfo") || null;
  const rawType = payload.rawType || firstKey || null;
  const text =
    (typeof payload.message === "string" ? payload.message : "") ||
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.templateMessage?.hydratedTemplate?.hydratedContentText ||
    message.templateMessage?.hydratedFourRowTemplate?.hydratedContentText ||
    message.buttonsMessage?.contentText ||
    message.interactiveMessage?.body?.text ||
    "";
  return { messageType, rawType, text };
}

const toMs = (v) => {
  const t = Date.parse(v ?? "");
  return Number.isFinite(t) ? t : null;
};

/**
 * Quando o passo 1 saiu para este lead (melhor estimativa a partir do progresso). Usa o MAIS ANTIGO dos carimbos de
 * início; sem carimbo de início, o updatedAt (que, enquanto o lead espera, é a hora do último envio).
 */
export function progressStartedAtMs(progress = {}) {
  const starts = [progress.startedAt, progress.dispatchedAt, progress.sentAt, progress.firstSentAt]
    .map(toMs)
    .filter((v) => v !== null);
  if (starts.length > 0) return Math.min(...starts);
  return toMs(progress.updatedAt) ?? toMs(progress.claimedAt);
}

/** A resposta chegou tarde demais para liberar a etapa? Sem carimbo nenhum: não barra (comportamento antigo). */
export function isReplyTooOld(progress, nowMs = Date.now(), maxAgeDays = REPLY_MAX_AGE_DAYS) {
  const started = progressStartedAtMs(progress || {});
  if (started === null) return false;
  return nowMs - started > maxAgeDays * 24 * 60 * 60 * 1000;
}

/**
 * Decide se a resposta pode liberar a próxima etapa. Devolve { allowed: true } ou { allowed: false, reason }.
 * lot: { status, evolution_instance_id } do lote que mandou o passo 1 (ou null).
 * lotChipExists: false quando o chip do lote foi apagado; null/undefined quando não deu para saber (não barra).
 */
export function evaluateReplyContinuation({ campaign, lot = null, lotChipExists = null, progress = {}, inbound = {}, nowMs = Date.now() }) {
  if (isCampaignEnded(campaign?.status)) return { allowed: false, reason: "campaign_ended" };
  if (lot && lot.evolution_instance_id && lotChipExists === false) return { allowed: false, reason: "lot_chip_missing" };
  if (isReplyTooOld(progress, nowMs)) return { allowed: false, reason: "reply_too_old" };
  if (isAutomatedInbound(inbound)) return { allowed: false, reason: "automated_inbound" };
  return { allowed: true };
}
