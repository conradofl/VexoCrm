// campaign/leadStateShadow.js: comparação pura entre o andamento do JSON e o da tabela campaign_lead_state.
import { describe, expect, it } from "vitest";
import { compararAndamento, compararAndamentoComTabela } from "../campaign/leadStateShadow.js";

const C1 = "c1";
const C2 = "c2";
const match = (id, progress) => ({ id, leadImportItem: progress ? { progress } : null });

describe("compararAndamento", () => {
  it("[OBRIGATÓRIO] iguais: nenhuma divergência", () => {
    const r = compararAndamento({
      matches: [match(C1, { status: "aguardando_usuario", nextStepIndex: 1 })],
      linhas: [{ campaign_id: C1, status: "aguardando_usuario", next_step_index: 1 }],
    });
    expect(r).toEqual({ comparadas: 1, divergencias: [] });
  });

  it("[OBRIGATÓRIO] cada tipo de divergência", () => {
    const r = compararAndamento({
      matches: [
        match(C1, { status: "finalizado", nextStepIndex: null }),
        match(C2, { status: "aguardando_usuario", nextStepIndex: "2" }),
        match("c3", { status: "aguardando_usuario", nextStepIndex: 1 }),
        match("c4", null), // casou só por telefone/importação: nada a comparar
      ],
      linhas: [
        { campaign_id: C1, status: "aguardando_usuario", next_step_index: 1 },
        { campaign_id: C2, status: "aguardando_usuario", next_step_index: 1 },
        { campaign_id: "c5", status: "aguardando_usuario", next_step_index: 1 },
      ],
    });
    expect(r.comparadas).toBe(4);
    expect(r.divergencias.map((d) => `${d.tipo}:${d.campaignId}`).sort()).toEqual(["etapa:c2", "so_na_tabela:c5", "so_no_json:c3", "status:c1"]);
  });

  it("nunca lança: banco fora devolve null", async () => {
    const pool = { query: async () => { throw new Error("db fora"); } };
    expect(await compararAndamentoComTabela({ clientId: "x", phone: "5534991892122", matches: [], pool })).toBeNull();
  });
});
