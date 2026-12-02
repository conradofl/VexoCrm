// backend/src/services/campaignDispatchSummary.js
//
// "Uma linha por campanha, lote vira quadrado" — lógica pura de agregação de
// campaign_dispatches por campanha: status agregado (por precedência) e
// estimativa aproximada de término pela cota diária do chip. Sem banco aqui —
// a rota lê as linhas, estas funções só decidem o que elas significam juntas.
// Mantido separado pra poder testar a regra de precedência e a matemática de
// ETA sem precisar montar um Postgres.

import { WEEKDAY_LABELS, WEEKDAYS_ORDER } from "./sendWindow.js";

// Estados finais de um lote — nada mais vai acontecer com ele.
export const FINAL_DISPATCH_STATUSES = ["done", "cancelled"];
// Estados "ainda tem trabalho": aguardando, pausado, ou que falhou e pode
// ser retentado. 'running' fica de fora — tem regra própria (sempre vence).
export const PENDING_DISPATCH_STATUSES = ["draft", "scheduled", "paused", "failed", "interrupted"];

export const AGGREGATE_STATUS_LABELS = {
  enviando: "Enviando",
  concluida: "Concluída",
  cancelada: "Cancelada",
  agendada: "Agendada",
  aguardando_disparo: "Aguardando disparo",
  pausada: "Pausada",
  arquivada: "Na Lixeira",
};

/**
 * Uma campanha está "Ativa" (exige decisão hoje) se algum lote ainda não
 * chegou a um estado final. "Encerrada" é o oposto: todo lote é done ou
 * cancelled. Pausada tem lote pendente (o próprio lote pausado) — por isso
 * conta como Ativa, nunca Encerrada.
 */
export function isCampaignActive(dispatchStatuses, options = {}) {
  const leadsPending = Number(options?.leadsPending ?? options?.pendingLeads ?? 0);
  const leadsTotal = Number(options?.leadsTotal ?? 0);
  const sentTotal = Number(options?.sentTotal ?? 0);
  const failedTotal = Number(options?.failedTotal ?? 0);
  // Proteção contra encerramento indevido: se ainda restarem contatos não
  // tentados, a campanha permanece ativa. Falha conta como tentado: contato
  // que falhou não volta para a fila, então não pode segurar a campanha.
  if (leadsPending > 0 || (leadsTotal > 0 && sentTotal + failedTotal < leadsTotal)) {
    return true;
  }
  return (dispatchStatuses || []).some((s) => !FINAL_DISPATCH_STATUSES.includes(s));
}

/**
 * Status agregado da campanha a partir do status de cada lote, por
 * precedência (primeira regra que bate, vale):
 *   1. algum lote 'running'                          → Enviando
 *   2. todo lote 'done' (sem contatos pendentes)     → Concluída
 *   3. algum 'cancelled' e nenhum pendente             → Cancelada
 *   4. algum 'scheduled'                               → Agendada
 *   5. algum draft/failed/interrupted                  → Aguardando disparo
 *   6. algum 'paused'                                  → Pausada
 * "Agendada" so quando existe lote com data que o agendador vai pegar. Lote
 * manual que ninguem disparou nasce 'draft' sem scheduled_at, e falha ou
 * interrupcao so voltam com clique: nenhum dos tres roda sozinho. Chamar isso
 * de Agendada fazia o cartao dizer "Agendada" e "Sem agendamento" juntos.
 * As seis regras cobrem toda combinação possível dos 8 status conhecidos
 * (running/draft/scheduled/paused/done/failed/cancelled/interrupted) — não
 * existe estado que caia fora delas.
 */
export function aggregateDispatchStatus(dispatchStatuses, options = {}) {
  const statuses = Array.isArray(dispatchStatuses) ? dispatchStatuses : [];
  if (statuses.length === 0) return null;

  const leadsPending = Number(options?.leadsPending ?? options?.pendingLeads ?? 0);
  const leadsTotal = Number(options?.leadsTotal ?? 0);
  const sentTotal = Number(options?.sentTotal ?? 0);
  const failedTotal = Number(options?.failedTotal ?? 0);
  const hasUnsentContacts = leadsPending > 0 || (leadsTotal > 0 && sentTotal + failedTotal < leadsTotal);

  if (statuses.includes("running")) return "enviando";

  // Proteção contra encerramento indevido: só pode ser "concluida" se NÃO houver contatos pendentes
  if (statuses.every((s) => s === "done")) {
    if (hasUnsentContacts) {
      return statuses.includes("paused") ? "pausada" : "aguardando_disparo";
    }
    return "concluida";
  }

  const hasPending = statuses.some((s) => PENDING_DISPATCH_STATUSES.includes(s));
  if (statuses.includes("cancelled") && !hasPending) {
    if (hasUnsentContacts) {
      return "aguardando_disparo";
    }
    return "cancelada";
  }
  if (statuses.includes("scheduled")) return "agendada";
  if (statuses.some((s) => ["draft", "failed", "interrupted"].includes(s))) return "aguardando_disparo";
  if (statuses.includes("paused")) return "pausada";

  // Combinação não prevista (não deveria acontecer com os 8 status válidos).
  if (hasUnsentContacts) return "aguardando_disparo";
  return "concluida";
}

/**
 * Estimativa aproximada de término, pela cota diária do chip e pelo ritmo do intervalo entre envios: leads na fila
 * dividido pelo que sobra da cota, em dias — respeitando os dias da semana
 * da janela de envio do tenant. Nunca devolve minuto exato: a hora que sai é
 * sempre o FIM da janela de envio daquele dia (o pior caso, não uma previsão
 * fina). "hoje" quando a cota que resta hoje já dá conta do que falta.
 *
 * @returns {null | { isToday: boolean, weekday: string|null, label: string }}
 */
const hhmmToMinutes = (hhmm, fallback) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
};

function minutesOfDayInSaoPaulo(date) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
  return get("hour") * 60 + get("minute");
}

/**
 * Quantos contatos cabem na janela pelo RITMO (intervalo médio entre envios, 02/12/2026). Sem intervalo informado,
 * não limita (comportamento antigo: só a cota). fromMinute: a partir de que minuto do dia (hoje = agora).
 */
export function paceCapacity({ avgIntervalSeconds, windowStart = "08:00", windowEnd = "20:00", fromMinute = null }) {
  const avg = Number(avgIntervalSeconds);
  if (!Number.isFinite(avg) || avg <= 0) return Infinity;
  const start = hhmmToMinutes(windowStart, 8 * 60);
  const end = hhmmToMinutes(windowEnd, 20 * 60);
  const from = fromMinute === null ? start : Math.max(fromMinute, start);
  const minutes = end - from;
  if (minutes <= 0) return 0;
  // +1: o primeiro contato sai logo no começo da janela, sem esperar.
  return Math.floor((minutes * 60) / avg) + 1;
}

export function estimateDispatchCompletion({
  pendingLeads,
  dailyLimit,
  sentToday = 0,
  windowDays = ["mon", "tue", "wed", "thu", "fri"],
  windowStart = "08:00",
  windowEnd = "20:00",
  avgIntervalSeconds = null,
  now = new Date(),
}) {
  const pending = Math.max(Number(pendingLeads) || 0, 0);
  if (pending === 0) return null;

  const limit = Math.max(Number(dailyLimit) || 0, 0);
  if (limit <= 0) {
    return { isToday: false, weekday: null, label: "sem cota disponível hoje — confira o chip" };
  }

  const used = Math.max(Number(sentToday) || 0, 0);
  const days = Array.isArray(windowDays) && windowDays.length > 0 ? windowDays : ["mon", "tue", "wed", "thu", "fri"];
  const endHour = String(windowEnd || "20:00").split(":")[0].padStart(2, "0");

  let remaining = pending;
  const cursor = new Date(now.getTime());
  let isFirstDay = true;

  // Teto de 60 dias: além disso a resposta certa é "revise a cota", não uma data.
  for (let guard = 0; guard < 60; guard++) {
    const weekday = WEEKDAYS_ORDER[cursor.getDay()];
    // Cota do chip E ritmo do intervalo: o que for menor manda (com 3 a 8 min, ~130 por dia numa janela de 12 h).
    const quotaToday = isFirstDay ? Math.max(limit - used, 0) : limit;
    const paceToday = paceCapacity({ avgIntervalSeconds, windowStart, windowEnd, fromMinute: isFirstDay ? minutesOfDayInSaoPaulo(now) : null });
    const capacityToday = Math.min(quotaToday, paceToday);
    const inWindow = days.includes(weekday);

    if (inWindow && capacityToday > 0) {
      if (remaining <= capacityToday) {
        return {
          isToday: isFirstDay,
          weekday,
          label: `${isFirstDay ? "hoje" : WEEKDAY_LABELS[weekday].toLowerCase()}, por volta das ${endHour}h`,
        };
      }
      remaining -= capacityToday;
    }

    isFirstDay = false;
    cursor.setDate(cursor.getDate() + 1);
  }

  return { isToday: false, weekday: null, label: "mais de 60 dias — confira a cota do chip" };
}
