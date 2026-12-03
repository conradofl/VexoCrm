// backend/src/test/leadDistributionPontaAPonta.test.js
//
// DISTRIBUIÇÃO DE LEADS (03/12/2026), DE PONTA A PONTA. O caso que pediu: uma empresa com 2 operadores, cada um com o
// seu chip. Regras decididas com o Conrado:
//   - gestor liga a distribuição e escolhe quem entra no rodízio (operador não pode mudar);
//   - envio de campanha por um chip: lead sem dono passa a ser do dono do chip que enviou; lead com dono não troca;
//   - lead novo de formulário ou webhook: rodízio entre os escolhidos, um cursor por empresa; lead que já existe não
//     gasta a vez;
//   - distribuição ligada fecha a visão do operador: só os leads dele e só as conversas do chip dele;
//   - desligada, nada muda (operador vê os seus e os sem dono; envio não dá dono).
// Postgres real em pglite, a migration de verdade, o motor de disparo de verdade com o rodízio de 2 chips, as rotas de
// verdade. Dublê só no HTTP da Evolution. Nomes, uids e telefones fictícios.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { _setPgDatabasePoolForTesting } from "../services/database.js";
import { createPgSupabaseClient } from "../pgSupabaseCompat.js";
import { buildDispatchLeads } from "../campaign/dispatch.js";
import { getLeadClientEvolutionInstances } from "../services/evolution.js";
import { applyEvolutionSchemaMigrations } from "./helpers/evolutionSchemaMigration.js";
import { CHIP_USAGE_MIGRATION_SQL } from "./helpers/chipUsageMigration.js";
import { registerChatbotRoutes } from "../domains/chatbot/routes.js";
import { registerLeadDistributionRoutes } from "../domains/leads/distributionRoutes.js";
import { registerWebhooksRoutes } from "../webhooks/routes.js";
import { routeDeps } from "../http/routeDeps.js";
import { saveCaptureLead } from "../services/leadCapture.js";
import { queryLeadsPage, resolveLeadListScope } from "../services/leadListQuery.js";
import { _resetLeadStateShadowForTesting } from "../campaign/leadStateShadow.js";
import { resetLeadsColumnsCache } from "../services/leadUpsert.js";

const SLOW = 120_000;
const T = "loja-exemplo-distribuicao";
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations");

const ANA = "uid-ana-exemplo";
const BRUNO = "uid-bruno-exemplo";
const CARLA = "uid-carla-exemplo";
const CHIP_ANA = "cccccccc-0000-4000-8000-0000000000a1";
const CHIP_BRUNO = "cccccccc-0000-4000-8000-0000000000b2";
const URL_ANA = "https://evo.teste/message/sendText/loja-exemplo-ana";
const URL_BRUNO = "https://evo.teste/message/sendText/loja-exemplo-bruno";
const DONO_DO_CHIP = { [CHIP_ANA]: ANA, [CHIP_BRUNO]: BRUNO };

// Planilha da campanha: 4 leads sem dono e 1 que já é da Carla.
const PLANILHA = ["5511900000101", "5511900000102", "5511900000103", "5511900000104"];
const DA_CARLA = "5511900000199";

const gestor = { uid: "uid-gestor-exemplo", email: "gestor@exemplo.test", role: "internal", accessPreset: "gestor", preset: "gestor" };
const operador = (uid) => ({ uid, email: `${uid}@exemplo.test`, role: "internal", accessPreset: "operador" });

const PASSOS = [{ id: "p1", type: "text", text: "Olá! Temos novidades na loja.", order: 1, enabled: true, delayAfterSeconds: 0, triggerMode: "immediate" }];

const SCHEMA = `
  SET TimeZone = 'UTC';
  CREATE TABLE public.leads_clients (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE public.leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, telefone TEXT NOT NULL, phone TEXT, nome TEXT,
    tipo_cliente TEXT, faixa_consumo TEXT, cidade TEXT, estado TEXT, status TEXT, qualificacao TEXT, historico TEXT,
    lead_temperature TEXT, source_campaign_name TEXT, lead_source TEXT, lead_score NUMERIC(8,2), potential_contract_value NUMERIC(14,2),
    lead_origin TEXT, opt_out BOOLEAN DEFAULT false, metadata JSONB DEFAULT '{}'::jsonb, dados JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), stage TEXT DEFAULT 'cold', stage_source TEXT, lost_reason TEXT,
    temperature TEXT DEFAULT 'warm', tags TEXT[] DEFAULT ARRAY[]::text[], last_interaction_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ DEFAULT now(), last_message_at TIMESTAMPTZ, raw_chat_summary TEXT,
    assigned_to TEXT, assigned_at TIMESTAMPTZ, finalizado BOOLEAN DEFAULT false, status_conversa TEXT, source_campaign_id TEXT,
    UNIQUE (client_id, telefone)
  );
  CREATE TABLE public.lead_import_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), import_id UUID, client_id TEXT NOT NULL, lead_id UUID, telefone TEXT,
    imported BOOLEAN DEFAULT true, normalized_data JSONB NOT NULL DEFAULT '{}'::jsonb, status_conversa TEXT,
    ultima_interacao_bot TIMESTAMPTZ, ultima_interacao_usuario TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.lead_optouts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, phone TEXT NOT NULL, reason TEXT,
    optout_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (client_id, phone)
  );
  CREATE TABLE public.campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, name TEXT NOT NULL, import_id UUID,
    limit_per_run INT, webhook_url TEXT, webhook_token TEXT, status TEXT NOT NULL DEFAULT 'active', scheduled_for TIMESTAMPTZ,
    last_triggered_at TIMESTAMPTZ, archived_at TIMESTAMPTZ, analytics_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    campaign_prompt_id UUID, mode TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    phones TEXT[], starts_at TIMESTAMPTZ, ends_at TIMESTAMPTZ, chatbot_prompt_type TEXT
  );
  CREATE TABLE public.campaign_dispatches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id UUID NOT NULL, client_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    steps JSONB NOT NULL DEFAULT '[]'::jsonb, trigger_type TEXT NOT NULL DEFAULT 'manual', scheduled_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'draft', sent_count INT NOT NULL DEFAULT 0, failed_count INT NOT NULL DEFAULT 0,
    target_count INT, triggered_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, error_message TEXT, limit_per_run INT, "offset" INT,
    campaign_prompt_id UUID, evolution_instance_id UUID, dispatch_options JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.campaign_dispatch_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), dispatch_id UUID NOT NULL, campaign_id UUID NOT NULL, client_id TEXT NOT NULL,
    phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', error_message TEXT, sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    lead_id UUID, claimed_at TIMESTAMPTZ, lead_import_item_id UUID, evolution_instance_id UUID
  );
  CREATE UNIQUE INDEX uq_campaign_dispatch_runs_dispatch_lead ON public.campaign_dispatch_runs (dispatch_id, lead_id);
  CREATE TABLE public.lead_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, phone TEXT, raw_phone TEXT, sender_type TEXT NOT NULL DEFAULT 'agent',
    direction TEXT NOT NULL DEFAULT 'outbound', engagement_signal TEXT, message_text TEXT, campaign_id UUID, dispatch_id UUID,
    lead_id UUID, delivered_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    instance_name TEXT, wa_message_id TEXT, message_timestamp TIMESTAMPTZ, media_path TEXT, media_url TEXT, content_type TEXT,
    identifier TEXT, contact_name TEXT, is_group BOOLEAN DEFAULT false, deleted_for_all BOOLEAN DEFAULT false, deleted_at TIMESTAMPTZ, deleted_by TEXT
  );
  CREATE UNIQUE INDEX idx_lead_messages_wa_message_id ON public.lead_messages (client_id, wa_message_id) WHERE wa_message_id IS NOT NULL;
  CREATE TABLE public.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT, type TEXT, title TEXT, description TEXT, link TEXT,
    read BOOLEAN DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  -- Tabelas que a caixa de conversas lê, com as colunas de hoje (mesma definição de chegaramAgora.test.js).
  CREATE TABLE public.whatsapp_chat_states (
    client_id TEXT NOT NULL, phone TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ativa', reason TEXT,
    source TEXT NOT NULL DEFAULT 'auto', changed_by TEXT, attended_at TIMESTAMPTZ, attended_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    agent_muted_at TIMESTAMPTZ, agent_muted_reason TEXT, agent_muted_source TEXT, agent_mute_last_human_at TIMESTAMPTZ,
    PRIMARY KEY (client_id, phone)
  );
  CREATE TABLE public.whatsapp_lid_map (lid TEXT, phone TEXT, profile_pic TEXT, contact_name TEXT);
  CREATE TABLE public.whatsapp_user_chat_states (client_id TEXT, phone TEXT, user_id TEXT, last_opened_at TIMESTAMPTZ, cleared_at TIMESTAMPTZ);
  CREATE TABLE public.whatsapp_user_hidden_messages (client_id TEXT, user_id TEXT, message_id UUID, hidden_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE public.webhook_settings (
    client_id TEXT PRIMARY KEY, inbound_token TEXT, conversion_token TEXT, updated_at TIMESTAMPTZ DEFAULT now()
  );
`;

let intervalSpy;
beforeAll(() => {
  intervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(() => ({ unref() {}, ref() {} }));
});
afterAll(() => {
  intervalSpy.mockRestore();
  _setPgDatabasePoolForTesting(null);
});

let fetchOriginal;
let timeoutOriginal;
let enviados;
beforeEach(() => {
  enviados = [];
  _resetLeadStateShadowForTesting();
  resetLeadsColumnsCache();
  fetchOriginal = globalThis.fetch;
  timeoutOriginal = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => timeoutOriginal(fn, ms >= 1000 ? 0 : ms, ...args);
  globalThis.fetch = vi.fn(async (url, init) => {
    if (/sendText/.test(String(url))) {
      const body = JSON.parse(init?.body || "{}");
      enviados.push({ numero: String(body.number || ""), url: String(url) });
      return { ok: true, status: 200, json: async () => ({ key: { id: `wa-${enviados.length}` } }), text: async () => "{}" };
    }
    return { ok: true, status: 200, json: async () => [], text: async () => "[]" };
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  globalThis.fetch = fetchOriginal;
  globalThis.setTimeout = timeoutOriginal;
  vi.restoreAllMocks();
});

const abertos = [];
afterEach(async () => {
  while (abertos.length) await abertos.pop().close();
});

function respostaFalsa() {
  const out = { status: 200, body: null };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
    send(b) { out.body = b; return res; },
  };
  return { out, res };
}

async function mundo() {
  const db = await createPgliteDb(SCHEMA);
  abertos.push(db);
  for (const f of [
    "20261008180000_add_recurrence_to_campaigns.sql",
    "20261012120000_campaign_recurrence_occurrences.sql",
    "20261202230000_campaign_lead_state.sql",
    "20261203180000_lead_owner_rotation.sql",
  ]) {
    await db.exec(await readFile(join(MIGRATIONS, f), "utf8"));
  }
  await db.query("INSERT INTO leads_clients (id, name) VALUES ($1, 'Loja Exemplo')", [T]);

  // Tabelas periféricas que este teste não monta respondem vazio; as do fluxo testado nunca são perdoadas.
  const DO_FLUXO = /\b(leads|lead_owner_rotation|lead_client_evolution_instances|campaigns|campaign_dispatch\w*|lead_import_items)\b/;
  const pool = {
    query: async (sql, params) => {
      try {
        return await db.query(sql, params);
      } catch (err) {
        const texto = typeof sql === "string" ? sql : sql?.text || "";
        if (DO_FLUXO.test(texto) && !/^\s*(INSERT INTO public\.(lead_messages|notifications)|SELECT 1 FROM public\.lead_optouts|ALTER TABLE|DO \$\$)/i.test(texto)) throw err;
        return { rows: [], rowCount: 0 };
      }
    },
  };
  _setPgDatabasePoolForTesting(pool);
  const supabase = createPgSupabaseClient(pool);

  await applyEvolutionSchemaMigrations(db);
  await db.exec(CHIP_USAGE_MIGRATION_SQL);
  for (const [id, nome, url, dono] of [[CHIP_ANA, "Chip Ana", URL_ANA, ANA], [CHIP_BRUNO, "Chip Bruno", URL_BRUNO, BRUNO]]) {
    await db.query(
      `INSERT INTO public.lead_client_evolution_instances
         (id, client_id, name, dispatch_webhook_url, dispatch_webhook_token, active, is_default, connection_state, owner_uid, chip_state)
       VALUES ($1, $2, $3, $4, 'tok', true, $5, 'open', $6, 'warm')`,
      [id, T, nome, url, id === CHIP_ANA, dono]
    );
  }

  // Leads já no banco (a importação cria o lead sem dono) e a planilha da campanha.
  const IMP = "bbbbbbbb-0000-4000-8000-0000000000c1";
  for (const tel of PLANILHA) {
    await db.query("INSERT INTO leads (client_id, telefone, phone, nome) VALUES ($1, $2, $2, 'Pessoa Exemplo')", [T, tel]);
  }
  await db.query("INSERT INTO leads (client_id, telefone, phone, nome, assigned_to) VALUES ($1, $2, $2, 'Cliente da Carla', $3)", [T, DA_CARLA, CARLA]);
  for (const tel of [...PLANILHA, DA_CARLA]) {
    await db.query(
      "INSERT INTO lead_import_items (client_id, import_id, telefone, normalized_data) VALUES ($1, $2, $3, $4::jsonb)",
      [T, IMP, tel, JSON.stringify({ nome: "Pessoa Exemplo" })]
    );
  }
  const meta = { sequence: PASSOS, dispatchOptions: { dispatchChipIds: [CHIP_ANA, CHIP_BRUNO], minWaitSeconds: 0, maxWaitSeconds: 0 } };
  const { rows: [camp] } = await db.query(
    `INSERT INTO campaigns (client_id, name, import_id, analytics_meta, limit_per_run, chatbot_prompt_type)
     VALUES ($1, 'Novidades da loja', $2, $3::jsonb, 50, 'disparo_only') RETURNING *`,
    [T, IMP, JSON.stringify(meta)]
  );
  const { rows: [lote] } = await db.query(
    `INSERT INTO campaign_dispatches (campaign_id, client_id, name, steps, status, "offset", target_count, triggered_at, dispatch_options)
     VALUES ($1, $2, 'Lote 1', $3::jsonb, 'running', 0, 5, now(), $4::jsonb) RETURNING *`,
    [camp.id, T, JSON.stringify(PASSOS), JSON.stringify({ dispatchChipIds: [CHIP_ANA, CHIP_BRUNO] })]
  );

  // Motor de disparo real (rotas de campanha), como o teste dos ramos.
  const { registerCampaignsRoutes } = await import("../domains/campaigns/routes.js");
  const guardar = () => () => {};
  const noop = () => {};
  const campanhas = registerCampaignsRoutes(
    { get: guardar(), post: guardar(), put: guardar(), patch: guardar(), delete: guardar(), use: noop },
    {
      CAMPAIGN_SCHEDULER_MAX_BATCH: 10, buildDispatchLeads, canCampaignBeDispatched: () => true,
      checkEvolutionInstanceHealth: async () => ({ state: "open" }), continueCampaignLeadFromReply: async () => {},
      ensureDb: () => true, executeCampaignDispatch: async () => {}, findCampaignReplyMatches: async () => [],
      getClientName: async () => "Loja Exemplo",
      getLeadClientEvolutionInstances: (cid) => getLeadClientEvolutionInstances(cid),
      getLeadClientN8nSettings: async () => ({ send_window_enabled: false }), getRequestId: () => "req",
      getSafeDispatchSettingsLog: () => ({}), internalErrorPayloadDetails: () => ({}), isMissingSchemaError: () => false,
      isProduction: false, logCampaignReplyFlow: noop, logDirectDispatch: noop, maskPhoneForLog: (p) => p,
      normalizeIsoDate: (d) => d, leadsTableName: "lead_import_items", normalizeString: (s) => String(s ?? "").trim(),
      normalizeTenantKey: (s) => String(s || "").trim(), parseOptionalUuid: (s) => ({ value: s }), pgDatabasePool: pool,
      requireAppViewAccess: () => (req, res, next) => next(), requireCampaignDispatchAccess: (req, res, next) => next(),
      requireFirebaseAuth: (req, res, next) => next(), requireInternalPageAccess: () => (req, res, next) => next(),
      resolveAuthorizedClientId: () => T,
      resolveCampaignDispatchSettings: async () => ({ webhookUrl: URL_ANA, webhookToken: "t" }),
      resolveDispatchWebhookSettings: async () => ({}), runDueCampaignDispatches: async () => {}, sanitizePhone: (p) => p,
      sendError: (res, s, c, m) => res.status(s).json({ error: { code: c, message: m } }), supabase,
      validateN8nInboundBearer: () => true,
    }
  );

  // Rotas da distribuição (as de verdade).
  const rotas = {};
  const guardarRota = (m) => (p, ...hs) => { rotas[`${m} ${p}`] = hs[hs.length - 1]; };
  const sendError = (res, s, c, m) => res.status(s).json({ error: { code: c, message: m } });
  registerLeadDistributionRoutes(
    { get: guardarRota("GET"), put: guardarRota("PUT") },
    { pgDatabasePool: pool, requireFirebaseAuth: (_q, _r, n) => n(), resolveAuthorizedClientId: (_q, _r, cid) => cid, sendError, normalizeTenantKey: (k) => String(k || "").trim() }
  );

  // Webhook de entrada (formulário de terceiros, Meta, Typeform) — rota pública de verdade.
  Object.assign(routeDeps, {
    pgDatabasePool: pool,
    sanitizePhone: (p) => String(p || "").replace(/\D/g, ""),
    requireFirebaseAuth: (_q, _r, n) => n(),
  });
  registerWebhooksRoutes({ get: guardarRota("GET"), post: guardarRota("POST") });
  await db.query("INSERT INTO webhook_settings (client_id, inbound_token) VALUES ($1, 'token-exemplo')", [T]);

  // Caixa de conversas (rotas de verdade).
  registerChatbotRoutes(
    { post: guardarRota("POST"), get: guardarRota("GET"), delete: guardarRota("DELETE"), put: guardarRota("PUT"), patch: guardarRota("PATCH") },
    {
      ensureDb: () => true,
      getLeadClientEvolutionInstances: (cid) => getLeadClientEvolutionInstances(cid),
      getLeadClientN8nSettings: async (clientId) => ({ clientId }),
      internalErrorPayloadDetails: () => ({}),
      isMissingSchemaError: () => false,
      leadsTableName: () => "leads",
      maskPhoneForLog: (p) => p,
      MAX_LEADS_OUTLIER_BATCH: 100,
      continueCampaignLeadFromReply: async () => {},
      findCampaignReplyMatches: async () => [],
      normalizeString: (s) => (s ? String(s).trim() : ""),
      normalizeTenantKey: (k) => (k ? String(k).trim() : ""),
      pgDatabasePool: pool,
      requireAppViewAccess: () => (_req, _res, next) => next(),
      requireFirebaseAuth: (_req, _res, next) => next(),
      resolveAuthorizedClientId: (_req, _res, cid) => cid,
      resolveDispatchWebhookSettings: async () => ({}),
      resolveInboundDispatchSettings: async () => ({}),
      sanitizePhone: (p) => String(p || "").replace(/@.*$/, "").replace(/\D/g, ""),
      sendError,
      supabase,
      validateLeadsOutlierRecord: () => true,
      validateN8nInboundBearer: () => true,
    }
  );

  const chamar = async (chave, req) => {
    const { out, res } = respostaFalsa();
    await rotas[chave]({ query: {}, params: {}, body: {}, ...req }, res);
    return out;
  };

  return {
    db,
    pool,
    configurar: (authAccess, body) => chamar("PUT /api/lead-clients/:tenantId/lead-distribution", { authAccess, params: { tenantId: T }, body }),
    lerConfig: (authAccess) => chamar("GET /api/lead-clients/:tenantId/lead-distribution", { authAccess, params: { tenantId: T } }),
    disparar: () => campanhas.runCampaignDispatch({ dispatch: lote, campaign: camp, supabase }),
    formulario: (phone, fullName) => saveCaptureLead(pool, { clientId: T, phone, fullName, email: null, answers: {} }),
    webhook: (phone, name) => chamar("POST /api/webhooks/inbound/:tenant_id", { params: { tenant_id: T }, query: { token: "token-exemplo" }, body: { phone, name, source: "meta" } }),
    conversas: (authAccess, query = {}) => chamar("GET /api/whatsapp/chats", { authAccess, authUser: { uid: authAccess.uid, email: authAccess.email }, query: { clientId: T, tab: "todas", ...query } }),
    mensagens: (authAccess, chatId) => chamar("GET /api/whatsapp/messages", { authAccess, authUser: { uid: authAccess.uid, email: authAccess.email }, query: { clientId: T, chatId } }),
    dono: async (tel) => (await db.query("SELECT assigned_to, assigned_at FROM leads WHERE client_id = $1 AND telefone = $2", [T, tel])).rows[0] || null,
    chipQueEnviou: async () => {
      const { rows } = await db.query("SELECT phone, evolution_instance_id::text AS chip FROM campaign_dispatch_runs WHERE status = 'sent'");
      return Object.fromEntries(rows.map((r) => [String(r.phone).replace(/\D/g, ""), r.chip]));
    },
    listaDoOperador: async (uid) => {
      const scope = resolveLeadListScope({ authAccess: operador(uid) }, T);
      const r = await queryLeadsPage(pool, { scope, page: 1, limit: 100 });
      return r.items.map((l) => l.telefone).sort();
    },
  };
}

describe("Distribuição de leads entre os operadores, de ponta a ponta", () => {
  it("só gestor muda a configuração; operador recebe 403 e nada é gravado", async () => {
    const w = await mundo();
    const negado = await w.configurar(operador(ANA), { enabled: true, memberUids: [ANA] });
    expect(negado.status).toBe(403);
    expect((await w.lerConfig(operador(ANA))).body.item).toMatchObject({ enabled: false, memberUids: [] });

    const ok = await w.configurar(gestor, { enabled: true, memberUids: [ANA, BRUNO, ANA, " "] });
    expect(ok.status).toBe(200);
    expect(ok.body.item).toMatchObject({ enabled: true, memberUids: [ANA, BRUNO], updatedBy: gestor.email });

    const semFlag = await w.configurar(gestor, { memberUids: [ANA] });
    expect(semFlag.status).toBe(400);
  }, SLOW);

  it("campanha com 2 chips: cada lead sem dono vira do dono do chip que enviou; lead da Carla não troca", async () => {
    const w = await mundo();
    await w.configurar(gestor, { enabled: true, memberUids: [ANA, BRUNO] });

    await w.disparar();
    expect(enviados.length).toBe(5);
    expect(new Set(enviados.map((e) => e.url))).toEqual(new Set([URL_ANA, URL_BRUNO]));

    const chip = await w.chipQueEnviou();
    expect(Object.keys(chip).sort()).toEqual([...PLANILHA, DA_CARLA].sort());
    const donos = {};
    for (const tel of PLANILHA) {
      const d = await w.dono(tel);
      expect(d.assigned_to, `dono de ${tel}`).toBe(DONO_DO_CHIP[chip[tel]]);
      expect(d.assigned_at).not.toBeNull();
      donos[d.assigned_to] = (donos[d.assigned_to] || 0) + 1;
    }
    // o rodízio de chips dividiu a planilha entre os dois operadores
    expect(donos[ANA]).toBeGreaterThan(0);
    expect(donos[BRUNO]).toBeGreaterThan(0);
    expect((await w.dono(DA_CARLA)).assigned_to).toBe(CARLA);
  }, SLOW);

  it("distribuição desligada: o envio não dá dono e o operador continua vendo os sem dono", async () => {
    const w = await mundo();
    await w.disparar();
    expect(enviados.length).toBe(5);
    for (const tel of PLANILHA) expect((await w.dono(tel)).assigned_to).toBeNull();

    // formulário também não entra em rodízio nenhum
    await w.formulario("5511900000301", "Pessoa Formulário");
    expect((await w.dono("5511900000301")).assigned_to).toBeNull();

    expect(await w.listaDoOperador(ANA)).toEqual([...PLANILHA, "5511900000301"].sort());
  }, SLOW);

  it("formulário e webhook: lead novo entra no rodízio; lead que já existe não gasta a vez nem troca de dono", async () => {
    const w = await mundo();
    await w.configurar(gestor, { enabled: true, memberUids: [ANA, BRUNO] });

    await w.formulario("5511900000201", "Pessoa Um");
    const r1 = await w.webhook("5511900000202", "Pessoa Dois");
    expect(r1.status).toBe(200);
    await w.formulario("5511900000203", "Pessoa Três");
    // já existe (veio da importação, sem dono): não é lead novo, não gasta a vez
    await w.formulario(PLANILHA[0], "Pessoa Exemplo");
    await w.webhook("5511900000204", "Pessoa Quatro");

    expect((await w.dono("5511900000201")).assigned_to).toBe(ANA);
    expect((await w.dono("5511900000202")).assigned_to).toBe(BRUNO);
    expect((await w.dono("5511900000203")).assigned_to).toBe(ANA);
    expect((await w.dono(PLANILHA[0])).assigned_to).toBeNull();
    expect((await w.dono("5511900000204")).assigned_to).toBe(BRUNO);

    // salvar a configuração de novo não zera a volta
    await w.configurar(gestor, { enabled: true, memberUids: [ANA, BRUNO] });
    await w.formulario("5511900000205", "Pessoa Cinco");
    expect((await w.dono("5511900000205")).assigned_to).toBe(ANA);
  }, SLOW);

  it("visão fechada: operador vê só os leads dele e só as conversas do chip dele; gestor vê tudo", async () => {
    const w = await mundo();
    await w.configurar(gestor, { enabled: true, memberUids: [ANA, BRUNO] });
    await w.disparar();
    await w.formulario("5511900000401", "Sem dono ainda"); // vai para a Ana pelo rodízio
    await w.db.query("INSERT INTO leads (client_id, telefone, phone, nome) VALUES ($1, '5511900000499', '5511900000499', 'Sem dono')", [T]);

    const chip = await w.chipQueEnviou();
    const doChip = (c) => PLANILHA.filter((t) => chip[t] === c);
    expect(await w.listaDoOperador(ANA)).toEqual([...doChip(CHIP_ANA), "5511900000401"].sort());
    expect(await w.listaDoOperador(BRUNO)).toEqual(doChip(CHIP_BRUNO).sort());

    // Conversas: o motor gravou cada envio no chip que mandou (lead_messages.instance_name).
    const telefonesDa = async (authAccess, query) => {
      const r = await w.conversas(authAccess, query);
      expect(r.status).toBe(200);
      return r.body.items.map((c) => String(c.id).replace(/\D/g, "")).sort();
    };
    const ana = await telefonesDa(operador(ANA));
    expect(ana).toEqual([...doChip(CHIP_ANA), ...(chip[DA_CARLA] === CHIP_ANA ? [DA_CARLA] : [])].sort());
    const bruno = await telefonesDa(operador(BRUNO));
    expect(bruno).toEqual([...doChip(CHIP_BRUNO), ...(chip[DA_CARLA] === CHIP_BRUNO ? [DA_CARLA] : [])].sort());
    // pedir o chip do colega não abre nada
    expect(await telefonesDa(operador(ANA), { instanceName: CHIP_BRUNO })).toEqual([]);
    // operador sem chip não vê conversa
    expect(await telefonesDa(operador(CARLA))).toEqual([]);
    // gestor vê todas
    expect((await telefonesDa(gestor)).length).toBe(5);

    // abrir pelo número a conversa do chip do colega não traz mensagem
    const doBruno = doChip(CHIP_BRUNO)[0];
    const msgs = await w.mensagens(operador(ANA), `${doBruno}@s.whatsapp.net`);
    expect(msgs.status).toBe(200);
    expect(msgs.body.items).toEqual([]);
    const msgsBruno = await w.mensagens(operador(BRUNO), `${doBruno}@s.whatsapp.net`);
    expect(msgsBruno.body.items.length).toBeGreaterThan(0);

    // desligou: volta a ver os sem dono e todas as conversas
    await w.configurar(gestor, { enabled: false });
    expect(await w.listaDoOperador(BRUNO)).toEqual([...doChip(CHIP_BRUNO), "5511900000499"].sort());
    expect((await telefonesDa(operador(BRUNO))).length).toBe(5);
  }, SLOW);
});
