// Lotes criados na janela da EMPRESA (22/12/2026). Antes a tela lia n8n_settings.send_window, que não existe: os
// campos ficam soltos (send_window_start/end/days/timezone/enabled), como o servidor lê. Resultado: todo plano de lotes
// saía na janela padrão (seg a sex, 8h às 20h). Teste escrito antes da correção. Empresa fictícia.
import { describe, expect, it } from "vitest";
import { janelaDaEmpresa, planBatchTimes } from "@/lib/batchSchedule";

const BRT = "America/Sao_Paulo";
const brt = (iso: string) => new Date(`${iso}-03:00`);
const hora = (d: Date) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: BRT, weekday: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d).replace(/(\d{2}), (\d{2}:)/, "$1 $2");

const empresa = (ajustes: Record<string, unknown>) => ({ id: "loja-exemplo", n8n_settings: ajustes });

describe("plano dos lotes na janela da empresa", () => {
  it("[OBRIGATÓRIO] janela diferente do padrão (10h às 16h, seg a sáb) vale na criação dos lotes", () => {
    const janela = janelaDaEmpresa(empresa({ send_window_enabled: true, send_window_start: "10:00", send_window_end: "16:00", send_window_days: ["mon", "tue", "wed", "thu", "fri", "sat"] }));
    const t = planBatchTimes({ start: brt("2026-12-26T08:00:00"), count: 3, intervalHours: 3, size: 100, sendWindow: janela });
    // sábado vale; começa às 10h, não às 8h; o lote das 16h já está fora e vai para segunda (domingo fechado)
    expect(t.map(hora)).toEqual(["sáb., 26 10:00", "sáb., 26 13:00", "seg., 28 10:00"]);
  });

  it("[OBRIGATÓRIO] fim de semana: com a janela padrão da empresa, sexta 19h pula para segunda 8h", () => {
    const janela = janelaDaEmpresa(empresa({ send_window_enabled: true, send_window_start: "08:00", send_window_end: "20:00", send_window_days: ["mon", "tue", "wed", "thu", "fri"] }));
    const t = planBatchTimes({ start: brt("2026-12-25T19:00:00"), count: 2, intervalHours: 2, size: 50, sendWindow: janela });
    expect(t.map(hora)).toEqual(["sex., 25 19:00", "seg., 28 08:00"]);
  });

  it("empresa sem janela cadastrada segue o padrão (como hoje)", () => {
    expect(janelaDaEmpresa(empresa({}))).toEqual({});
    expect(janelaDaEmpresa(null)).toBeUndefined();
    const t = planBatchTimes({ start: brt("2026-12-26T09:00:00"), count: 1, intervalHours: 1, size: 10, sendWindow: janelaDaEmpresa(empresa({})) });
    expect(t.map(hora)).toEqual(["seg., 28 08:00"]); // sábado fora do padrão seg a sex
  });

  it("formato antigo aninhado (send_window) ainda é aceito", () => {
    expect(janelaDaEmpresa(empresa({ send_window: { start: "09:00" } }))).toEqual({ start: "09:00" });
  });
});
