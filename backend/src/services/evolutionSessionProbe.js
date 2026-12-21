// A Evolution pode dizer connectionState "open" para um chip cujo socket já
// caiu (o WhatsApp encerrou a sessão). Medido em 21/12 no chip da Dalu
// (9734-6799): estado "open" desde 16/12, 0 conversas, e toda chamada que
// passa pelo socket respondia 500 "Connection Closed" em ~20 ms.
//
// Esta sonda faz UMA chamada que passa pelo socket: lista de grupos SEM
// participantes. Não confere número (onWhatsApp), não envia nada. Resultado
// guardado por 2 min por instância para a tela não martelar o chip.
//
// Só conclui "closed" diante da resposta explícita da Evolution. Demora,
// rede ou outro erro devolvem "unknown": quem chama mantém o que já sabia,
// para não marcar como desconectado um chip que só estava lento.

const CACHE_MS = 2 * 60 * 1000;
const TIMEOUT_MS = 8000;
const cache = new Map();

export function isEvolutionConnectionClosedText(text) {
  return /connection closed/i.test(String(text || ""));
}

export async function probeEvolutionSession({ baseUrl, apiKey, instanceName, fetchImpl = fetch, now = Date.now } = {}) {
  if (!baseUrl || !instanceName) return "unknown";
  const key = `${baseUrl}|${instanceName}`;
  const hit = cache.get(key);
  if (hit && now() - hit.at < CACHE_MS) return hit.result;

  let result = "unknown";
  try {
    const res = await fetchImpl(
      `${baseUrl}/group/fetchAllGroups/${encodeURIComponent(instanceName)}?getParticipants=false`,
      { method: "GET", headers: { apikey: apiKey }, signal: AbortSignal.timeout(TIMEOUT_MS) }
    );
    if (res.ok) {
      result = "alive";
    } else {
      const text = await res.text().catch(() => "");
      if (isEvolutionConnectionClosedText(text)) result = "closed";
    }
  } catch {
    result = "unknown";
  }
  if (result !== "unknown") cache.set(key, { at: now(), result });
  return result;
}

export function clearEvolutionSessionProbeCache() {
  cache.clear();
}
