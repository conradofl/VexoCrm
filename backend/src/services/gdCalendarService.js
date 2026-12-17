/**
 * gdCalendarService.js
 *
 * Serviço de integração com Google Calendar API v3 e agendamento autônomo
 * de reuniões de Briefing e Alinhamento Estratégico da Geração Digital & Vexo OS.
 *
 * Contas Oficiais de Calendário:
 * - Agência: mrkgeracaodigital@gmail.com
 * - Caio: caioalmeidamrk@gmail.com
 *
 * Regras de Negócio (Alinhamento Conrado & Caio):
 * 1. Janelas de Atendimento Comercial: 09h00 às 18h00 (exceto almoço 12h00 às 13h00).
 * 2. Janelas específicas de Briefing: Manhã (09h00 - 11h00) e Tarde (14h00 - 17h00).
 * 3. Dias Úteis apenas: Bloqueia sábados, domingos e feriados nacionais brasileiros.
 * 4. Oferta de Horários:
 *    - Opção 1: 24h úteis depois (Manhã ou Tarde)
 *    - Opção 2: 48h úteis depois (Manhã ou Tarde)
 *    - Opção 3: 72h úteis depois (Manhã ou Tarde)
 * 5. Conferência: Gera automaticamente link Google Meet (hangoutsMeet).
 * 6. Convites: Agência + Caio + Cliente (google_calendar_email).
 */

import crypto from "node:crypto";
import * as selfModule from "./gdCalendarService.js";

export const GD_CALENDAR_AGENCIA = "mrkgeracaodigital@gmail.com";
export const GD_CALENDAR_CAIO = "caioalmeidamrk@gmail.com";
export const GD_CALENDAR_CONRADO = process.env.GD_CALENDAR_CONRADO || "conradofl@gmail.com";
export const GD_CALENDARS = [GD_CALENDAR_AGENCIA, GD_CALENDAR_CAIO, GD_CALENDAR_CONRADO];

/**
 * Link de sala do Meet que existe de verdade: o código do Google é sempre xxx-xxxx-xxx, só letras. Até 16/12/2026 o
 * sistema montava links (vexo-gddiretori, a05-3081-6cz) quando o Google recusava a sala; esses não passam aqui, nem os
 * que já ficaram gravados.
 */
export function salaMeetReal(url) {
  return /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:[?#].*)?$/.test(String(url || "").trim()) ? String(url).trim() : null;
}

/** Linhas sobre a sala e a agenda, para quem vai participar e para quem precisa resolver o que faltou. */
export function avisosDaReuniao(evento) {
  const sala = salaMeetReal(evento?.meetUrl);
  return {
    sala,
    cliente: sala ? `🔗 *Link da Sala (Google Meet):* ${sala}` : "🔗 O link da sala será enviado aqui no grupo antes da reunião.",
    equipe:
      (sala ? `• *Google Meet:* ${sala}` : "• ⚠️ *FALTA A SALA:* o Google não criou o Meet. Crie uma sala e mande o link no grupo do cliente.") +
      (evento?.calendarError ? "\n• ⚠️ *NÃO ENTROU NO GOOGLE AGENDA:* marque à mão." : "") +
      (evento?.convitesEnviados === false && !evento?.calendarError ? "\n• ⚠️ O convite por e-mail não saiu: o Google não deixa o robô convidar." : ""),
    conviteSaiu: evento?.convitesEnviados !== false && !evento?.calendarError,
  };
}

export const TIMEZONE_SAO_PAULO = "America/Sao_Paulo";

// Janelas válidas de início de reunião (60 minutos de duração)
// Manhã 09h-11h: inícios 09:00 e 10:00 (terminam às 10:00 e 11:00)
export const HORAS_MANHA = [9, 10];
// Tarde 14h-17h: inícios 14:00, 15:00 e 16:00 (terminam às 15:00, 16:00 e 17:00)
export const HORAS_TARDE = [14, 15, 16];

// Feriados nacionais fixos brasileiros (MM-DD)
export const FERIADOS_FIXOS_BRASIL = new Set([
  "01-01", // Confraternização Universal
  "04-21", // Tiradentes
  "05-01", // Dia do Trabalhador
  "09-07", // Independência do Brasil
  "10-12", // Nossa Senhora Aparecida
  "11-02", // Finados
  "11-15", // Proclamação da República
  "11-20", // Dia da Consciência Negra
  "12-25", // Natal
]);

let cachedAccessToken = null;
let tokenExpiryTimestamp = 0;

function base64UrlEncode(str) {
  return Buffer.from(str)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

/**
 * Obtém Access Token para o Google Calendar API v3
 */
export async function getGoogleCalendarAccessToken() {
  if (process.env.GOOGLE_CALENDAR_ACCESS_TOKEN) {
    return process.env.GOOGLE_CALENDAR_ACCESS_TOKEN;
  }
  if (process.env.GOOGLE_DRIVE_ACCESS_TOKEN) {
    return process.env.GOOGLE_DRIVE_ACCESS_TOKEN;
  }

  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && tokenExpiryTimestamp > now + 60) {
    return cachedAccessToken;
  }

  const clientEmail =
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ||
    process.env.GOOGLE_CALENDAR_SERVICE_ACCOUNT_EMAIL ||
    process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL ||
    process.env.FIREBASE_CLIENT_EMAIL;

  let privateKey =
    process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY ||
    process.env.GOOGLE_CALENDAR_PRIVATE_KEY ||
    process.env.GOOGLE_DRIVE_PRIVATE_KEY ||
    process.env.FIREBASE_PRIVATE_KEY;

  if (privateKey) {
    privateKey = privateKey.replace(/\\n/g, "\n");
  }

  if (clientEmail && privateKey) {
    try {
      const header = { alg: "RS256", typ: "JWT" };
      const claimSet = {
        iss: clientEmail,
        scope: "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events",
        aud: "https://oauth2.googleapis.com/token",
        exp: now + 3600,
        iat: now,
      };

      const encodedHeader = base64UrlEncode(JSON.stringify(header));
      const encodedClaimSet = base64UrlEncode(JSON.stringify(claimSet));
      const signInput = `${encodedHeader}.${encodedClaimSet}`;

      const signer = crypto.createSign("RSA-SHA256");
      signer.update(signInput);
      signer.end();
      const signature = signer
        .sign(privateKey, "base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");

      const jwt = `${signInput}.${signature}`;

      const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: jwt,
        }),
      });

      const data = await res.json();
      if (data.access_token) {
        cachedAccessToken = data.access_token;
        tokenExpiryTimestamp = now + (data.expires_in || 3600);
        return cachedAccessToken;
      }
      console.warn("[gd-calendar] Falha ao obter token da service account:", data.error_description || data.error);
    } catch (err) {
      console.warn("[gd-calendar] Erro ao assinar JWT da service account:", err.message);
    }
  }

  return null;
}

/**
 * Extrai partes de data/hora no fuso America/Sao_Paulo
 */
export function getSaoPauloDateParts(date = new Date(), timeZone = TIMEZONE_SAO_PAULO) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hour12: false,
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  return parts;
}

/**
 * Valida se uma data é dia útil (segunda a sexta, exceto feriados)
 */
export function isBusinessDay(date = new Date(), timeZone = TIMEZONE_SAO_PAULO) {
  const parts = getSaoPauloDateParts(date, timeZone);
  if (parts.weekday === "Sat" || parts.weekday === "Sun") {
    return false;
  }
  const md = `${parts.month}-${parts.day}`;
  if (FERIADOS_FIXOS_BRASIL.has(md)) {
    return false;
  }
  return true;
}

/**
 * Adiciona N dias úteis a partir de uma data inicial no fuso oficial
 */
export function addBusinessDays(startDate = new Date(), numDays = 1, timeZone = TIMEZONE_SAO_PAULO) {
  let count = 0;
  let current = new Date(startDate);
  while (count < numDays) {
    current = new Date(current.getTime() + 24 * 60 * 60 * 1000);
    if (isBusinessDay(current, timeZone)) {
      count++;
    }
  }
  return current;
}

/**
 * Retorna os dias úteis alvo (ex: [1, 2, 3] = 24h, 48h, 72h depois)
 */
export function getTargetBusinessDays(fromDate = new Date(), targetDayOffsets = [1, 2, 3], timeZone = TIMEZONE_SAO_PAULO) {
  const maxOffset = Math.max(...targetDayOffsets);
  const result = [];
  let count = 0;
  let current = new Date(fromDate);

  while (count < maxOffset) {
    current = new Date(current.getTime() + 24 * 60 * 60 * 1000);
    if (isBusinessDay(current, timeZone)) {
      count++;
      if (targetDayOffsets.includes(count)) {
        result.push({ offset: count, date: new Date(current) });
      }
    }
  }
  return result;
}

/**
 * Capitaliza a primeira letra de uma string
 */
function capitalize(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Formata descrição amigável de slot de atendimento
 */
export function formatSlotLabel(date, hour, periodo, timeZone = TIMEZONE_SAO_PAULO) {
  const formatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  const diaSemana = capitalize(parts.weekday);
  const formattedDate = `${diaSemana}, ${parts.day}/${parts.month}`;
  const formattedTime = `${String(hour).padStart(2, "0")}h00`;
  const periodoLabel = periodo === "manha" ? "Manhã" : "Tarde";
  const label = `${diaSemana} (${parts.day}/${parts.month}) às ${formattedTime} (${periodoLabel})`;

  return { label, formattedDate, formattedTime, diaSemana, diaMes: `${parts.day}/${parts.month}` };
}

/**
 * Formata data/hora para exibição em mensagens de confirmação e lembretes
 */
export function formatarDataHoraAmigavel(dateIso, timeZone = TIMEZONE_SAO_PAULO) {
  const d = new Date(dateIso);
  const formatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(formatter.formatToParts(d).map((p) => [p.type, p.value]));
  const diaSemana = capitalize(parts.weekday);
  return `${diaSemana}, ${parts.day}/${parts.month}/${parts.year} às ${parts.hour}h${parts.minute}`;
}

/**
 * Consulta ocupações (busy ranges) via Google Calendar FreeBusy API
 */
export async function fetchFreeBusy({
  timeMin,
  timeMax,
  calendars = GD_CALENDARS,
  accessToken = null,
  mockBusyRanges = null,
}) {
  if (Array.isArray(mockBusyRanges)) {
    return mockBusyRanges;
  }

  const token = accessToken || (await getGoogleCalendarAccessToken());
  if (!token) {
    // Sem token ou em ambiente local sem service account: todos os horários livres
    return [];
  }

  try {
    const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        timeMin: new Date(timeMin).toISOString(),
        timeMax: new Date(timeMax).toISOString(),
        timeZone: TIMEZONE_SAO_PAULO,
        items: calendars.map((id) => ({ id })),
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.warn(`[gd-calendar] FreeBusy retornou HTTP ${res.status}: ${errText}`);
      return [];
    }

    const data = await res.json();
    const busyRanges = [];
    if (data?.calendars) {
      for (const calId of Object.keys(data.calendars)) {
        const cal = data.calendars[calId];
        if (Array.isArray(cal?.busy)) {
          for (const b of cal.busy) {
            busyRanges.push({
              calendar: calId,
              start: new Date(b.start),
              end: new Date(b.end),
            });
          }
        }
      }
    }
    return busyRanges;
  } catch (err) {
    console.warn("[gd-calendar] Erro ao consultar FreeBusy do Google Calendar:", err.message);
    return [];
  }
}

/**
 * Gera de forma determinística as 3 opções comerciais dos próximos 3 dias úteis:
 * - Opção 1: 24h úteis às 10h00 (Manhã)
 * - Opção 2: 48h úteis às 15h00 (Tarde)
 * - Opção 3: 72h úteis às 10h00 (Manhã)
 * Garante resiliência operacional total mesmo com indisponibilidade do Google Calendar ou FreeBusy.
 */
export function generateDeterministicBriefingSlots({
  fromDate = new Date(),
  targetDays = [1, 2, 3],
  durationMinutes = 60,
  timeZone = TIMEZONE_SAO_PAULO,
  calendars = GD_CALENDARS,
} = {}) {
  try {
    const refDate = fromDate instanceof Date && !isNaN(fromDate.getTime()) ? fromDate : new Date(fromDate || Date.now());
    const validTargetDays = Array.isArray(targetDays) && targetDays.length > 0 ? targetDays : [1, 2, 3];
    let targetBusinessDays = getTargetBusinessDays(refDate, validTargetDays, timeZone);

    if (!targetBusinessDays || targetBusinessDays.length === 0) {
      targetBusinessDays = validTargetDays.map((offset, idx) => ({
        offset,
        date: new Date(refDate.getTime() + (idx + 1) * 24 * 60 * 60 * 1000),
      }));
    }

    const options = [];
    const hours = [10, 15, 10]; // Opção 1: 10h00 (Manhã), Opção 2: 15h00 (Tarde), Opção 3: 10h00 (Manhã)
    const periodos = ["manha", "tarde", "manha"];

    for (let i = 0; i < targetBusinessDays.length && i < 3; i++) {
      const { offset, date } = targetBusinessDays[i];
      const parts = getSaoPauloDateParts(date, timeZone);
      const dayIsoPrefix = `${parts.year}-${parts.month}-${parts.day}`;
      const h = hours[i] ?? 10;
      const periodo = periodos[i] ?? "manha";
      const start = new Date(`${dayIsoPrefix}T${String(h).padStart(2, "0")}:00:00-03:00`);
      const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
      const display = formatSlotLabel(date, h, periodo, timeZone);

      options.push({
        id: i + 1,
        opcao: i + 1,
        diaOffset: offset,
        periodo,
        inicio: start.toISOString(),
        fim: end.toISOString(),
        label: display.label,
        formattedDate: display.formattedDate,
        formattedTime: display.formattedTime,
      });
    }

    return {
      options,
      allAvailableSlots: options,
      targetDays: validTargetDays,
      timeZone,
      calendars,
      fallback: true,
    };
  } catch (err) {
    console.warn("[gd-calendar] Erro inesperado ao gerar slots determinísticos:", err.message);
    const now = Date.now();
    const fallbackOptions = [
      {
        id: 1,
        opcao: 1,
        diaOffset: 1,
        periodo: "manha",
        inicio: new Date(now + 24 * 3600 * 1000).toISOString(),
        fim: new Date(now + 25 * 3600 * 1000).toISOString(),
        label: "Amanhã às 10h00 (Manhã)",
        formattedDate: "Amanhã",
        formattedTime: "10h00",
      },
      {
        id: 2,
        opcao: 2,
        diaOffset: 2,
        periodo: "tarde",
        inicio: new Date(now + 48 * 3600 * 1000).toISOString(),
        fim: new Date(now + 49 * 3600 * 1000).toISOString(),
        label: "Em 2 dias às 15h00 (Tarde)",
        formattedDate: "Em 2 dias",
        formattedTime: "15h00",
      },
      {
        id: 3,
        opcao: 3,
        diaOffset: 3,
        periodo: "manha",
        inicio: new Date(now + 72 * 3600 * 1000).toISOString(),
        fim: new Date(now + 73 * 3600 * 1000).toISOString(),
        label: "Em 3 dias às 10h00 (Manhã)",
        formattedDate: "Em 3 dias",
        formattedTime: "10h00",
      },
    ];
    return {
      options: fallbackOptions,
      allAvailableSlots: fallbackOptions,
      targetDays: [1, 2, 3],
      timeZone,
      calendars,
      fallback: true,
    };
  }
}

/**
 * Encontra slots de horários válidos e disponíveis para a Reunião de Briefing
 * nas contas oficiais (mrkgeracaodigital@gmail.com e caioalmeidamrk@gmail.com).
 *
 * @param {Object} options
 * @param {Date|string} [options.fromDate] - Data de referência (default: agora)
 * @param {number[]} [options.targetDays] - Dias úteis de antecedência [1, 2, 3] (24h, 48h, 72h)
 * @param {number} [options.durationMinutes] - Duração da reunião em minutos (default: 60)
 * @param {string} [options.timeZone] - Fuso horário (default: America/Sao_Paulo)
 * @param {string[]} [options.calendars] - Contas a consultar
 * @param {Array} [options.mockBusyRanges] - Ocupações simuladas para testes
 * @param {string} [options.googleAccessToken] - Token OAuth explícito
 */
export async function findAvailableBriefingSlots({
  fromDate = new Date(),
  targetDays = [1, 2, 3],
  durationMinutes = 60,
  timeZone = TIMEZONE_SAO_PAULO,
  calendars = GD_CALENDARS,
  mockBusyRanges = null,
  googleAccessToken = null,
} = {}) {
  try {
    const refDate = new Date(fromDate);
    const targetBusinessDays = getTargetBusinessDays(refDate, targetDays, timeZone);

    if (targetBusinessDays.length === 0) {
      return generateDeterministicBriefingSlots({ fromDate, targetDays, durationMinutes, timeZone, calendars });
    }

    // Janela de busca FreeBusy
    const firstDay = targetBusinessDays[0].date;
    const lastDay = targetBusinessDays[targetBusinessDays.length - 1].date;

    const partsFirst = getSaoPauloDateParts(firstDay, timeZone);
    const partsLast = getSaoPauloDateParts(lastDay, timeZone);

    const timeMinIso = `${partsFirst.year}-${partsFirst.month}-${partsFirst.day}T08:00:00-03:00`;
    const timeMaxIso = `${partsLast.year}-${partsLast.month}-${partsLast.day}T19:00:00-03:00`;

    const busyRanges = await fetchFreeBusy({
      timeMin: timeMinIso,
      timeMax: timeMaxIso,
      calendars,
      accessToken: googleAccessToken,
      mockBusyRanges,
    });

    const isSlotFree = (slotStart, slotEnd) => {
      for (const b of busyRanges) {
        const bStart = new Date(b.start).getTime();
        const bEnd = new Date(b.end).getTime();
        // Sobreposição de intervalos: start < bEnd && end > bStart
        if (slotStart.getTime() < bEnd && slotEnd.getTime() > bStart) {
          return false;
        }
      }
      return true;
    };

    const allAvailableSlots = [];
    const options = [];

    for (let i = 0; i < targetBusinessDays.length; i++) {
      const { offset, date } = targetBusinessDays[i];
      const parts = getSaoPauloDateParts(date, timeZone);
      const dayIsoPrefix = `${parts.year}-${parts.month}-${parts.day}`;

      // Avalia slots da Manhã (09h00, 10h00)
      const morningSlots = [];
      for (const h of HORAS_MANHA) {
        const start = new Date(`${dayIsoPrefix}T${String(h).padStart(2, "0")}:00:00-03:00`);
        const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
        if (isSlotFree(start, end)) {
          const display = formatSlotLabel(date, h, "manha", timeZone);
          morningSlots.push({
            diaOffset: offset,
            hour: h,
            periodo: "manha",
            inicio: start.toISOString(),
            fim: end.toISOString(),
            ...display,
          });
        }
      }

      // Avalia slots da Tarde (14h00, 15h00, 16h00)
      const afternoonSlots = [];
      for (const h of HORAS_TARDE) {
        const start = new Date(`${dayIsoPrefix}T${String(h).padStart(2, "0")}:00:00-03:00`);
        const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
        if (isSlotFree(start, end)) {
          const display = formatSlotLabel(date, h, "tarde", timeZone);
          afternoonSlots.push({
            diaOffset: offset,
            hour: h,
            periodo: "tarde",
            inicio: start.toISOString(),
            fim: end.toISOString(),
            ...display,
          });
        }
      }

      allAvailableSlots.push(...morningSlots, ...afternoonSlots);

      // Seleção da melhor opção representativa para este dia:
      // Alinha variedade comercial (Manhã ou Tarde) conforme requisito do prompt:
      // Opção 1: 24h depois (preferência Manhã 10h ou Tarde se cheia)
      // Opção 2: 48h depois (preferência Tarde 15h para alternar variedade, ou Manhã)
      // Opção 3: 72h depois (preferência Manhã 10h, ou Tarde)
      let selectedSlot = null;
      if (i % 2 === 0) {
        // Prioriza Manhã (preferencialmente 10h00, depois 09h00, ou fallback para Tarde)
        selectedSlot =
          morningSlots.find((s) => s.hour === 10) ||
          morningSlots[0] ||
          afternoonSlots.find((s) => s.hour === 15) ||
          afternoonSlots[0] ||
          null;
      } else {
        // Prioriza Tarde (preferencialmente 15h00, depois 14h00, depois 16h00, ou fallback para Manhã)
        selectedSlot =
          afternoonSlots.find((s) => s.hour === 15) ||
          afternoonSlots.find((s) => s.hour === 14) ||
          afternoonSlots[0] ||
          morningSlots[0] ||
          null;
      }

      if (selectedSlot) {
        options.push({
          id: i + 1,
          opcao: i + 1,
          diaOffset: offset,
          periodo: selectedSlot.periodo,
          inicio: selectedSlot.inicio,
          fim: selectedSlot.fim,
          label: selectedSlot.label,
          formattedDate: selectedSlot.formattedDate,
          formattedTime: selectedSlot.formattedTime,
        });
      }
    }

    if (options.length === 0) {
      console.warn("[gd-calendar] Nenhum slot livre retornado pelo FreeBusy, acionando fallback determinístico.");
      return generateDeterministicBriefingSlots({ fromDate, targetDays, durationMinutes, timeZone, calendars });
    }

    return {
      options,
      allAvailableSlots,
      targetDays,
      timeZone,
      calendars,
    };
  } catch (err) {
    console.warn("[gd-calendar] Erro ao consultar FreeBusy/Google Calendar, usando fallback determinístico:", err.message);
    return generateDeterministicBriefingSlots({ fromDate, targetDays, durationMinutes, timeZone, calendars });
  }
}

/**
 * Cria o evento de Briefing no Google Calendar com Google Meet
 * e envia os convites para a Agência, o Caio e o Cliente.
 */
export async function createBriefingCalendarEvent({
  clienteId,
  clienteNome = "Cliente",
  slotStart,
  slotEnd,
  title = null,
  attendees = [],
  description = null,
  primaryCalendarId = GD_CALENDAR_AGENCIA,
  accessToken = null,
  strictAttendees = false,
  // true: grava SÓ em primaryCalendarId. Sem isso, agenda sem permissão de escrita caía na 'primary' do próprio robô, que
  // ninguém vê, e o pedido era dado como feito (20/11/2026, "Aula Vox" do Caio).
  somenteAgendaAlvo = false,
  // Cópia na agenda de participante: não tenta convite nem cria outra sala.
  semConvite = false,
}) {
  const summary = title || `Briefing Inicial · ${clienteNome}`;
  const startIso = new Date(slotStart).toISOString();
  const endIso = new Date(slotEnd).toISOString();

  // Garante que as contas oficiais estejam incluídas a menos que explicitamente restrito
  const emailSet = new Set(strictAttendees ? [] : [GD_CALENDAR_AGENCIA, GD_CALENDAR_CAIO]);
  if (Array.isArray(attendees)) {
    for (const a of attendees) {
      const email = typeof a === "string" ? a.trim() : a?.email?.trim();
      if (email) emailSet.add(email);
    }
  } else if (typeof attendees === "string" && attendees.trim()) {
    emailSet.add(attendees.trim());
  }

  const attendeesList = Array.from(emailSet).map((email) => ({ email }));

  if (!accessToken && (process.env.NODE_ENV === "test" || process.env.VITEST || process.env.CI) && process.env.ALLOW_LIVE_GOOGLE_CALENDAR !== "true") {
    const deterministicHash = crypto
      .createHash("md5")
      .update(`${clienteId || "gd"}-${startIso}`)
      .digest("hex")
      .slice(0, 9);
    const mockEventId = `briefing_evt_${deterministicHash}`;

    return {
      success: true,
      eventId: mockEventId,
      meetUrl: "https://meet.google.com/abc-defg-hij",
      htmlLink: `https://calendar.google.com/calendar/event?eid=${mockEventId}`,
      attendees: attendeesList.map((a) => a.email),
      start: startIso,
      end: endIso,
      title: summary,
      isMock: true,
    };
  }

  const token = accessToken || (await getGoogleCalendarAccessToken());
  let lastCalendarError = null;
  let lastHttpStatus = null;

  // A agenda 'primary' daqui é a do próprio robô: ninguém vê. Melhor falhar e avisar do que gravar lá.
  const candidateCalendars = somenteAgendaAlvo ? [primaryCalendarId] : Array.from(
    new Set(
      [
        primaryCalendarId,
        strictAttendees ? null : (process.env.GD_CALENDAR_CONRADO || "conradofl@gmail.com"),
        ...attendeesList.map((a) => a.email),
      ].filter(Boolean)
    )
  );

  const base = {
    summary,
    description:
      description ||
      `Reunião de Briefing e Alinhamento Estratégico com a equipe da Geração Digital.\n\nCliente: ${clienteNome}\nParticipantes: ${attendeesList
        .map((a) => a.email)
        .join(", ")}`,
    start: { dateTime: startIso, timeZone: TIMEZONE_SAO_PAULO },
    end: { dateTime: endIso, timeZone: TIMEZONE_SAO_PAULO },
  };
  const pedirSala = () => ({
    conferenceData: {
      createRequest: {
        requestId: `meet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    },
  });
  // Conta de serviço em Gmail comum não convida (403 forbiddenForServiceAccounts) e pode não criar sala. Cada tentativa
  // abre mão de uma coisa; a que falta vira aviso, nunca link inventado.
  const tentativas = [
    { convites: true, query: "?conferenceDataVersion=1&sendUpdates=all", corpo: () => ({ ...base, attendees: attendeesList, ...pedirSala() }) },
    { convites: false, query: "?conferenceDataVersion=1", corpo: () => ({ ...base, ...pedirSala() }) },
    { convites: false, query: "", corpo: () => base },
  ].slice(semConvite ? 2 : 0);

  if (token) {
    for (const calId of candidateCalendars) {
      for (const t of tentativas) {
        try {
          const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events${t.query}`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(t.corpo()),
          });
          if (res.ok) {
            const data = await res.json();
            const meetUrl = salaMeetReal(
              data.hangoutLink || data.conferenceData?.entryPoints?.find((ep) => ep.entryPointType === "video")?.uri
            );
            if (!meetUrl) console.warn(`[gd-calendar] Evento criado SEM sala do Meet na agenda '${calId}'.`, { motivo: lastCalendarError });
            return {
              success: true,
              eventId: data.id,
              calendarId: calId,
              convitesEnviados: t.convites,
              meetUrl,
              htmlLink: data.htmlLink,
              attendees: attendeesList.map((a) => a.email),
              start: startIso,
              end: endIso,
              title: summary,
              isMock: false,
            };
          }
          const errText = await res.text();
          lastHttpStatus = res.status;
          console.warn(`[gd-calendar] Falha na agenda '${calId}' (HTTP ${res.status}): ${errText}`);
          lastCalendarError = `Google Calendar não sincronizado: permissão pendente na agenda '${calId}' (HTTP ${res.status}: ${errText})`;
          // Só 400 e 403 podem mudar com um pedido mais simples.
          if (res.status !== 400 && res.status !== 403) break;
        } catch (err) {
          console.warn(`[gd-calendar] Erro ao chamar agenda '${calId}':`, err.message);
          lastCalendarError = `Google Calendar não sincronizado: ${err.message}`;
          break; // sem resposta não se sabe se gravou: não repete na mesma agenda
        }
      }
    }
  }

  return {
    success: false,
    eventId: null,
    meetUrl: null,
    htmlLink: null,
    attendees: attendeesList.map((a) => a.email),
    start: startIso,
    end: endIso,
    title: summary,
    isMock: false,
    httpStatus: lastHttpStatus,
    calendarError: lastCalendarError || "Google Calendar não sincronizado: sem acesso ao Google Agenda",
  };
}

/**
 * Monta o texto padronizado para oferta de horários no WhatsApp,
 * marcando o cliente no grupo oficial "MÁQUINA DE VENDAS: {CLIENTE}".
 */
export function formatBriefingOfferMessage({
  clienteNome,
  aprovadorNome,
  aprovadorTelefone,
  slots = [],
}) {
  const nomeDisplay = aprovadorNome || clienteNome;
  const tagCliente = aprovadorTelefone ? `@${aprovadorTelefone}` : nomeDisplay;

  let msg = `Olá, ${tagCliente} (${nomeDisplay})! 🚀\n\n`;
  msg += `Com as pastas e grupos configurados, o próximo passo essencial da nossa parceria é a *Reunião de Briefing e Alinhamento Estratégico*.\n\n`;
  msg += `Consultamos a disponibilidade das nossas agendas oficiais e separamos as seguintes opções de horários comerciais:\n\n`;

  slots.forEach((s) => {
    const numEmoji = s.opcao === 1 ? "1️⃣" : s.opcao === 2 ? "2️⃣" : "3️⃣";
    msg += `${numEmoji} *Opção ${s.opcao}:* ${s.formattedDate} às ${s.formattedTime} (${s.periodo === "manha" ? "Manhã" : "Tarde"})\n`;
  });

  msg += `\nPor favor, responda aqui neste grupo com o número da opção (*1*, *2* ou *3*) que melhor se adapta à sua rotina, ou nos informe outro horário comercial se preferir! 📅`;

  return msg;
}

/**
 * Calcula os horários de disparo da régua de lembretes automáticos:
 * - Lembrete 1: Às 19h00 da véspera da reunião (fuso America/Sao_Paulo)
 * - Lembrete 2: No dia da reunião, 1 hora antes do início
 */
export function calculateReminderTimes({ slotStart, timeZone = TIMEZONE_SAO_PAULO }) {
  const startDate = new Date(slotStart);
  const parts = getSaoPauloDateParts(startDate, timeZone);

  // Data do slot no fuso oficial
  const slotDateZoned = new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00-03:00`);

  // Dia anterior (véspera)
  const previousDay = new Date(slotDateZoned.getTime() - 24 * 60 * 60 * 1000);
  const prevParts = getSaoPauloDateParts(previousDay, timeZone);

  // 19h00 da véspera
  const vespera19h = new Date(`${prevParts.year}-${prevParts.month}-${prevParts.day}T19:00:00-03:00`);

  // 1 hora antes do início do evento
  const umaHoraAntes = new Date(startDate.getTime() - 60 * 60 * 1000);

  return {
    vesperaReminderAt: vespera19h.toISOString(),
    umaHoraReminderAt: umaHoraAntes.toISOString(),
  };
}

/**
 * Lê o evento de volta na agenda. É a prova de que ele existe: só depois disso a Wandinha diz que marcou.
 */
export async function conferirEventoNoCalendar({ calendarId, eventId, accessToken = null } = {}) {
  if (!accessToken && (process.env.NODE_ENV === "test" || process.env.VITEST || process.env.CI) && process.env.ALLOW_LIVE_GOOGLE_CALENDAR !== "true") {
    return { existe: true, simulado: true };
  }
  if (!calendarId || !eventId) return { existe: false, erro: "agenda ou evento não informado" };
  const token = accessToken || (await getGoogleCalendarAccessToken());
  if (!token) return { existe: false, erro: "sem acesso ao Google Agenda" };
  try {
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) }
    );
    if (!res.ok) return { existe: false, erro: `HTTP ${res.status}` };
    const ev = await res.json();
    return { existe: ev.status !== "cancelled", inicio: ev.start?.dateTime || null, fim: ev.end?.dateTime || null, link: ev.htmlLink || null };
  } catch (err) {
    return { existe: false, erro: err.message };
  }
}

/** Compromissos de uma agenda entre duas datas, em ordem. Lança se o Google não responder: "vazio" tem de ser vazio. */
export async function listarEventosDoCalendar({ calendarId, de, ate, accessToken = null }) {
  const token = accessToken || (await getGoogleCalendarAccessToken());
  if (!token) throw new Error("sem acesso ao Google Agenda");
  const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
  for (const [k, v] of Object.entries({ timeMin: de, timeMax: ate, singleEvents: "true", orderBy: "startTime", maxResults: "50" })) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`o Google Agenda respondeu HTTP ${res.status}`);
  const { items = [] } = await res.json();
  return items
    .filter((e) => e.status !== "cancelled")
    .map((e) => ({ titulo: e.summary || "(sem título)", inicio: e.start?.dateTime || e.start?.date, fim: e.end?.dateTime || e.end?.date, diaInteiro: !e.start?.dateTime }));
}

/**
 * Exclui um compromisso/reunião do Google Calendar oficial.
 */
export async function deleteBriefingCalendarEvent({
  eventId,
  calendarId = null,
  accessToken = null,
  somenteAgendaAlvo = false,
} = {}) {
  if (!eventId) return { success: false, error: "eventId é obrigatório" };
  const token = accessToken || (await getGoogleCalendarAccessToken());
  if (!token) return { success: true, mock: true, message: "Token indisponível, simulado" };

  const candidateCalendars = somenteAgendaAlvo && calendarId ? [calendarId] : Array.from(
    new Set(
      [
        calendarId,
        process.env.GD_CALENDAR_CONRADO || "conradofl@gmail.com",
        process.env.GD_CALENDAR_AGENCIA || "mrkgeracaodigital@gmail.com",
        "primary",
      ].filter(Boolean)
    )
  );

  for (const calId of candidateCalendars) {
    try {
      const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`;
      const res = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok || res.status === 204 || res.status === 404) {
        return { success: true, calendarId: calId, status: res.status };
      }
      if (somenteAgendaAlvo) return { success: res.status === 410, calendarId: calId, status: res.status };
    } catch (err) {
      console.warn(`[gd-calendar] Erro ao deletar evento ${eventId} na agenda ${calId}:`, err.message);
    }
  }
  return { success: !somenteAgendaAlvo, fallback: true };
}

/**
 * Atualiza um compromisso/reunião existente no Google Calendar oficial (PATCH).
 */
export async function updateBriefingCalendarEvent({
  eventId,
  calendarId = null,
  startIso = null,
  endIso = null,
  title = null,
  description = null,
  accessToken = null,
  somenteAgendaAlvo = false,
} = {}) {
  if (!eventId) return { success: false, error: "eventId é obrigatório" };
  const token =
    accessToken ||
    (typeof selfModule.getGoogleCalendarAccessToken === "function"
      ? await selfModule.getGoogleCalendarAccessToken()
      : await getGoogleCalendarAccessToken());
  if (!token) return { success: true, mock: true, message: "Token indisponível, simulado" };

  const candidateCalendars = somenteAgendaAlvo && calendarId ? [calendarId] : Array.from(
    new Set(
      [
        calendarId,
        process.env.GD_CALENDAR_CAIO || "caioalmeidamrk@gmail.com",
        process.env.GD_CALENDAR_CONRADO || "conradofl@gmail.com",
        process.env.GD_CALENDAR_AGENCIA || "mrkgeracaodigital@gmail.com",
        "primary",
      ].filter(Boolean)
    )
  );

  const patchBody = {};
  if (title) patchBody.summary = title;
  if (description) patchBody.description = description;
  if (startIso) patchBody.start = { dateTime: startIso, timeZone: "America/Sao_Paulo" };
  if (endIso) patchBody.end = { dateTime: endIso, timeZone: "America/Sao_Paulo" };

  for (const calId of candidateCalendars) {
    try {
      const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`;
      const res = await fetch(url, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(patchBody),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        return { success: true, calendarId: calId, event: data };
      }
    } catch (err) {
      console.warn(`[gd-calendar] Erro ao atualizar evento ${eventId} na agenda ${calId}:`, err.message);
    }
  }
  return { success: !somenteAgendaAlvo, fallback: true };
}
