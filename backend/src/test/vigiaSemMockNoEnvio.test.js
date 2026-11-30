import { describe, expect, it } from "vitest";
import { executarCicloVigia } from "../scripts/vigia-gd.mjs";

// Tião religado em 30/11/2026: envio real nunca pode sair com os clientes de demonstração.
describe("Vigia GD: envio real sem dados simulados", () => {
  it("sem GOCLAW_READ_TOKEN, o envio real falha em vez de mandar relatório falso", async () => {
    await expect(
      executarCicloVigia({ dispatch: true, token: "", goclawToken: "" }),
    ).rejects.toThrow(/envio real cancelado/);
  });

  it("com a API dos clientes fora do ar, o envio real falha", async () => {
    await expect(
      executarCicloVigia({ dispatch: true, token: "x", apiUrl: "http://127.0.0.1:9", goclawToken: "" }),
    ).rejects.toThrow(/API dos clientes falhou/);
  });

  it("modo leitura (sem envio) continua podendo usar a demonstração", async () => {
    const r = await executarCicloVigia({ dispatch: false, token: "", goclawToken: "" });
    expect(r.despacho.dryRun).toBe(true);
    expect(r.origemDescricao).toMatch(/Mock/);
  });
});
