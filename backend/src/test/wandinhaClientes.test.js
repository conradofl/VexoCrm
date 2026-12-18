// Consultas de cliente da Wandinha contra as migrations REAIS da GD (17/12/2026). Com banco de mentira, colunas que não
// existem em produção passavam, o erro era engolido e ela dizia que o cliente não existia.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { executarConsultarClienteOuLead, executarConsultarOperacao, obterSnapshotOperacional, processarMensagemHeloisa, resolverDestinatarioWhatsApp } from "../domains/goclaw/heloisaEngine.js";

const pasta = resolve("supabase/migrations");
const migrations = readdirSync(pasta).filter((f) => /create_gd_estados_clientes|gd_clientes_|gd_estados_acao/.test(f)).sort();
let db, pool;

beforeAll(async () => {
  db = await createPgliteDb(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.leads_clients (id TEXT PRIMARY KEY, name TEXT, operacao TEXT NOT NULL);
    INSERT INTO public.leads_clients VALUES ('geracao-digital', 'GD', 'gd');
    CREATE TABLE public.gd_proposals (id UUID PRIMARY KEY, prospect_name TEXT);
    CREATE TABLE public.gd_contracts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), proposal_id UUID, dados JSONB DEFAULT '{}', status TEXT, provider_id TEXT,
      sign_url TEXT, arquivado BOOLEAN, owner_company TEXT, signed_file_path TEXT, signed_file_name TEXT, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE public.leads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, nome TEXT, telefone TEXT NOT NULL, phone TEXT, stage TEXT, status TEXT);
  `);
  for (const f of migrations) await db.exec(readFileSync(resolve(pasta, f), "utf8"));
  const novo = async (nome, fone, etapa, horas) => {
    const { rows } = await db.query("INSERT INTO public.gd_clientes (dono_client_id, nome, origem, aprovador_nome, aprovador_telefone) VALUES ('geracao-digital', $1, 'fluxo', 'Maria Exemplo', $2) RETURNING id", [nome, fone]);
    await db.query(`SELECT public.gd_registrar_evento($1, $2, now() - make_interval(hours => $3), false, 'fluxo', 'sistema', 'teste')`, [rows[0].id, etapa, horas]);
  };
  await novo("Dalva Perfumaria", "5534900001111", "GRUPOS_CRIADOS", 30); // prazo de 24 h: atrasada
  await novo("Oficina Boa", null, "BRIEFING_AGENDADO", 1); // no prazo
  pool = { query: (q, p) => db.query(q, p) };
});
afterAll(() => db.close());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Wandinha: cliente da GD no esquema real", () => {
  it("[CASO REAL 17/12] acha a cliente cadastrada, com etapa e contrato", async () => {
    await db.exec(`INSERT INTO public.gd_contracts (dados, status, owner_company) VALUES ('{"razao_social":"Dalva Perfumaria"}', 'gerado', 'geracao-digital')`);
    const r = await executarConsultarClienteOuLead({ termo_busca: "Dalva" }, pool);
    expect(r).toMatchObject({ sucesso: true, totalClientesGd: 1, contratos: [{ cliente: "Dalva Perfumaria", status: "gerado" }] });
    expect(r.clientesGd[0]).toMatchObject({ nome: "Dalva Perfumaria", aprovador_nome: "Maria Exemplo" });
    expect(r.clientesGd[0].etapa).toBeTruthy();
    expect((await executarConsultarClienteOuLead({ termo_busca: "(34) 90000-1111" }, pool)).totalClientesGd).toBe(1);
  });

  it("banco com erro não vira 'não existe'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await executarConsultarClienteOuLead({ termo_busca: "Dalva" }, { query: async () => { throw new Error("coluna não existe"); } });
    expect(r.sucesso).toBe(false);
    expect(r.erro).toContain("não quer dizer que o cliente não existe");
  });

  it("prazo vencido é só de quem venceu mesmo, na ferramenta e na voz", async () => {
    expect((await executarConsultarOperacao({ tipo: "clientes_atrasados" }, pool)).clientesAtrasados.map((c) => c.nome)).toEqual(["Dalva Perfumaria"]);
    expect((await obterSnapshotOperacional(pool)).clientesAtrasados.map((c) => c.nome)).toEqual(["Dalva Perfumaria"]);
  });

  it("destinatário pelo nome do cliente usa o telefone do aprovador", async () => {
    expect(await resolverDestinatarioWhatsApp({ destinatario: "Dalva" }, pool)).toEqual({ numero: "5534900001111", nome: "Maria Exemplo (Dalva Perfumaria)" });
    expect((await resolverDestinatarioWhatsApp({ destinatario: "Oficina Boa" }, pool)).erro).toContain("Não encontrei o telefone");
  });

  it("entrada de cliente só orienta: nada de grupo nem mensagem sem um diretor conferir", async () => {
    process.env.GEMINI_API_KEY = "k";
    for (const m of ["log", "warn", "error"]) vi.spyOn(console, m).mockImplementation(() => {});
    const falas = [{ role: "assistant", content: null, tool_calls: [{ id: "1", type: "function", function: { name: "executar_onboarding_cliente", arguments: '{"cliente_nome":"Dalva Perfumaria"}' } }] }, { role: "assistant", content: "Criei os grupos!" }];
    const urls = [];
    vi.stubGlobal("fetch", vi.fn(async (u) => { urls.push(String(u)); return new Response(JSON.stringify({ choices: [{ message: falas.shift() }] }), { status: 200 }); }));
    const r = await processarMensagemHeloisa({ phone: "5534997719779", texto: "faz a entrada da Dalva Perfumaria", pool: { query: async (q, p) => db.query(q, p).catch(() => ({ rows: [] })) } });
    expect(r.resposta).toContain("ficha do cliente");
    expect(r.resposta).toContain("Não criei nada");
    expect(urls.some((u) => /group|sendText/.test(u))).toBe(false);
    delete process.env.GEMINI_API_KEY;
  });
});
