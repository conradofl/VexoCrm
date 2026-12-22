// Novo horário dos lotes pendentes quando a data da campanha muda (22/12/2026).
//
// Antes (routes.js, F5 de 03/12): lote i = nova data + i × intervalo, direto no relógio. Isso perdia o máximo por dia
// salvo na campanha (batching.maxPerDay) e a janela da empresa: os lotes da noite caíam fora da janela e saíam todos
// juntos na abertura seguinte. Agora, quando a campanha tem máximo por dia salvo, o servidor usa o MESMO plano da tela
// (frontend/src/lib/batchSchedule.ts planBatchTimes): pula o que está fora da janela da empresa e para de pôr lote num
// dia, no fuso da empresa, quando o máximo é atingido. Lote maior que o máximo diário: 1 lote por dia (lote nunca é
// partido). Sem máximo salvo (inclusive campanha antiga sem ritmo), continua exatamente como era.
// Só calcula horários: quem grava é a rota, para os mesmos lotes de antes, um horário por lote.
import { getNextSendWindowOpening, getPartsInTimezone, isWithinSendWindow, resolveSendWindowConfig } from "../services/sendWindow.js";

const TODOS_OS_DIAS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function chaveDoDia(date, timezone) {
  const p = getPartsInTimezone(date, timezone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Lotes por dia que cabem no máximo diário de pessoas (pelo menos 1), ou null sem máximo. */
export function lotesPorDia(tamanho, maxPorDia) {
  const max = Number(maxPorDia);
  if (!Number.isFinite(max) || max <= 0) return null;
  return Math.max(1, Math.floor(max / Math.max(1, Number(tamanho) || 1)));
}

/**
 * Horários de `quantidade` lotes a partir de `base`. `janela` = configuração da empresa (lead_client_n8n_settings),
 * ausente = padrão. Sem máximo por dia, devolve base + i × intervalo (o comportamento de antes).
 */
export function planejarReagendamento({ base, quantidade, intervaloHoras, tamanho, maxPorDia, janela }) {
  const horas = Number(intervaloHoras);
  const passoMs = (Number.isFinite(horas) && horas > 0 ? horas : 1) * 60 * 60 * 1000;
  const n = Math.max(0, Number(quantidade) || 0);
  const limiteDia = lotesPorDia(tamanho, maxPorDia);
  if (limiteDia === null) {
    return Array.from({ length: n }, (_, i) => new Date(base.getTime() + i * passoMs));
  }

  const cfg = resolveSendWindowConfig(janela || {});
  // Sem janela ligada, "dia seguinte" ainda precisa de um horário: a abertura padrão, em todos os dias.
  const cfgParaDia = cfg.enabled ? cfg : { ...cfg, enabled: true, days: TODOS_OS_DIAS };
  const porDia = new Map();
  const horarios = [];
  let proximo = new Date(base.getTime());
  for (let i = 0; i < n; i += 1) {
    let t = proximo;
    for (let guarda = 0; guarda < 400; guarda += 1) {
      if (cfg.enabled && !isWithinSendWindow(t, cfg)) {
        t = getNextSendWindowOpening(t, cfg);
        continue;
      }
      if ((porDia.get(chaveDoDia(t, cfg.timezone)) || 0) >= limiteDia) {
        t = getNextSendWindowOpening(t, cfgParaDia);
        continue;
      }
      break;
    }
    const dia = chaveDoDia(t, cfg.timezone);
    porDia.set(dia, (porDia.get(dia) || 0) + 1);
    horarios.push(t);
    proximo = new Date(t.getTime() + passoMs);
  }
  return horarios;
}

/** Um horário para cada lote pendente, na ordem em que vieram. Nunca cria nem tira lote. */
export function aplicarReagendamento(lotes, opcoes) {
  const horarios = planejarReagendamento({ ...opcoes, quantidade: lotes.length });
  return lotes.map((l, i) => ({ id: l.id, scheduledAt: horarios[i] }));
}
