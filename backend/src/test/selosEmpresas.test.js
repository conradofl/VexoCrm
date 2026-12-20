// Selos do seletor de empresas (GET /api/lead-clients/selos): chips fora do ar e pessoas esperando resposta,
// por empresa, sobre PGlite. Casos pedidos: empresa sem chip e empresa sem nenhum lead voltam com 0.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import http from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { contarSelosEmpresas, limparCacheSelos, registerSelosEmpresasRoute } from "../domains/leads/selosEmpresas.js";

const SCHEMA = `
  CREATE TABLE public.leads_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, operacao TEXT);
  CREATE TABLE public.lead_client_evolution_instances (
    id TEXT PRIMARY KEY, client_id TEXT NOT NULL, name TEXT, active BOOLEAN DEFAULT true, connection_state TEXT
  );
  CREATE TABLE public.campaign_dispatches (id TEXT PRIMARY KEY, client_id TEXT);
  CREATE TABLE public.campaign_dispatch_runs (
    id SERIAL PRIMARY KEY, dispatch_id TEXT, phone TEXT, status TEXT, sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW()
  );
  CREATE TABLE public.lead_messages (
    id SERIAL PRIMARY KEY, client_id TEXT, phone TEXT, direction TEXT, message_timestamp TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW()
  );
`;

let db;
const pool = { query: (sql, params) => db.query(sql, params) };

async function semear() {
  await db.exec(`
    INSERT INTO public.leads_clients (id, name, operacao) VALUES
      ('alfa', 'Alfa', 'gd'), ('beta', 'Beta', 'gd'), ('gama', 'Gama', 'conrado');

    -- alfa: 2 chips fora do ar (close, connecting), 1 no ar, 1 desligado (não conta), 1 sem estado (conta como no ar)
    -- beta: chips todos no ar · gama: NENHUM chip
    INSERT INTO public.lead_client_evolution_instances (id, client_id, active, connection_state) VALUES
      ('a1', 'alfa', true, 'close'), ('a2', 'alfa', true, 'connecting'), ('a3', 'alfa', true, 'open'),
      ('a4', 'alfa', false, 'close'), ('a5', 'alfa', true, NULL),
      ('b1', 'beta', true, 'open');

    -- alfa: 3 leads de campanha. 2 responderam há mais de 2h (esperando), 1 respondeu há 10 min (ainda não conta).
    -- beta: 1 lead respondeu e já foi respondido (última mensagem é nossa). gama: NENHUM lead.
    INSERT INTO public.campaign_dispatches (id, client_id) VALUES ('da', 'alfa'), ('db', 'beta');
    INSERT INTO public.campaign_dispatch_runs (dispatch_id, phone, status, sent_at) VALUES
      ('da', '551101', 'sent', NOW() - INTERVAL '1 day'),
      ('da', '551102', 'sent', NOW() - INTERVAL '1 day'),
      ('da', '551103', 'sent', NOW() - INTERVAL '1 day'),
      ('db', '552201', 'sent', NOW() - INTERVAL '1 day');
    INSERT INTO public.lead_messages (client_id, phone, direction, message_timestamp) VALUES
      ('alfa', '551101', 'inbound', NOW() - INTERVAL '5 hours'),
      ('alfa', '551102', 'inbound', NOW() - INTERVAL '3 hours'),
      ('alfa', '551103', 'inbound', NOW() - INTERVAL '10 minutes'),
      ('beta', '552201', 'inbound', NOW() - INTERVAL '6 hours'),
      ('beta', '552201', 'outbound', NOW() - INTERVAL '5 hours'),
      -- mesma pessoa e telefone em OUTRA empresa, sem campanha lá: não vaza para alfa
      ('beta', '551101', 'inbound', NOW() - INTERVAL '5 hours');
  `);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await semear();
});

afterAll(async () => {
  await db.close();
});

beforeEach(() => limparCacheSelos());

describe("contarSelosEmpresas", () => {
  it("conta chips fora do ar e pessoas esperando há mais de 2h", async () => {
    const items = await contarSelosEmpresas(pool, ["alfa"]);
    expect(items).toEqual([{ clientId: "alfa", chipsDesconectados: 2, esperando: 2 }]);
  });

  it("empresa sem nenhum chip e sem nenhum lead volta com zeros, sem sumir", async () => {
    const items = await contarSelosEmpresas(pool, ["gama"]);
    expect(items).toEqual([{ clientId: "gama", chipsDesconectados: 0, esperando: 0 }]);
  });

  it("lead já respondido não conta; chips no ar não contam", async () => {
    const items = await contarSelosEmpresas(pool, ["beta"]);
    expect(items).toEqual([{ clientId: "beta", chipsDesconectados: 0, esperando: 0 }]);
  });

  it("só olha as empresas pedidas (sem leitura cruzada)", async () => {
    const items = await contarSelosEmpresas(pool, ["beta", "gama"]);
    expect(items.map((i) => i.clientId)).toEqual(["beta", "gama"]);
    expect(items.every((i) => i.chipsDesconectados === 0 && i.esperando === 0)).toBe(true);
  });

  it("lista vazia não consulta o banco", async () => {
    let chamadas = 0;
    const espiao = { query: async () => { chamadas += 1; return { rows: [] }; } };
    expect(await contarSelosEmpresas(espiao, [])).toEqual([]);
    expect(chamadas).toBe(0);
  });

  it("cache curto: dentro de 60 s não volta ao banco; depois volta", async () => {
    let chamadas = 0;
    const contador = { query: (sql, params) => { chamadas += 1; return db.query(sql, params); } };
    await contarSelosEmpresas(contador, ["alfa"], { now: 1_000 });
    await contarSelosEmpresas(contador, ["alfa"], { now: 30_000 });
    expect(chamadas).toBe(2); // uma rodada = 2 consultas (chips e esperando)
    await contarSelosEmpresas(contador, ["alfa"], { now: 70_000 });
    expect(chamadas).toBe(4);
  });

  it("banco fora do ar: devolve zeros em vez de quebrar o seletor", async () => {
    const quebrado = { query: async () => { throw new Error("sem conexão"); } };
    expect(await contarSelosEmpresas(quebrado, ["alfa"])).toEqual([{ clientId: "alfa", chipsDesconectados: 0, esperando: 0 }]);
  });
});

describe("GET /api/lead-clients/selos", () => {
  let server;
  let baseUrl;
  let perfil;

  beforeAll(async () => {
    const app = express();
    registerSelosEmpresasRoute(app, {
      pgDatabasePool: pool,
      requireFirebaseAuth: (req, _res, next) => {
        req.authAccess = perfil;
        next();
      },
      sendError: (res, status, code, message) => res.status(status).json({ error: { code, message } }),
    });
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it("equipe interna vê todas as empresas", async () => {
    perfil = { role: "internal", scopeMode: "all_clients" };
    const body = await (await fetch(`${baseUrl}/api/lead-clients/selos`)).json();
    expect(body.items.map((i) => i.clientId)).toEqual(["alfa", "beta", "gama"]);
  });

  it("cliente só vê as próprias empresas", async () => {
    perfil = { role: "client", clientIds: ["gama"] };
    const body = await (await fetch(`${baseUrl}/api/lead-clients/selos`)).json();
    expect(body.items).toEqual([{ clientId: "gama", chipsDesconectados: 0, esperando: 0 }]);
  });

  it("conta pendente de aprovação é recusada", async () => {
    perfil = { role: "pending" };
    const res = await fetch(`${baseUrl}/api/lead-clients/selos`);
    expect(res.status).toBe(403);
  });
});

it("a rota dos selos é registrada antes de /api/lead-clients/:tenantId", () => {
  const fonte = readFileSync(fileURLToPath(new URL("../domains/leads/routes.js", import.meta.url)), "utf8");
  const selos = fonte.indexOf("registerSelosEmpresasRoute(app");
  const porId = fonte.indexOf('app.get("/api/lead-clients/:tenantId"');
  expect(selos).toBeGreaterThan(0);
  expect(selos).toBeLessThan(porId);
});
