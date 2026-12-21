import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "http";
import { readFileSync } from "fs";
import { resolve } from "path";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { GD_DONO, registerGdClientesRoutes } from "../domains/gdClientes/routes.js";
import { createEvolutionGroup, getEvolutionGroupInviteCode } from "../services/evolution.js";
import { codigoDoConvite, grupoDoConvite, promoverAdmins } from "../services/gdGruposService.js";

const MIGRATION = readFileSync(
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
const MIGRATION_DOCUMENTOS = readFileSync(
  resolve("supabase/migrations/20261105190000_gd_clientes_quatro_documentos.sql"),
  "utf8"
);
const MIGRATION_WHATSAPP = readFileSync(
  resolve("supabase/migrations/20261107100000_gd_clientes_whatsapp_groups.sql"),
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
// A rota de clientes lê portal_slug e as colunas da régua de sucesso: sem esta migration todo endpoint dá 500.
const MIGRATION_CS_PORTAL = readFileSync(
  resolve("supabase/migrations/20261108180000_gd_clientes_customer_success_and_portal_slug.sql"),
  "utf8"
);

const PERFIS = {
  equipeGd: {
    uid: "uid-gd-conrado",
    role: "internal",
    isAdmin: false,
    clientId: GD_DONO,
    clientIds: [GD_DONO],
    permissions: ["geracao_digital.proposals"],
    internalPages: ["propostas-gd"],
  },
  // Caio entra no CRM com o e-mail da agência e perfil de gestor.
  caio: { uid: "uid-caio", email: "mrkgeracaodigital@gmail.com", role: "internal", isAdmin: false, clientId: GD_DONO, clientIds: [GD_DONO], permissions: ["geracao_digital.proposals"], internalPages: ["propostas-gd"] },
  adminComum: { uid: "uid-admin", email: "admin@exemplo.com", role: "internal", isAdmin: true, scopeMode: "all_clients", permissions: ["geracao_digital.proposals"] },
  semPermissao: {
    uid: "uid-sem-acesso",
    role: "internal",
    isAdmin: false,
    clientId: "outro-tenant",
    clientIds: ["outro-tenant"],
    permissions: [],
  },
};

let db;
let server;
let base;

// Mocks de serviço
let mockEvolutionGroupCreator;
let mockEvolutionInviteGetter;
let mockEvolutionMessageSender;
let mockEvolutionCommunityLinker;
let mockBrandingAvatarGenerator;
let mockChip;
let mockAcharGrupo;
let mockPasta;
let mockPromover;
let mockConvite;
let mockDoChip;

function poolDe(pg) {
  const query = async (sql, params) => pg.query(sql, params);
  const client = { query, release() { } };
  return { query, connect: async () => client };
}

async function chamar(metodo, caminho, { perfil = "equipeGd", token = null, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else if (perfil) {
    headers["x-teste-perfil"] = perfil;
  }

  const res = await fetch(`${base}${caminho}`, {
    method: metodo,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

beforeAll(async () => {
  process.env.GOCLAW_READ_TOKEN = "token-secreto-goclaw-teste";
  process.env.GD_ONBOARDING_EVOLUTION_INSTANCE = "vexo-adm";

  db = await createPgliteDb(`
    SET TimeZone = 'UTC';
    CREATE TABLE public.leads_clients (id text PRIMARY KEY, name text NOT NULL);
    INSERT INTO public.leads_clients VALUES ('geracao-digital', 'Geração Digital');
  `);

  await db.exec(MIGRATION);
  await db.exec(MIGRATION_CAMPOS);
  await db.exec(MIGRATION_TRILHA);
  await db.exec(MIGRATION_DOCUMENTOS);
  await db.exec(MIGRATION_WHATSAPP);
  await db.exec(MIGRATION_CALENDAR);
  await db.exec(MIGRATION_BRIEFING);
  await db.exec(MIGRATION_FRENTE5);
  await db.exec(MIGRATION_FRENTE6);
  await db.exec(MIGRATION_CS_PORTAL);
  await db.exec(`CREATE TABLE public.gd_contracts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), proposal_id uuid, dados jsonb);`);

  mockEvolutionGroupCreator = vi.fn();
  mockEvolutionInviteGetter = vi.fn();
  mockEvolutionMessageSender = vi.fn();
  mockEvolutionCommunityLinker = vi.fn().mockResolvedValue({
    success: true,
    community: "GD — Operação Interna",
  });
  mockBrandingAvatarGenerator = vi.fn().mockResolvedValue({
    success: true,
    evolutionUpdated: true,
    driveFile: {
      fileId: "mock_avatar_file",
      fileLink: "https://drive.google.com/file/d/mock_avatar_file/view",
    },
  });
  mockChip = vi.fn();
  mockAcharGrupo = vi.fn();
  mockPasta = vi.fn();
  mockPromover = vi.fn();
  mockConvite = vi.fn();
  mockDoChip = vi.fn();

  const app = express();
  app.use(express.json());
  registerGdClientesRoutes(app, {
    getPool: () => poolDe(db),
    requireFirebaseAuth: (req, _res, next) => {
      req.authAccess = PERFIS[req.headers["x-teste-perfil"]];
      next();
    },
    evolutionGroupCreator: (...args) => mockEvolutionGroupCreator(...args),
    evolutionInviteGetter: (...args) => mockEvolutionInviteGetter(...args),
    evolutionMessageSender: (...args) => mockEvolutionMessageSender(...args),
    evolutionCommunityLinker: (...args) => mockEvolutionCommunityLinker(...args),
    brandingAvatarGenerator: (...args) => mockBrandingAvatarGenerator(...args),
    chipConferidor: (...args) => mockChip(...args),
    grupoLocalizador: (...args) => mockAcharGrupo(...args),
    driveFolderSetup: (...args) => mockPasta(...args),
    adminsPromotor: (...args) => mockPromover(...args),
    grupoDoConviteLeitor: (...args) => mockConvite(...args),
    gruposDoChipLeitor: (...args) => mockDoChip(...args),
  });

  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  delete process.env.GOCLAW_READ_TOKEN;
  delete process.env.GD_ONBOARDING_EVOLUTION_INSTANCE;
});

beforeEach(async () => {
  vi.clearAllMocks();
});

async function criarClienteExemplo({
  nome = "Empresa Alpha Ltda",
  estado = "ASSINADO",
  aprovadorNome = "Carlos Diretor",
  aprovadorTelefone = "5534988887777",
} = {}) {
  const res = await db.query(
    `INSERT INTO public.gd_clientes (dono_client_id, nome, origem, aprovador_nome, aprovador_telefone)
     VALUES ($1, $2, 'fluxo', $3, $4)
     RETURNING id`,
    [GD_DONO, nome, aprovadorNome, aprovadorTelefone]
  );
  const clienteId = res.rows[0].id;

  await db.query(
    `SELECT public.gd_registrar_evento($1, $2, now(), false, 'fluxo', 'humano', 'setup', 'Carga de teste')`,
    [clienteId, estado]
  );

  return clienteId;
}

const EQUIPE = { caio: "5534997719779", conrado: "5534997817660", santana: "5516982447360" };
const pedidoBom = (mais = {}) => ({
  confirmado: true,
  grupos: ["interno", "cliente"],
  pessoas_interno: [EQUIPE.caio, EQUIPE.conrado, EQUIPE.santana],
  pessoas_cliente: [EQUIPE.caio, EQUIPE.conrado],
  cliente_telefone: "5534988887777",
  textos: { interno: "Texto da equipe.", boas_vindas: "Oi! Texto que o diretor leu.", horarios: "" },
  ...mais,
});
const criar = (id, body, opcoes = {}) => chamar("POST", `/api/gd/clientes/${id}/onboarding/whatsapp-groups`, { perfil: "caio", body, ...opcoes });
const ficha = async (id) => (await db.query(`SELECT * FROM public.gd_clientes WHERE id = $1`, [id])).rows[0];
const gruposOk = () => mockEvolutionGroupCreator.mockImplementation(async ({ subject }) => ({ groupJid: subject.startsWith("PASTA") ? "120363000001@g.us" : "120363000002@g.us" }));

describe("Grupos do cliente GD: só com a confirmação de um diretor", () => {
  beforeEach(() => {
    mockEvolutionGroupCreator.mockReset();
    mockEvolutionMessageSender.mockReset().mockResolvedValue({ success: true });
    mockEvolutionInviteGetter.mockReset().mockResolvedValue({ inviteUrl: "https://chat.whatsapp.com/convite" });
    mockChip.mockReset().mockResolvedValue(true);
    mockAcharGrupo.mockReset().mockResolvedValue(null);
    mockPromover.mockReset().mockResolvedValue(true);
    mockEvolutionCommunityLinker.mockClear();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("grupo criado pelo botão: Caio e Conrado entram e viram admins; comunidade fica como lista à mão", async () => {
    const id = await criarClienteExemplo({ nome: "Admins Garantidos" });
    gruposOk();
    const r = await criar(id, pedidoBom({ pessoas_interno: [EQUIPE.santana], pessoas_cliente: [EQUIPE.santana] }));
    expect(r.status).toBe(201);
    expect(mockEvolutionGroupCreator.mock.calls.map(([a]) => a.participants)).toEqual([
      [EQUIPE.santana, EQUIPE.caio, EQUIPE.conrado],
      [EQUIPE.santana, EQUIPE.caio, EQUIPE.conrado, "5534988887777"],
    ]);
    expect(mockPromover.mock.calls.map(([a]) => [a.groupJid, a.participants])).toEqual([
      ["120363000001@g.us", [EQUIPE.caio, EQUIPE.conrado]],
      ["120363000002@g.us", [EQUIPE.caio, EQUIPE.conrado]],
    ]);
    expect(mockEvolutionCommunityLinker).not.toHaveBeenCalled();
    expect(r.json.a_mao).toEqual([
      "Coloque o grupo interno na comunidade GD Operação Interna.",
      "Coloque o grupo do cliente na comunidade Máquinas de Vendas GD, como grupo oculto.",
    ]);
    const previa = await chamar("GET", `/api/gd/clientes/${id}/onboarding/previa`, { perfil: "caio" });
    expect(previa.json.a_mao.cliente).toContain("oculto");
  });

  it("promover admin que falha vira aviso e não desfaz o grupo", async () => {
    const id = await criarClienteExemplo({ nome: "Admin Falha" });
    gruposOk();
    mockPromover.mockRejectedValue(new Error("HTTP 400"));
    const r = await criar(id, pedidoBom({ grupos: ["interno"] }));
    expect(r.status).toBe(201);
    expect(r.json.avisos.join(" ")).toContain("não viraram admins do grupo interno");
    expect((await ficha(id)).grupo_interno_jid).toBe("120363000001@g.us");
  });

  it("a prévia mostra grupos, pessoas, textos e número, e não cria nem envia nada", async () => {
    const id = await criarClienteExemplo({ nome: "Clínica Sorriso Aberto", aprovadorNome: "ana maria teste" });
    const r = await chamar("GET", `/api/gd/clientes/${id}/onboarding/previa`, { perfil: "caio" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ pode_criar: true, chip_conectado: true, segurado: false, cliente: { telefone: "5534988887777", telefone_ok: true } });
    expect(r.json.grupos.interno.nome).toBe("PASTA: CLÍNICA SORRISO ABERTO");
    expect(r.json.grupos.interno.pessoas.every((p) => p.sugerida)).toBe(true);
    expect(r.json.grupos.cliente.pessoas.filter((p) => p.sugerida).map((p) => p.nome)).toEqual(["Caio Almeida", "Conrado Finzi", "Maria Eduarda"]);
    expect(r.json.textos.boas_vindas).toContain("Oi, Ana! Boas-vindas");
    expect(JSON.stringify(r.json.textos)).not.toMatch(/senha|Meet|onboarding/i);
    expect(r.json.textos.horarios).toBe("");
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
    expect(mockEvolutionMessageSender).not.toHaveBeenCalled();
  });

  it("cria exatamente o que o diretor confirmou e guarda a prova", async () => {
    const id = await criarClienteExemplo({ nome: "Loja Confirmada" });
    gruposOk();
    const r = await criar(id, pedidoBom({ textos: { interno: "Texto da equipe.", boas_vindas: "Oi! Texto que o diretor leu.", horarios: "Terça às 10h?" } }));
    expect(r.status).toBe(201);
    expect(mockEvolutionGroupCreator.mock.calls.map(([a]) => [a.instanceName, a.subject, a.participants])).toEqual([
      ["vexo-adm", "PASTA: LOJA CONFIRMADA", [EQUIPE.caio, EQUIPE.conrado, EQUIPE.santana]],
      ["vexo-adm", "MÁQUINA DE VENDAS: LOJA CONFIRMADA", [EQUIPE.caio, EQUIPE.conrado, "5534988887777"]],
    ]);
    expect(mockEvolutionMessageSender.mock.calls.map(([a]) => [a.number, a.text])).toEqual([
      ["120363000001@g.us", "Texto da equipe."],
      ["120363000002@g.us", "Oi! Texto que o diretor leu."],
      ["120363000002@g.us", "Terça às 10h?"],
    ]);
    expect(r.json.cliente.estado_atual).toBe("GRUPOS_CRIADOS");
    const ev = (await db.query(`SELECT * FROM public.gd_cliente_eventos WHERE cliente_id = $1 ORDER BY seq DESC LIMIT 1`, [id])).rows[0];
    expect(ev).toMatchObject({ estado_para: "GRUPOS_CRIADOS", ator_tipo: "humano", ator_id: "uid-caio" });
    expect(ev.dados.textos.boas_vindas).toBe("Oi! Texto que o diretor leu.");
  });

  it.each([
    ["gestor da GD que não é diretor", { perfil: "equipeGd" }, "SO_DIRETOR"],
    ["administrador comum", { perfil: "adminComum" }, "SO_DIRETOR"],
    ["quem não tem acesso à GD", { perfil: "semPermissao" }, "FORBIDDEN"],
  ])("recusa %s", async (_quem, opcoes, codigo) => {
    const id = await criarClienteExemplo({ nome: `Recusa ${codigo} ${_quem}` });
    const r = await criar(id, pedidoBom(), opcoes);
    expect([r.status, r.json.error.code]).toEqual([403, codigo]);
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
  });

  it("o robô, com o token de serviço, não cria grupo", async () => {
    const id = await criarClienteExemplo({ nome: "Robô Barrado" });
    const r = await criar(id, pedidoBom(), { perfil: null, token: "token-secreto-goclaw-teste" });
    expect(r.status).toBe(403);
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
  });

  it.each([
    ["sem confirmar", { confirmado: false }, 428, "FALTA_CONFIRMAR"],
    ["corpo antigo, vazio", null, 428, "FALTA_CONFIRMAR"],
    ["boas-vindas vazia", { textos: { interno: "a", boas_vindas: " " } }, 422, "TEXTO_VAZIO"],
    ["lacuna no texto", { textos: { interno: "a", boas_vindas: "Link: [link da reunião]" } }, 422, "TEXTO_INCOMPLETO"],
    ["número de fora da equipe", { pessoas_interno: ["5511999990000"] }, 422, "PESSOA_DESCONHECIDA"],
    ["telefone do cliente mudou", { cliente_telefone: "5534900001111" }, 409, "DADOS_MUDARAM"],
  ])("não cria nada: %s", async (nome, mais, status, codigo) => {
    const id = await criarClienteExemplo({ nome: `Trava ${nome}` });
    const r = await criar(id, mais === null ? { force: true } : pedidoBom(mais));
    expect([r.status, r.json.error.code]).toEqual([status, codigo]);
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
    expect(mockEvolutionMessageSender).not.toHaveBeenCalled();
  });

  it("chip desconectado: avisa antes e não cria pela metade", async () => {
    const id = await criarClienteExemplo({ nome: "Sem Chip" });
    mockChip.mockResolvedValue(false);
    const r = await criar(id, pedidoBom({ criar_pasta: true }));
    expect([r.status, r.json.error.code]).toEqual([409, "CHIP_DESCONECTADO"]);
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
    expect(mockPasta).not.toHaveBeenCalled();
    expect(await ficha(id)).toMatchObject({ grupo_interno_jid: null, drive_url: null, estado_atual: "ASSINADO" });
  });

  it("não confere se o grupo já existe: não arrisca criar", async () => {
    const id = await criarClienteExemplo({ nome: "Sem Conferência" });
    mockAcharGrupo.mockRejectedValue(new Error("HTTP 500"));
    expect((await criar(id, pedidoBom())).json.error.code).toBe("NAO_CONFERIU");
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
  });

  it("clique duplo cria um par de grupos só, e reenviar depois não repete", async () => {
    const id = await criarClienteExemplo({ nome: "Clique Duplo" });
    mockEvolutionGroupCreator.mockImplementation(async ({ subject }) => {
      await new Promise((r) => setTimeout(r, 60));
      return { groupJid: subject.startsWith("PASTA") ? "120363000001@g.us" : "120363000002@g.us" };
    });
    const r = await Promise.all([criar(id, pedidoBom()), criar(id, pedidoBom())]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409]);
    const outra = await criar(id, pedidoBom());
    expect([outra.status, outra.json.status]).toEqual([200, "already_created"]);
    expect(mockEvolutionGroupCreator).toHaveBeenCalledTimes(2);
    expect(mockEvolutionMessageSender).toHaveBeenCalledTimes(2);
  });

  it("o grupo do cliente falhou: guarda o interno e, na nova tentativa, só faz o que falta", async () => {
    const id = await criarClienteExemplo({ nome: "Falha no Meio" });
    mockEvolutionGroupCreator.mockResolvedValueOnce({ groupJid: "120363000011@g.us" }).mockRejectedValueOnce(new Error("tempo esgotado"));
    const r = await criar(id, pedidoBom());
    expect([r.status, r.json.error.code]).toEqual([503, "FALHOU"]) // sendError troca 502 por 503 (proxy do EasyPanel engole 502);
    expect(await ficha(id)).toMatchObject({ grupo_interno_jid: "120363000011@g.us", grupo_cliente_jid: null, estado_atual: "ASSINADO" });
    // O WhatsApp tinha criado o segundo, só a resposta se perdeu: liga à ficha, sem criar outro nem repetir mensagem.
    mockAcharGrupo.mockResolvedValue("120363000012@g.us");
    const dois = await criar(id, pedidoBom());
    expect(dois.status).toBe(201);
    expect(dois.json.avisos.join(" ")).toContain("já existia");
    expect(mockEvolutionGroupCreator).toHaveBeenCalledTimes(2);
    expect(mockEvolutionMessageSender).toHaveBeenCalledTimes(1);
    expect((await ficha(id)).estado_atual).toBe("GRUPOS_CRIADOS");
  });

  it("dá para criar só o grupo interno: a etapa não anda e ninguém fala com o cliente", async () => {
    const id = await criarClienteExemplo({ nome: "Só Interno" });
    gruposOk();
    expect((await criar(id, pedidoBom({ grupos: ["interno"] }))).status).toBe(201);
    expect(mockEvolutionGroupCreator).toHaveBeenCalledTimes(1);
    expect(mockEvolutionMessageSender.mock.calls.map(([a]) => a.number)).toEqual(["120363000001@g.us"]);
    expect(await ficha(id)).toMatchObject({ grupo_cliente_jid: null, estado_atual: "ASSINADO" });
  });

  it("cliente segurado (AGUARDANDO_APROVACAO): a tela avisa e o grupo dele não sai", async () => {
    const id = await criarClienteExemplo({ nome: "Segurado" });
    await db.query(`UPDATE public.gd_clientes SET grupo_cliente_jid = 'AGUARDANDO_APROVACAO' WHERE id = $1`, [id]);
    expect((await chamar("GET", `/api/gd/clientes/${id}/onboarding/previa`, { perfil: "caio" })).json).toMatchObject({ segurado: true, grupos: { cliente: { ja_existe: false } } });
    expect((await criar(id, pedidoBom())).json.error.code).toBe("CLIENTE_SEGURADO");
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
  });

  it("cliente que já passou da etapa não volta para Grupos criados", async () => {
    const id = await criarClienteExemplo({ nome: "Já Ativo", estado: "ATIVO" });
    gruposOk();
    expect((await criar(id, pedidoBom())).json.cliente.estado_atual).toBe("ATIVO");
  });

  it("mensagem que falha vira aviso, sem mandar a seguinte fora de ordem", async () => {
    const id = await criarClienteExemplo({ nome: "Mensagem Falha" });
    gruposOk();
    mockEvolutionMessageSender.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("sem resposta"));
    const r = await criar(id, pedidoBom({ textos: { interno: "a", boas_vindas: "b", horarios: "c" } }));
    expect(r.status).toBe(201);
    expect(r.json.avisos.join(" ")).toContain("A mensagem 1 do grupo do cliente pode não ter saído");
    expect(mockEvolutionMessageSender).toHaveBeenCalledTimes(2);
  });

  it("acha o cliente do contrato pelo vínculo ou CNPJ, nunca por nome parecido", async () => {
    const id = await criarClienteExemplo({ nome: "Dono do Contrato" });
    const k = async (dados) => (await db.query(`INSERT INTO public.gd_contracts (dados) VALUES ($1) RETURNING id`, [JSON.stringify(dados)])).rows[0].id;
    const ligado = await k({ razao_social: "Outro Nome" });
    await db.query(`UPDATE public.gd_clientes SET contract_id = $1 WHERE id = $2`, [ligado, id]);
    const busca = async (c) => (await chamar("GET", `/api/gd/clientes/do-contrato/${c}`, { perfil: "caio" })).json.cliente;
    expect(await busca(ligado)).toEqual({ id, nome: "Dono do Contrato", falta_grupo: true });
    expect(await busca(await k({ razao_social: "Dono do Contrato", empresa: "Dono do Contrato" }))).toBeNull();
  });

  it("retorna 404 se o cliente não existir", async () => {
    const r = await criar("00000000-0000-0000-0000-000000000000", pedidoBom());
    expect([r.status, r.json.error.code]).toEqual([404, "CLIENTE_NAO_ENCONTRADO"]);
  });

  it("POST /onboarding/whatsapp-community associa grupo interno à comunidade explicitamente", async () => {
    const clienteId = await criarClienteExemplo({ nome: "Clínica Vida Nova" });
    await db.query(
      `UPDATE public.gd_clientes SET grupo_interno_jid = '120363555555@g.us' WHERE id = $1`,
      [clienteId]
    );

    mockEvolutionCommunityLinker.mockResolvedValueOnce({
      success: true,
      community: "GD — Operação Interna",
    });

    const r = await chamar("POST", `/api/gd/clientes/${clienteId}/onboarding/whatsapp-community`, {
      perfil: "equipeGd",
      body: {},
    });

    expect(r.status).toBe(200);
    expect(r.json.success).toBe(true);
    expect(r.json.comunidade).toBe("GD — Operação Interna");
    expect(mockEvolutionCommunityLinker).toHaveBeenCalledWith({
      instanceName: "vexo-adm",
      groupJid: "120363555555@g.us",
      communityName: "GD — Operação Interna",
      communityJid: null,
    });
  });

  it("POST /onboarding/branding-avatar gera e aplica foto do grupo explicitamente", async () => {
    const clienteId = await criarClienteExemplo({ nome: "Clínica Dental Art" });
    await db.query(
      `UPDATE public.gd_clientes SET grupo_cliente_jid = '120363777777@g.us' WHERE id = $1`,
      [clienteId]
    );

    mockBrandingAvatarGenerator.mockResolvedValueOnce({
      success: true,
      evolutionUpdated: true,
      driveFile: { fileId: "file-xyz", fileLink: "https://drive.google.com/xyz" },
    });

    const r = await chamar("POST", `/api/gd/clientes/${clienteId}/onboarding/branding-avatar`, {
      perfil: "equipeGd",
      body: { identidade_folder_id: "folder_01" },
    });

    expect(r.status).toBe(200);
    expect(r.json.success).toBe(true);
    expect(r.json.branding.evolution_updated).toBe(true);
    expect(mockBrandingAvatarGenerator).toHaveBeenCalledWith(
      expect.objectContaining({
        clientName: "Clínica Dental Art",
        groupJid: "120363777777@g.us",
        identidadeFolderId: "folder_01",
      })
    );
  });

  it("permite atualizar e ler google_calendar_email via PATCH e GET /api/gd/clientes/:id", async () => {
    const clienteId = await criarClienteExemplo({ nome: "Empresa Calendário Ltda" });

    // Atualização com e-mail válido
    const patchRes = await chamar("PATCH", `/api/gd/clientes/${clienteId}`, {
      perfil: "equipeGd",
      body: { google_calendar_email: "agenda@empresacalendario.com.br" },
    });

    expect(patchRes.status).toBe(200);
    expect(patchRes.json.cliente.google_calendar_email).toBe("agenda@empresacalendario.com.br");

    // Consulta GET
    const getRes = await chamar("GET", `/api/gd/clientes/${clienteId}`, { perfil: "equipeGd" });
    expect(getRes.status).toBe(200);
    expect(getRes.json.cliente.google_calendar_email).toBe("agenda@empresacalendario.com.br");

    // Recusa e-mail inválido
    const failRes = await chamar("PATCH", `/api/gd/clientes/${clienteId}`, {
      perfil: "equipeGd",
      body: { google_calendar_email: "email-invalido-sem-arroba" },
    });
    expect(failRes.status).toBe(422);
    expect(failRes.json.error.code).toBe("GOOGLE_CALENDAR_EMAIL_INVALIDO");
  });
});

describe("Ligar à ficha um grupo que já existe, pelo link de convite", () => {
  const LINK = "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv";
  const JID = "120363433000001@g.us";
  const ligar = (id, body, opcoes = {}) => chamar("POST", `/api/gd/clientes/${id}/onboarding/ligar-grupo`, { perfil: "caio", body, ...opcoes });

  beforeEach(() => {
    mockChip.mockReset().mockResolvedValue(true);
    mockConvite.mockReset().mockResolvedValue({ jid: JID, nome: "MÁQUINA DE VENDAS: LIGAR ALFA", pessoas: 12 });
    mockDoChip.mockReset().mockResolvedValue([JID]);
    mockEvolutionMessageSender.mockReset();
    mockEvolutionGroupCreator.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("sem confirmar só mostra o grupo achado e não grava nada", async () => {
    const id = await criarClienteExemplo({ nome: "Ligar Alfa" });
    await db.query(`UPDATE public.gd_clientes SET grupo_cliente_jid = 'AGUARDANDO_APROVACAO' WHERE id = $1`, [id]);
    const r = await ligar(id, { grupo: "cliente", link: LINK });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "previa", grupo: { jid: JID, nome: "MÁQUINA DE VENDAS: LIGAR ALFA", pessoas: 12, nome_confere: true } });
    expect(mockConvite).toHaveBeenCalledWith("vexo-adm", "AbCdEfGhIjKlMnOpQrStUv");
    expect((await ficha(id)).grupo_cliente_jid).toBe("AGUARDANDO_APROVACAO");
  });

  it("confirmado: grava endereço e link no lugar da trava, sem enviar nada", async () => {
    const id = await criarClienteExemplo({ nome: "Ligar Beta" });
    await db.query(`UPDATE public.gd_clientes SET grupo_cliente_jid = 'AGUARDANDO_APROVACAO' WHERE id = $1`, [id]);
    const r = await ligar(id, { grupo: "cliente", link: LINK, confirmado: true });
    expect(r.json).toMatchObject({ status: "linked", grupo: { nome_confere: false }, a_mao: ["Coloque o grupo do cliente na comunidade Máquinas de Vendas GD, como grupo oculto."] });
    expect(await ficha(id)).toMatchObject({ grupo_cliente_jid: JID, grupo_cliente_url: LINK, estado_atual: "ASSINADO" });
    expect(mockEvolutionMessageSender).not.toHaveBeenCalled();
    expect(mockEvolutionGroupCreator).not.toHaveBeenCalled();
    expect((await ligar(id, { grupo: "cliente", link: LINK, confirmado: true })).json.status).toBe("already_linked");
  });

  it("com os dois grupos ligados, a etapa vai para Grupos criados", async () => {
    const id = await criarClienteExemplo({ nome: "Ligar Gama" });
    await db.query(`UPDATE public.gd_clientes SET grupo_interno_jid = '120363000009@g.us' WHERE id = $1`, [id]);
    mockConvite.mockResolvedValue({ jid: "120363000010@g.us", nome: "MÁQUINA DE VENDAS: LIGAR GAMA", pessoas: 4 });
    mockDoChip.mockResolvedValue(["120363000010@g.us"]);
    const r = await ligar(id, { grupo: "cliente", link: LINK, confirmado: true });
    expect(r.json.cliente.estado_atual).toBe("GRUPOS_CRIADOS");
  });

  it.each([
    ["Wandinha fora do grupo", () => mockDoChip.mockResolvedValue(["120363999999@g.us"]), {}, 409, "WANDINHA_FORA"],
    ["link que não é de convite", null, { link: "https://exemplo.com/abc" }, 422, "LINK_INVALIDO"],
    ["link trocado ou apagado", () => mockConvite.mockRejectedValue(new Error("HTTP 404")), {}, 404, "LINK_NAO_ACHADO"],
    ["chip desconectado", () => mockChip.mockResolvedValue(false), {}, 409, "CHIP_DESCONECTADO"],
    ["não conferiu a Wandinha", () => mockDoChip.mockRejectedValue(new Error("HTTP 500")), {}, 503, "NAO_CONFERIU"],
    ["grupo sem tipo", null, { grupo: "outro" }, 422, "SEM_GRUPO"],
  ])("não grava: %s", async (nome, preparar, mais, status, codigo) => {
    const id = await criarClienteExemplo({ nome: `Ligar Trava ${nome}` });
    preparar?.();
    const r = await ligar(id, { grupo: "cliente", link: LINK, confirmado: true, ...mais });
    expect([r.status, r.json.error.code]).toEqual([status, codigo]);
    expect((await ficha(id)).grupo_cliente_jid).toBeNull();
  });

  it("só o Caio ou o Conrado ligam grupo", async () => {
    const id = await criarClienteExemplo({ nome: "Ligar Sem Diretor" });
    const r = await ligar(id, { grupo: "cliente", link: LINK, confirmado: true }, { perfil: "equipeGd" });
    expect([r.status, r.json.error.code]).toEqual([403, "SO_DIRETOR"]);
    expect(mockConvite).not.toHaveBeenCalled();
  });

  it("grupo de outro cliente ou cliente que já tem outro grupo: recusa", async () => {
    const dono = await criarClienteExemplo({ nome: "Ligar Dono" });
    await db.query(`UPDATE public.gd_clientes SET grupo_cliente_jid = $2 WHERE id = $1`, [dono, JID]);
    const outro = await criarClienteExemplo({ nome: "Ligar Outro" });
    expect((await ligar(outro, { grupo: "cliente", link: LINK, confirmado: true })).json.error.code).toBe("GRUPO_DE_OUTRO");
    const comGrupo = await criarClienteExemplo({ nome: "Ligar Com Grupo" });
    await db.query(`UPDATE public.gd_clientes SET grupo_interno_jid = '120363000077@g.us' WHERE id = $1`, [comGrupo]);
    mockConvite.mockResolvedValue({ jid: "120363000078@g.us", nome: "PASTA: X", pessoas: 3 });
    mockDoChip.mockResolvedValue(["120363000078@g.us"]);
    expect((await ligar(comGrupo, { grupo: "interno", link: LINK, confirmado: true })).json.error.code).toBe("JA_TEM_GRUPO");
    expect((await ficha(comGrupo)).grupo_interno_jid).toBe("120363000077@g.us");
  });
});

describe("Evolution Service Group Helpers (createEvolutionGroup / getEvolutionGroupInviteCode)", () => {
  // A blindagem do evolution.js devolve resposta falsa em teste e nem chama o fetchFn.
  // Aqui o fetchFn é de mentira e o baseUrl é de teste, então liberamos só neste bloco
  // para o código real formatar participantes e montar a URL que o teste confere.
  beforeEach(() => {
    vi.stubEnv("ALLOW_LIVE_WHATSAPP", "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("formata participantes adicionando DDI 55 e montando JIDs corretamente", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: "120363444@g.us" }),
    });

    const res = await createEvolutionGroup({
      instanceName: "chip-teste",
      subject: "Grupo Teste",
      participants: ["(34) 99175-1267", "5534997719779", "34991241824"],
      webhookToken: "apikey-teste",
      baseUrl: "https://evolution.teste.com",
      fetchFn: fakeFetch,
    });

    expect(res.success).toBe(true);
    expect(res.groupJid).toBe("120363444@g.us");

    expect(fakeFetch).toHaveBeenCalledTimes(1);
    const [callUrl, callOptions] = fakeFetch.mock.calls[0];
    expect(callUrl).toBe("https://evolution.teste.com/group/create/chip-teste");

    const sentBody = JSON.parse(callOptions.body);
    expect(sentBody.subject).toBe("Grupo Teste");
    expect(sentBody.participants).toEqual([
      "5534991751267@s.whatsapp.net",
      "5534997719779@s.whatsapp.net",
      "5534991241824@s.whatsapp.net",
    ]);
  });

  it("obtém o invite code e monta a URL https://chat.whatsapp.com/...", async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ inviteCode: "ABC123xyz" }),
    });

    const res = await getEvolutionGroupInviteCode({
      instanceName: "chip-teste",
      groupJid: "120363444@g.us",
      webhookToken: "apikey-teste",
      baseUrl: "https://evolution.teste.com",
      fetchFn: fakeFetch,
    });

    expect(res.success).toBe(true);
    expect(res.inviteCode).toBe("ABC123xyz");
    expect(res.inviteUrl).toBe("https://chat.whatsapp.com/ABC123xyz");
  });
});

describe("Chamadas ao WhatsApp para ligar grupo e promover admins", () => {
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.EVOLUTION_API_URL; });

  it("lê só links de convite do WhatsApp", () => {
    expect(codigoDoConvite("https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv")).toBe("AbCdEfGhIjKlMnOpQrStUv");
    expect(codigoDoConvite(" chat.whatsapp.com/invite/AbCdEfGhIjKl?x=1 ")).toBe("AbCdEfGhIjKl");
    expect(codigoDoConvite("https://exemplo.com/AbCdEfGhIjKl")).toBeNull();
    expect(codigoDoConvite("")).toBeNull();
  });

  it("acha o grupo pelo código e promove com action promote", async () => {
    process.env.EVOLUTION_API_URL = "https://evo.teste/";
    const fetchFalso = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "120363000001@g.us", subject: " PASTA: X ", size: 5 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchFalso);
    expect(await grupoDoConvite("chip-a", "Cod123")).toEqual({ jid: "120363000001@g.us", nome: "PASTA: X", pessoas: 5 });
    expect(fetchFalso.mock.calls[0][0]).toBe("https://evo.teste/group/inviteInfo/chip-a?inviteCode=Cod123");
    await promoverAdmins({ instanceName: "chip-a", groupJid: "120363000001@g.us", participants: ["5534900000001"] });
    const [url, init] = fetchFalso.mock.calls[1];
    expect(url).toBe("https://evo.teste/group/updateParticipant/chip-a?groupJid=120363000001%40g.us");
    expect([init.method, JSON.parse(init.body)]).toEqual(["POST", { action: "promote", participants: ["5534900000001"] }]);
  });
});
