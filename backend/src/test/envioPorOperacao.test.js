import { describe, it, expect, vi } from "vitest";
import {
  enviarPeloChipDoConrado,
  enviarPorOperacao,
  lerOperacaoDaEmpresa,
} from "../services/envioPorOperacao.js";
import { cobrarColaboradorTorreViaWandinha } from "../domains/superadmin/torreClientesService.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function poolComOperacao(mapa) {
  return {
    query: vi.fn(async (sql, params = []) => {
      if (/FROM public\.leads_clients/i.test(sql)) {
        const op = mapa[params[0]];
        return { rows: op ? [{ operacao: op }] : [] };
      }
      return { rows: [] };
    }),
  };
}

describe("chip pela operação da empresa", () => {
  it("lê a operação de leads_clients", async () => {
    const pool = poolComOperacao({ "vexo-adm": "conrado", "tinge-brasil": "gd" });
    expect(await lerOperacaoDaEmpresa(pool, "vexo-adm")).toBe("conrado");
    expect(await lerOperacaoDaEmpresa(pool, "tinge-brasil")).toBe("gd");
    expect(await lerOperacaoDaEmpresa(pool, "nao-existe")).toBe(null);
  });

  it("operação do Conrado sai pelo vexo-adm-chip-disparo, com o mesmo destinatário e texto", async () => {
    const enviar = vi.fn(async () => ({ key: { id: "x" } }));
    const res = await enviarPeloChipDoConrado({ numero: "5534900000001", texto: "oi", enviar, env: {} });
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar.mock.calls[0][0]).toMatchObject({
      instanceName: "vexo-adm-chip-disparo",
      number: "5534900000001",
      text: "oi",
    });
    expect(res.instanceName).toBe("vexo-adm-chip-disparo");
  });

  it("recusa o chip da Wandinha na operação do Conrado e não envia", async () => {
    const enviar = vi.fn();
    await expect(
      enviarPeloChipDoConrado({
        numero: "5534900000001",
        texto: "oi",
        enviar,
        env: { AVISOS_CONRADO_INSTANCIA: "vexo-adm-wandinha-gd" },
      })
    ).rejects.toThrow(/Wandinha/);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("empresa GD continua no chip da GD; empresa do Conrado não passa pelo da GD", async () => {
    const pool = poolComOperacao({ "vexo-adm": "conrado", "tinge-brasil": "gd" });
    const enviarConrado = vi.fn(async () => ({ envio: {}, instanceName: "vexo-adm-chip-disparo" }));
    const enviarGd = vi.fn(async () => ({ envio: {}, instanceName: "vexo-adm-wandinha-gd" }));

    const gd = await enviarPorOperacao({ pool, clientId: "tinge-brasil", numero: "551", texto: "t", enviarConrado, enviarGd });
    expect(gd.operacao).toBe("gd");
    expect(enviarGd).toHaveBeenCalledWith(expect.objectContaining({ numero: "551", texto: "t" }));
    expect(enviarConrado).not.toHaveBeenCalled();

    const cr = await enviarPorOperacao({ pool, clientId: "vexo-adm", numero: "552", texto: "u", enviarConrado, enviarGd });
    expect(cr.operacao).toBe("conrado");
    expect(enviarConrado).toHaveBeenCalledWith({ numero: "552", texto: "u" });
    expect(enviarGd).toHaveBeenCalledTimes(1);
  });

  it("empresa sem operação não envia por nenhum chip", async () => {
    const pool = poolComOperacao({});
    const enviarConrado = vi.fn();
    const enviarGd = vi.fn();
    await expect(
      enviarPorOperacao({ pool, clientId: "sumiu", numero: "551", texto: "t", enviarConrado, enviarGd })
    ).rejects.toThrow(/sem operação/);
    expect(enviarConrado).not.toHaveBeenCalled();
    expect(enviarGd).not.toHaveBeenCalled();
  });
});

describe("Torre de Clientes usa o chip da operação", () => {
  it("cobrança ao colaborador passa clientId e o mesmo destinatário", async () => {
    const pool = poolComOperacao({ "vexo-adm": "conrado" });
    const enviar = vi.fn(async () => ({ envio: { key: { id: "1" } }, instanceName: "vexo-adm-chip-disparo", operacao: "conrado" }));
    const res = await cobrarColaboradorTorreViaWandinha(
      pool,
      { clientId: "vexo-adm", clientName: "Vexo", responsavel: "Caio", mensagemCustomizada: "cobrança teste" },
      { enviar }
    );
    expect(enviar).toHaveBeenCalledTimes(1);
    const arg = enviar.mock.calls[0][0];
    expect(arg.clientId).toBe("vexo-adm");
    expect(arg.texto).toBe("cobrança teste");
    expect(arg.numero).toBe(res.telefone);
    expect(res.sucesso).toBe(true);
  });

  it("mensagem à empresa vai ao telefone da empresa pelo chip da operação", async () => {
    const pool = poolComOperacao({ "tinge-brasil": "gd" });
    const enviar = vi.fn(async () => ({ envio: {}, instanceName: "vexo-adm-wandinha-gd", operacao: "gd" }));
    const res = await cobrarColaboradorTorreViaWandinha(
      pool,
      { clientId: "tinge-brasil", clientName: "Tinge", destino: "empresa", telefoneEmpresa: "5534900000002", mensagemCustomizada: "olá" },
      { enviar }
    );
    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: "tinge-brasil", numero: "5534900000002", texto: "olá" })
    );
    expect(res.sucesso).toBe(true);
  });

  it("a Torre não chama mais o envio da Wandinha direto", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../domains/superadmin/torreClientesService.js", import.meta.url)),
      "utf8"
    );
    expect(src).not.toMatch(/enviarMensagemWhatsAppComFallback/);
  });
});
