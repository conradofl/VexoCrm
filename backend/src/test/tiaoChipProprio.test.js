import { afterEach, describe, expect, it, vi } from "vitest";
import { despacharVigia, resolverInstanciaTiao } from "../scripts/vigia-gd.mjs";

// Conrado, 19/12/2026: o Tião avisa pelo chip 34 99830-2176, nunca pelo chip da Wandinha (número da GD).
describe("Tião: chip próprio, nunca o da Wandinha", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sem variável, usa o chip de avisos do Conrado e ignora GD_EVOLUTION_INSTANCE", () => {
    const env = { GD_EVOLUTION_INSTANCE: "vexo-adm-wandinha-gd" };
    expect(resolverInstanciaTiao(undefined, env)).toBe("vexo-adm-chip-disparo");
  });

  it("TIAO_EVOLUTION_INSTANCE troca o chip sem deploy", () => {
    expect(resolverInstanciaTiao("", { TIAO_EVOLUTION_INSTANCE: " outro-chip " })).toBe("outro-chip");
  });

  it("recusa o chip da Wandinha, venha de onde vier", () => {
    expect(() => resolverInstanciaTiao("", { TIAO_EVOLUTION_INSTANCE: "vexo-adm-wandinha-gd" })).toThrow(/Wandinha/);
    expect(() => resolverInstanciaTiao("vexo-adm-Wandinha")).toThrow(/Wandinha/);
  });

  it("envio real sai pelo chip de avisos mesmo com GD_EVOLUTION_INSTANCE apontando para a Wandinha", async () => {
    vi.stubEnv("GD_EVOLUTION_INSTANCE", "vexo-adm-wandinha-gd");
    vi.stubEnv("TIAO_EVOLUTION_INSTANCE", "");
    const evolutionSender = vi.fn().mockResolvedValue({ ok: true });
    await despacharVigia({
      briefingTexto: "x",
      relatorio: {},
      dryRun: false,
      evolutionSender,
      config: { whatsappNumbers: "5534999999999", evolutionUrl: "http://evo.invalid", evolutionApiKey: "k" },
    });
    expect(evolutionSender).toHaveBeenCalled();
    for (const [args] of evolutionSender.mock.calls) expect(args.instanceName).toBe("vexo-adm-chip-disparo");
  });
});
