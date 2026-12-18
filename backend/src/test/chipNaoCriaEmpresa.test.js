// Ligar chip não cria empresa (18/12/2026): empresa nova só pela tela de empresas, com a operação escolhida.
// Antes, qualquer id na URL virava empresa em leads_clients, sem operação.
import express from "express";
import http from "http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { registerIntegrationsRoutes } from "../domains/integrations/routes.js";

let server;
let baseUrl;
const consultas = [];
const upsert = vi.fn(async (tenantId) => ({ id: "chip-1", client_id: tenantId, name: "chip" }));

const pool = {
  query: vi.fn(async (sql, params) => {
    consultas.push(String(sql));
    if (/FROM public\.leads_clients WHERE id = \$1/.test(sql)) {
      return { rows: params[0] === "tinge-brasil" ? [{ "?column?": 1 }] : [] };
    }
    return { rows: [] };
  }),
};

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  const passa = (_req, _res, next) => next();
  registerIntegrationsRoutes(app, {
    ensureDb: () => true,
    pgDatabasePool: pool,
    supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) },
    requireFirebaseAuth: (req, _res, next) => {
      req.authAccess = { role: "internal", isAdmin: true, uid: "adm", planTier: "avancado" };
      next();
    },
    requireAdminAccess: passa,
    requireAnyInternalPageAccess: () => passa,
    requireAppViewAccess: () => passa,
    requireInternalPageAccess: () => passa,
    resolveAuthorizedClientId: (_req, _res, cid) => cid,
    normalizeTenantKey: (v) => (v ? String(v).trim().toLowerCase() : ""),
    normalizeString: (s) => (s ? String(s).trim() : ""),
    sendError: (res, status, code, message) => res.status(status).json({ error: { code, message } }),
    getLeadClientEvolutionInstances: async () => [],
    upsertLeadClientEvolutionInstance: upsert,
    maskEvolutionInstance: (x) => x,
  });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  baseUrl = `http://localhost:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const ligarChip = (tenantId) =>
  fetch(`${baseUrl}/api/lead-clients/${tenantId}/evolution-instances`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "chip" }),
  });

describe("ligar chip em empresa", () => {
  it("empresa que não existe: 404 EMPRESA_NAO_CADASTRADA e nenhuma empresa nova", async () => {
    const res = await ligarChip("empresa-inventada");
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("EMPRESA_NAO_CADASTRADA");
    expect(consultas.some((q) => /INSERT INTO public\.leads_clients/i.test(q))).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("empresa cadastrada: liga o chip normalmente", async () => {
    const res = await ligarChip("tinge-brasil");
    expect(res.status).toBe(201);
    expect(upsert).toHaveBeenCalledWith("tinge-brasil", { name: "chip" }, expect.anything(), null);
  });
});
