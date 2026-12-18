// Vex: a equipe pede pela Wandinha, o rascunho nasce na empresa do cliente pela porta do agente (token da própria
// empresa), a 1ª mensagem é só texto e nada é disparado.
import { describe, expect, it, vi } from "vitest";
import {
  conferirPasso1,
  criarRascunhoVex,
  montarSequencia,
  opcoesDeDisparo,
  resolverEmpresaDoCliente,
  tokenDaEmpresa,
} from "../services/vexCampanha.js";
import { HELOISA_TOOLS } from "../domains/goclaw/heloisaEngine.js";

const TOKEN_UDI = "u".repeat(40);
const TOKEN_NOUS = "n".repeat(40);
const ENV = { PORT: "3001", CAMPAIGN_AGENT_TOKENS: `udi-capas=${TOKEN_UDI},nous-gestao=${TOKEN_NOUS}` };
const EMPRESAS = [
  { id: "udi-capas", name: "UDI Capas", operacao: "gd" },
  { id: "nous-gestao", name: "Nous Gestao", operacao: "gd" },
  { id: "tinge-brasil", name: "Tinge Brasil", operacao: "gd" },
  { id: "vexo-adm", name: "Vexo Adm", operacao: "conrado" },
];

function poolFalso({ gd = [], empresas = EMPRESAS, planilhas = [] } = {}) {
  return {
    query: vi.fn(async (sql, params = []) => {
      if (sql.includes("gd_clientes")) return { rows: gd };
      if (sql.includes("leads_clients") && sql.includes("WHERE id")) return { rows: empresas.filter((e) => e.id === params[0]) };
      if (sql.includes("leads_clients")) return { rows: empresas };
      if (sql.includes("lead_imports")) return { rows: planilhas };
      return { rows: [] };
    }),
  };
}

const ABERTURAS = Array.from({ length: 12 }, (_, i) => `Oi, tudo bem? Posso te contar uma novidade rapidinho? ${i}`);
const llmBom = vi.fn(async () => JSON.stringify({ abertura: ABERTURAS[0], variacoes: ABERTURAS.slice(1), porta: ["A capa nova chegou com 20% até sexta.", "Quer que eu separe a sua?"], resumo: "abre curto, oferta depois" }));

function fetchFalso() {
  return vi.fn(async (url, init) => {
    if (url.endsWith("/api/campaign-agent/lead-batches")) {
      return new Response(JSON.stringify({ planilhas: [{ id: "imp-1", nome: "Vex · Clientes · Lote 01 · 30 leads", leads: 30 }] }), { status: 201 });
    }
    if (url.endsWith("/api/campaign-agent/drafts")) {
      return new Response(JSON.stringify({ item: { id: "camp-1", status: "draft" } }), { status: 201 });
    }
    return new Response("{}", { status: 404 });
  });
}

describe("Vex: empresa do cliente", () => {
  it("acha a empresa pelo nome, sem acento e sem espaço", async () => {
    expect(await resolverEmpresaDoCliente(poolFalso(), "Udi capas")).toEqual({ clientId: "udi-capas", nome: "UDI Capas" });
    expect(await resolverEmpresaDoCliente(poolFalso(), "Nous Gestão")).toEqual({ clientId: "nous-gestao", nome: "Nous Gestao" });
  });

  it("prefere a ligação gravada em gd_clientes", async () => {
    const pool = poolFalso({
      gd: [{ nome: "Vox2You", cliente_client_id: "vox-2-you" }],
      empresas: [...EMPRESAS, { id: "vox-2-you", name: "Vox2You", operacao: "gd" }],
    });
    expect(await resolverEmpresaDoCliente(pool, "vox2you")).toEqual({ clientId: "vox-2-you", nome: "Vox2You" });
  });

  it("não inventa empresa", async () => {
    const r = await resolverEmpresaDoCliente(poolFalso(), "Padaria do Zé");
    expect(r.clientId).toBeUndefined();
    expect(r.erro).toMatch(/não tem empresa no Vexo/);
  });

  it("token é o da própria empresa", () => {
    expect(tokenDaEmpresa("udi-capas", ENV)).toBe(TOKEN_UDI);
    expect(tokenDaEmpresa("vexo-adm", ENV)).toBeNull();
  });
});

describe("Vex: sequência e trava do passo 1", () => {
  it("abertura só texto, porta depois da resposta e link num passo de link", () => {
    const seq = montarSequencia({ abertura: "Oi!", variacoes: ["Opa!"], porta: ["Conteúdo"], link: "https://x.com" });
    expect(seq.map((p) => [p.type, p.triggerMode])).toEqual([["text", "immediate"], ["text", "after_reply"], ["link", "with_previous"]]);
    expect(seq[2].linkUrl).toBe("https://x.com");
    expect(conferirPasso1(seq, opcoesDeDisparo())).toBeNull();
  });

  it("sem waitForReply o Vexo manda tudo junto: o link já conta como passo 1", () => {
    const seq = montarSequencia({ abertura: "Oi!", porta: ["Conteúdo"], link: "https://x.com" });
    expect(conferirPasso1(seq, { waitForReply: false })).toMatch(/passo 3 é "link"/);
  });

  it("recusa link e mídia na abertura", () => {
    expect(conferirPasso1([{ order: 1, type: "text", text: "veja www.x.com" }], { waitForReply: true })).toMatch(/link no texto/);
    expect(conferirPasso1([{ order: 1, type: "text", text: "oi", image: { url: "a.jpg" } }], { waitForReply: true })).toMatch(/leva image/);
    expect(conferirPasso1([{ order: 1, type: "video" }], { waitForReply: true })).toMatch(/"video"/);
  });
});

describe("Vex: rascunho pela porta do agente", () => {
  it("separa o lote da tag e salva o rascunho na empresa do cliente, com o token dela, sem disparar", async () => {
    const fetchImpl = fetchFalso();
    const r = await criarRascunhoVex(
      { cliente: "UDI Capas", objetivo: "voltar cliente antigo", publico_tag: "Clientes", quantidade: 30, link: "https://udicapas.com.br/natal" },
      { pool: poolFalso(), env: ENV, fetchImpl, llm: llmBom, pedidoPor: "Caio" }
    );
    expect(r.ok).toBe(true);
    expect(r.rascunho).toMatchObject({ id: "camp-1", clientId: "udi-capas" });
    expect(r.leads).toBe(30);

    const [urlLote, initLote] = fetchImpl.mock.calls[0];
    expect(urlLote).toBe("http://127.0.0.1:3001/api/campaign-agent/lead-batches");
    expect(initLote.headers.authorization).toBe(`Bearer ${TOKEN_UDI}`);
    expect(JSON.parse(initLote.body)).toMatchObject({ clientId: "udi-capas", origem: { tipo: "tag", tag: "Clientes" }, tamanho: 30, quantidade: 1 });

    const [urlDraft, initDraft] = fetchImpl.mock.calls[1];
    expect(urlDraft).toBe("http://127.0.0.1:3001/api/campaign-agent/drafts");
    expect(initDraft.headers.authorization).toBe(`Bearer ${TOKEN_UDI}`);
    const corpo = JSON.parse(initDraft.body);
    expect(corpo).toMatchObject({ clientId: "udi-capas", importId: "imp-1", mode: "disparo" });
    for (const proibida of ["status", "scheduledFor", "isRecurring", "triggerType"]) expect(corpo).not.toHaveProperty(proibida);
    const seq = corpo.analyticsMeta.sequence;
    expect(seq[0]).toMatchObject({ type: "text", triggerMode: "immediate", text: ABERTURAS[0] });
    expect(seq[0].textVariants).toHaveLength(11);
    expect(seq.at(-1)).toMatchObject({ type: "link", linkUrl: "https://udicapas.com.br/natal" });
    expect(corpo.analyticsMeta.dispatchOptions).toMatchObject({ waitForReply: true, dispatchChipIds: [], handoffEnabled: false });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("usa planilha que já existe sem separar lote", async () => {
    const fetchImpl = fetchFalso();
    const pool = poolFalso({ planilhas: [{ id: "imp-9", source_name: "Clientes 2025", imported_rows: 80 }] });
    const r = await criarRascunhoVex({ cliente: "nous", publico_planilha: "Clientes 2025" }, { pool, env: ENV, fetchImpl, llm: llmBom });
    expect(r.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({ clientId: "nous-gestao", importId: "imp-9" });
  });

  it("empresa sem token: recusa e não chama a porta", async () => {
    const fetchImpl = fetchFalso();
    const r = await criarRascunhoVex({ cliente: "Tinge Brasil", publico_tag: "x" }, { pool: poolFalso(), env: ENV, fetchImpl, llm: llmBom });
    expect(r.ok).toBe(false);
    expect(r.erro).toMatch(/não tem token/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("empresa da operação do Conrado: recusa, mesmo achando pelo nome", async () => {
    const fetchImpl = fetchFalso();
    const r = await criarRascunhoVex({ cliente: "Vexo Adm", publico_tag: "x" }, { pool: poolFalso(), env: ENV, fetchImpl, llm: llmBom });
    expect(r.ok).toBe(false);
    expect(r.erro).toMatch(/não é empresa da operação da GD/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sem público: pergunta antes", async () => {
    const r = await criarRascunhoVex({ cliente: "UDI Capas" }, { pool: poolFalso(), env: ENV, fetchImpl: fetchFalso(), llm: llmBom });
    expect(r).toEqual({ ok: false, erro: expect.stringMatching(/Diga o público/) });
  });

  it("IA que insiste em link na abertura: nada é salvo", async () => {
    const fetchImpl = fetchFalso();
    const llmRuim = vi.fn(async () => JSON.stringify({ abertura: "Olha https://x.com", variacoes: ABERTURAS.slice(1), porta: ["oi"] }));
    const r = await criarRascunhoVex({ cliente: "UDI Capas", publico_planilha: "Base" }, {
      pool: poolFalso({ planilhas: [{ id: "imp-2", source_name: "Base", imported_rows: 10 }] }), env: ENV, fetchImpl, llm: llmRuim,
    });
    expect(r.ok).toBe(false);
    expect(llmRuim).toHaveBeenCalledTimes(3);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("Wandinha conhece o Vex", () => {
  it("a ferramenta está na lista da Wandinha e só pede o cliente como obrigatório", () => {
    const tool = HELOISA_TOOLS.find((t) => t.function.name === "vex_criar_rascunho_campanha");
    expect(tool).toBeDefined();
    expect(tool.function.parameters.required).toEqual(["cliente"]);
  });
});
