// backend/src/test/campaignFluxoEtapa2PontaAPonta.test.js
//
// FLUXO INTEIRO DA CAMPANHA, DE PONTA A PONTA: abertura -> lead responde -> etapa 2 sai. E o mesmo fluxo depois de cada
// coisa que a equipe faz no meio da campanha e que já quebrou a etapa 2 em produção: pausar, cancelar/recriar lotes,
// editar a campanha, mudar o intervalo entre envios, pausar e retomar. Encerrar e robô continuam barrando.
//
// Caso que originou este arquivo (02/12/2026, Advocacia Almeida, "Terço de férias - Servidor Público - 3", chip
// "Atendimento - Almeida Adv"): a Rose Mary recebeu a abertura às 14:29, a equipe pausou a campanha para mexer no
// intervalo (o lote dela ficou "cancelled", 82 lotes novos nasceram "paused", campanha "paused") e o "Sim." dela às
// 15:48 não liberou a etapa 2. Log: campanha casada com progresso aguardando_usuario, nextStepIndex 1, e mesmo assim
// "campanha configurada como Sem IA" e nada saiu. Causa: o #363 (GD 1) passou a barrar a etapa depois da resposta com
// campanha "paused" ou lote parado. Regra nova em campaign/replyGuard.js (PAUSAR x ENCERRAR).
//
// Postgres REAL (pglite), lote real (runCampaignDispatch), webhook real (/api/hardcoded-chat-webhook), rotas reais da
// campanha (bulk-action, PATCH), findCampaignReplyMatches e continueCampaignLeadFromReply reais. Dublê só no HTTP da
// Evolution (fetch). Este arquivo roda no CI: qualquer mudança que volte a calar a etapa 2 nesses cenários trava o merge.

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
import { runEtapaAtrasadaTick } from "../campaign/etapaAtrasadaFila.js";
import { _resetLeadStateShadowForTesting, getLeadStateShadowStatus } from "../campaign/leadStateShadow.js";

const SLOW = 120_000;
const T = "advocacia-almeida-teste";
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations");
const CHIP_ID = "cccccccc-0000-4000-8000-0000000000aa";
const CHIP_URL = "https://evo.teste/message/sendText/advocacia-almeida-atendimento-almeida-adv";
const TELEFONE = "5534991892122";

// Sequência no formato da campanha real: abertura, e duas etapas que esperam resposta.
const PASSOS = [
  { id: "p1", type: "text", text: "Olá! O Almeida Advogados tem um vídeo sobre o 1/3 de férias. Podemos enviá-lo?", order: 1, enabled: true, delayAfterSeconds: 0, triggerMode: "immediate" },
  { id: "p2", type: "text", text: "Segue o vídeo explicativo", order: 2, enabled: true, delayAfterSeconds: 0, triggerMode: "after_reply" },
  { id: "p3", type: "text", text: "Quer que a Dra. Maria José analise o seu caso?", order: 3, enabled: true, delayAfterSeconds: 0, triggerMode: "after_reply" },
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

async function mundo({ continuar = continueCampaignLeadFromReply, opcaoEsperar = true } = {}) {
  const db = await createPgliteDb(SCHEMA);
  abertos.push(db);
  // F2: tabela campaign_lead_state espelhada por gatilho; cada cenário confere que ela acompanha o JSON.
  for (const f of ["20261008180000_add_recurrence_to_campaigns.sql", "20261012120000_campaign_recurrence_occurrences.sql", "20261202230000_campaign_lead_state.sql"]) {
    await db.exec(await readFile(join(MIGRATIONS, f), "utf8"));
  }
  await db.query("INSERT INTO leads_clients (id, name) VALUES ($1, 'Advocacia Almeida')", [T]);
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
      getClientName: async () => "Advocacia Almeida",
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
  const meta = { sequence: PASSOS, dispatchOptions: { waitForReply: opcaoEsperar, minWaitSeconds: 180, maxWaitSeconds: 480 } };
  const { rows: [camp] } = await db.query(
    `INSERT INTO campaigns (client_id, name, import_id, analytics_meta, limit_per_run, chatbot_prompt_type)
     VALUES ($1, 'Terço de férias - Servidor Público - 3', $2, $3::jsonb, 29, 'disparo_only') RETURNING *`,
    [T, IMP, JSON.stringify(meta)]
  );
  const { rows: [lead] } = await db.query(
    "INSERT INTO lead_import_items (client_id, import_id, telefone, normalized_data) VALUES ($1, $2, $3, $4::jsonb) RETURNING id, telefone",
    [T, IMP, TELEFONE, JSON.stringify({ nome: "Rose Mary Silva Santos" })]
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
    db, camp, lead, lote, chamar,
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
const esperarEtapa2 = async (w, texto = "Segue o vídeo explicativo") => {
  await vi.waitFor(() => expect(textos()).toContain(texto), { timeout: 10_000 });
  const etapa2 = enviados.find((e) => e.texto === texto);
  expect(etapa2.url).toBe(CHIP_URL); // pelo mesmo chip da abertura
  expect(textos()).not.toContain("Quer que a Dra. Maria José analise o seu caso?"); // a etapa 3 espera a próxima resposta
  await vi.waitFor(async () => expect(await w.progresso()).toMatchObject({ status: "aguardando_usuario", nextStepIndex: 2 }), { timeout: 10_000 });
  // F2: o espelho acompanha (mesma transação do JSON).
  expect(await w.espelho()).toMatchObject({ status: "aguardando_usuario", next_step_index: 2, phone_canon: TELEFONE, dispatch_id: w.lote.id });
};
const nadaSaiu = async () => {
  await new Promise((r) => timeoutOriginal(r, 300));
  expect(textos()).toEqual([PASSOS[0].text]);
};

describe("fluxo de campanha de ponta a ponta: abertura, resposta, etapa 2", () => {
  it("[OBRIGATÓRIO] base: abertura sai, lead responde 'Sim', etapa 2 sai pelo mesmo chip", async () => {
    const w = await mundo();
    await w.abrir();
    expect(textos()).toEqual([PASSOS[0].text]);
    expect(await w.progresso()).toMatchObject({ status: "aguardando_usuario", nextStepIndex: 1, waitForReply: true });
    expect(await w.espelho()).toMatchObject({ status: "aguardando_usuario", next_step_index: 1, source: "planilha", lead_import_item_id: w.lead.id });

    const out = await w.responder("Sim.");
    expect(out).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  it("[OBRIGATÓRIO] caso Rose Mary 02/12: pausou a campanha e recriou os lotes para mexer no intervalo; o 'Sim.' ainda libera a etapa 2", async () => {
    const w = await mundo();
    await w.abrir();
    expect((await w.acao("pause")).status).toBe(200);
    await w.recriarLotes();
    expect(await w.estadoCampanha()).toBe("paused");

    const out = await w.responder("Sim.");
    expect(out).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  it("[OBRIGATÓRIO] lote pausado sozinho (cota do chip atingida): a etapa 2 de quem respondeu sai", async () => {
    const w = await mundo();
    await w.abrir();
    await w.statusDoLote("paused", "Pausado — cota diária do chip atingida. Retoma amanhã.");
    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  it("[OBRIGATÓRIO] 'Cancelar o que falta' (lotes cancelados, campanha ativa): a etapa 2 de quem respondeu sai", async () => {
    const w = await mundo();
    await w.abrir();
    expect((await w.acao("cancel")).status).toBe(200);
    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  // Regra de 26/11/2026 (Advocacia Almeida): o lote guarda a ESTRUTURA; passo que ainda existe sai com o texto editado.
  it("[OBRIGATÓRIO] campanha editada no meio (texto da etapa 2 mudou): o 'Sim' libera a etapa 2 já com o texto novo", async () => {
    const w = await mundo();
    await w.abrir();
    const editada = PASSOS.map((p) => (p.id === "p2" ? { ...p, text: "TEXTO NOVO DA ETAPA 2" } : p));
    const out = await w.editar({ sequence: editada });
    expect(out.status).toBe(200);
    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w, "TEXTO NOVO DA ETAPA 2");
    expect(textos()).not.toContain("Segue o vídeo explicativo");
  }, SLOW);

  it("[OBRIGATÓRIO] intervalo entre envios mudado no meio (3-8 min para 1-2 min): a etapa 2 sai sem esperar o intervalo", async () => {
    const w = await mundo();
    await w.abrir();
    const out = await w.editar({ dispatchOptions: { minWaitSeconds: 60, maxWaitSeconds: 120 } });
    expect(out.status).toBe(200);
    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  it("[OBRIGATÓRIO] pausar e retomar: a campanha volta a 'active' e o 'Sim' libera a etapa 2", async () => {
    const w = await mundo();
    await w.abrir();
    expect((await w.acao("pause")).status).toBe(200);
    expect((await w.acao("resume")).status).toBe(200);
    expect(await w.estadoCampanha()).toBe("active");
    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  it("[OBRIGATÓRIO] ENCERRAR para tudo: o 'Sim' depois de encerrar não manda a etapa 2", async () => {
    const w = await mundo();
    await w.abrir();
    expect((await w.acao("end")).status).toBe(200);
    expect(await w.estadoCampanha()).toBe("cancelled");
    const out = await w.responder("Sim");
    expect(out?.status).not.toBe("campaign_step_dispatched");
    await nadaSaiu();
  }, SLOW);

  it("[OBRIGATÓRIO] robô (mensagem de modelo de fatura) não conta como resposta, mesmo com a campanha ativa", async () => {
    const w = await mundo();
    await w.abrir();
    await w.responder("✅ Olá, esse é o canal oficial da *HS Consórcios* para *envio de sua Fatura* no WhatsApp! Vencimento: 10/12/26", {
      messageType: "templateMessage",
    });
    await nadaSaiu();
    expect(await w.progresso()).toMatchObject({ status: "aguardando_usuario", nextStepIndex: 1 }); // gente ainda libera
  }, SLOW);

  it("[OBRIGATÓRIO] resposta 8 dias depois da abertura não libera a etapa 2", async () => {
    const w = await mundo();
    await w.abrir();
    const velho = new Date(Date.now() - 8 * 86400000).toISOString();
    await w.db.query(
      `UPDATE lead_import_items SET normalized_data = jsonb_set(normalized_data, ARRAY['campaign_progress', $2::text, 'updatedAt'], to_jsonb($3::text))
        WHERE id = $1`,
      [w.lead.id, w.camp.id, velho]
    );
    await w.db.query("UPDATE campaign_dispatch_runs SET sent_at = $1, created_at = $1", [velho]);
    await w.responder("Sim");
    await nadaSaiu();
  }, SLOW);
});

// Container LED, 30/11/2026 (domingo da Black Friday): a cota diária do chip esgotou com os lotes e 7 leads que
// responderam ("Bom dia", "Ok", "Tá bom") ficaram sem a etapa 2. A continuação devolvia "segurada pela cota" e a etapa só
// tentava de novo se o lead escrevesse OUTRA vez. Agora a resposta entra na fila da etapa atrasada e sai quando a cota libera.
describe("etapa segurada pela cota do chip não depende do lead escrever de novo", () => {
  it("[OBRIGATÓRIO] 'Sim' com a cota esgotada entra na fila; a fila manda a etapa 2 quando a cota libera", async () => {
    let cotaEsgotada = true;
    const continuar = vi.fn(async (args) =>
      cotaEsgotada ? { continued: false, held: true, reason: "chip_quota_exhausted" } : continueCampaignLeadFromReply(args)
    );
    const w = await mundo({ continuar });
    await w.abrir();
    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await vi.waitFor(() => expect(continuar).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => {
      const { rows } = await w.db.query("SELECT meta->>'etapa_atrasada' AS fila FROM lead_messages WHERE direction = 'inbound' AND message_text = 'Sim'");
      expect(rows.map((r) => r.fila)).toEqual(["pendente"]);
    });
    expect(textos()).toEqual([PASSOS[0].text]); // nada saiu enquanto a cota está esgotada

    // A cota liberou (dia seguinte): o ciclo da fila manda a etapa 2 sem o lead escrever de novo.
    cotaEsgotada = false;
    const pool = { query: (sql, params) => w.db.query(sql, params) };
    const r = await runEtapaAtrasadaTick({
      pool, continueReply: continuar, findCampaignReplyMatches, optedOut: async () => false,
      getSettings: async () => ({ send_window_enabled: false }), env: {},
    });
    expect(r.envios).toBe(1);
    await esperarEtapa2(w);
  }, SLOW);
});

// F1 da reforma do disparo (02/12/2026): toda ação da equipe grava o motivo no lote (quem e quando), Retomar limpa, pausa
// da equipe nunca volta sozinha, e Restaurar só reativa o que o arquivamento cancelou.
describe("motivo da pausa: a tela sempre diz por que o lote parou", () => {
  it("[OBRIGATÓRIO] Pausar grava 'Pausado pela equipe' também no lote que estava pausado pela janela; Retomar limpa", async () => {
    const w = await mundo();
    await w.abrir();
    const janela = await w.novoLote("paused", "Pausado — fora da janela de envio. Retoma às 08:00.", "Lote janela");
    expect((await w.acao("pause")).status).toBe(200);
    const pausado = (await w.lotes()).find((l) => l.id === janela.id);
    expect(pausado.status).toBe("paused");
    expect(pausado.error_message).toMatch(/^Pausado pela equipe em \d{2}\/\d{2} \d{2}:\d{2}\./);
    expect(pausado.error_message).not.toContain("fora da janela"); // não volta sozinho pelo agendador

    expect((await w.acao("resume")).status).toBe(200);
    const retomado = (await w.lotes()).find((l) => l.id === janela.id);
    expect(retomado.status).toBe("scheduled");
    expect(retomado.error_message).toBeNull();
  }, SLOW);

  it("[OBRIGATÓRIO] pausa de máquina com explicação (chip desconectado) mantém o texto dela ao Pausar", async () => {
    const w = await mundo();
    await w.abrir();
    const chip = await w.novoLote("paused", "Pausado — chip desconectado (Atendimento). Reconecte o chip em Conexões para retomar.");
    expect((await w.acao("pause")).status).toBe(200);
    expect((await w.lotes()).find((l) => l.id === chip.id).error_message).toContain("chip desconectado");
  }, SLOW);

  it("[OBRIGATÓRIO] Cancelar o que falta e Encerrar dizem quem e quando", async () => {
    const w = await mundo();
    await w.abrir();
    const a = await w.novoLote("scheduled", null, "Lote A");
    expect((await w.acao("cancel")).status).toBe(200);
    expect((await w.lotes()).find((l) => l.id === a.id).error_message).toMatch(/^Cancelado pela equipe \(Cancelar o que falta\) em /);
    const b = await w.novoLote("scheduled", null, "Lote B");
    expect((await w.acao("end")).status).toBe(200);
    expect((await w.lotes()).find((l) => l.id === b.id).error_message).toMatch(/^Encerrado pela equipe em /);
  }, SLOW);

  it("[OBRIGATÓRIO] Restaurar do arquivo reativa só o que o arquivamento cancelou, não o que a equipe cancelou antes", async () => {
    const w = await mundo();
    await w.abrir();
    const cancelado = await w.novoLote("scheduled", null, "Cancelado de propósito");
    expect((await w.acao("cancel")).status).toBe(200);
    const pendente = await w.novoLote("scheduled", null, "Pendente na hora de arquivar");
    expect((await w.arquivar()).status).toBe(200);
    expect((await w.lotes()).find((l) => l.id === pendente.id)).toMatchObject({ status: "cancelled" });
    expect((await w.lotes()).find((l) => l.id === pendente.id).error_message).toMatch(/^Cancelado porque a campanha foi arquivada/);

    expect((await w.restaurar()).status).toBe(200);
    const lotes = await w.lotes();
    expect(lotes.find((l) => l.id === pendente.id)).toMatchObject({ status: "paused" });
    expect(lotes.find((l) => l.id === pendente.id).error_message).toMatch(/^Restaurado do arquivo em .*Retomar/);
    expect(lotes.find((l) => l.id === cancelado.id).status).toBe("cancelled"); // não ressuscita

    // E o fluxo continua: quem recebeu a abertura e responde depois de restaurar recebe a etapa 2.
    expect(await w.responder("Sim")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);
});

// F3 da reforma do disparo: o webhook lê o andamento pelo JSON E pela tabela campaign_lead_state (phone_canon) e registra
// toda divergência no /health (leadStateShadow), antes de a tabela passar a decidir.
describe("leitura dupla do andamento: JSON x campaign_lead_state", () => {
  it("[OBRIGATÓRIO] fluxo normal: os dois lados concordam a cada resposta", async () => {
    const w = await mundo();
    await w.abrir();
    expect(await w.responder("Sim.")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
    const s = getLeadStateShadowStatus();
    expect(s.comparacoes).toBeGreaterThanOrEqual(1);
    expect(s.divergentes).toBe(0);
    expect(s.erros).toBe(0);
  }, SLOW);

  it("[OBRIGATÓRIO] telefone gravado com máscara: o JSON não acha o lead, a tabela acha (divergência registrada)", async () => {
    const w = await mundo();
    await w.abrir();
    await w.db.query("UPDATE lead_import_items SET telefone = '(34) 99189-2122' WHERE id = $1", [w.lead.id]);
    await w.responder("Sim.");
    const s = getLeadStateShadowStatus();
    expect(s.porTipo.so_na_tabela).toBeGreaterThanOrEqual(1);
    expect(s.amostras[0].divergencias[0]).toMatchObject({ tipo: "so_na_tabela", campaignId: w.camp.id, tabela: { status: "aguardando_usuario", etapa: 1 } });
    expect(s.amostras[0].phone).not.toContain("99189"); // telefone mascarado no log
  }, SLOW);
});

// F4 da reforma do disparo: quem decide se o envio espera a resposta é o PASSO ("Enviar após resposta do lead"), não a
// opção salva dispatchOptions.waitForReply (a tela grava false por padrão; "Só enviar os passos" grava true).
describe("o passo decide a espera pela resposta", () => {
  it("[OBRIGATÓRIO] opção salva false (padrão da tela) com passo 'após resposta': abertura sozinha, o 'Sim' libera a etapa 2", async () => {
    const w = await mundo({ opcaoEsperar: false });
    await w.abrir();
    expect(textos()).toEqual([PASSOS[0].text]); // não mandou as 3 de uma vez
    expect(await w.progresso()).toMatchObject({ status: "aguardando_usuario", nextStepIndex: 1 });
    expect(await w.responder("Sim.")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  it("[OBRIGATÓRIO] opção salva true sem nenhum passo 'após resposta': manda a sequência inteira, não fica esperando", async () => {
    const w = await mundo();
    await w.db.query("UPDATE campaigns SET analytics_meta = jsonb_set(analytics_meta, '{sequence}', $2::jsonb) WHERE id = $1", [
      w.camp.id, JSON.stringify(PASSOS.map((p) => ({ ...p, triggerMode: "immediate" }))),
    ]);
    await w.db.query("UPDATE campaign_dispatches SET steps = $2::jsonb WHERE id = $1", [w.lote.id, JSON.stringify(PASSOS.map((p) => ({ ...p, triggerMode: "immediate" })))]);
    w.camp.analytics_meta = { ...w.camp.analytics_meta, sequence: PASSOS.map((p) => ({ ...p, triggerMode: "immediate" })) };
    w.lote.steps = PASSOS.map((p) => ({ ...p, triggerMode: "immediate" }));
    await w.abrir();
    expect(textos()).toEqual(PASSOS.map((p) => p.text));
  }, SLOW);
});

// F5 da reforma do disparo: editar a campanha muda conteúdo e ritmo SEM cancelar nem recriar lotes. Caso de origem:
// Advocacia Almeida, 02/12 — para mudar o intervalo, a equipe pausou, cancelou 279 lotes e criou 82 novos.
describe("editar a campanha não cancela nem recria lotes", () => {
  it("[OBRIGATÓRIO] mudar o intervalo entre envios chega nos lotes que existem; nenhum lote é cancelado ou criado", async () => {
    const w = await mundo();
    await w.abrir();
    const pausado = await w.novoLote("paused", "Pausado pela equipe em 02/12 15:00.", "Lote 2");
    await w.db.query("UPDATE campaign_dispatches SET dispatch_options = '{\"minWaitSeconds\": 180, \"maxWaitSeconds\": 480, \"evolutionInstanceId\": \"x\"}'::jsonb WHERE id = $1", [pausado.id]);
    const antes = await w.lotes();

    expect((await w.editar({ dispatchOptions: { minWaitSeconds: 60, maxWaitSeconds: 120 } })).status).toBe(200);

    const depois = await w.lotes();
    expect(depois.map((l) => [l.id, l.status])).toEqual(antes.map((l) => [l.id, l.status])); // mesmos lotes, mesmo estado
    const { rows: [l2] } = await w.db.query("SELECT dispatch_options, error_message FROM campaign_dispatches WHERE id = $1", [pausado.id]);
    expect(l2.dispatch_options).toMatchObject({ minWaitSeconds: 60, maxWaitSeconds: 120, evolutionInstanceId: "x" }); // o resto fica
    expect(l2.error_message).toBe("Pausado pela equipe em 02/12 15:00.");

    // e o fluxo segue: quem recebeu a abertura e responde recebe a etapa 2
    expect(await w.responder("Sim.")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
  }, SLOW);

  it("[OBRIGATÓRIO] mudar a data: lotes pendentes ganham horário novo no espaço da campanha; o pausado continua pausado", async () => {
    const w = await mundo();
    await w.db.query("UPDATE campaign_dispatches SET status = 'done' WHERE id = $1", [w.lote.id]);
    await w.db.query("UPDATE campaigns SET analytics_meta = jsonb_set(analytics_meta, '{dispatchOptions,batching}', '{\"enabled\": true, \"size\": 30, \"intervalHours\": 3}'::jsonb) WHERE id = $1", [w.camp.id]);
    const a = await w.novoLote("scheduled", null, "Lote A");
    const b = await w.novoLote("paused", "Pausado pela equipe em 02/12 15:00.", "Lote B");
    // data SEMPRE no futuro: a fixa 2026-12-10T12:00Z virou passado em 10/12/2026 e o PATCH passou a responder 400
    const amanha = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const base = new Date(Date.UTC(amanha.getUTCFullYear(), amanha.getUTCMonth(), amanha.getUTCDate(), 12)).toISOString();
    const out = await w.chamar("PATCH", "/api/campaigns/:id", { params: { id: w.camp.id }, body: { scheduledFor: base } });
    expect(out.status).toBe(200);
    const { rows } = await w.db.query("SELECT id, status, scheduled_at FROM campaign_dispatches WHERE id = ANY($1::uuid[]) ORDER BY scheduled_at", [[a.id, b.id]]);
    expect(rows.map((r) => r.status).sort()).toEqual(["paused", "scheduled"]);
    expect(new Date(rows[1].scheduled_at) - new Date(rows[0].scheduled_at)).toBe(3 * 60 * 60 * 1000);
  }, SLOW);
});

// F6 da reforma do disparo, UM MOTOR SÓ: campanha com lotes manda aberturas só pelos lotes. Antes, a resposta de um lead
// também fazia a fila antiga mandar uma abertura fria ao próximo lead da planilha, em paralelo com os lotes e sem recibo
// (Container LED, 14 dias até 03/12: 23 aberturas assim).
describe("um motor só: resposta de lead não dispara abertura pela fila antiga", () => {
  it("[OBRIGATÓRIO] 'Sim' do lead 1 manda a etapa 2 dele e NADA para o lead 2 (que ainda não recebeu)", async () => {
    const w = await mundo();
    await w.abrir();
    // lead 2 entra na planilha depois da abertura do lead 1 (o lote já rodou): é o "próximo da fila"
    await w.db.query("INSERT INTO lead_import_items (client_id, import_id, telefone, normalized_data) VALUES ($1, $2, '5534999990002', '{\"nome\": \"Lead 2\"}'::jsonb)", [T, w.camp.import_id]);
    await w.novoLote("scheduled", null, "Lote 2"); // lote vivo: com a regra antiga, a fila andaria
    expect(await w.responder("Sim.")).toMatchObject({ status: "campaign_step_dispatched" });
    await esperarEtapa2(w);
    await new Promise((r) => timeoutOriginal(r, 300));
    expect(enviados.filter((e) => e.numero.includes("999990002"))).toHaveLength(0);
  }, SLOW);
});
