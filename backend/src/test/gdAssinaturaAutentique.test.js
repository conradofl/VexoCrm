// Assinatura do contrato GD pelo Autentique. O Autentique é dublado (é o que sai do processo); banco em PGlite.
// Dados fictícios.
import crypto from "crypto";
import http from "http";
import { readFileSync } from "fs";
import { resolve } from "path";
import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import {
  conferirAssinatura, conferirPendentes, devolverParaCorrecao, donoEhDaGd, enviarParaAssinatura, faltasParaAssinar, usarPdfAprovado, voltarParaOCaio,
} from "../domains/geracaoDigitalContracts/assinaturaService.js";
import { configAssinatura, podeAprovarContrato } from "../domains/geracaoDigitalContracts/assinaturaConfig.js";
import { assinaturaDoWebhookConfere, CAMINHO_WEBHOOK_AUTENTIQUE, registerContractWebhookRoutes } from "../domains/geracaoDigitalContracts/webhookRoutes.js";
import { aplicarAjusteDoCaio } from "../domains/geracaoDigitalContracts/contratoDoAceite.js";
import { renderContractPdf } from "../domains/geracaoDigitalContracts/contractVisualRenderer.js";
import { baixarPdf, consultarDocumento, criarDocumento, ErroAutentique } from "../services/autentique.js";

const T = "00000000-0000-0000-0000-000000000000";
const DONO = { name: "Fulano Teste de Souza", email: "gd@exemplo.com" };
const ligada = { modo: "ligada" };
let db, pool;

beforeAll(async () => {
  db = await createPgliteDb(`
    CREATE TABLE public.leads_clients (id text PRIMARY KEY, name text NOT NULL);
    INSERT INTO public.leads_clients VALUES ('geracao-digital', 'GD');
    CREATE TABLE public.tenants (id uuid PRIMARY KEY, name text);
    INSERT INTO public.tenants VALUES ('00000000-0000-0000-0000-000000000000', 'GD');
    CREATE TABLE public.tenant_modules (tenant_id uuid PRIMARY KEY, config jsonb);
  `);
  for (const m of ["20261102120000_create_gd_estados_clientes", "20260715140000_create_gd_contracts_tables", "20261126040000_gd_ddl_de_runtime"]) {
    await db.exec(readFileSync(resolve(`supabase/migrations/${m}.sql`), "utf8"));
  }
  await db.exec(`ALTER TABLE public.gd_contracts ADD COLUMN IF NOT EXISTS arquivado boolean NOT NULL DEFAULT false;
    ALTER TABLE public.gd_contracts ADD COLUMN IF NOT EXISTS signed_file_path text, ADD COLUMN IF NOT EXISTS signed_file_name text,
      ADD COLUMN IF NOT EXISTS signed_uploaded_at timestamptz, ADD COLUMN IF NOT EXISTS signed_uploaded_by text;`);
  pool = { query: (s, p) => db.query(s, p) };
});
afterAll(() => db.close());
beforeEach(() => { enviarEmail.mockClear(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const DADOS = {
  razao_social: "Loja Teste Ltda", cnpj: "11222333000181", representante_nome: "Cliente Teste", email_contratante: "cliente@exemplo.com",
  responsavel_cpf: "529.982.247-25", contratada_representante: "Fulano Teste Oliveira de Souza",
};
async function contrato(dados = {}) {
  const { rows } = await db.query(`INSERT INTO public.gd_contracts (tenant_id, dados, status) VALUES ($1, $2, 'gerado') RETURNING id`, [T, JSON.stringify({ ...DADOS, ...dados })]);
  return rows[0].id;
}
const ler = async (id) => (await db.query(`SELECT * FROM public.gd_contracts WHERE id = $1`, [id])).rows[0];
const montarPdf = async () => Object.assign(Buffer.from("%PDF-teste"), { assinaturas: { contratada: { x: 10, y: 50, z: 2 }, contratante: { x: 60, y: 50, z: 2 } } });

/** Autentique de mentira, com memória. */
function falso(extra = {}) {
  const docs = new Map();
  const api = {
    docs,
    donoDaChave: vi.fn(async () => DONO),
    criarDocumento: vi.fn(async (d) => {
      const doc = {
        id: crypto.randomUUID(), name: d.nome, files: {},
        signatures: d.signatarios.map((s, i) => ({ public_id: `s${i}`, name: s.name || null, email: s.email || null, link: i ? { short_link: "https://assina.ae/x" } : null, signed: null, rejected: null, viewed: null })),
      };
      docs.set(doc.id, doc);
      return doc;
    }),
    assinarComoDono: vi.fn(async (id) => { docs.get(id).signatures[0].signed = { created_at: "2026-12-16T12:00:00Z", ip: "1.1.1.1" }; }),
    consultarDocumento: vi.fn(async (id) => structuredClone(docs.get(id))),
    cancelarDocumento: vi.fn(async (id) => { docs.get(id).cancelado = true; }),
    linkDaAssinatura: vi.fn(async () => "https://assina.ae/y"),
    procurarPorMarca: vi.fn(async (m) => [...docs.values()].find((d) => d.name.includes(m)) || null),
    baixarPdf: vi.fn(async () => Buffer.from("%PDF-assinado")),
    ...extra,
  };
  return api;
}
const clienteAssina = (api) => { for (const d of api.docs.values()) { d.signatures[1].signed = { created_at: "2026-12-17T12:00:00Z", ip: "2.2.2.2" }; d.files = { signed: "https://painel.autentique.com.br/d/assinado.pdf", pades: "https://painel.autentique.com.br/d/pades-404.pdf" }; } };
const enviarEmail = vi.fn(async () => true);
const salvarPdf = vi.fn(async ({ contractId }) => ({ storageKey: `contratos/${contractId}.pdf` }));

describe("configuração única", () => {
  it("nasce desligada; só administrador assina até haver lista", () => {
    expect(configAssinatura({})).toEqual({ modo: "desligada", aprovadores: [], segredoWebhook: "" });
    expect(podeAprovarContrato({ preset: "gestor", email: "a@b.c" }, configAssinatura({}))).toBe(false);
    expect(podeAprovarContrato({ isAdmin: true }, configAssinatura({}))).toBe(true);
    const lista = configAssinatura({ GD_ASSINATURA_APROVADORES: "Caio@exemplo.com" });
    expect(podeAprovarContrato({ email: "caio@exemplo.com" }, lista)).toBe(true);
    expect(podeAprovarContrato({ isAdmin: true, email: "outro@exemplo.com" }, lista)).toBe(false);
  });

  it("desligada não envia; em teste só aceita contrato [TESTE]", async () => {
    const id = await contrato();
    const api = falso();
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: { modo: "desligada" } })).rejects.toThrow(/desligada/);
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: { modo: "teste" } })).rejects.toThrow(/só contrato \[TESTE\]/);
    expect(api.criarDocumento).not.toHaveBeenCalled();
  });
});

describe("envio", () => {
  it("GD assina sozinha, cliente recebe o link, campos no lugar certo do PDF", async () => {
    const id = await contrato();
    const api = falso();
    const r = await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada, por: "caio@exemplo.com" });
    expect(r.link).toBe("https://assina.ae/x");
    const pedido = api.criarDocumento.mock.calls[0][0];
    expect(pedido.sandbox).toBe(false);
    expect(pedido.signatarios).toEqual([
      { email: DONO.email, posicoes: [{ x: 10, y: 50, z: 2 }] },
      { name: "Cliente Teste", cpf: "52998224725", posicoes: [{ x: 60, y: 50, z: 2 }] }, // sem e-mail: nada chega antes
    ]);
    const c = await ler(id);
    expect(c).toMatchObject({ status: "aguardando_assinatura", provider_name: "autentique", sign_url: r.link });
    expect(c.dados.assinatura).toMatchObject({ situacao: "aguardando_cliente", aprovado_por: "caio@exemplo.com", gd_assina_como: DONO.name, erro: null });
  });

  it("nada chega ao cliente antes da GD assinar; depois, o link vai uma vez só", async () => {
    const id = await contrato();
    const api = falso();
    const assinar = api.assinarComoDono.getMockImplementation();
    api.assinarComoDono.mockRejectedValueOnce(new ErroAutentique("a GD não assinou"));
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada })).rejects.toThrow(/não assinou/);
    expect(enviarEmail).not.toHaveBeenCalled();
    expect((await ler(id)).sign_url).toBeNull();
    api.assinarComoDono.mockImplementation(async (d) => { expect(enviarEmail).not.toHaveBeenCalled(); return assinar(d); });
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    expect(enviarEmail).toHaveBeenCalledTimes(1);
    expect(enviarEmail.mock.calls[0][0]).toBe("cliente@exemplo.com");
    expect(enviarEmail.mock.calls[0][2]).toContain("https://assina.ae/x");
  });

  it("e-mail falhou: a equipe vê e copia o link", async () => {
    const id = await contrato();
    enviarEmail.mockResolvedValueOnce(false);
    await enviarParaAssinatura(id, { pool, autentique: falso(), montarPdf, enviarEmail, config: ligada });
    const c = await ler(id);
    expect(c.sign_url).toBeTruthy();
    expect(c.dados.assinatura.erro).toMatch(/Copie o link/);
  });

  it("contrato de teste vai em sandbox e sem e-mail do cliente", async () => {
    const id = await contrato({ teste: true });
    const api = falso();
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: { modo: "teste" } });
    const pedido = api.criarDocumento.mock.calls[0][0];
    expect(pedido.sandbox).toBe(true);
    expect(pedido.signatarios[1]).toEqual({ name: "Cliente Teste", cpf: undefined, posicoes: [{ x: 60, y: 50, z: 2 }] });
    expect(enviarEmail).not.toHaveBeenCalled();
    expect(JSON.stringify(pedido)).not.toContain("cliente@exemplo.com");
  });

  it("reenvio e cliques juntos não duplicam o documento", async () => {
    const id = await contrato();
    const api = falso();
    const envios = await Promise.allSettled([1, 2, 3].map(() => enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada })));
    expect(envios.some((e) => e.status === "fulfilled")).toBe(true);
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    expect(api.criarDocumento).toHaveBeenCalledTimes(1);
  });

  it("criou mas a resposta se perdeu: a nova tentativa adota o documento, sem criar outro", async () => {
    const id = await contrato();
    const api = falso();
    const criar = api.criarDocumento.getMockImplementation();
    api.criarDocumento.mockImplementationOnce(async (d) => { await criar(d); throw new ErroAutentique("o Autentique não respondeu", { incerto: true }); });
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada })).rejects.toThrow(/não respondeu/);
    expect((await ler(id)).dados.assinatura.erro).toMatch(/não respondeu/);
    const r = await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    expect(api.criarDocumento).toHaveBeenCalledTimes(1);
    expect((await ler(id)).provider_id).toBe(r.documentoId);
  });

  it("recusa clara libera para corrigir e tentar de novo, com o motivo na tela", async () => {
    const id = await contrato();
    const api = falso();
    api.criarDocumento.mockRejectedValueOnce(new ErroAutentique("a conta do Autentique está sem créditos"));
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada })).rejects.toThrow(/sem créditos/);
    const c = await ler(id);
    expect(c.provider_id).toBeNull();
    expect(c.status).toBe("gerado");
    expect(c.dados.assinatura.erro).toMatch(/sem créditos/);
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    expect((await ler(id)).dados.assinatura.erro).toBeNull();
  });

  it("chave de outra pessoa: não envia nada", async () => {
    const id = await contrato();
    const api = falso({ donoDaChave: vi.fn(async () => ({ name: "Beltrana Outra", email: "x@exemplo.com" })) });
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada })).rejects.toThrow(/é de "Beltrana Outra"/);
    expect(api.criarDocumento).not.toHaveBeenCalled();
    const gd = { contratada_representante: "Caio Vinícius Almeida de Oliveira", contratada_razao_social: "AGÊNCIA GERAÇÃO DIGITAL LTDA" };
    for (const certo of ["Caio Almeida", "Caio Vinicius Almeida de Oliveira", "Agência Geração Digital", "AGENCIA GERACAO DIGITAL LTDA"]) expect(donoEhDaGd(certo, gd), certo).toBe(true);
    for (const errado of ["Caio", "Caio Santos", "Agência Digital", "Outra Agência Geração Digital", "", undefined]) expect(donoEhDaGd(errado, gd), errado).toBe(false);
  });

  it("falta dado: diz o que falta e não envia", async () => {
    expect(faltasParaAssinar({ ...DADOS, email_contratante: "errado" })).toEqual(["e-mail do cliente"]);
    const id = await contrato({ email_contratante: "" });
    await expect(enviarParaAssinatura(id, { pool, autentique: falso(), montarPdf, enviarEmail, config: ligada })).rejects.toThrow(/e-mail do cliente/);
  });
});

describe("versão aprovada", () => {
  const aprovado = Buffer.from("%PDF-aprovado");
  const aprovacao = { sha256_pdf: crypto.createHash("sha256").update(aprovado).digest("hex"), arquivo_chave: "contratos/aprovado.pdf", segurar_cliente: true };
  const comArquivo = (buffer) => async (c) => usarPdfAprovado(c, await montarPdf(), async () => (buffer ? { buffer } : null));

  it("vai o arquivo aprovado, não uma geração nova; o cliente fica segurado e o clique vira prova", async () => {
    const id = await contrato({ aprovacao });
    const api = falso();
    const clique = { login: "caio@exemplo.com", ip: "9.9.9.9", aparelho: "Celular" };
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf: comArquivo(aprovado), enviarEmail, config: ligada, por: "caio@exemplo.com", clique });
    const { pdf } = api.criarDocumento.mock.calls[0][0];
    expect(Buffer.compare(pdf, aprovado)).toBe(0);
    expect(pdf.assinaturas.contratada).toBeTruthy();
    expect(enviarEmail).not.toHaveBeenCalled();
    const c = await ler(id);
    expect(c.sign_url).toBe("https://assina.ae/x");
    expect(c.dados.assinatura).toMatchObject({ sha256_enviado: aprovacao.sha256_pdf, clique, cliente_segurado: true });
  });

  it("modo liberados: contrato real sem aprovação registrada não é enviado", async () => {
    const api = falso();
    const config = configAssinatura({ GD_ASSINATURA_MODO: "liberados" });
    await expect(enviarParaAssinatura(await contrato(), { pool, autentique: api, montarPdf, enviarEmail, config })).rejects.toThrow(/não foi liberado/);
    expect(api.criarDocumento).not.toHaveBeenCalled();
    await enviarParaAssinatura(await contrato({ aprovacao }), { pool, autentique: api, montarPdf: comArquivo(aprovado), enviarEmail, config });
    expect(api.criarDocumento).toHaveBeenCalledTimes(1);
  });

  it.each([["sumiu", null], ["mudou", Buffer.from("%PDF-outro")]])("arquivo aprovado %s: nada é criado e dá para tentar de novo", async (_n, buffer) => {
    const id = await contrato({ aprovacao });
    const api = falso();
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf: comArquivo(buffer), enviarEmail, config: ligada })).rejects.toThrow(/PDF aprovado/);
    expect(api.criarDocumento).not.toHaveBeenCalled();
    expect((await ler(id)).provider_id).toBeNull();
  });

  it("devolver derruba a aprovação e o texto congelado: a próxima versão é conferida de novo", async () => {
    const id = await contrato({ aprovacao, texto_final: "CONTRATO CONGELADO" });
    await devolverParaCorrecao(id, { pool, autentique: falso(), motivo: "Trocar o prazo" });
    const { dados } = await ler(id);
    expect(dados.aprovacao).toBeUndefined();
    expect(dados.texto_final).toBeUndefined();
    expect(dados.assinatura.motivo).toBe("Trocar o prazo");
  });
});

describe("devolver para correção", () => {
  const devolver = (id, api, extra = {}) => devolverParaCorrecao(id, { pool, autentique: api, motivo: "São 3 postagens por semana", por: "caio@exemplo.com", ...extra });

  it("motivo é obrigatório; nada vai ao cliente e o motivo chega a quem corrige", async () => {
    const id = await contrato();
    const api = falso();
    await expect(devolver(id, api, { motivo: "  " })).rejects.toThrow(/precisa ser corrigido/);
    const avisar = vi.fn(async () => {});
    await devolver(id, api, { avisar });
    expect(avisar.mock.calls[0][0].motivo).toBe("São 3 postagens por semana");
    const c = await ler(id);
    expect(c.status).toBe("em_correcao");
    expect(c.dados.assinatura).toMatchObject({ motivo: "São 3 postagens por semana", devolvido_por: "caio@exemplo.com" });
    expect(api.criarDocumento).not.toHaveBeenCalled();
    expect(enviarEmail).not.toHaveBeenCalled();
    await expect(enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada })).rejects.toThrow(/devolvido para correção/);
  });

  it("depois da GD assinar: trava o documento antigo e a versão nova é outro documento, com outro link", async () => {
    const id = await contrato();
    const api = falso();
    const a = await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    await devolver(id, api);
    expect(api.docs.get(a.documentoId).cancelado).toBe(true);
    expect(await ler(id)).toMatchObject({ status: "em_correcao", provider_id: null, sign_url: null });
    // ajuste volta a ser aceito, e a versão nova volta para o Caio
    expect(aplicarAjusteDoCaio((await ler(id)).dados, { ajustes: ["3 postagens por semana"] }).mudancas).toHaveLength(1);
    const avisar = vi.fn(async () => {});
    await voltarParaOCaio(id, { pool, avisar });
    expect(avisar).toHaveBeenCalledTimes(1);
    const b = await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    expect(b.documentoId).not.toBe(a.documentoId);
    expect([...api.docs.values()].filter((d) => !d.cancelado)).toHaveLength(1);
    expect((await ler(id)).dados.assinatura.devolucoes[0].documento_cancelado).toBe(a.documentoId);
    expect(enviarEmail).toHaveBeenCalledTimes(2); // um por versão válida
  });

  it("não conseguiu travar o antigo: nada muda (nunca duas versões válidas)", async () => {
    const id = await contrato();
    const api = falso({ cancelarDocumento: vi.fn(async () => { throw new ErroAutentique("o Autentique não respondeu"); }) });
    const a = await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    await expect(devolver(id, api)).rejects.toThrow(/nada mudou/);
    expect(await ler(id)).toMatchObject({ status: "aguardando_assinatura", provider_id: a.documentoId });
  });

  it("todos já assinaram: não dá mais para devolver", async () => {
    const id = await contrato();
    const api = falso();
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    clienteAssina(api);
    await expect(devolver(id, api)).rejects.toThrow(/Todos já assinaram/);
    expect(api.cancelarDocumento).not.toHaveBeenCalled();
  });
});

describe("confirmação", () => {
  async function enviado(dados) {
    const id = await contrato(dados);
    const api = falso();
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    return { id, api };
  }

  it("só a GD assinou: continua aguardando, nunca assinado", async () => {
    const { id, api } = await enviado();
    const r = await conferirAssinatura(id, { pool, autentique: api, salvarPdf });
    expect(r.situacao).toBe("aguardando_cliente");
    expect((await ler(id)).status).toBe("aguardando_assinatura");
  });

  it("todos assinaram: guarda PDF e prova, marca ASSINADO uma vez só e não volta cliente adiantado", async () => {
    const { id, api } = await enviado();
    await db.query(`INSERT INTO public.gd_clientes (dono_client_id, nome, origem, contract_id) VALUES ('geracao-digital', $1, 'fluxo', $2)`, [`C ${id}`, id]);
    const cli = (await db.query(`SELECT id FROM public.gd_clientes WHERE contract_id = $1`, [id])).rows[0].id;
    await db.query(`SELECT public.gd_registrar_evento($1, 'CONTRATO_EM_REVISAO', now(), false, 'fluxo', 'sistema', 't')`, [cli]);
    clienteAssina(api);
    expect((await conferirAssinatura(id, { pool, autentique: api, salvarPdf })).situacao).toBe("assinado");
    await conferirAssinatura(id, { pool, autentique: api, salvarPdf });
    const c = await ler(id);
    expect(c).toMatchObject({ status: "assinado", signed_file_path: `contratos/${id}.pdf` });
    expect(c.dados.assinatura.prova.assinaturas.map((a) => a.ip)).toEqual(["1.1.1.1", "2.2.2.2"]);
    expect(c.dados.assinatura.prova.sha256_assinado).toHaveLength(64);
    const ev = await db.query(`SELECT count(*)::int n FROM public.gd_cliente_eventos WHERE cliente_id = $1 AND estado_para = 'ASSINADO'`, [cli]);
    expect(ev.rows[0].n).toBe(1);
  });

  it("baixa o PDF de `signed`; o endereço `pades` que o Autentique devolve dá 404", async () => {
    const id = await contrato();
    const api = falso();
    await enviarParaAssinatura(id, { pool, autentique: api, montarPdf, enviarEmail, config: ligada });
    clienteAssina(api);
    await conferirAssinatura(id, { pool, autentique: api, salvarPdf });
    expect(api.baixarPdf).toHaveBeenCalledWith("https://painel.autentique.com.br/d/assinado.pdf");
  });

  it("assinado no Autentique, mas o PDF não baixou ou não foi guardado: NÃO marca assinado e mostra o motivo", async () => {
    const { id, api } = await enviado();
    clienteAssina(api);
    api.baixarPdf.mockRejectedValueOnce(new ErroAutentique("o PDF assinado ainda não está pronto no Autentique"));
    await expect(conferirAssinatura(id, { pool, autentique: api, salvarPdf })).rejects.toThrow(/ainda não está pronto/);
    expect((await ler(id)).status).toBe("aguardando_assinatura");
    await expect(conferirAssinatura(id, { pool, autentique: api, salvarPdf: async () => { throw new Error("armazenamento fora do ar"); } })).rejects.toThrow(/armazenamento/);
    expect((await ler(id)).status).toBe("aguardando_assinatura");
    expect((await ler(id)).dados.assinatura.erro).toMatch(/armazenamento/);
  });

  it("cliente recusou: aparece o motivo e a varredura para de perguntar", async () => {
    const { id, api } = await enviado();
    for (const d of api.docs.values()) d.signatures[1].rejected = { created_at: "2026-12-17", reason: "valor errado" };
    expect((await conferirAssinatura(id, { pool, autentique: api, salvarPdf })).situacao).toBe("recusado");
    expect((await ler(id)).dados.assinatura.erro).toContain("valor errado");
    api.consultarDocumento.mockClear();
    await db.query(`UPDATE public.gd_contracts SET arquivado = true WHERE id <> $1`, [id]);
    expect(await conferirPendentes({ pool, autentique: api, salvarPdf })).toBe(0);
    await db.query(`UPDATE public.gd_contracts SET arquivado = false`);
  });

  it("contrato enviado não aceita ajuste", () => {
    const d = { assinatura: { situacao: "aguardando_cliente" }, ajustes_caio: [] };
    expect(aplicarAjusteDoCaio(d, { ajustes: ["x"] })).toMatchObject({ dados: d, mudancas: [], bloqueio: expect.stringContaining("assinatura") });
  });
});

describe("webhook", () => {
  const segredo = "segredo-de-teste";
  const corpo = JSON.stringify({ event: { type: "document.finished", data: { id: "doc-1", object: "document" } } });
  const hmac = (c, s = segredo) => crypto.createHmac("sha256", s).update(c).digest("hex");
  let server, url, conferir;
  beforeEach(async () => {
    conferir = vi.fn(async () => {});
    const app = express();
    app.use(express.json({ verify: (req, _r, buf) => { req.rawBody = Buffer.from(buf); } }));
    registerContractWebhookRoutes(app, { conferir, getPool: () => ({ query: async (_s, p) => ({ rows: p[1].includes("doc-1") ? [{ id: "contrato-1" }] : [] }) }) });
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    url = `http://localhost:${server.address().port}`;
    vi.stubEnv("GD_ASSINATURA_MODO", "ligada");
    vi.stubEnv("GD_ASSINATURA_WEBHOOK_SEGREDO", segredo);
  });
  afterEach(() => new Promise((r) => server.close(r)));
  const post = (c, assinatura, caminho = CAMINHO_WEBHOOK_AUTENTIQUE) =>
    fetch(url + caminho, { method: "POST", headers: { "Content-Type": "application/json", "x-autentique-signature": assinatura }, body: c });

  it("assinatura certa só dispara a conferência; errada, ausente ou sem segredo é recusada", async () => {
    expect((await post(corpo, hmac(corpo))).status).toBe(200);
    await vi.waitFor(() => expect(conferir).toHaveBeenCalledWith("contrato-1"));
    conferir.mockClear();
    expect((await post(corpo, hmac(corpo, "outro"))).status).toBe(401);
    expect((await post(corpo, "")).status).toBe(401);
    expect((await post(corpo.replace("doc-1", "doc-2"), hmac(corpo))).status).toBe(401);
    vi.stubEnv("GD_ASSINATURA_WEBHOOK_SEGREDO", "");
    expect((await post(corpo, hmac(corpo))).status).toBe(503);
    expect(conferir).not.toHaveBeenCalled();
    expect(assinaturaDoWebhookConfere(Buffer.from(corpo), hmac(corpo), "")).toBe(false);
  });

  it("a rota aberta da ZapSign não existe mais", async () => {
    expect((await post(JSON.stringify({ doc_token: "doc-1", status: "signed" }), "", "/api/gd/contracts/webhook/zapsign")).status).toBe(404);
  });
});

describe("cliente da API", () => {
  it("manda PDF e posições no formato do Autentique e nunca devolve a chave no erro", async () => {
    vi.stubEnv("AUTENTIQUE_API_TOKEN", "chave-secreta");
    const chamadas = [];
    vi.stubGlobal("fetch", vi.fn(async (u, o) => { chamadas.push([String(u), o]); return new Response(JSON.stringify({ errors: [{ message: "validation", extensions: { validation: { "signers.0.email": ["invalid"] } } }] }), { status: 200 }); }));
    const erro = await criarDocumento({ nome: "C", pdf: Buffer.from("%PDF"), sandbox: true, signatarios: [{ email: "a@b.c", posicoes: [{ x: 1.5, y: 2, z: 3 }] }, { name: "Z", posicoes: [] }] }).catch((e) => e);
    expect(erro.message).toContain("signers.0.email");
    expect(erro.incerto).toBe(false);
    expect(JSON.stringify(erro) + erro.stack).not.toContain("chave-secreta");
    const op = JSON.parse(chamadas[0][1].body.get("operations"));
    expect(op.query).toContain("sandbox: true");
    expect(op.variables.document.sortable).toBe(true);
    expect(op.variables.signers[0].positions).toEqual([{ x: "1.5", y: "2", z: 3, element: "SIGNATURE" }]);
    expect(op.variables.signers[1]).toEqual({ name: "Z", action: "SIGN", positions: [] });
  });

  it("dono da conta que o Autentique acrescenta sozinho não conta como signatário", async () => {
    vi.stubEnv("AUTENTIQUE_API_TOKEN", "x");
    const signatures = [{ public_id: "dono", action: null, email: "gd@exemplo.com" }, { public_id: "a", action: { name: "SIGN" } }, { public_id: "b", action: { name: "SIGN" } }];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { document: { id: "d", signatures } } }))));
    expect((await consultarDocumento("d")).signatures.map((s) => s.public_id)).toEqual(["a", "b"]);
  });

  it("queda de rede é incerta; PDF de endereço estranho não recebe a chave", async () => {
    vi.stubEnv("AUTENTIQUE_API_TOKEN", "chave-secreta");
    const f = vi.fn(async () => { throw new Error("rede"); });
    vi.stubGlobal("fetch", f);
    await expect(criarDocumento({ nome: "C", pdf: Buffer.from("x"), signatarios: [] })).rejects.toMatchObject({ incerto: true });
    f.mockClear();
    await expect(baixarPdf("https://autentique.com.br.exemplo.com/a.pdf")).rejects.toThrow(/não é do Autentique/);
    expect(f).not.toHaveBeenCalled();
  });
});

it("o PDF informa a página e o ponto das duas assinaturas, dentro da folha", async () => {
  const pdf = await renderContractPdf("CONTRATO DE TESTE\n\nCláusula Quarta – Preço\nX\n\nCláusula Sexta – Do Foro\nForo.\n\n____________________\nCONTRATADA\n____________________\nCONTRATANTE", { razao_social: "Loja", contratada_razao_social: "GD" });
  const { contratada, contratante } = pdf.assinaturas;
  expect(contratada.z).toBe(pdf.pageCount);
  expect(contratante.x).toBeGreaterThan(contratada.x);
  for (const p of [contratada, contratante]) { expect(p.x).toBeGreaterThan(0); expect(p.x).toBeLessThan(100); expect(p.y).toBeLessThan(90); }
});
