import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import {
  calcularVencimentoContrato,
  avaliarContratos,
  gerarBlocoContratos,
  executarCicloVigia,
} from "../scripts/vigia-gd.mjs";

// 09h de Brasília = 12h UTC
const quarta = new Date("2026-12-02T12:00:00Z"); // quarta-feira, 02/12/2026
const segunda = new Date("2026-12-07T12:00:00Z"); // segunda-feira, 07/12/2026

function cliente(extra) {
  return { id: "x", nome_empresa: "Cliente", estado_atual: "ATIVO", ...extra };
}

describe("calcularVencimentoContrato", () => {
  it("trimestral, semestral e anual a partir do início", () => {
    expect(calcularVencimentoContrato({ inicio: "2026-09-22", periodo: "trimestral", agora: quarta }))
      .toMatchObject({ vencimento: "22/12/2026", diasRestantes: 20 });
    expect(calcularVencimentoContrato({ inicio: "2026-06-12", periodo: "semestral", agora: quarta }))
      .toMatchObject({ vencimento: "12/12/2026", diasRestantes: 10 });
    expect(calcularVencimentoContrato({ inicio: "2025-12-05", periodo: "anual", agora: quarta }))
      .toMatchObject({ vencimento: "05/12/2026", diasRestantes: 3 });
  });

  it("renova em ciclos: contrato antigo aponta para o fim do ciclo corrente", () => {
    // trimestral iniciado em 22/03/2026: ciclos vencem 22/06, 22/09, 22/12
    expect(calcularVencimentoContrato({ inicio: "2026-03-22", periodo: "trimestral", agora: quarta }))
      .toMatchObject({ vencimento: "22/12/2026", diasRestantes: 20 });
  });

  it("vencimento hoje dá 0 dias; fim de mês curto não estoura", () => {
    expect(calcularVencimentoContrato({ inicio: "2026-09-02", periodo: "trimestral", agora: quarta }))
      .toMatchObject({ diasRestantes: 0 });
    expect(calcularVencimentoContrato({ inicio: "2026-08-31", periodo: "semestral", agora: quarta }))
      .toMatchObject({ vencimento: "28/02/2027" });
  });

  it("usa o dia de Brasília, não o de UTC", () => {
    // 01h UTC de 03/12 ainda é 02/12 em Brasília
    const noite = new Date("2026-12-03T01:00:00Z");
    expect(calcularVencimentoContrato({ inicio: "2026-09-22", periodo: "trimestral", agora: noite }).diasRestantes).toBe(20);
  });

  it("sem início, início inválido ou mensal devolve null", () => {
    expect(calcularVencimentoContrato({ inicio: null, periodo: "anual", agora: quarta })).toBeNull();
    expect(calcularVencimentoContrato({ inicio: "lixo", periodo: "anual", agora: quarta })).toBeNull();
    expect(calcularVencimentoContrato({ inicio: "2026-01-01", periodo: "mensal", agora: quarta })).toBeNull();
  });
});

describe("avaliarContratos", () => {
  it("avisa só nos marcos de 20, 10 e 3 dias", () => {
    const clientes = [
      cliente({ nome_empresa: "Vinte", contrato_inicio: "2026-09-22", contrato_periodo: "trimestral" }),
      cliente({ nome_empresa: "Dez", contrato_inicio: "2026-06-12", contrato_periodo: "semestral" }),
      cliente({ nome_empresa: "Tres", contrato_inicio: "2025-12-05", contrato_periodo: "anual" }),
      cliente({ nome_empresa: "Quinze", contrato_inicio: "2026-09-17", contrato_periodo: "trimestral" }),
      cliente({ nome_empresa: "Mensal", contrato_inicio: "2026-11-22", contrato_periodo: "mensal" }),
    ];
    const { avisos, pendencias } = avaliarContratos(clientes, quarta);
    expect(avisos.map((a) => [a.nome_empresa, a.marco])).toEqual([["Tres", 3], ["Dez", 10], ["Vinte", 20]]);
    expect(pendencias).toEqual([]);
  });

  it("na segunda cobre os marcos que caíram no sábado e no domingo", () => {
    const clientes = [
      // vence 25/12: sábado 05/12 = 20 dias; segunda 07/12 = 18 dias
      cliente({ nome_empresa: "Sabado", contrato_inicio: "2026-09-25", contrato_periodo: "trimestral" }),
      // vence 16/12: domingo 06/12 = 10 dias; segunda = 9 dias
      cliente({ nome_empresa: "Domingo", contrato_inicio: "2026-06-16", contrato_periodo: "semestral" }),
      // vence 24/12: segunda = 17 dias, fora da janela
      cliente({ nome_empresa: "Fora", contrato_inicio: "2026-09-24", contrato_periodo: "trimestral" }),
    ];
    const { avisos } = avaliarContratos(clientes, segunda);
    expect(avisos.map((a) => [a.nome_empresa, a.marco, a.dias_restantes])).toEqual([
      ["Domingo", 10, 9],
      ["Sabado", 20, 18],
    ]);
    // Em dia que não é segunda, 18 dias não avisa
    expect(avaliarContratos([clientes[0]], new Date("2026-12-08T12:00:00Z")).avisos).toEqual([]);
  });

  it("cliente ATIVO sem data ou sem tipo vira pendência e não gera alerta", () => {
    const { avisos, pendencias } = avaliarContratos([
      cliente({ nome_empresa: "SemNada" }),
      cliente({ nome_empresa: "SemTipo", contrato_inicio: "2026-09-22" }),
      cliente({ nome_empresa: "SemData", contrato_periodo: "anual" }),
      cliente({ nome_empresa: "Funil", estado_atual: "BRIEFING_AGENDADO" }),
      cliente({ nome_empresa: "Fim", estado_atual: "ENCERRADO", contrato_inicio: "2026-09-22", contrato_periodo: "trimestral" }),
    ], quarta);
    expect(avisos).toEqual([]);
    expect(pendencias).toEqual([
      { nome_empresa: "SemNada", falta: ["data de início", "tipo"] },
      { nome_empresa: "SemTipo", falta: ["tipo"] },
      { nome_empresa: "SemData", falta: ["data de início"] },
    ]);
  });
});

describe("gerarBlocoContratos e ciclo do Tião", () => {
  const contratos = {
    avisos: [{ nome_empresa: "Tres", periodo: "anual", marco: 3, dias_restantes: 3, vencimento: "05/12/2026" }],
    pendencias: [{ nome_empresa: "SemNada", falta: ["data de início", "tipo"] }],
  };

  it("só sai no check-in da manhã", () => {
    const bloco = gerarBlocoContratos(contratos, "checkin");
    expect(bloco).toContain("📄 *Contratos*");
    expect(bloco).toContain("🚨 *Tres*: contrato anual vence em 05/12/2026 (faltam 3 dias)");
    expect(bloco).toContain("Sem data ou tipo de contrato (1): SemNada");
    expect(gerarBlocoContratos(contratos, "checkout")).toBe("");
    expect(gerarBlocoContratos({ avisos: [], pendencias: [] }, "checkin")).toBe("");
  });

  it("o bloco é anexado ao briefing do ciclo (sem IA)", async () => {
    const r = await executarCicloVigia({
      periodo: "checkin",
      dispatch: false,
      agora: quarta,
      goclawToken: "",
      clientes: [cliente({ nome_empresa: "Vinte", contrato_inicio: "2026-09-22", contrato_periodo: "trimestral" })],
    });
    expect(r.briefingTexto).toContain("🔔 *Vinte*: contrato trimestral vence em 22/12/2026 (faltam 20 dias)");
  });
});

describe("migration 20261202120000", () => {
  it("cria os dois campos opcionais e recusa tipo inválido", async () => {
    const db = await createPgliteDb("CREATE TABLE public.gd_clientes (id int PRIMARY KEY, nome text)");
    await db.exec("INSERT INTO public.gd_clientes VALUES (1, 'antigo')");
    const sql = readFileSync(resolve("supabase/migrations/20261202120000_gd_clientes_contrato_vencimento.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql); // idempotente
    const { rows } = await db.query("SELECT nome, contrato_inicio, contrato_periodo FROM public.gd_clientes");
    expect(rows).toEqual([{ nome: "antigo", contrato_inicio: null, contrato_periodo: null }]);
    await db.exec("UPDATE public.gd_clientes SET contrato_inicio = '2026-09-22', contrato_periodo = 'anual'");
    await expect(db.exec("UPDATE public.gd_clientes SET contrato_periodo = 'bienal'")).rejects.toThrow();
    await db.close();
  });
});
