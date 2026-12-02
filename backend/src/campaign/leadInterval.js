// Intervalo entre um contato e o próximo num disparo em massa (02/12/2026, pedido do Conrado).
//
// Antes: o lote esperava um valor FIXO ("Atraso entre envios", padrão 2 s, na prática 15 s) ou, sem valor, 30–90 s.
// Ritmo fixo e curto é padrão de robô para o WhatsApp e aumenta restrição de chip. Os campos minWaitSeconds e
// maxWaitSeconds existiam no estado da tela, mas o motor nunca os lia.
//
// Agora: cada espera é sorteada entre mínimo e máximo da campanha, com segundos quebrados (3 min 30 s, 5 min 24 s...).
// Padrão 3 a 8 minutos. Mínimo absoluto 1 minuto (era 2 até 02/12; Conrado pediu 1 para campanha curta); máximo absoluto 60 minutos. Duas esperas seguidas nunca ficam
// quase iguais (diferença mínima de 20 s quando a faixa permite).

export const LEAD_INTERVAL_DEFAULT_MIN_SECONDS = 180;
export const LEAD_INTERVAL_DEFAULT_MAX_SECONDS = 480;
export const LEAD_INTERVAL_ABSOLUTE_MIN_SECONDS = 60;
export const LEAD_INTERVAL_ABSOLUTE_MAX_SECONDS = 3600;
const MIN_DIFF_FROM_PREVIOUS_SECONDS = 20;

const toInt = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
};

/**
 * Confere o mínimo e o máximo pedidos. Devolve null quando está certo (ou quando nenhum dos dois veio) ou a frase do
 * erro para a tela. Só os campos minWaitSeconds / maxWaitSeconds de dispatchOptions.
 */
export function validateLeadInterval(options = {}) {
  const rawMin = options?.minWaitSeconds;
  const rawMax = options?.maxWaitSeconds;
  if ((rawMin === undefined || rawMin === null || rawMin === "") && (rawMax === undefined || rawMax === null || rawMax === "")) {
    return null;
  }
  const min = toInt(rawMin);
  const max = toInt(rawMax);
  if (min === null || max === null) return "Informe o intervalo mínimo e o máximo entre envios.";
  if (min < LEAD_INTERVAL_ABSOLUTE_MIN_SECONDS) return "O intervalo mínimo entre envios é de 1 minuto.";
  if (max > LEAD_INTERVAL_ABSOLUTE_MAX_SECONDS) return "O intervalo máximo entre envios é de 60 minutos.";
  if (max < min) return "O intervalo máximo precisa ser maior ou igual ao mínimo.";
  return null;
}

/**
 * Faixa efetiva em segundos. Valor ausente ou fora da regra (inclusive os antigos 15 s / 45 s gravados pela tela)
 * cai no padrão de 3 a 8 minutos: nunca fica abaixo do mínimo absoluto.
 */
export function resolveLeadInterval(...optionSources) {
  for (const options of optionSources) {
    if (!options || typeof options !== "object") continue;
    const hasAny = options.minWaitSeconds != null || options.maxWaitSeconds != null;
    if (!hasAny) continue;
    if (validateLeadInterval(options) === null) {
      return { minSeconds: toInt(options.minWaitSeconds), maxSeconds: toInt(options.maxWaitSeconds), source: "campanha" };
    }
  }
  return {
    minSeconds: LEAD_INTERVAL_DEFAULT_MIN_SECONDS,
    maxSeconds: LEAD_INTERVAL_DEFAULT_MAX_SECONDS,
    source: "padrao",
  };
}

let overrideForTesting = null;
/** Testes que não medem o intervalo trocam a espera (ex.: () => 0). null volta ao sorteio de verdade. */
export function setLeadIntervalOverrideForTesting(fn) {
  overrideForTesting = typeof fn === "function" ? fn : null;
}

/**
 * Sorteia a próxima espera em milissegundos, em segundos inteiros dentro da faixa.
 * previousMs: espera anterior do mesmo lote, para não repetir quase o mesmo valor.
 */
export function pickLeadIntervalMs({ minSeconds, maxSeconds } = {}, { random = Math.random, previousMs = null } = {}) {
  if (overrideForTesting) return overrideForTesting({ minSeconds, maxSeconds, previousMs });
  const min = Math.max(toInt(minSeconds) ?? LEAD_INTERVAL_DEFAULT_MIN_SECONDS, LEAD_INTERVAL_ABSOLUTE_MIN_SECONDS);
  const max = Math.max(toInt(maxSeconds) ?? LEAD_INTERVAL_DEFAULT_MAX_SECONDS, min);
  const span = max - min;
  const sortear = () => min + Math.floor(random() * (span + 1));
  let seconds = sortear();
  const previousSeconds = previousMs === null || previousMs === undefined ? null : Math.round(Number(previousMs) / 1000);
  if (previousSeconds !== null && span >= MIN_DIFF_FROM_PREVIOUS_SECONDS * 3) {
    for (let tentativa = 0; tentativa < 8 && Math.abs(seconds - previousSeconds) < MIN_DIFF_FROM_PREVIOUS_SECONDS; tentativa += 1) {
      seconds = sortear();
    }
    if (Math.abs(seconds - previousSeconds) < MIN_DIFF_FROM_PREVIOUS_SECONDS) {
      // Ainda colado no anterior: empurra para o outro lado da faixa.
      seconds = previousSeconds - min > max - previousSeconds ? min + Math.floor((previousSeconds - min) / 2) : previousSeconds + Math.ceil((max - previousSeconds) / 2);
    }
  }
  return Math.min(Math.max(seconds, min), max) * 1000;
}

// Próximo envio planejado por lote, para a tela de acompanhamento ("Próximo envio ~14:32"). Em memória: some no
// reinício, e o lote retomado grava de novo na primeira espera.
const nextSendByDispatch = new Map();

export function recordNextLeadSend(dispatchId, atMs) {
  if (!dispatchId) return;
  nextSendByDispatch.set(String(dispatchId), new Date(atMs).toISOString());
}

export function clearNextLeadSend(dispatchId) {
  if (!dispatchId) return;
  nextSendByDispatch.delete(String(dispatchId));
}

export function getNextLeadSend(dispatchId) {
  return nextSendByDispatch.get(String(dispatchId || "")) || null;
}

/** Monta o leadDelayProvider de um lote: sorteia, lembra a anterior e anota a previsão. */
export function createLeadIntervalProvider(interval, { dispatchId = null, now = () => Date.now(), random = Math.random } = {}) {
  let previousMs = null;
  return () => {
    const ms = pickLeadIntervalMs(interval, { random, previousMs });
    previousMs = ms;
    if (dispatchId) recordNextLeadSend(dispatchId, now() + ms);
    return ms;
  };
}
