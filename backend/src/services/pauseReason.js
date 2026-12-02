// Motivo de pausa do lote (PR 6b do untangle, 25/11/2026). Uma regra só para "este lote pausado volta sozinho?".
//
// campaign_dispatches.pause_reason é coluna GERADA de error_message (migration 20261125030000), então ler a
// coluna ou o texto dá o mesmo resultado. pauseReasonOf prefere a coluna; quando a linha não a traz (select
// antigo, fixture de teste), aplica a MESMA regra da migration ao texto (sem diferenciar maiúscula, como o ILIKE).
import { QUOTA_PAUSE_MARKER } from "./campaignQuotaGate.js";

export const WINDOW_PAUSE_MARKER = "fora da janela de envio";

export const PAUSE_REASON = Object.freeze({
  FORA_DA_JANELA: "fora_da_janela",
  COTA_CHIP: "cota_chip",
});

/** Motivos em que o agendador retoma o lote sozinho quando scheduled_at vence. */
export const AUTO_RESUME_PAUSE_REASONS = Object.freeze([PAUSE_REASON.FORA_DA_JANELA, PAUSE_REASON.COTA_CHIP]);

export function pauseReasonFromText(errorMessage) {
  const texto = String(errorMessage || "").toLowerCase();
  if (texto.includes(WINDOW_PAUSE_MARKER)) return PAUSE_REASON.FORA_DA_JANELA;
  if (texto.includes(QUOTA_PAUSE_MARKER.toLowerCase())) return PAUSE_REASON.COTA_CHIP;
  return null;
}

export function pauseReasonOf(dispatch) {
  if (!dispatch) return null;
  if (Object.prototype.hasOwnProperty.call(dispatch, "pause_reason") && dispatch.pause_reason !== undefined) {
    return dispatch.pause_reason || null;
  }
  return pauseReasonFromText(dispatch.error_message);
}

export function isAutoResumablePause(dispatch) {
  return AUTO_RESUME_PAUSE_REASONS.includes(pauseReasonOf(dispatch));
}

// ── Motivo de ação da EQUIPE (F1 da reforma do disparo, 02/12/2026) ──
// Pausar, Cancelar o que falta, Encerrar, Arquivar e Restaurar mudavam o estado do lote sem dizer por quê: a tela
// mostrava "Pausada" sem motivo, e um lote que já estava pausado "fora da janela" continuava com esse texto depois do
// Pausar (parecia pausa da máquina). Agora toda ação da equipe grava o motivo com data e hora de Brasília, e Retomar
// limpa. Os textos NÃO contêm os marcadores de retomada automática (janela, cota): pausa da equipe nunca volta sozinha.
export const TEAM_ACTION_MARKERS = Object.freeze({
  pause: "Pausado pela equipe",
  cancel: "Cancelado pela equipe (Cancelar o que falta)",
  end: "Encerrado pela equipe",
  archive: "Cancelado porque a campanha foi arquivada",
  restore: "Restaurado do arquivo",
});

const quandoBrasilia = (now) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    .format(now)
    .replace(",", "");

/** Texto gravado em campaign_dispatches.error_message quando a equipe age sobre o lote. */
export function teamActionMessage(action, now = new Date()) {
  const marker = TEAM_ACTION_MARKERS[action];
  if (!marker) return null;
  const quando = quandoBrasilia(now);
  if (action === "pause") return `${marker} em ${quando}. Clique em Retomar para voltar a enviar.`;
  if (action === "restore") return `${marker} em ${quando}: pausado até alguém clicar em Retomar.`;
  return `${marker} em ${quando}.`;
}
