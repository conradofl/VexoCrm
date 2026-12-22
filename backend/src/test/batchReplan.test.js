// Reespaçar os lotes quando a data da campanha muda (22/12/2026, falha achada ao mostrar a configuração nos Lotes):
// antes, lote i = nova data + i × intervalo, sem janela e sem o máximo por dia salvo (batching.maxPerDay). Agora, com
// máximo salvo, o servidor usa o MESMO plano da tela (lib/batchSchedule.ts): pula fora da janela da empresa e para de
// pôr lote num dia (no fuso da empresa) quando o máximo é atingido. Sem máximo salvo, continua como era.
// Testes escritos antes da mudança. Datas e empresa fictícias.
import { describe, expect, it } from "vitest";
import { planejarReagendamento, aplicarReagendamento } from "../campaign/batchReplan.js";

const BRT = "America/Sao_Paulo";
const brt = (iso) => new Date(`${iso}-03:00`); // horário de Brasília
const hora = (d) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: BRT, weekday: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d).replace(/(\d{2}), (\d{2}:)/, "$1 $2");

describe("reespaçar lotes com o máximo por dia", () => {
  it("[OBRIGATÓRIO] janela diferente do padrão (10h às 16h, seg a sáb): nenhum lote fora dela; máximo de 3 lotes por dia", () => {
    const janela = { send_window_enabled: true, send_window_start: "10:00", send_window_end: "16:00", send_window_days: ["mon", "tue", "wed", "thu", "fri", "sat"], send_window_timezone: BRT };
    const t = planejarReagendamento({ base: brt("2026-12-22T09:00:00"), quantidade: 7, intervaloHoras: 1, tamanho: 100, maxPorDia: 300, janela });
    expect(t.map(hora)).toEqual([
      "ter., 22 10:00", "ter., 22 11:00", "ter., 22 12:00",
      "qua., 23 10:00", "qua., 23 11:00", "qua., 23 12:00",
      "qui., 24 10:00",
    ]);
  });

  it("[OBRIGATÓRIO] fim de semana fora da janela (seg a sex): sexta à tarde pula para segunda", () => {
    const janela = { send_window_enabled: true, send_window_start: "08:00", send_window_end: "20:00", send_window_days: ["mon", "tue", "wed", "thu", "fri"] };
    const t = planejarReagendamento({ base: brt("2026-12-25T18:00:00"), quantidade: 3, intervaloHoras: 1, tamanho: 50, maxPorDia: 100, janela });
    expect(t.map(hora)).toEqual(["sex., 25 18:00", "sex., 25 19:00", "seg., 28 08:00"]);
  });

  it("[OBRIGATÓRIO] virada de dia conta no fuso da empresa, não em UTC", () => {
    // janela desligada (envia a qualquer hora), 2 lotes por dia. 20h e 21h de Brasília já são o dia seguinte em UTC:
    // contando em UTC o terceiro lote cairia às 22h do mesmo dia; no fuso certo ele vai para o dia 23.
    const janela = { send_window_enabled: false };
    const t = planejarReagendamento({ base: brt("2026-12-22T20:00:00"), quantidade: 3, intervaloHoras: 1, tamanho: 100, maxPorDia: 200, janela });
    expect(t.map(hora)).toEqual(["ter., 22 20:00", "ter., 22 21:00", "qua., 23 08:00"]);
  });

  it("[OBRIGATÓRIO] lote maior que o máximo diário: 1 lote por dia, o lote nunca é partido", () => {
    const t = planejarReagendamento({ base: brt("2026-12-22T09:00:00"), quantidade: 3, intervaloHoras: 1, tamanho: 100, maxPorDia: 50, janela: {} });
    expect(t.map(hora)).toEqual(["ter., 22 09:00", "qua., 23 08:00", "qui., 24 08:00"]);
  });

  it("[OBRIGATÓRIO] campanha antiga sem ritmo salvo (sem máximo): continua como era, nova data + i × intervalo", () => {
    const base = brt("2026-12-22T22:00:00");
    const t = planejarReagendamento({ base, quantidade: 3, intervaloHoras: null, tamanho: null, maxPorDia: null, janela: {} });
    expect(t.map((d) => d.getTime() - base.getTime())).toEqual([0, 3_600_000, 7_200_000]);
    const comIntervalo = planejarReagendamento({ base, quantidade: 2, intervaloHoras: 2, tamanho: 100, maxPorDia: null, janela: {} });
    expect(comIntervalo[1].getTime() - base.getTime()).toBe(7_200_000);
  });

  it("[OBRIGATÓRIO] simulação: mudar a data não duplica nem perde lote (cada lote pendente ganha exatamente um horário)", () => {
    const lotes = Array.from({ length: 243 }, (_, i) => ({ id: `lote-${i + 1}`, status: i % 7 === 0 ? "paused" : "scheduled" }));
    const janela = { send_window_enabled: true, send_window_start: "08:00", send_window_end: "20:00", send_window_days: ["mon", "tue", "wed", "thu", "fri"] };
    const plano = aplicarReagendamento(lotes, { base: brt("2026-12-22T09:00:00"), intervaloHoras: 1, tamanho: 10, maxPorDia: 100, janela });
    expect(plano).toHaveLength(243);
    expect(new Set(plano.map((p) => p.id)).size).toBe(243);
    expect(plano.map((p) => p.id).sort()).toEqual(lotes.map((l) => l.id).sort());
    // horários em ordem, sem dois lotes no mesmo instante
    for (let i = 1; i < plano.length; i += 1) expect(plano[i].scheduledAt.getTime()).toBeGreaterThan(plano[i - 1].scheduledAt.getTime());
    // nunca mais de 10 lotes (100 pessoas) no mesmo dia de Brasília
    const porDia = new Map();
    for (const p of plano) {
      const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: BRT, day: "2-digit", month: "2-digit" }).format(p.scheduledAt);
      porDia.set(dia, (porDia.get(dia) || 0) + 1);
    }
    expect(Math.max(...porDia.values())).toBeLessThanOrEqual(10);
  });
});
