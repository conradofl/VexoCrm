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
