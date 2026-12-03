// backend/src/test/campaignRamosPontaAPonta.test.js
//
// RAMOS POR RESPOSTA (Jornada R3, 03/12/2026), DE PONTA A PONTA: a abertura oferece opções ("1. Sim 2. Não ...") e a
// resposta do lead escolhe o que sai. Regras decididas com o Conrado:
//   - "Sim" leva ao ramo Sim; o ramo segue reto até encontrar o começo de outro ramo, e acaba ali;
//   - "Não" encerra SÓ esta campanha para o lead (sem envio, sem bastão; não é opt-out da empresa);
//   - resposta que não é nenhuma opção ("quanto custa?") é "outra coisa": nada sai e o lead fica com a IA/Conversas;
//     depois disso só a mensagem exata com o número ("1") volta ao ramo;
//   - opção com fim "bastão" passa o lead adiante sem enviar passo.
// Mesmo harness do campaignFluxoEtapa2PontaAPonta (Postgres real em pglite, lote real, webhook real, motor real); dublê
// só no HTTP da Evolution. Nomes e telefone fictícios.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { _setPgDatabasePoolForTesting } from "../services/database.js";
import { createPgSupabaseClient } from "../pgSupabaseCompat.js";
import { buildDispatchLeads, continueCampaignLeadFromReply, findCampaignReplyMatches } from "../campaign/dispatch.js";
import { getLeadClientEvolutionInstances } from "../services/evolution.js";
import { applyEvolutionSchemaMigrations } from "./helpers/evolutionSchemaMigration.js";
import { CHIP_USAGE_MIGRATION_SQL } from "./helpers/chipUsageMigration.js";
import { registerChatbotRoutes } from "../domains/chatbot/routes.js";
import { _resetLeadStateShadowForTesting } from "../campaign/leadStateShadow.js";
import { runPrazoRespostaTick } from "../campaign/prazoResposta.js";
import { contarJornada, resumirEstado } from "../campaign/jornadaContagem.js";

const SLOW = 120_000;
const T = "escritorio-exemplo-ramos";
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations");
const CHIP_ID = "cccccccc-0000-4000-8000-0000000000aa";
const CHIP_URL = "https://evo.teste/message/sendText/advocacia-almeida-atendimento-almeida-adv";
const TELEFONE = "5511900000001";

// Sequência no formato da campanha real: abertura, e duas etapas que esperam resposta.
const PASSOS = [
  {
    id: "p1", type: "text", order: 1, enabled: true, delayAfterSeconds: 0, triggerMode: "immediate",
    text: "Olá! O escritório tem um vídeo sobre o 1/3 de férias. Quer ver? 1. Sim 2. Não 3. Mais tarde 4. Falar com a advogada",
    reply: {
      options: [
        { id: "o-sim", number: 1, label: "Sim", goTo: "p2" },
        { id: "o-nao", number: 2, label: "Não", end: "close" },
        { id: "o-depois", number: 3, label: "Mais tarde", goTo: "p4" },
        { id: "o-gente", number: 4, label: "Falar com a advogada", end: "handoff" },
      ],
      // R4: quem não responder em 3 dias recebe o lembrete (o mesmo trecho do "Mais tarde", que encerra depois).
      timeout: { days: 3, goTo: "p4" },
    },
  },
  { id: "p2", type: "text", text: "Segue o vídeo explicativo", order: 2, enabled: true, delayAfterSeconds: 0, triggerMode: "after_reply" },
  { id: "p2b", type: "text", text: "Assista até o fim, por favor", order: 3, enabled: true, delayAfterSeconds: 0, triggerMode: "with_previous" },
  { id: "p3", type: "text", text: "Quer que a advogada analise o seu caso?", order: 4, enabled: true, delayAfterSeconds: 0, triggerMode: "after_reply" },
  { id: "p4", type: "text", text: "Tudo bem! Te procuro na semana que vem.", order: 5, enabled: true, delayAfterSeconds: 0, triggerMode: "after_reply", then: "close" },
];

const SCHEMA = `
  SET TimeZone = 'UTC';
  CREATE TABLE public.leads_clients (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE public.leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, telefone TEXT, nome TEXT, tipo_cliente TEXT,
    faixa_consumo TEXT, qualificacao TEXT, cidade TEXT, estado TEXT, status TEXT, opt_out BOOLEAN DEFAULT false,
    metadata JSONB DEFAULT '{}'::jsonb, dados JSONB DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finalizado BOOLEAN DEFAULT false, status_conversa TEXT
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
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, phone TEXT, sender_type TEXT NOT NULL DEFAULT 'agent',
    direction TEXT NOT NULL DEFAULT 'outbound', engagement_signal TEXT, message_text TEXT, campaign_id UUID, dispatch_id UUID,
    lead_id UUID, delivered_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    instance_name TEXT, wa_message_id TEXT, message_timestamp TIMESTAMPTZ, media_path TEXT, media_url TEXT, content_type TEXT,
    identifier TEXT, contact_name TEXT, is_group BOOLEAN DEFAULT false
  );
  CREATE UNIQUE INDEX idx_lead_messages_wa_message_id ON public.lead_messages (client_id, wa_message_id) WHERE wa_message_id IS NOT NULL;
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
  fetchOriginal = globalThis.fetch;
  timeoutOriginal = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => timeoutOriginal(fn, ms >= 1000 ? 0 : ms, ...args);
  globalThis.fetch = vi.fn(async (url, init) => {
    if (/sendText/.test(String(url))) {
      const body = JSON.parse(init?.body || "{}");
      enviados.push({ numero: String(body.number || ""), texto: String(body.text || body.textMessage?.text || ""), url: String(url) });
      return { ok: true, status: 200, json: async () => ({ key: { id: "wa" } }), text: async () => '{"key":{"id":"wa"}}' };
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

async function mundo({ continuar = continueCampaignLeadFromReply } = {}) {
  const db = await createPgliteDb(SCHEMA);
  abertos.push(db);
  // F2: tabela campaign_lead_state espelhada por gatilho; cada cenário confere que ela acompanha o JSON.
  for (const f of ["20261008180000_add_recurrence_to_campaigns.sql", "20261012120000_campaign_recurrence_occurrences.sql", "20261202230000_campaign_lead_state.sql"]) {
    await db.exec(await readFile(join(MIGRATIONS, f), "utf8"));
  }
  await db.query("INSERT INTO leads_clients (id, name) VALUES ($1, 'Escritório Exemplo')", [T]);
  // Tabelas que o webhook lê e que este teste não monta respondem vazio; nenhuma das do fluxo de campanha é perdoada.
  const DO_FLUXO = /campaigns|campaign_dispatch|lead_import_items/;
  const pool = {
    query: async (sql, params) => {
      try {
        return await db.query(sql, params);
      } catch (err) {
        const texto = typeof sql === "string" ? sql : sql?.text || "";
        if (DO_FLUXO.test(texto) && !/^\s*(INSERT INTO public\.lead_messages|SELECT 1 FROM public\.lead_optouts|ALTER TABLE|DO \$\$)/i.test(texto)) throw err;
        return { rows: [], rowCount: 0 };
      }
    },
  };
  _setPgDatabasePoolForTesting(pool);
  const supabase = createPgSupabaseClient(pool);

  // O chip de verdade (só o HTTP da Evolution é dublado).
  await applyEvolutionSchemaMigrations(db);
  await db.exec(CHIP_USAGE_MIGRATION_SQL);
  await db.query(
    `INSERT INTO public.lead_client_evolution_instances (id, client_id, name, dispatch_webhook_url, dispatch_webhook_token, active, is_default, connection_state)
     VALUES ($1, $2, 'Atendimento - Almeida Adv', $3, 'tok', true, true, 'open')`,
    [CHIP_ID, T, CHIP_URL]
  );

  const { registerCampaignsRoutes } = await import("../domains/campaigns/routes.js");
  const handlers = {};
  const guardar = (metodo) => (path, ...hs) => {
    handlers[`${metodo} ${path}`] = hs[hs.length - 1];
  };
  const noop = () => {};
  const routes = registerCampaignsRoutes(
    { get: guardar("GET"), post: guardar("POST"), put: guardar("PUT"), patch: guardar("PATCH"), delete: guardar("DELETE"), use: noop },
    {
      CAMPAIGN_SCHEDULER_MAX_BATCH: 10, buildDispatchLeads, canCampaignBeDispatched: () => true,
      checkEvolutionInstanceHealth: async () => ({ state: "open" }), continueCampaignLeadFromReply: async () => {},
      ensureDb: () => true, executeCampaignDispatch: async () => {}, findCampaignReplyMatches: async () => [],
      getClientName: async () => "Escritório Exemplo",
      getLeadClientEvolutionInstances: (cid) => getLeadClientEvolutionInstances(cid),
      getLeadClientN8nSettings: async () => ({ send_window_enabled: false }), getRequestId: () => "req",
      getSafeDispatchSettingsLog: () => ({}), internalErrorPayloadDetails: () => ({}), isMissingSchemaError: () => false,
      isProduction: false, logCampaignReplyFlow: noop, logDirectDispatch: noop, maskPhoneForLog: (p) => p,
      normalizeIsoDate: (d) => d, leadsTableName: "lead_import_items", normalizeString: (s) => String(s ?? "").trim(),
      normalizeTenantKey: (s) => String(s || "").trim(), parseOptionalUuid: (s) => ({ value: s }), pgDatabasePool: pool,
      requireAppViewAccess: () => (req, res, next) => next(), requireCampaignDispatchAccess: (req, res, next) => next(),
      requireFirebaseAuth: (req, res, next) => next(), requireInternalPageAccess: () => (req, res, next) => next(),
      resolveAuthorizedClientId: () => T,
      resolveCampaignDispatchSettings: async () => ({ webhookUrl: CHIP_URL, webhookToken: "t" }),
      resolveDispatchWebhookSettings: async () => ({}), runDueCampaignDispatches: async () => {}, sanitizePhone: (p) => p,
      sendError: (res, s, c, m) => res.status(s).json({ error: { code: c, message: m } }), supabase,
      validateN8nInboundBearer: () => true,
    }
  );

  const IMP = "bbbbbbbb-0000-4000-8000-0000000000a1";
  const meta = { sequence: PASSOS, dispatchOptions: { waitForReply: true, minWaitSeconds: 180, maxWaitSeconds: 480 } };
  const { rows: [camp] } = await db.query(
    `INSERT INTO campaigns (client_id, name, import_id, analytics_meta, limit_per_run, chatbot_prompt_type)
     VALUES ($1, 'Exemplo com ramos', $2, $3::jsonb, 29, 'disparo_only') RETURNING *`,
    [T, IMP, JSON.stringify(meta)]
  );
  const { rows: [lead] } = await db.query(
    "INSERT INTO lead_import_items (client_id, import_id, telefone, normalized_data) VALUES ($1, $2, $3, $4::jsonb) RETURNING id, telefone",
    [T, IMP, TELEFONE, JSON.stringify({ nome: "Pessoa Exemplo" })]
  );
  const { rows: [lote] } = await db.query(
    `INSERT INTO campaign_dispatches (campaign_id, client_id, name, steps, status, "offset", target_count, triggered_at, evolution_instance_id)
     VALUES ($1, $2, 'Lote 1', $3::jsonb, 'running', 0, 1, now(), $4) RETURNING *`,
    [camp.id, T, JSON.stringify(PASSOS), CHIP_ID]
  );

  const chatHandlers = {};
  const guardarChat = (m) => (p, ...hs) => { chatHandlers[`${m} ${p}`] = hs[hs.length - 1]; };
  registerChatbotRoutes(
    { post: guardarChat("POST"), get: guardarChat("GET"), delete: guardarChat("DELETE"), put: guardarChat("PUT"), patch: guardarChat("PATCH") },
    {
      ensureDb: () => true,
      getLeadClientEvolutionInstances: async () => [],
      getLeadClientN8nSettings: async (clientId) => ({ clientId, chatbot_enabled: true }),
      internalErrorPayloadDetails: () => ({}),
      isMissingSchemaError: () => false,
      leadsTableName: () => "lead_import_items",
      maskPhoneForLog: (p) => p,
      MAX_LEADS_OUTLIER_BATCH: 100,
      continueCampaignLeadFromReply: continuar,
      findCampaignReplyMatches,
      normalizeString: (s) => (s ? String(s).trim() : ""),
      normalizeTenantKey: (k) => (k ? String(k).trim() : ""),
      pgDatabasePool: pool,
      requireAppViewAccess: () => (_req, _res, next) => next(),
      requireFirebaseAuth: (_req, _res, next) => next(),
      resolveAuthorizedClientId: (_req, _res, cid) => cid,
      resolveDispatchWebhookSettings: async () => ({}),
      resolveInboundDispatchSettings: async () => ({}),
      sanitizePhone: (p) => String(p || "").replace(/@.*$/, "").replace(/\D/g, ""),
      sendError: vi.fn(),
      supabase: createPgSupabaseClient(pool),
      validateLeadsOutlierRecord: () => true,
      validateN8nInboundBearer: () => true,
    }
  );

  const chamar = async (metodo, rota, req) => {
    const out = { status: 200, body: null };
    const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; }, send(b) { out.body = b; return res; } };
    await handlers[`${metodo} ${rota}`]({ query: {}, authAccess: { uid: "u", role: "admin" }, ...req }, res);
    return out;
  };

  const w = {
    db, camp, lead, lote,
    // 1. o lote real envia a abertura e grava a espera do lead
    abrir: async () => {
      await routes.runCampaignDispatch({ dispatch: lote, campaign: camp, supabase });
    },
    // Botões da tela "Acompanhar Disparos": pause | resume | cancel (cancelar o que falta) | end (encerrar)
    acao: (action) => chamar("POST", "/api/campaigns/:campaignId/dispatches/bulk-action", { params: { campaignId: camp.id }, body: { action } }),
    // Edição da campanha pela tela (PATCH): sequência e/ou opções de disparo (intervalo entre envios)
    editar: async ({ sequence, dispatchOptions }) => {
      const { rows: [atual] } = await db.query("SELECT analytics_meta FROM campaigns WHERE id = $1", [camp.id]);
      const analyticsMeta = {
        ...atual.analytics_meta,
        ...(sequence ? { sequence } : {}),
        ...(dispatchOptions ? { dispatchOptions: { ...atual.analytics_meta.dispatchOptions, ...dispatchOptions } } : {}),
      };
      return chamar("PATCH", "/api/campaigns/:id", { params: { id: camp.id }, body: { analyticsMeta } });
    },
    // Como a tela faz ao salvar a edição em produção: os lotes antigos viram "cancelled" e nascem lotes novos pausados.
    recriarLotes: async () => {
      await db.query("UPDATE campaign_dispatches SET status = 'cancelled', updated_at = now() WHERE campaign_id = $1", [camp.id]);
      await db.query(
        `INSERT INTO campaign_dispatches (campaign_id, client_id, name, steps, status, "offset", target_count, evolution_instance_id)
         VALUES ($1, $2, 'Lote 1 (novo)', $3::jsonb, 'paused', 29, 29, $4)`,
        [camp.id, T, JSON.stringify(PASSOS), CHIP_ID]
      );
    },
    statusDoLote: async (status, errorMessage = null) => {
      await db.query("UPDATE campaign_dispatches SET status = $2, error_message = $3 WHERE id = $1", [lote.id, status, errorMessage]);
    },
    responder: async (texto, extra = {}) => {
      let out = null;
      await chatHandlers["POST /api/hardcoded-chat-webhook"](
        {
          body: {
            event: "messages.upsert", clientId: T, instance: "advocacia-almeida-atendimento-almeida-adv",
            data: {
              key: { remoteJid: `${TELEFONE}@s.whatsapp.net`, fromMe: false, id: `WA-${Math.random()}` },
              message: { conversation: texto },
              messageTimestamp: Math.floor(Date.now() / 1000),
              ...extra,
            },
          },
          query: {},
        },
        { json: (d) => { out = d; }, status() { return this; } }
      );
      return out;
    },
    progresso: async () => {
      const { rows } = await db.query("SELECT normalized_data AS d FROM lead_import_items WHERE id = $1", [lead.id]);
      return rows[0]?.d?.campaign_progress?.[camp.id] || null;
    },
    espelho: async () => (await db.query("SELECT * FROM campaign_lead_state WHERE campaign_id = $1", [camp.id])).rows[0] || null,
    estadoCampanha: async () => (await db.query("SELECT status FROM campaigns WHERE id = $1", [camp.id])).rows[0].status,
    arquivar: () => chamar("DELETE", "/api/campaigns/:id", { params: { id: camp.id } }),
    restaurar: () => chamar("POST", "/api/campaigns/:id/restore", { params: { id: camp.id } }),
    lotes: async () => (await db.query("SELECT id, name, status, error_message FROM campaign_dispatches WHERE campaign_id = $1 ORDER BY created_at", [camp.id])).rows,
    novoLote: async (status, errorMessage = null, name = "Lote extra") =>
      (await db.query(
        `INSERT INTO campaign_dispatches (campaign_id, client_id, name, steps, status, "offset", target_count, evolution_instance_id, error_message, scheduled_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, 29, 29, $6, $7, now() - interval '1 minute') RETURNING *`,
        [camp.id, T, name, JSON.stringify(PASSOS), status, CHIP_ID, errorMessage]
      )).rows[0],
  };
  return w;
}

const textos = () => enviados.map((e) => e.texto);
const ABERTURA = PASSOS[0].text;
const esperarTextos = async (lista) => {
  await vi.waitFor(() => expect(textos()).toEqual(lista), { timeout: 10_000 });
};
const nadaMais = async (lista) => {
  await new Promise((r) => timeoutOriginal(r, 300));
  expect(textos()).toEqual(lista);
};

describe("ramos por resposta: a resposta do lead escolhe o que sai", () => {
  it("[OBRIGATÓRIO] 'Sim' manda o ramo Sim (etapa + mensagem junto); a próxima resposta segue reto; o ramo 'Mais tarde' nunca sai", async () => {
    const w = await mundo();
    await w.abrir();
    expect(textos()).toEqual([ABERTURA]);

    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarTextos([ABERTURA, "Segue o vídeo explicativo", "Assista até o fim, por favor"]);
    await vi.waitFor(async () => expect(await w.progresso()).toMatchObject({ status: "aguardando_usuario", nextStepIndex: 3, waitingStepId: null, branchTaken: "Sim" }), { timeout: 10_000 });
    expect(await w.espelho()).toMatchObject({ branch_taken: "Sim", current_node: "p2b", end_reason: null });

    expect(await w.responder("ok, vi")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarTextos([ABERTURA, "Segue o vídeo explicativo", "Assista até o fim, por favor", "Quer que a advogada analise o seu caso?"]);
    // depois de p3 vem p4, que é o ramo "Mais tarde": o lead não escolheu esse ramo, a campanha acaba para ele aqui
    await vi.waitFor(async () => expect(await w.progresso()).toMatchObject({ status: "finalizado", nextStepIndex: null }), { timeout: 10_000 });
    await nadaMais([ABERTURA, "Segue o vídeo explicativo", "Assista até o fim, por favor", "Quer que a advogada analise o seu caso?"]);
  }, SLOW);

  it("[OBRIGATÓRIO] 'Não' encerra só esta campanha: nada sai, motivo sem_interesse, e não vira opt-out", async () => {
    const w = await mundo();
    await w.abrir();
    expect(await w.responder("Não, obrigado")).toMatchObject({ status: "campaign_step_dispatched" });
    await vi.waitFor(async () => expect(await w.progresso()).toMatchObject({ status: "finalizado", endReason: "sem_interesse", branchTaken: "Não" }), { timeout: 10_000 });
    expect(await w.espelho()).toMatchObject({ end_reason: "sem_interesse", branch_taken: "Não" });
    await nadaMais([ABERTURA]);
    const { rows } = await w.db.query("SELECT 1 FROM lead_optouts WHERE client_id = $1", [T]);
    expect(rows).toHaveLength(0);

    // escreve de novo: a campanha não manda mais nada para ele
    await w.responder("por quê?");
    await nadaMais([ABERTURA]);
  }, SLOW);

  it("[OBRIGATÓRIO] 'outra coisa' não manda passo e marca o lead conversando; 'sim' solto não volta, só o '1'", async () => {
    const w = await mundo();
    await w.abrir();
    const out = await w.responder("quanto custa?");
    expect(out?.status).not.toBe("campaign_step_dispatched");
    await nadaMais([ABERTURA]);
    const p = await w.progresso();
    expect(p).toMatchObject({ status: "aguardando_usuario", nextStepIndex: 1 });
    expect(p.conversandoDesde).toBeTruthy();
    expect(await w.espelho()).toMatchObject({ current_node: "p1" });

    const outSim = await w.responder("sim");
    expect(outSim?.status).not.toBe("campaign_step_dispatched");
    await nadaMais([ABERTURA]);

    expect(await w.responder("1")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarTextos([ABERTURA, "Segue o vídeo explicativo", "Assista até o fim, por favor"]);
    await vi.waitFor(async () => expect(await w.progresso()).toMatchObject({ conversandoDesde: null, branchTaken: "Sim" }), { timeout: 10_000 });
  }, SLOW);

  it("[OBRIGATÓRIO] '3' (Mais tarde) pula o ramo Sim, manda o próprio ramo e acaba (then: encerra, sem bastão)", async () => {
    const w = await mundo();
    await w.abrir();
    expect(await w.responder("3")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarTextos([ABERTURA, "Tudo bem! Te procuro na semana que vem."]);
    await vi.waitFor(async () => expect(await w.progresso()).toMatchObject({ status: "finalizado", endReason: "encerrado", branchTaken: "Mais tarde" }), { timeout: 10_000 });
    expect(await w.espelho()).toMatchObject({ end_reason: "encerrado", branch_taken: "Mais tarde", current_node: "p4" });
    await nadaMais([ABERTURA, "Tudo bem! Te procuro na semana que vem."]);
  }, SLOW);

  it("[OBRIGATÓRIO] '4' (Falar com a advogada) acaba com bastão, sem enviar passo", async () => {
    const w = await mundo();
    await w.abrir();
    expect(await w.responder("4")).toMatchObject({ status: "campaign_step_dispatched" });
    await vi.waitFor(async () => expect(await w.progresso()).toMatchObject({ status: "finalizado", endReason: "handoff", branchTaken: "Falar com a advogada" }), { timeout: 10_000 });
    expect(await w.espelho()).toMatchObject({ end_reason: "handoff" });
    await nadaMais([ABERTURA]);
  }, SLOW);

  it("[OBRIGATÓRIO] campanha pausada: o '1' de quem já recebeu a abertura ainda libera o ramo", async () => {
    const w = await mundo();
    await w.abrir();
    expect((await w.acao("pause")).status).toBe(200);
    expect(await w.responder("1")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarTextos([ABERTURA, "Segue o vídeo explicativo", "Assista até o fim, por favor"]);
  }, SLOW);

  it("a fila da etapa atrasada decide o ramo pelo texto guardado (rede de segurança dentro do motor)", async () => {
    const w = await mundo();
    await w.abrir();
    const { rows: [m] } = await w.db.query("SELECT * FROM lead_import_items WHERE id = $1", [w.lead.id]);
    expect(m).toBeTruthy();
    const matches = await findCampaignReplyMatches({ clientId: T, phone: TELEFONE });
    const match = matches.matches.find((c) => c.id === w.camp.id);
    const r = await continueCampaignLeadFromReply({ clientId: T, phone: TELEFONE, repliedAt: new Date().toISOString(), campaignMatch: match, replyPayload: { message: "quanto é?" } });
    expect(r).toMatchObject({ continued: false, reason: "reply_other" });
    await nadaMais([ABERTURA]);
  }, SLOW);
});

describe("R4: sem resposta em 3 dias, sai o lembrete", () => {
  const DIA = 86_400_000;
  const prazo = async (w) => (await w.db.query("SELECT wait_until FROM campaign_lead_state WHERE campaign_id = $1", [w.camp.id])).rows[0]?.wait_until || null;
  const ciclo = (w, emMs) =>
    runPrazoRespostaTick({ pool: w.db, now: new Date(Date.now() + emMs), getSettings: async () => ({ send_window_enabled: false }) });

  it("[OBRIGATÓRIO] a abertura arma o prazo; vencido, o lembrete sai sem marcar que o lead respondeu, e a campanha acaba (then: encerra)", async () => {
    const w = await mundo();
    await w.abrir();
    const armado = await prazo(w);
    expect(armado).toBeTruthy();
    const dias = (new Date(armado).getTime() - Date.now()) / DIA;
    expect(dias).toBeGreaterThan(2.9);
    expect(dias).toBeLessThan(3.1);

    // Antes de vencer: nada
    expect((await ciclo(w, 2 * DIA)).envios).toBe(0);
    await nadaMais([ABERTURA]);

    const r = await ciclo(w, 3 * DIA + 60_000);
    expect(r.envios).toBe(1);
    await esperarTextos([ABERTURA, "Tudo bem! Te procuro na semana que vem."]);
    expect(await w.progresso()).toMatchObject({ status: "finalizado", endReason: "encerrado", branchTaken: "Sem resposta" });
    const { rows: [item] } = await w.db.query("SELECT ultima_interacao_usuario FROM lead_import_items WHERE id = $1", [w.lead.id]);
    expect(item.ultima_interacao_usuario).toBeNull();
    expect(await prazo(w)).toBeNull();

    // Não manda duas vezes
    expect((await ciclo(w, 4 * DIA)).envios).toBe(0);
    await nadaMais([ABERTURA, "Tudo bem! Te procuro na semana que vem."]);
  }, SLOW);

  it("[OBRIGATÓRIO] o lead respondeu (mesmo 'outra coisa'): o prazo some e o lembrete não sai", async () => {
    const w = await mundo();
    await w.abrir();
    await w.responder("quanto custa?");
    await vi.waitFor(async () => expect(await prazo(w)).toBeNull(), { timeout: 10_000 });
    expect((await ciclo(w, 4 * DIA)).envios).toBe(0);
    await nadaMais([ABERTURA]);
  }, SLOW);

  it("[OBRIGATÓRIO] campanha pausada segura o lembrete; ao retomar, ele sai", async () => {
    const w = await mundo();
    await w.abrir();
    expect((await w.acao("pause")).status).toBe(200);
    expect((await ciclo(w, 4 * DIA)).envios).toBe(0);
    await nadaMais([ABERTURA]);
    expect(await prazo(w)).toBeTruthy();

    await w.db.query("UPDATE campaigns SET status = 'active' WHERE id = $1", [w.camp.id]);
    expect((await ciclo(w, 4 * DIA)).envios).toBe(1);
    await esperarTextos([ABERTURA, "Tudo bem! Te procuro na semana que vem."]);
  }, SLOW);

  it("campanha encerrada: o prazo é apagado sem envio", async () => {
    const w = await mundo();
    await w.abrir();
    await w.db.query("UPDATE campaigns SET status = 'cancelled' WHERE id = $1", [w.camp.id]);
    expect((await ciclo(w, 4 * DIA)).envios).toBe(0);
    expect(await prazo(w)).toBeNull();
    await nadaMais([ABERTURA]);
  }, SLOW);
});

describe("R5: contagem ao vivo por ponto da Jornada", () => {
  it("resumo puro: esperando, conversando, por ramo e por fim", () => {
    expect(
      resumirEstado([
        { status: "aguardando_usuario", acabou: false, conversando: false, com_prazo: true, branch_taken: null, end_reason: null, pessoas: 38 },
        { status: "aguardando_usuario", acabou: false, conversando: true, com_prazo: false, branch_taken: null, end_reason: null, pessoas: 2 },
        { status: "aguardando_usuario", acabou: false, conversando: false, com_prazo: false, branch_taken: "Sim", end_reason: null, pessoas: 4 },
        { status: "finalizado", acabou: true, conversando: false, com_prazo: false, branch_taken: "Não", end_reason: "sem_interesse", pessoas: 2 },
      ])
    ).toEqual({ esperando: 42, conversando: 2, comLembreteMarcado: 38, porRamo: { Sim: 4, "Não": 2 }, porFim: { sem_interesse: 2 }, total: 46 });
  });

  it("[OBRIGATÓRIO] conta quem recebeu cada mensagem e o ramo escolhido, com o banco de verdade", async () => {
    const w = await mundo();
    await w.abrir();
    const { rows: [camp] } = await w.db.query("SELECT id, client_id, created_at FROM campaigns WHERE id = $1", [w.camp.id]);
    let c = await contarJornada({ pool: w.db, campaign: camp, semCache: true });
    expect(c).toMatchObject({ enviadosPorPasso: { p1: 1 }, esperando: 1, conversando: 0, comLembreteMarcado: 1 });

    await w.responder("Sim");
    await esperarTextos([ABERTURA, "Segue o vídeo explicativo", "Assista até o fim, por favor"]);
    await vi.waitFor(async () => {
      c = await contarJornada({ pool: w.db, campaign: camp, semCache: true });
      expect(c).toMatchObject({ enviadosPorPasso: { p1: 1, p2: 1, p2b: 1 }, porRamo: { Sim: 1 }, esperando: 1 });
    }, { timeout: 10_000 });
  }, SLOW);
});
