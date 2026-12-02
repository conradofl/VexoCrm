// Intervalo entre um contato e o próximo no disparo em massa (02/12/2026). Espelho das regras do backend
// (backend/src/campaign/leadInterval.js): o motor sorteia cada espera entre mínimo e máximo, com segundos quebrados.
// Padrão 3 a 8 minutos; mínimo absoluto 2 minutos; máximo absoluto 60 minutos.

export const LEAD_INTERVAL_DEFAULT_MIN_SECONDS = 180;
export const LEAD_INTERVAL_DEFAULT_MAX_SECONDS = 480;
export const LEAD_INTERVAL_ABSOLUTE_MIN_SECONDS = 120;
export const LEAD_INTERVAL_ABSOLUTE_MAX_SECONDS = 3600;

type IntervalFields = { minWaitSeconds?: number | null; maxWaitSeconds?: number | null };

const toInt = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
};

/** null quando está certo; senão a frase do erro (mesmas frases do backend). */
export function validateLeadInterval(options: IntervalFields | null | undefined): string | null {
  const min = toInt(options?.minWaitSeconds);
  const max = toInt(options?.maxWaitSeconds);
  if (min === null && max === null) return null;
  if (min === null || max === null) return "Informe o intervalo mínimo e o máximo entre envios.";
  if (min < LEAD_INTERVAL_ABSOLUTE_MIN_SECONDS) return "O intervalo mínimo entre envios é de 2 minutos.";
  if (max > LEAD_INTERVAL_ABSOLUTE_MAX_SECONDS) return "O intervalo máximo entre envios é de 60 minutos.";
  if (max < min) return "O intervalo máximo precisa ser maior ou igual ao mínimo.";
  return null;
}

/**
 * Campanha antiga (15 s / 45 s gravados pela tela velha, ou nada) abre com o padrão de 3 a 8 minutos, para o salvar
 * não ser recusado. Valores válidos ficam como estão.
 */
export function withLeadIntervalDefaults<T extends IntervalFields>(options: T): T {
  const min = toInt(options?.minWaitSeconds);
  const max = toInt(options?.maxWaitSeconds);
  if (min !== null && max !== null && validateLeadInterval(options) === null) return options;
  return { ...options, minWaitSeconds: LEAD_INTERVAL_DEFAULT_MIN_SECONDS, maxWaitSeconds: LEAD_INTERVAL_DEFAULT_MAX_SECONDS };
}

/** 330 -> "5 min 30 s"; 180 -> "3 min"; 45 -> "45 s". */
export function formatIntervalSeconds(total: number): string {
  const s = Math.max(0, Math.round(total));
  const min = Math.floor(s / 60);
  const sec = s % 60;
  if (min === 0) return `${sec} s`;
  return sec === 0 ? `${min} min` : `${min} min ${sec} s`;
}

export function splitMinutesSeconds(total: number | null | undefined): { minutes: number; seconds: number } {
  const s = Math.max(0, Math.round(Number(total) || 0));
  return { minutes: Math.floor(s / 60), seconds: s % 60 };
}

/** "Próximo envio ~14:32" a partir do horário previsto pelo backend. */
export function formatNextSend(iso: string | null | undefined, now: number = Date.now()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const hhmm = new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  const faltam = Math.round((at - now) / 1000);
  if (faltam <= 0) return `Próximo envio ~${hhmm} (agora)`;
  return `Próximo envio ~${hhmm} (em ${formatIntervalSeconds(faltam)})`;
}
