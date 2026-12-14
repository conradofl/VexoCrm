import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "http";
import { readFileSync } from "fs";
import { resolve } from "path";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { registerGeracaoDigitalRoutes, _setEvolutionSenderForTesting } from "../domains/geracaoDigitalRoutes.js";
import { registerContractRoutes } from "../domains/geracaoDigitalContracts/contractRoutes.js";
import { _setPgDatabasePoolForTesting } from "../services/database.js";
import {
  ehPropostaDeTeste,
  textoPrazo,
  montarCondicaoPermuta,
  montarPagamentoEmReais,
  escopoDaProposta,
  dadosDoContratoDaProposta,
  prepararTextoDoContrato,
  aplicarAjusteDoCaio,
} from "../domains/geracaoDigitalContracts/contratoDoAceite.js";
import { executarEnviarLinkProposta, executarAjustarContrato } from "../domains/goclaw/heloisaEngine.js";

// Proposta no formato da Mestre dos Jogos (14/12): R$ 3.000/mês, metade em VP$, Pix, 1º pagamento 15/01.
const PROPOSTA_MDJ = {
  prospect_name: "[TESTE] Mestre dos Jogos",
  valor_total: 3000,
  valor_vp: 1500,
  periodo_plano: "mensal",
  carencia_dias: 30,
  condicoes: "",
  itens: [
    { descricao: "Pacote: Mestre dos Jogos · Mensal (Recorrência)", valor: 3000, valor_vp: 1500 },
    { descricao: "Gestão de redes sociais - Facebook", valor: 0 },
    { descricao: "Gestão de redes sociais - Instagram", valor: 0 },
  ],
  condicoes_pagamento: {
    escolhida: { id: "cartao10", nome: "Entrada em 10x no cartão", aplica_a: "setup" },
    ofertadas: [
      { id: "pix_recorrente", nome: "Pix Recorrente", aplica_a: "mensalidade" },
      { id: "cartao10", nome: "Entrada em 10x no cartão", aplica_a: "setup" },
    ],
    primeiro_vencimento: "2027-01-15",
  },
};

describe("contratoDoAceite: regras puras", () => {
  it("marca proposta de teste pelo prefixo [TESTE]", () => {
    expect(ehPropostaDeTeste({ prospect_name: "[TESTE] Mestre dos Jogos" })).toBe(true);
    expect(ehPropostaDeTeste({ prospect_name: "Mestre dos Jogos" })).toBe(false);
  });

  it("prazo por extenso com singular e plural", () => {
    expect(textoPrazo(1)).toBe("1 (um) mês");
    expect(textoPrazo(6)).toBe("6 (seis) meses");
  });

  it("permuta mostra o VP$ e a parte em reais sai separada, com Pix e 1º pagamento", () => {
    expect(montarCondicaoPermuta(PROPOSTA_MDJ)).toContain("VP$ 1.500,00 por mês (50% do valor)");
    expect(montarCondicaoPermuta({ valor_total: 2000, valor_vp: 0 })).toBe("Não aplicável");
    const reais = montarPagamentoEmReais(PROPOSTA_MDJ);
    expect(reais).toContain("R$ 1.500,00 por mês, via Pix Recorrente.");
    expect(reais).toContain("1º pagamento em 15/01/2027.");
    expect(reais).not.toMatch(/cart[ãa]o/i);
  });

  it("serviços vêm dos itens sem a linha do pacote; prazo sai do período", () => {
    expect(escopoDaProposta(PROPOSTA_MDJ)).toEqual(["Gestão de redes sociais - Facebook", "Gestão de redes sociais - Instagram"]);
    const d = dadosDoContratoDaProposta(PROPOSTA_MDJ);
    expect(d.prazo_meses).toBe("1");
    expect(d.prazo_texto).toBe("1 (um) mês");
    expect(d.valor_reais).toBe(1500);
    expect(d.valor_vp).toBe(1500);
  });

  it("texto do modelo: prazo por extenso, serviços no objeto e ajustes antes do prazo", () => {
    const modelo = "Cláusula Segunda – Dos Objetos\nObjeto.\n\nCláusula Terceira – Das Obrigações\nX\n\nCláusula Quinta – Do Prazo\nPelo prazo de {{prazo_meses}} meses.";
    const dados = { ...dadosDoContratoDaProposta(PROPOSTA_MDJ), ajustes_caio: ["2 postagens por dia no Instagram"] };
    const t = prepararTextoDoContrato(modelo, dados);
    expect(t).toContain("Pelo prazo de {{prazo_texto}}.");
    expect(t.indexOf("Serviços contratados")).toBeLessThan(t.indexOf("Cláusula Terceira"));
    expect(t.indexOf("2 postagens por dia")).toBeLessThan(t.indexOf("Cláusula Quinta"));
    // contrato antigo (sem os campos novos) sai igual
    expect(prepararTextoDoContrato(modelo, {})).toBe(modelo);
  });

  it("ajuste do Caio gera nova versão com histórico e pode remover condição", () => {
    const base = dadosDoContratoDaProposta(PROPOSTA_MDJ);
    const v2 = aplicarAjusteDoCaio(base, { ajustes: ["2 postagens por dia", "4 vídeos por mês"], prazo_meses: 6 }, { por: "Caio" });
    expect(v2.dados.versao).toBe(2);
    expect(v2.dados.prazo_texto).toBe("6 (seis) meses");
    expect(v2.dados.ajustes_caio).toEqual(["2 postagens por dia", "4 vídeos por mês"]);
    expect(v2.dados.historico_ajustes).toHaveLength(1);
    const v3 = aplicarAjusteDoCaio(v2.dados, { remover_ajustes: ["vídeos"] });
    expect(v3.dados.versao).toBe(3);
    expect(v3.dados.ajustes_caio).toEqual(["2 postagens por dia"]);
    expect(aplicarAjusteDoCaio(v3.dados, {}).mudancas).toEqual([]);
  });
});

const MIGRATION_ESTADOS = readFileSync(
  resolve("supabase/migrations/20261102120000_create_gd_estados_clientes.sql"),
  "utf8"
);
const MIGRATION_CAMPOS = readFileSync(
  resolve("supabase/migrations/20261103120000_gd_clientes_aprovador_drive_escopo.sql"),
  "utf8"
);
const MIGRATION_TRILHA = readFileSync(
  resolve("supabase/migrations/20261103180000_gd_estados_acao_rotulo_portal.sql"),
  "utf8"
);
const MIGRATION_CONTRACTS = readFileSync(
  resolve("supabase/migrations/20260715140000_create_gd_contracts_tables.sql"),
  "utf8"
);
const MIGRATION_CLAUSULAS = readFileSync(
  resolve("supabase/migrations/20260929120000_add_clausulas_to_gd_contract_templates.sql"),
  "utf8"
);
const MIGRATION_CALENDAR = readFileSync(
  resolve("supabase/migrations/20261108100000_gd_clientes_google_calendar_email.sql"),
  "utf8"
);
const MIGRATION_BRIEFING = readFileSync(
  resolve("supabase/migrations/20261108110000_gd_clientes_briefing_scheduling.sql"),
  "utf8"
);
const MIGRATION_FRENTE5 = readFileSync(
  resolve("supabase/migrations/20261108120000_gd_clientes_briefing_docs_approval.sql"),
  "utf8"
);
const MIGRATION_FRENTE6 = readFileSync(
  resolve("supabase/migrations/20261108160000_gd_clientes_vexto_briefing_and_chips.sql"),
  "utf8"
);

let db;
let server;
let baseUrl;

function poolDe(pg) {
  const query = async (sql, params) => pg.query(sql, params);
  const client = { query, release() {} };
  return { query, connect: async () => client };
}

async function chamar(metodo, caminho, body) {
  const res = await fetch(`${baseUrl}${caminho}`, {
    method: metodo,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("Aceite público: travas, modo teste e contrato da proposta", () => {
  beforeAll(async () => {
    db = await createPgliteDb(`
      SET TimeZone = 'UTC';
      CREATE TABLE public.leads_clients (id text PRIMARY KEY, name text NOT NULL);
      INSERT INTO public.leads_clients VALUES ('geracao-digital', 'Geração Digital');

      CREATE TABLE public.tenants (id uuid PRIMARY KEY, name text);
      INSERT INTO public.tenants VALUES ('00000000-0000-0000-0000-000000000000', 'Geração Digital');

      CREATE TABLE public.tenant_modules (tenant_id uuid PRIMARY KEY, config jsonb);
      INSERT INTO public.tenant_modules VALUES (
        '00000000-0000-0000-0000-000000000000',
        '{"contratada":{"razao_social":"Geração Digital Treinamentos","cnpj":"40.508.817/0001-90","representante":"Caio Vinícius","endereco":"Av. Paraná, 65","telefone":"5534997719779","email":"contato@geracaodigital.com","comarca":"Uberlândia"}}'::jsonb
      );
    `);

    await db.exec(MIGRATION_ESTADOS);
    await db.exec(MIGRATION_CAMPOS);
    await db.exec(MIGRATION_TRILHA);
    await db.exec(MIGRATION_CONTRACTS);
    await db.exec(MIGRATION_CLAUSULAS);
    await db.exec(MIGRATION_CALENDAR);
    await db.exec(MIGRATION_BRIEFING);
    await db.exec(MIGRATION_FRENTE5);
    await db.exec(MIGRATION_FRENTE6);
    // Tabelas da GD que o boot criava (gd_proposals, gd_packages...): migration 20261126040000, a ÚLTIMA (como em produção).
    await db.exec(readFileSync(resolve("supabase/migrations/20261126040000_gd_ddl_de_runtime.sql"), "utf8"));
    // Colunas de migrations anteriores que o aceite e a Wandinha leem.
    await db.exec(`
      ALTER TABLE public.gd_proposals ADD COLUMN IF NOT EXISTS carencia_dias INTEGER;
      ALTER TABLE public.gd_proposals ADD COLUMN IF NOT EXISTS arquivada BOOLEAN NOT NULL DEFAULT false;
    `);

    // Template ativo padrão para a GD (com cláusulas estruturadas)
    await db.exec(`
      INSERT INTO public.gd_contract_templates (id, tenant_id, nome, conteudo, clausulas, ativo)
      VALUES (
        '11111111-2222-3333-4444-555555555555',
        '00000000-0000-0000-0000-000000000000',
        'Template GD Padrão',
        'CONTRATO DE PRESTAÇÃO DE SERVIÇOS\\n\\nContratante: {{razao_social}}, CNPJ: {{cnpj}}',
        '[{"id": "clausula-1", "titulo": "Cláusula 1 - Objeto", "conteudo": "Prestação de serviços digitais para {{razao_social}}"}]'::jsonb,
        true
      ) ON CONFLICT DO NOTHING;
    `);

    _setPgDatabasePoolForTesting(poolDe(db));

    const app = express();
    app.use(express.json());

    const noopAuth = (req, _res, next) => next();
    registerGeracaoDigitalRoutes(app, poolDe(db), noopAuth, () => noopAuth);
    registerContractRoutes(app);

    server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    baseUrl = `http://localhost:${server.address().port}`;
  });

  afterAll(async () => {
    _setPgDatabasePoolForTesting(null);
    _setEvolutionSenderForTesting(null);
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.close();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const payload = {
    assinatura: "assinatura-desenho",
    signer_name: "Responsável Teste",
    assinatura_metodo: "desenho",
    razao_social: "[TESTE] Mestre dos Jogos Ltda",
    cnpj: "11.222.333/0001-81",
    endereco: { cep: "38400-000", logradouro: "Rua Teste", numero: "100", bairro: "Centro", cidade: "Uberlândia", uf: "MG" },
    responsavel_nome: "Responsável Teste",
    responsavel_cpf: "529.982.247-25",
    telefone: "34900000000",
    email_contratante: "teste@exemplo.com",
    email_agenda_google: "teste@exemplo.com",
    condicao_escolhida_id: "pix_recorrente",
  };

  async function inserirProposta(id, extra = {}) {
    const p = { ...PROPOSTA_MDJ, ...extra };
    await db.query(
      `INSERT INTO public.gd_proposals (id, tenant_id, prospect_name, valor_total, valor_vp, periodo_plano, carencia_dias, condicoes, status, itens, condicoes_pagamento, validade_ate)
       VALUES ($1, '00000000-0000-0000-0000-000000000000', $2, $3, $4, $5, $6, $7, 'enviada', $8, $9, $10)`,
      [id, p.prospect_name, p.valor_total, p.valor_vp, p.periodo_plano, p.carencia_dias, p.condicoes,
       JSON.stringify(p.itens), JSON.stringify(p.condicoes_pagamento), p.validade_ate || null]
    );
  }

  it("proposta [TESTE]: grava contrato certo e não avisa ninguém; 2º aceite é barrado", async () => {
    const id = "c1111111-0000-4000-8000-000000000001";
    await inserirProposta(id);
    const avisos = [];
    _setEvolutionSenderForTesting(async (p) => { avisos.push(p); return { success: true }; });

    const r1 = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, payload);
    expect(r1.status).toBe(200);
    expect(r1.json.teste).toBe(true);
    expect(avisos).toHaveLength(0);

    const { rows } = await db.query(`SELECT dados FROM public.gd_contracts WHERE proposal_id = $1`, [id]);
    expect(rows).toHaveLength(1);
    const d = rows[0].dados;
    expect(d.condicao_permuta).toContain("VP$ 1.500,00 por mês");
    expect(d.prazo_texto).toBe("1 (um) mês");
    expect(d.cronograma_pagamento).toContain("via Pix Recorrente");
    expect(d.cronograma_pagamento).toContain("15/01/2027");
    expect(d.teste).toBe(true);

    const r2 = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, payload);
    expect(r2.status).toBe(409);
    expect(r2.json.error).toBe("PROPOSTA_JA_ACEITA");
    const again = await db.query(`SELECT count(*)::int n FROM public.gd_contracts WHERE proposal_id = $1`, [id]);
    expect(again.rows[0].n).toBe(1);
  });

  it("proposta vencida não aceita", async () => {
    const id = "c1111111-0000-4000-8000-000000000002";
    await inserirProposta(id, { validade_ate: "2020-01-01T00:00:00Z" });
    const r = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, payload);
    expect(r.status).toBe(410);
    expect(r.json.error).toBe("PROPOSTA_VENCIDA");
  });

  it("Wandinha: link de proposta [TESTE] não envia; ajuste do Caio vira versão 2", async () => {
    const id = "c1111111-0000-4000-8000-000000000003";
    await inserirProposta(id, { prospect_name: "[TESTE] Loja Link" });
    const pool = poolDe(db);

    const envio = await executarEnviarLinkProposta({ cliente: "Loja Link" }, pool);
    expect(envio.sucesso).toBe(true);
    expect(envio.enviado).toBe(false);
    expect(envio.link).toBe(`https://crm.vexoia.com/proposta/${id}`);

    const semContrato = await executarAjustarContrato({ cliente: "Loja Link", ajustes: ["x"] }, pool);
    expect(semContrato.sucesso).toBe(false);

    const ok = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, { ...payload, razao_social: "[TESTE] Loja Link Ltda" });
    expect(ok.status).toBe(200);

    const aceita = await executarEnviarLinkProposta({ cliente: "Loja Link" }, pool);
    expect(aceita.sucesso).toBe(false);

    const aj = await executarAjustarContrato({ cliente: "Loja Link", ajustes: ["2 postagens por dia no Instagram"] }, pool, { nome: "Caio" });
    expect(aj.sucesso).toBe(true);
    expect(aj.versao).toBe(2);
    expect(aj.pdf).toMatch(/\/api\/gd\/contracts\/.+\/pdf$/);
    const { rows } = await db.query(`SELECT dados FROM public.gd_contracts WHERE proposal_id = $1`, [id]);
    expect(rows[0].dados.ajustes_caio).toEqual(["2 postagens por dia no Instagram"]);
  });

  it("Wandinha: proposta real sem telefone pede o WhatsApp do cliente", async () => {
    const id = "c1111111-0000-4000-8000-000000000004";
    await inserirProposta(id, { prospect_name: "Cliente Real Sem Fone" });
    const r = await executarEnviarLinkProposta({ cliente: "Cliente Real Sem Fone" }, poolDe(db));
    expect(r.sucesso).toBe(false);
    expect(r.erro).toMatch(/WhatsApp/);
  });
});
