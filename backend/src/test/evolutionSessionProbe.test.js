// Chip "Conectado" na tela com o socket morto (Dalu, 21/12): a Evolution dizia
// connectionState "open" e toda chamada pelo socket voltava 500 "Connection Closed".
// A rota de status agora confirma com uma sonda que passa pelo socket.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { probeEvolutionSession, clearEvolutionSessionProbeCache } from "../services/evolutionSessionProbe.js";
import { contarSelosEmpresas, limparCacheSelos } from "../domains/leads/selosEmpresas.js";

const CLOSED_BODY = '{"status":500,"error":"Internal Server Error","response":{"message":"Connection Closed"}}';

describe("probeEvolutionSession", () => {
  beforeEach(() => clearEvolutionSessionProbeCache());

  it("Connection Closed → closed; usa grupos SEM participantes e nunca confere número", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 500, text: async () => CLOSED_BODY }));
    const r = await probeEvolutionSession({ baseUrl: "https://evo", apiKey: "k", instanceName: "dalu-1", fetchImpl });
    expect(r).toBe("closed");
    const url = String(fetchImpl.mock.calls[0][0]);
    expect(url).toContain("/group/fetchAllGroups/dalu-1?getParticipants=false");
    expect(url).not.toMatch(/whatsappNumbers|onWhatsApp/i);
  });

  it("200 → alive", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, text: async () => "[]" }));
    expect(await probeEvolutionSession({ baseUrl: "https://evo", apiKey: "k", instanceName: "dalu-2", fetchImpl })).toBe("alive");
  });

  it("demora, rede ou outro erro → unknown (não marca desconectado um chip só lento)", async () => {
    const timeout = vi.fn(async () => {
      const e = new Error("timeout");
      e.name = "TimeoutError";
      throw e;
    });
    expect(await probeEvolutionSession({ baseUrl: "https://evo", apiKey: "k", instanceName: "a", fetchImpl: timeout })).toBe("unknown");
    const outro = vi.fn(async () => ({ ok: false, status: 500, text: async () => "erro qualquer" }));
    expect(await probeEvolutionSession({ baseUrl: "https://evo", apiKey: "k", instanceName: "b", fetchImpl: outro })).toBe("unknown");
  });

  it("guarda o resultado por 2 min por instância (a tela não martela o chip)", async () => {
    let t = 1_000_000;
    const now = () => t;
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, text: async () => "[]" }));
    await probeEvolutionSession({ baseUrl: "https://evo", apiKey: "k", instanceName: "c", fetchImpl, now });
    t += 60_000;
    await probeEvolutionSession({ baseUrl: "https://evo", apiKey: "k", instanceName: "c", fetchImpl, now });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t += 61_000;
    await probeEvolutionSession({ baseUrl: "https://evo", apiKey: "k", instanceName: "c", fetchImpl, now });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("GET /api/lead-clients/:tenantId/evolution-instances/:instanceId/status", () => {
  const SCHEMA = `
    CREATE TABLE public.leads_clients (id text PRIMARY KEY);
    CREATE TABLE public.lead_client_evolution_instances (
      id uuid PRIMARY KEY, client_id text NOT NULL, name text NOT NULL,
      dispatch_webhook_url text, chip_state text, connection_state text, updated_at timestamptz,
      active boolean DEFAULT true
    );
  `;
  const CHIP = "ab752664-a694-40d1-bdb0-7fd09af29e33";
  const originalFetch = global.fetch;
  const envBackup = { url: process.env.EVOLUTION_API_URL, key: process.env.EVOLUTION_API_KEY };
  let db;
  let groupsResponse;

  async function chamarStatus() {
    const { registerIntegrationsRoutes } = await import("../domains/integrations/routes.js");
    const { sendError } = await import("../services/httpInfra.js");
    let handler = null;
    const app = { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() };
    app.get.mockImplementation((path, ...hs) => {
      if (path === "/api/lead-clients/:tenantId/evolution-instances/:instanceId/status") handler = hs[hs.length - 1];
    });
    registerIntegrationsRoutes(app, {
      deleteLeadClientEvolutionInstance: vi.fn(),
      ensureDb: () => true,
      getLeadClientEvolutionInstances: vi.fn(),
      getLeadClientN8nSettings: vi.fn(),
      isMaskedSecretPlaceholder: () => false,
      isMissingSchemaError: () => false,
      leadsTableName: () => "leads",
      maskEvolutionInstance: (i) => i,
      maskN8nSettings: (s) => s,
      normalizeHttpUrl: (u) => u,
      normalizeString: (s) => String(s || "").trim(),
      normalizeTenantKey: (s) => String(s || "").trim().toLowerCase(),
      parseEvolutionWebhookEndpoint: () => null,
      parseOptionalUuid: (id) => id,
      pgDatabasePool: db,
      provisionLeadClientEvolutionInstance: vi.fn(),
      requireAdminAccess: (_q, _s, n) => n && n(),
      requireAnyInternalPageAccess: () => (_q, _s, n) => n && n(),
      requireAppViewAccess: (_q, _s, n) => n && n(),
      requireFirebaseAuth: (_q, _s, n) => n && n(),
      resolveAuthorizedClientId: () => "dalu",
      sendError,
      supabase: null,
      upsertLeadClientEvolutionInstance: vi.fn(),
      upsertLeadClientN8nSettings: vi.fn(),
    });
    let body = null;
    const res = {
      status: vi.fn(() => res),
      json: vi.fn((d) => { body = d; return res; }),
      req: { headers: {} },
      setHeader: vi.fn(),
      getHeader: vi.fn(() => null),
      headersSent: false,
    };
    await handler({ params: { tenantId: "dalu", instanceId: CHIP } }, res);
    const { rows } = await db.query(`SELECT connection_state FROM public.lead_client_evolution_instances WHERE id = $1`, [CHIP]);
    return { body, estadoNoBanco: rows[0]?.connection_state };
  }

  beforeEach(async () => {
    clearEvolutionSessionProbeCache();
    limparCacheSelos();
    process.env.EVOLUTION_API_URL = "https://evo.test";
    process.env.EVOLUTION_API_KEY = "chave-teste";
    db = await createPgliteDb(SCHEMA);
    await db.query(`INSERT INTO public.leads_clients (id) VALUES ('dalu')`);
    await db.query(
      `INSERT INTO public.lead_client_evolution_instances (id, client_id, name, dispatch_webhook_url, connection_state)
       VALUES ($1, 'dalu', 'Atendimento Dalu - Perfumaria', 'https://evo.test/message/sendText/dalu-atendimento-dalu-perfumaria', 'open')`,
      [CHIP]
    );
    global.fetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes("/instance/fetchInstances")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ name: "dalu-atendimento-dalu-perfumaria", connectionStatus: "open", ownerJid: "553497346799@s.whatsapp.net" }],
        };
      }
      if (u.includes("/group/fetchAllGroups/")) return groupsResponse();
      return { ok: false, status: 404, text: async () => "" };
    });
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    process.env.EVOLUTION_API_URL = envBackup.url;
    process.env.EVOLUTION_API_KEY = envBackup.key;
    if (db) await db.close();
  });

  it("Evolution diz 'open' mas o socket caiu: responde Desconectado (sessionLost) e grava 'close'", async () => {
    groupsResponse = () => ({ ok: false, status: 500, text: async () => CLOSED_BODY });
    const { body, estadoNoBanco } = await chamarStatus();
    expect(body).toMatchObject({ connected: false, sessionLost: true });
    expect(estadoNoBanco).toBe("close");
  });

  it("estado gravado mudou: responde stateChanged e o seletor de empresas recalcula a bolinha na hora (22/12)", async () => {
    groupsResponse = () => ({ ok: false, status: 500, text: async () => CLOSED_BODY });
    const pool = { query: (sql, params) => db.query(sql, params) };
    const antes = await contarSelosEmpresas(pool, ["dalu"]);
    expect(antes[0].chipsDesconectados).toBe(0);

    const { body } = await chamarStatus();
    expect(body.stateChanged).toBe(true);
    // Sem esperar os 60 s do cache: a mesma leitura já conta o chip caído.
    const depois = await contarSelosEmpresas(pool, ["dalu"]);
    expect(depois[0].chipsDesconectados).toBe(1);

    // Segunda consulta, estado igual: não avisa de novo (a tela não refaz o seletor à toa).
    clearEvolutionSessionProbeCache();
    const { body: body2 } = await chamarStatus();
    expect(body2.stateChanged).toBeUndefined();
  });

  it("chip vivo continua Conectado", async () => {
    groupsResponse = () => ({ ok: true, status: 200, text: async () => "[]" });
    const { body, estadoNoBanco } = await chamarStatus();
    expect(body.connected).toBe(true);
    expect(body.sessionLost).toBeUndefined();
    expect(estadoNoBanco).toBe("open");
  });

  it("sonda lenta/indefinida não derruba o status", async () => {
    groupsResponse = () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; };
    const { body } = await chamarStatus();
    expect(body.connected).toBe(true);
  });
});
