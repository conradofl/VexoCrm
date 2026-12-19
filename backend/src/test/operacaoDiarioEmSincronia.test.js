// A operação de cada empresa (leads_clients.operacao) e o diário de eventos usam o MESMO conceito (18/12/2026).
// Combinado com a sessão do diário: se o CHECK da coluna ganhar um valor, OPERACOES (diario.js) muda junto,
// e a Wandinha (empresaDaGd) continua lendo só 'gd'. Este teste trava os três juntos.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { OPERACOES } from "../diario/diario.js";

const migration = readFileSync(resolve("supabase/migrations/20261218130000_leads_clients_operacao.sql"), "utf8");
const empresas = readFileSync(resolve("src/domains/goclaw/wandinhaEmpresas.js"), "utf8");

describe("operação da empresa e diário de eventos em sincronia", () => {
  it("os valores do CHECK de leads_clients.operacao são exatamente as operações do diário", () => {
    const check = migration.match(/CHECK \(operacao IN \(([^)]*)\)\)/);
    expect(check).not.toBeNull();
    const valores = check[1].split(",").map((v) => v.trim().replace(/'/g, "")).sort();
    expect(valores).toEqual(Object.keys(OPERACOES).sort());
  });

  it("cada operação aponta para o esquema diario_<operacao>", () => {
    for (const [op, cfg] of Object.entries(OPERACOES)) expect(cfg.esquema).toBe(`diario_${op}`);
  });

  it("a Wandinha filtra pela operação 'gd', que existe no diário", () => {
    expect(empresas).toMatch(/operacao = 'gd'/);
    expect(OPERACOES.gd).toBeDefined();
  });
});
