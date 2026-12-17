// A Wandinha acha e reenvia contrato (17/12/2026). Nomes, números e links inventados; SQL de verdade (PGlite).
// Dublê só no que sai do processo: IA, WhatsApp e o arquivo guardado.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

vi.mock("../services/evolution.js", async (o) => ({
  ...(await o()),
  sendTextMessageViaEvolution: vi.fn(async () => ({ waMessageId: "m" })),
  sendMediaMessageViaEvolution: vi.fn(async () => ({ waMessageId: "d" })),
}));
vi.mock("../chatbot-ai-engine.js", async (o) => ({ ...(await o()), transcribeAudio: vi.fn(async () => null) }));
vi.mock("../services/storage.js", async (o) => ({ ...(await o()), getContractBuffer: vi.fn(async () => ({ buffer: Buffer.from("%PDF final") })) }));

import { processarMensagemHeloisa, processarVozHeloisa } from "../domains/goclaw/heloisaEngine.js";
import { comparaNome, MARCA_DO_LINK, situacaoDoContrato } from "../domains/goclaw/wandinhaContratos.js";
import { transcribeAudio } from "../chatbot-ai-engine.js";
import { getContractBuffer } from "../services/storage.js";
import { sendMediaMessageViaEvolution, sendTextMessageViaEvolution } from "../services/evolution.js";

const CAIO = "5534911110002";
const CONRADO = "5534911110001";
const EQUIPE = "5534911110009";
const LINK_CLIENTE = "https://assina.exemplo/cliente-456";
const PEDIDO = "preciso do contrato da Dalva perfumaria pra assinar e encaminhar pra cliente";
const ambiente = { ...process.env };
let db, pool, ia, idas;

const fala = (content) => ({ role: "assistant", content });
let n = 0;
const chama = (name, args) => ({ role: "assistant", content: null, tool_calls: [{ id: `c${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE public.heloisa_execucoes (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), canal TEXT, solicitante_nome TEXT, solicitante_telefone TEXT,
      solicitante_papel TEXT, client_id TEXT, texto_entrada TEXT, tipo_entrada TEXT, ferramenta_executada VARCHAR(100), parametros JSONB, resultado JSONB,
      resposta_saida TEXT, status TEXT, erro_detalhes TEXT, tempo_execucao_ms INT, created_at TIMESTAMPTZ DEFAULT clock_timestamp());
    CREATE TABLE public.heloisa_usuarios_autorizados (id UUID DEFAULT gen_random_uuid(), client_id TEXT, nome TEXT, telefone TEXT, papel TEXT, ativo BOOLEAN DEFAULT true);
    CREATE TABLE public.gd_colaboradores (id UUID DEFAULT gen_random_uuid(), nome TEXT, funcao TEXT, telefone TEXT, email TEXT, ativo BOOLEAN DEFAULT true);
    CREATE TABLE public.gd_proposals (id UUID PRIMARY KEY, prospect_name TEXT);
    CREATE TABLE public.gd_contracts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, proposal_id UUID, dados JSONB DEFAULT '{}', status TEXT,
      provider_id TEXT, provider_name TEXT, sign_url TEXT, arquivado BOOLEAN, owner_company TEXT, signed_file_path TEXT, signed_file_name TEXT,
      created_at TIMESTAMPTZ DEFAULT clock_timestamp(), updated_at TIMESTAMPTZ DEFAULT now());
    INSERT INTO public.heloisa_usuarios_autorizados (client_id, nome, telefone, papel) VALUES
      ('geracao-digital','Conrado Teste','${CONRADO}','Diretor Executivo / Sócio'), ('geracao-digital','Caio Teste','${CAIO}','Diretor Comercial / Sócio');
    INSERT INTO public.gd_colaboradores (nome, funcao, telefone) VALUES ('Beltrano','Diretor de arte','${EQUIPE}');
  `);
  pool = { query: async (q, p) => { try { return await db.query(q, p); } catch (e) { if (e?.code === "42P01") return { rows: [] }; throw e; } } };
});
afterAll(() => db?.close());

beforeEach(async () => {
  await db.exec("DELETE FROM public.heloisa_execucoes; DELETE FROM public.gd_contracts;");
  process.env = { ...ambiente, GEMINI_API_KEY: "k" };
  delete process.env.GROQ_API_KEY;
  ia = [];
  idas = [];
  sendTextMessageViaEvolution.mockClear();
  sendMediaMessageViaEvolution.mockClear();
  for (const m of ["log", "warn", "error"]) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async (u, i) => {
    if (!String(u).includes("generativelanguage")) return new Response("", { status: 401 });
    idas.push(i.body);
    const m = ia.shift();
    return m ? new Response(JSON.stringify({ choices: [{ message: m }] }), { status: 200 }) : new Response("", { status: 429 });
  }));
});
afterEach(() => { process.env = { ...ambiente }; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const criar = (dados = {}, colunas = {}) => {
  const c = { status: "gerado", provider_id: null, sign_url: null, signed_file_path: null, owner_company: "geracao-digital", ...colunas };
  return db.query(
    "INSERT INTO public.gd_contracts (dados, status, provider_id, sign_url, signed_file_path, owner_company) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [JSON.stringify({ razao_social: "Dalva Perfumaria", contratada_representante: "Caio Teste de Oliveira", valor_total: 12000, prazo_meses: 12, ...dados }), c.status, c.provider_id, c.sign_url, c.signed_file_path, c.owner_company]
  );
};
const pedir = (phone, texto = PEDIDO, args = { cliente: "Dalva perfumaria" }, x = {}) => {
  ia = [chama("reenviar_contrato", args), fala("Mandei o contrato para a cliente!")];
  return processarMensagemHeloisa({ phone, texto, pool, instanceName: "vexo-adm-wandinha-gd", ...x });
};
const recebido = (phone) => sendTextMessageViaEvolution.mock.calls.map((c) => c[0]).filter((m) => m.number === phone).map((m) => m.text).join("\n");
const todos = () => [...sendTextMessageViaEvolution.mock.calls, ...sendMediaMessageViaEvolution.mock.calls].map((c) => c[0].number);
const linkNaoVazou = async (link) => {
  const { rows } = await db.query("SELECT * FROM public.heloisa_execucoes");
  const logs = ["log", "warn", "error"].flatMap((m) => console[m].mock.calls);
  expect(JSON.stringify(rows)).not.toContain(link);
  expect(idas.join()).not.toContain(link);
  expect(JSON.stringify(logs)).not.toContain(link);
};

describe.each([["Caio", CAIO], ["Conrado", CONRADO]])("pedido das 14:52, vindo de %s", (quem, phone) => {
  it.each(["texto", "áudio"])("por %s, em análise: situação, quadro do contrato e PDF", async (via) => {
    const { rows } = await criar();
    transcribeAudio.mockImplementation(async (_b, _m, o) => (o?.reserva ? PEDIDO : null));
    const r = via === "texto" ? await pedir(phone) : await pedir(phone, "[áudio]", undefined, { audioBase64: "AAAA", audioFalhou: true });
    expect(r.resposta).toContain("em análise, ninguém assinou ainda");
    expect(r.resposta).toContain("Valor total: R$");
    expect(r.resposta).toContain(`/api/gd/contracts/${rows[0].id}/pdf`);
    expect(r.resposta).not.toContain("Mandei o contrato para a cliente");
    expect(new Set(todos())).toEqual(new Set([phone]));
  });

  it("falta o cliente: o link dele vai só para quem pediu", async () => {
    await criar({}, { status: "aguardando_assinatura", provider_id: "doc1", sign_url: LINK_CLIENTE });
    const r = await pedir(phone);
    expect(recebido(phone)).toContain(LINK_CLIENTE);
    expect(recebido(phone)).toContain("não mandei nada a ele");
    expect(r.resposta).toContain(MARCA_DO_LINK);
    expect(new Set(todos())).toEqual(new Set([phone]));
    await linkNaoVazou(LINK_CLIENTE);
  });

  it("assinatura da GD parou no meio: manda para a tela de contratos, sem prometer link", async () => {
    await criar({}, { status: "aguardando_assinatura", provider_id: "doc1" });
    const r = await pedir(phone);
    expect(r.resposta).toContain("parou no meio. Abre a tela de contratos");
    expect(r.resposta).not.toContain(MARCA_DO_LINK);
  });

  it("aprovado e sem documento: diz que falta assinar, não pergunta se tem algo a corrigir", async () => {
    await criar({ aprovacao: { sha256_pdf: "abc" }, ajuste_espera_por: "Conrado" });
    const r = await pedir(phone);
    expect(r.resposta).toContain("aprovado, falta assinar");
    expect(r.resposta).toContain("Não gerei outro");
    expect(r.resposta).not.toMatch(/corrigir|\/pdf/);
  });

  it("recusado: conta o motivo e não manda o link antigo", async () => {
    await criar({ assinatura: { situacao: "recusado", erro: "O cliente recusou: valor diferente." } }, { status: "aguardando_assinatura", provider_id: "d", sign_url: LINK_CLIENTE });
    const r = await pedir(phone);
    expect(r.resposta).toContain("assinatura recusada. Motivo: O cliente recusou: valor diferente.");
    expect(recebido(phone)).not.toContain(LINK_CLIENTE);
  });

  it("assinado: manda o PDF final como arquivo", async () => {
    await criar({}, { status: "assinado", signed_file_path: "k/final.pdf" });
    const r = await pedir(phone);
    expect(sendMediaMessageViaEvolution).toHaveBeenCalledTimes(1);
    expect(sendMediaMessageViaEvolution.mock.calls[0][0]).toMatchObject({ number: phone, mediaType: "document", mimetype: "application/pdf" });
    expect(r.resposta).toContain("assinado pelos dois lados");
  });

  it("assinado sem arquivo guardado: diz isso, não finge que mandou", async () => {
    getContractBuffer.mockResolvedValueOnce(null);
    await criar({}, { status: "assinado", signed_file_path: "k/sumiu.pdf" });
    expect((await pedir(phone)).resposta).toContain("não está guardado");
    expect(sendMediaMessageViaEvolution).not.toHaveBeenCalled();
  });

  it("não achou: não diz que não existe nem pede valor", async () => {
    await criar({ razao_social: "Oficina do Zé" });
    const r = await pedir(phone);
    expect(r.resposta).toContain("Não achei contrato com o nome");
    expect(r.resposta).not.toMatch(/não existe|valor|escopo/i);
  });

  it("nome só parecido: pergunta, não manda", async () => {
    await criar({ razao_social: "Dalba Perfumes" });
    const r = await pedir(phone);
    expect(r.resposta).toMatch(/É este\?\n1\. Dalba Perfumes/);
    expect(r.resposta).not.toContain("/pdf");
  });

  it("dois contratos: pergunta qual e manda o escolhido", async () => {
    await criar({ versao: 1 }, { status: "assinado", signed_file_path: "k/a.pdf" });
    await db.exec("UPDATE public.gd_contracts SET created_at = now() - interval '2 days'");
    const { rows } = await criar({ versao: 2 });
    const r = await pedir(phone);
    expect(r.resposta).toMatch(/Qual deles\?\n1\. .*em análise.*\n2\. .*assinado/);
    expect((await pedir(phone, "o primeiro", { cliente: "Dalva perfumaria", opcao: 1 })).resposta).toContain(rows[0].id);
  });
});

describe("contrato: limites", () => {
  it("equipe não recebe, nem com 'diretor' no cargo", async () => {
    await criar({}, { sign_url: LINK_CLIENTE, provider_id: "d", status: "aguardando_assinatura" });
    const r = await pedir(EQUIPE);
    expect(r.resposta).toContain("só com o Caio ou o Conrado");
    expect(recebido(EQUIPE)).not.toContain(LINK_CLIENTE);
  });

  it("arquivado, comercial do Vexo e de teste não aparecem; o de teste, só se pedirem", async () => {
    await criar({}, { owner_company: "vexo" });
    await criar();
    await db.exec("UPDATE public.gd_contracts SET arquivado = true WHERE owner_company <> 'vexo'");
    await criar({ teste: true });
    expect((await pedir(CAIO, "me manda o contrato [TESTE] Dalva", { cliente: "[TESTE] Dalva" })).resposta).toContain("/pdf");
    expect((await pedir(CAIO)).resposta).toContain("Não achei contrato");
  });

  it("pela voz do CRM só conta a situação", async () => {
    await criar({}, { status: "aguardando_assinatura", provider_id: "d", sign_url: LINK_CLIENTE });
    ia = [chama("reenviar_contrato", { cliente: "Dalva perfumaria" }), fala("x")];
    const r = await processarVozHeloisa({ text: "me manda o contrato da Dalva", userName: "Conrado Teste", pool, goclawDir: "/tmp/nao" });
    expect(r.responseText).toContain("falta o cliente assinar");
    expect(r.responseText).toContain("pelo WhatsApp");
    expect(JSON.stringify(r)).not.toContain(LINK_CLIENTE);
  });

  it("contrato novo: com um em aberto não gera; pedido vago não gera; pedido claro espera o sim", async () => {
    const gerar = async (texto, cliente) => {
      ia = [chama("gerar_contrato_gomes", { cliente_nome: cliente, valor: 1500 }), fala("Gerei!")];
      return (await processarMensagemHeloisa({ phone: CAIO, texto, pool })).resposta;
    };
    const total = async () => Number((await db.query("SELECT count(*) c FROM public.gd_contracts")).rows[0].c);
    await criar();
    expect(await gerar("gera o contrato da Dalva Perfumaria no valor de 1500", "Dalva Perfumaria")).toContain("Já existe contrato em aberto de Dalva Perfumaria");
    expect(await gerar("gera o contrato da Dalba Perfumaria no valor de 1500", "Dalba Perfumaria")).toContain("Já existe contrato em aberto");
    expect(await gerar("preciso do contrato da Padaria Sol, é 1500", "Padaria Sol")).toContain("não gerei nenhum");
    expect(await total()).toBe(1);
    expect(await gerar("gera um contrato novo para a Padaria Sol no valor de 1500", "Padaria Sol")).toContain("contrato NOVO para *Padaria Sol*, R$ 1.500,00 por mês");
    expect(await total()).toBe(1);
    await processarMensagemHeloisa({ phone: CAIO, texto: "sim", pool });
    expect(await total()).toBe(2);
  });

  it("já tem um assinado: avisa e só gera outro depois do sim", async () => {
    await criar({}, { status: "assinado", signed_file_path: "k/a.pdf" });
    ia = [chama("gerar_contrato_gomes", { cliente_nome: "Dalva Perfumaria", valor: 1500 }), fala("Gerei!")];
    const r = await processarMensagemHeloisa({ phone: CAIO, texto: "gera um contrato novo da Dalva Perfumaria de 1500", pool });
    expect(r.resposta).toContain("Já existe um contrato ASSINADO de Dalva Perfumaria");
    expect(Number((await db.query("SELECT count(*) c FROM public.gd_contracts")).rows[0].c)).toBe(1);
  });

  it("situação e nome", () => {
    expect(situacaoDoContrato({ status: "aguardando_assinatura" })).toBe("analise");
    expect(situacaoDoContrato({ status: "gerado", provider_id: "reservado:x" })).toBe("analise");
    expect(situacaoDoContrato({ status: "em_correcao", sign_url: "x" })).toBe("correcao");
    const c = { dados: { razao_social: "DALVA PERFUMARIA LTDA" } };
    for (const t of ["Dalva", "dalva perfumaria", "contrato da Dalva", "Dal va Perfumaria"]) expect(comparaNome(t, c)).toBe("certo");
    expect(comparaNome("Dalvo", c)).toBe("parecido");
    expect(comparaNome("Oficina", c)).toBeNull();
    expect(comparaNome("contrato da cliente", c)).toBeNull();
  });
});
