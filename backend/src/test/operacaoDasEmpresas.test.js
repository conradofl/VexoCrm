// De qual operação é cada empresa (planta de 18/12/2026, "pode planta 1" do Conrado).
// A migration REAL marca as empresas; a Wandinha só enxerga as 'gd' e nunca cai na Nous por engano.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import {
  HELOISA_TOOLS,
  executarAuditarGeralVexo,
  executarConsultarCampanhasVexo,
  executarConsultarChipsWhatsapp,
  executarConsultarClienteOuLead,
  executarConsultarDashboardVexo,
} from "../domains/goclaw/heloisaEngine.js";
import { empresaDaGd, idsDasEmpresasGd, RECUSA_FORA_DA_GD } from "../domains/goclaw/wandinhaEmpresas.js";
import { validateOnboardingPayload } from "../onboarding/routes.js";

const MIGRATION = readFileSync(resolve("supabase/migrations/20261218130000_leads_clients_operacao.sql"), "utf8");

// As 15 empresas de produção em 18/12/2026.
const EMPRESAS_DE_PRODUCAO = [
  ["geracao-digital", "Geracao Digital"], ["vexo-adm", "Vexo Adm"], ["hostery-tech", "Hostery Tech"],
  ["tinge-brasil", "Tinge Brasil"], ["gesthor-empresarial", "Gesthor Empresarial"], ["via-permuta-3", "Via Permuta 3"],
  ["nous-gestao", "Nous Gestao"], ["iluminus", "Iluminus"], ["container-led", "Container Led"], ["udi-capas", "UDI Capas"],
  ["advocacia-almeida", "Advocacia Almeida"], ["vp-litoral-norte", "VP Litoral Norte"], ["daflo", "Daflo"], ["dalu", "DALU"],
  ["mestre-dos-jogos", "Mestre dos jogos"],
];

let db, pool;

beforeAll(async () => {
  db = await createPgliteDb(`
    CREATE TABLE public.leads_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE public.leads (id SERIAL PRIMARY KEY, client_id TEXT, nome TEXT, phone TEXT, telefone TEXT, stage TEXT, status TEXT, last_message_at TIMESTAMPTZ);
    CREATE TABLE public.campaigns (id TEXT PRIMARY KEY, client_id TEXT, name TEXT, status TEXT, target_count INT, sent_count INT, replied_count INT,
      failed_count INT, pending_count INT, chip_name TEXT, chip_phone TEXT, error_message TEXT, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE public.campaign_dispatches (id SERIAL PRIMARY KEY, campaign_id TEXT, error_message TEXT);
    CREATE TABLE public.lead_client_evolution_instances (id SERIAL PRIMARY KEY, client_id TEXT, name TEXT, phone TEXT, number TEXT, active BOOLEAN, connection_state TEXT);
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.gd_proposals (id UUID PRIMARY KEY, prospect_name TEXT);
    CREATE TABLE public.gd_contracts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), proposal_id UUID, dados JSONB DEFAULT '{}', status TEXT, provider_id TEXT,
      sign_url TEXT, arquivado BOOLEAN, owner_company TEXT, signed_file_path TEXT, signed_file_name TEXT, created_at TIMESTAMPTZ DEFAULT now());
  `);
  // Tabelas reais da GD (gd_clientes, gd_estados) para a busca de cliente da Wandinha.
  const pasta = resolve("supabase/migrations");
  for (const f of readdirSync(pasta).filter((n) => /create_gd_estados_clientes|gd_clientes_|gd_estados_acao/.test(n)).sort()) {
    await db.exec(readFileSync(resolve(pasta, f), "utf8"));
  }
  for (const [id, nome] of EMPRESAS_DE_PRODUCAO) await db.query("INSERT INTO public.leads_clients (id, name) VALUES ($1, $2)", [id, nome]);
  await db.exec(MIGRATION);
  await db.exec(`
    INSERT INTO public.leads (client_id, nome, phone, stage, status) VALUES
      ('tinge-brasil', 'Joana Tinta', '5534911110000', 'novo', 'parado'),
      ('vexo-adm', 'Joana Conrado', '5534922220000', 'novo', 'parado');
    INSERT INTO public.campaigns (id, client_id, name, status) VALUES
      ('c1', 'tinge-brasil', 'Campanha Tinge', 'active'),
      ('c2', 'vexo-adm', 'Campanha do Conrado', 'active'),
      ('c3', 'nous-gestao', 'Campanha Nous', 'paused'),
      ('c4', NULL, 'Campanha sem empresa', 'paused');
    INSERT INTO public.lead_client_evolution_instances (client_id, name, phone, active, connection_state) VALUES
      ('tinge-brasil', 'chip-tinge', '5534933330000', true, 'open'),
      ('vexo-adm', 'chip-do-conrado', '5534944440000', true, 'close');
  `);
  pool = { query: vi.fn((q, p) => db.query(q, p)) };
});
afterAll(() => db.close());

describe("migration 20261218130000: a marca de cada empresa", () => {
  it("vexo-adm fica 'conrado' e as outras 14 ficam 'gd' (geracao-digital e gesthor inclusive)", async () => {
    const { rows } = await db.query("SELECT id, operacao FROM public.leads_clients ORDER BY id");
    expect(rows).toHaveLength(15);
    expect(rows.filter((r) => r.operacao === "conrado").map((r) => r.id)).toEqual(["vexo-adm"]);
    expect(rows.filter((r) => r.operacao === "gd")).toHaveLength(14);
    expect(rows.find((r) => r.id === "geracao-digital").operacao).toBe("gd");
    expect(rows.find((r) => r.id === "gesthor-empresarial").operacao).toBe("gd");
  });

  it("rodar de novo não muda nada (idempotente)", async () => {
    await db.exec(MIGRATION);
    const { rows } = await db.query("SELECT count(*)::int n FROM public.leads_clients WHERE operacao = 'conrado'");
    expect(rows[0].n).toBe(1);
  });

  it("empresa sem operação ou com valor fora de gd/conrado é recusada pelo banco", async () => {
    await expect(db.query("INSERT INTO public.leads_clients (id, name) VALUES ('sem-marca', 'Sem Marca')")).rejects.toThrow(/null/i);
    await expect(db.query("INSERT INTO public.leads_clients (id, name, operacao) VALUES ('x', 'X', 'outra')")).rejects.toThrow(/check/i);
  });
});

describe("Wandinha só enxerga empresas da GD", () => {
  it("empresaDaGd acha por id e por nome, recusa a do Conrado e não inventa empresa", async () => {
    expect(await empresaDaGd("tinge-brasil", pool)).toEqual({ clientId: "tinge-brasil", clientName: "Tinge Brasil" });
    expect(await empresaDaGd("Tinge", pool)).toEqual({ clientId: "tinge-brasil", clientName: "Tinge Brasil" });
    expect(await empresaDaGd("NUS", pool)).toEqual({ clientId: "nous-gestao", clientName: "Nous Gestao" });
    expect(await empresaDaGd("Vexo Adm", pool)).toMatchObject({ erro: RECUSA_FORA_DA_GD, foraDaGd: true });
    expect((await empresaDaGd("Padaria Inexistente", pool)).erro).toMatch(/Não achei essa empresa entre as da GD/);
    expect(await idsDasEmpresasGd(pool)).not.toContain("vexo-adm");
  });

  it("auditoria geral soma só as empresas da GD; pedir a do Conrado é recusado", async () => {
    const geral = await executarAuditarGeralVexo({}, pool);
    expect(geral).toMatchObject({ sucesso: true, tenant: "Todas as empresas da GD", leadsParados: 1 });
    expect(geral.chipsDetalhe.join()).not.toMatch(/conrado/);
    expect(geral.campanhasPorStatus).toEqual([{ status: "active", total: 1 }, { status: "paused", total: 1 }]);
    expect(await executarAuditarGeralVexo({ tenant_id: "vexo-adm" }, pool)).toMatchObject({ sucesso: false, erro: RECUSA_FORA_DA_GD });
  });

  it("busca de lead não acha lead da operação do Conrado, nem pelo telefone", async () => {
    const r = await executarConsultarClienteOuLead({ termo_busca: "Joana" }, pool);
    expect(r.leads.map((l) => l.nome)).toEqual(["Joana Tinta"]);
    expect((await executarConsultarClienteOuLead({ termo_busca: "5534922220000" }, pool)).totalLeads).toBe(0);
  });

  it("campanhas e painel: nome desconhecido pergunta, nunca cai na Nous", async () => {
    pool.query.mockClear();
    const camp = await executarConsultarCampanhasVexo({ empresa_nome: "Padaria Inexistente" }, pool);
    expect(camp).toMatchObject({ sucesso: false, corrigivel: true });
    expect(camp.erro).toMatch(/Não achei essa empresa entre as da GD/);
    const painel = await executarConsultarDashboardVexo({ empresa_nome: "Padaria Inexistente" }, pool);
    expect(painel.sucesso).toBe(false);
    expect(pool.query.mock.calls.some(([, p]) => JSON.stringify(p || []).includes("nous-gestao"))).toBe(false);
    expect((await executarConsultarCampanhasVexo({}, pool)).sucesso).toBe(false);
  });

  it("campanhas da empresa pedida, sem campanha órfã de outra empresa", async () => {
    const r = await executarConsultarCampanhasVexo({ empresa_nome: "Tinge Brasil" }, pool);
    expect(r.campanhas.map((c) => c.nome)).toEqual(["Campanha Tinge"]);
    expect((await executarConsultarCampanhasVexo({ empresa_nome: "Vexo Adm" }, pool)).erro).toBe(RECUSA_FORA_DA_GD);
    expect((await executarConsultarDashboardVexo({ empresa_nome: "Vexo Adm" }, pool)).erro).toBe(RECUSA_FORA_DA_GD);
  });

  it("chips: sem empresa lista só os da GD; a do Conrado é recusada", async () => {
    const r = await executarConsultarChipsWhatsapp({}, pool);
    expect(r.totalChips).toBe(1);
    expect(r.mensagem).not.toMatch(/chip-do-conrado/);
    expect((await executarConsultarChipsWhatsapp({ empresa_nome: "vexo-adm" }, pool)).erro).toBe(RECUSA_FORA_DA_GD);
  });

  it("as descrições das ferramentas não oferecem empresa fora da GD", () => {
    const texto = JSON.stringify(HELOISA_TOOLS);
    expect(texto).not.toMatch(/qualquer tenant|Vexo OS inteiro|Nous Gest|NUS/);
  });
});

describe("empresa nova pela API de onboarding exige a operação", () => {
  const base = { company_name: "Padaria", evolution_instance: "chip", campaign_name: "c", templates: [{}] };
  it("sem operacao dá erro; com gd ou conrado passa", () => {
    expect(validateOnboardingPayload(base).map((e) => e.field)).toContain("operacao");
    expect(validateOnboardingPayload({ ...base, operacao: "outra" }).map((e) => e.field)).toContain("operacao");
    expect(validateOnboardingPayload({ ...base, operacao: "gd" })).toEqual([]);
    expect(validateOnboardingPayload({ ...base, operacao: "conrado" })).toEqual([]);
  });
});
