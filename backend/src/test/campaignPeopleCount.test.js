// Contagem única por pessoa da campanha (campaign/peopleCount.js). Postgres real (pglite) com a migration real da F2.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { contarPessoasPorCampanha } from "../campaign/peopleCount.js";

const MIGRATION = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations", "20261202230000_campaign_lead_state.sql");
const SCHEMA = `
  SET TimeZone = 'UTC';
  CREATE TABLE public.campaigns (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, name TEXT);
  CREATE TABLE public.campaign_dispatches (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id UUID, client_id TEXT, status TEXT, target_count INT);
  CREATE TABLE public.campaign_dispatch_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), dispatch_id UUID, campaign_id UUID, client_id TEXT, phone TEXT, status TEXT,
    sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), error_message TEXT
  );
  CREATE TABLE public.lead_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT, phone TEXT, direction TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.leads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, telefone TEXT, nome TEXT, dados JSONB DEFAULT '{}'::jsonb);
  CREATE TABLE public.lead_import_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), import_id UUID, client_id TEXT NOT NULL, lead_id UUID, telefone TEXT,
    normalized_data JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;
const T = "advocacia-almeida";

let db;
beforeEach(async () => {
  db = await createPgliteDb(SCHEMA);
  await db.exec(await readFile(MIGRATION, "utf8"));
});
afterEach(async () => {
  await db.close();
});

const campanha = async () => (await db.query("INSERT INTO campaigns (client_id, name) VALUES ($1, 'Terço 3') RETURNING id", [T])).rows[0].id;
const lote = async (campaignId, target = 29, status = "done") =>
  (await db.query("INSERT INTO campaign_dispatches (campaign_id, client_id, status, target_count) VALUES ($1, $2, $3, $4) RETURNING id", [campaignId, T, status, target])).rows[0].id;
const run = (dispatchId, campaignId, phone, status, quando = "2026-12-02T17:00:00Z") =>
  db.query("INSERT INTO campaign_dispatch_runs (dispatch_id, campaign_id, client_id, phone, status, sent_at, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
    dispatchId, campaignId, T, phone, status, status === "sent" ? quando : null, quando,
  ]);

describe("contagem única por pessoa", () => {
  it("[OBRIGATÓRIO] a mesma pessoa em vários lotes (e em duas grafias) conta uma vez; target_count não entra", async () => {
    const c = await campanha();
    const l1 = await lote(c, 2000);
    const l2 = await lote(c, 2000, "cancelled");
    await run(l1, c, "5534991892122", "sent");
    await run(l2, c, "553491892122", "skipped"); // Rose de novo, sem o 9, no lote recriado
    await run(l1, c, "5534999990002", "sent");
    await run(l2, c, "5534999990002", "sent");
    await run(l1, c, "5534999990003", "failed");
    await run(l2, c, "5534999990004", "failed");
    await run(l1, c, "5534999990004", "sent"); // falhou num lote, recebeu no outro: recebeu
    const r = await contarPessoasPorCampanha(db, { clientId: T, campaignIds: [c] });
    expect(r[c]).toEqual({ receberam: 3, responderam: 0, falharam: 1 });
  });

  it("[OBRIGATÓRIO] quem só tem andamento (fila de lead, sem lote) também recebeu; resposta conta pela mensagem do lead", async () => {
    const c = await campanha();
    await db.query("INSERT INTO lead_import_items (client_id, telefone, normalized_data) VALUES ($1, '5534988887777', $2::jsonb)", [
      T, JSON.stringify({ campaign_progress: { [c]: { status: "aguardando_usuario", nextStepIndex: 1, updatedAt: "2026-12-02T17:29:00Z" } } }),
    ]);
    const l1 = await lote(c);
    await run(l1, c, "5534991892122", "sent", "2026-12-02T17:29:00Z");
    // Rose respondeu "Sim." e o webhook descartou (andamento não mudou): ainda assim respondeu
    await db.query("INSERT INTO lead_messages (client_id, phone, direction, created_at) VALUES ($1, '5534991892122', 'inbound', '2026-12-02T18:48:39Z')", [T]);
    // mensagem ANTES do envio não é resposta
    await db.query("INSERT INTO lead_messages (client_id, phone, direction, created_at) VALUES ($1, '5534988887777', 'inbound', '2026-12-01T10:00:00Z')", [T]);
    const r = await contarPessoasPorCampanha(db, { clientId: T, campaignIds: [c] });
    expect(r[c]).toEqual({ receberam: 2, responderam: 1, falharam: 0 });
  });

  it("campanha sem ninguém vem zerada; outra empresa não entra", async () => {
    const c = await campanha();
    const outra = (await db.query("INSERT INTO campaigns (client_id, name) VALUES ('outra', 'X') RETURNING id")).rows[0].id;
    const r = await contarPessoasPorCampanha(db, { clientId: T, campaignIds: [c, outra] });
    expect(r[c]).toEqual({ receberam: 0, responderam: 0, falharam: 0 });
    expect(r[outra]).toEqual({ receberam: 0, responderam: 0, falharam: 0 });
  });
});
