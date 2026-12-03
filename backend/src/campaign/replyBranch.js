// Ramos por resposta (Jornada, 03/12/2026) — fase R2: funcoes puras, sem banco e sem envio.
//
// O passo que oferece opcoes ("1. Sim / 2. Nao") guarda em `step.reply` para onde cada opcao leva
// (campaign-outbound.js, normalizeStepBranching). Aqui so se decide, a partir do texto que o lead mandou,
// QUAL opcao ele escolheu, ou se ele disse "outra coisa". O motor passa a usar isso na fase R3.
//
// Regras (decididas com o Conrado em 03/12):
// - Na duvida, "outra coisa" (vai para a IA ou para Conversas). Nunca chutar uma opcao: "Nao" encerra a campanha
//   para a pessoa.
// - "Nao" encerra SO esta campanha (fim "close", motivo sem_interesse); frase de opt-out explicita continua sendo
//   tratada antes, pelo optOutCapture, para a empresa inteira.
// - Depois de "outra coisa" (lead conversando), so volta ao ramo se a mensagem INTEIRA for o numero da opcao ("1"):
//   um "sim" solto pode ser resposta a uma pergunta da IA.

/** minusculas, sem acento, sem pontuacao nas pontas, espacos simples. */
export function normalizeReplyText(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ")
    .replace(/[“”"'`´]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s.,;:!?¡¿()\-–—*_~]+|[\s.,;:!?¡¿()\-–—*_~]+$/g, "")
    .trim();
}

// Palavras que, sozinhas ou abrindo uma mensagem curta, querem dizer sim / nao.
const YES_WORDS = ["sim", "s", "claro", "quero", "pode", "pode ser", "ok", "okay", "isso", "com certeza", "certeza", "bora", "vamos", "tenho interesse", "tenho", "aceito", "positivo", "uhum", "aham", "yes"];
const NO_WORDS = ["nao", "n", "nao quero", "nao obrigado", "nao obrigada", "agora nao", "dispenso", "sem interesse", "nao tenho interesse", "negativo", "no"];
// Comecam igual a sim/nao mas NAO decidem nada: vao para "outra coisa".
const AMBIGUOUS = ["nao sei", "sim mas", "sim porem", "nao entendi", "nao sei ainda", "talvez", "depende", "nao agora mas", "pode ser que", "nao lembro", "sim e nao", "claro que nao", "pode nao"];

const MAX_WORDS_FOR_PREFIX = 3;

function wordsOf(text) {
  return text ? text.split(" ") : [];
}

function isAmbiguous(norm) {
  const t = norm.replace(/[.,;:!?]/g, "").replace(/\s+/g, " ").trim();
  return AMBIGUOUS.some((a) => t === a || t.startsWith(`${a} `));
}

/** Vocabulario de uma opcao: rotulo + apelidos + (se o rotulo comecar com sim/nao) as palavras de sim/nao. */
export function optionVocabulary(option) {
  const base = [option?.label, ...(Array.isArray(option?.aliases) ? option.aliases : [])].map(normalizeReplyText).filter(Boolean);
  const vocab = new Set(base.map((w) => w.replace(/[.,;:!?]/g, "").replace(/\s+/g, " ")));
  const first = (normalizeReplyText(option?.label).split(/[\s,.;:!?]+/)[0] || "").trim();
  if (first === "sim" || base.includes("sim")) YES_WORDS.forEach((w) => vocab.add(w));
  if (first === "nao" || base.includes("nao")) NO_WORDS.forEach((w) => vocab.add(w));
  return vocab;
}

/** O texto curto confirma esta opcao: e uma palavra dela ou comeca com uma. */
function speaksFor(option, text) {
  const t = text.replace(/[.,;:!?]/g, "").replace(/\s+/g, " ").trim();
  for (const w of optionVocabulary(option)) {
    if (t === w || t.startsWith(`${w} `)) return true;
  }
  return false;
}

/**
 * Qual opcao o lead escolheu.
 * @param {Array<{id:string, number:number, label:string, aliases?:string[]}>} options
 * @param {string} text texto que o lead mandou
 * @param {{ buttonId?: string|null, numberOnly?: boolean }} [ctx]
 *   buttonId: id do botao de resposta, se o WhatsApp mandou um. numberOnly: so aceita a mensagem inteira igual ao
 *   numero (lead que ja estava conversando).
 * @returns {{ option: object|null, how: "button"|"number"|"word"|"prefix"|null }}
 */
export function matchReplyOption(options, text, ctx = {}) {
  const list = Array.isArray(options) ? options.filter(Boolean) : [];
  const none = { option: null, how: null };
  if (list.length === 0) return none;

  if (ctx.buttonId) {
    const byButton = list.find((o) => o.id === ctx.buttonId);
    if (byButton) return { option: byButton, how: "button" };
  }

  const norm = normalizeReplyText(text);
  if (!norm) return none;

  // 1) Numero: "1", "1.", "1)", "1 - sim", "opcao 1". O resto, se houver, tem que ser curto e nao contradizer.
  const num = norm.match(/^(?:opcao|opção|op|n|numero|nº)?\s*(\d{1,2})(?:\s*[.)\-:ºo°]+)?(?:\s+(.*))?$/);
  if (num) {
    const n = Number.parseInt(num[1], 10);
    const rest = (num[2] || "").trim();
    const opt = list.find((o) => Number(o.number) === n);
    if (opt) {
      if (ctx.numberOnly) return rest ? none : { option: opt, how: "number" };
      if (!rest) return { option: opt, how: "number" };
      // Numero com palavras depois so vale se as palavras CONFIRMAM a propria opcao ("1 sim", "2 nao quero").
      // "2 filhos" ou "1 - nao" (com 1 = Sim) ficam como "outra coisa".
      if (wordsOf(rest).length <= MAX_WORDS_FOR_PREFIX && !isAmbiguous(rest) && speaksFor(opt, rest)) {
        return { option: opt, how: "number" };
      }
      return none;
    }
  }
  if (ctx.numberOnly) return none;

  if (isAmbiguous(norm)) return none;

  // 2) Mensagem inteira igual ao rotulo, a um apelido ou a uma palavra de sim/nao.
  const flat = norm.replace(/[.,;:!?]/g, "").replace(/\s+/g, " ").trim();
  const exact = list.filter((o) => optionVocabulary(o).has(flat));
  if (exact.length === 1) return { option: exact[0], how: "word" };
  if (exact.length > 1) return none;

  // 3) Mensagem curta que COMECA com uma palavra da opcao: "sim quero", "nao obrigado viu".
  const words = wordsOf(flat);
  if (words.length > MAX_WORDS_FOR_PREFIX) return none;
  const prefixed = list.filter((o) => {
    for (const w of optionVocabulary(o)) {
      if (flat.startsWith(`${w} `)) return true;
    }
    return false;
  });
  if (prefixed.length === 1) return { option: prefixed[0], how: "prefix" };
  return none;
}

/**
 * Para onde a resposta leva, olhando o passo que fez a pergunta.
 * @param {object} step passo normalizado (com `reply`, se tiver ramos)
 * @param {string} text texto do lead
 * @param {{ buttonId?: string|null, conversando?: boolean }} [ctx]
 * @returns {{ kind: "linear" } | { kind: "option", option: object, goTo: string|null, end: string|null, how: string }
 *   | { kind: "other" }}
 *   linear = passo sem ramos (o motor segue como hoje); other = "outra coisa" (IA de atendimento ou Conversas).
 */
export function resolveReplyRoute(step, text, ctx = {}) {
  const options = step?.reply?.options;
  if (!Array.isArray(options) || options.length === 0) return { kind: "linear" };
  const { option, how } = matchReplyOption(options, text, { buttonId: ctx.buttonId, numberOnly: Boolean(ctx.conversando) });
  if (!option) return { kind: "other" };
  return { kind: "option", option, goTo: option.goTo || null, end: option.end || null, how };
}

/** Para onde vai quem nao respondeu dentro do prazo do passo; null se o passo nao tem prazo. */
export function resolveTimeoutRoute(step) {
  const t = step?.reply?.timeout;
  if (!t) return null;
  return { days: t.days, goTo: t.goTo || null, end: t.end || null };
}

/**
 * Os passos de um trecho: o passo de abertura e os que saem logo depois dele, ate o proximo que espera resposta.
 * Passos desligados ficam de fora. Sem startStepId, comeca no primeiro passo (a abertura da campanha).
 */
export function walkSegment(sequence, startStepId = null) {
  const steps = (Array.isArray(sequence) ? sequence : []).filter((s) => s && s.enabled !== false);
  const start = startStepId ? steps.findIndex((s) => s.id === startStepId) : 0;
  if (start < 0 || start >= steps.length) return [];
  const out = [steps[start]];
  for (let i = start + 1; i < steps.length; i += 1) {
    if (steps[i].triggerMode === "after_reply") break;
    out.push(steps[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Fase R3: o caminho do lead dentro da sequencia (usado pelo motor em continueCampaignLeadFromReply e pelo webhook).
// Tudo aqui recebe os passos HABILITADOS (getCampaignStepPlan().enabledSteps) e o andamento do lead (progress).
// Campanha sem nenhum passo com opcoes: nada muda (sequenceHasBranches false e o motor segue como antes).

function hasOptions(step) {
  return Array.isArray(step?.reply?.options) && step.reply.options.length > 0;
}

/** A sequencia tem algum passo com opcoes de resposta? */
export function sequenceHasBranches(steps) {
  return (Array.isArray(steps) ? steps : []).some(hasOptions);
}

/** Ids dos passos para onde alguma opcao (ou prazo) leva: o comeco de cada ramo. */
export function branchTargets(steps) {
  const out = new Set();
  for (const step of Array.isArray(steps) ? steps : []) {
    for (const opt of step?.reply?.options || []) if (opt?.goTo) out.add(opt.goTo);
    if (step?.reply?.timeout?.goTo) out.add(step.reply.timeout.goTo);
  }
  return out;
}

/** Ultimo indice do trecho que comeca em startIndex (para antes do proximo passo que espera a resposta). */
export function segmentEndIndex(steps, startIndex) {
  let end = startIndex;
  for (let i = startIndex + 1; i < steps.length; i += 1) {
    if (steps[i]?.triggerMode === "after_reply") break;
    end = i;
  }
  return end;
}

function toIndex(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * Qual passo fez a pergunta que o lead esta respondendo, ou null (nenhuma pergunta: segue o caminho reto).
 * - O motor grava progress.waitingStepId depois de cada trecho que ele manda (null = sem pergunta). Vale o gravado.
 * - Sem o campo (abertura, que sai pelas portas antigas): o passo com opcoes no trecho que terminou logo antes de
 *   progress.nextStepIndex.
 */
export function findAskingStep(steps, progress = {}) {
  const list = Array.isArray(steps) ? steps : [];
  if (progress && Object.prototype.hasOwnProperty.call(progress, "waitingStepId")) {
    const id = progress.waitingStepId;
    if (!id) return null;
    const index = list.findIndex((s) => s?.id === id);
    return index >= 0 && hasOptions(list[index]) ? { step: list[index], index } : null;
  }
  const next = toIndex(progress?.nextStepIndex);
  if (next === null || next === 0) return null;
  for (let i = Math.min(next, list.length) - 1; i >= 0; i -= 1) {
    if (hasOptions(list[i])) return { step: list[i], index: i };
    if (i === 0 || list[i]?.triggerMode === "after_reply") break; // comeco do trecho: nao olha o trecho anterior
  }
  return null;
}

/**
 * O que fazer com a resposta do lead.
 * @returns {{kind:"linear", index:number|null}
 *   | {kind:"goto", index:number, option:object, asking:object, how:string}
 *   | {kind:"end", end:"close"|"handoff", option:object, asking:object, how:string}
 *   | {kind:"other", asking:object}}
 *   linear: sem pergunta pendente (o motor manda o proximo trecho como hoje); goto: manda o ramo escolhido;
 *   end: o ramo escolhido acaba ali (sem envio); other: "outra coisa", a IA ou Conversas atende e nada sai.
 */
export function decideBranchReply(steps, progress = {}, text = "", ctx = {}) {
  const list = Array.isArray(steps) ? steps : [];
  if (ctx.trigger === "timeout") return decideTimeout(list, progress);
  const linear = { kind: "linear", index: toIndex(progress?.nextStepIndex) };
  if (!sequenceHasBranches(list)) return linear;
  const asking = findAskingStep(list, progress);
  if (!asking) return linear;
  const route = resolveReplyRoute(asking.step, text, { buttonId: ctx.buttonId || null, conversando: Boolean(progress?.conversandoDesde) });
  if (route.kind !== "option") return { kind: "other", asking };
  if (route.goTo) {
    const index = list.findIndex((s) => s?.id === route.goTo);
    // Destino sumiu ou foi desligado depois do envio: na duvida, ninguem chuta um ramo.
    if (index < 0) return { kind: "other", asking };
    return { kind: "goto", index, option: route.option, asking, how: route.how };
  }
  if (route.end) return { kind: "end", end: route.end, option: route.option, asking, how: route.how };
  return { kind: "other", asking };
}

/**
 * Depois de mandar o trecho que comeca em startIndex: o lead espera o que?
 * @returns {{ nextStepIndex: number|null, waitingStepId: string|null, end: null|"close"|"handoff"|"finish" }}
 *   - o trecho tem passo com opcoes: espera a resposta a ele (waitingStepId);
 *   - o 1o passo do trecho diz `then` "handoff"/"close": acaba ali;
 *   - senao segue reto para o proximo trecho, MENOS quando ele e o comeco de outro ramo (o lead nao escolheu aquele
 *     ramo): ai acaba como a ultima etapa de hoje ("finish": bastao se a campanha tiver).
 */
export function afterSegment(steps, startIndex) {
  const list = Array.isArray(steps) ? steps : [];
  const end = segmentEndIndex(list, startIndex);
  const following = end + 1 < list.length ? end + 1 : null;
  for (let i = end; i >= startIndex; i -= 1) {
    if (hasOptions(list[i])) {
      return following === null
        ? { nextStepIndex: null, waitingStepId: null, end: "finish" }
        : { nextStepIndex: following, waitingStepId: list[i].id, end: null };
    }
  }
  const then = list[startIndex]?.then;
  if (then === "handoff" || then === "close") return { nextStepIndex: null, waitingStepId: null, end: then };
  if (following !== null && !branchTargets(list).has(list[following]?.id)) {
    return { nextStepIndex: following, waitingStepId: null, end: null };
  }
  return { nextStepIndex: null, waitingStepId: null, end: "finish" };
}

// ---------------------------------------------------------------------------------------------------------------------
// Fase R4: "sem resposta em N dias". O prazo nasce quando sai um trecho com pergunta que tem reply.timeout; o ciclo
// campaign/prazoResposta.js dispara este caminho quando o prazo vence sem resposta.

export const TIMEOUT_OPTION = Object.freeze({ id: "sem_resposta", number: 0, label: "Sem resposta" });

/** Prazo (em dias) da pergunta que o lead tem pendente, ou null. */
export function pendingReplyTimeoutDays(steps, progress = {}) {
  const asking = findAskingStep(Array.isArray(steps) ? steps : [], progress);
  const days = asking?.step?.reply?.timeout?.days;
  return Number.isInteger(days) && days > 0 ? days : null;
}

/** O prazo venceu: para onde vai. kind "none" = a pergunta não tem prazo (nada a fazer). */
export function decideTimeout(steps, progress = {}) {
  const list = Array.isArray(steps) ? steps : [];
  const asking = findAskingStep(list, progress);
  const t = asking?.step?.reply?.timeout;
  if (!asking || !t) return { kind: "none" };
  if (t.goTo) {
    const index = list.findIndex((s) => s?.id === t.goTo);
    if (index < 0) return { kind: "none" };
    return { kind: "goto", index, option: TIMEOUT_OPTION, asking, how: "timeout" };
  }
  if (t.end === "close" || t.end === "handoff") return { kind: "end", end: t.end, option: TIMEOUT_OPTION, asking, how: "timeout" };
  return { kind: "none" };
}
