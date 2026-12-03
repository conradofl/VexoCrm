// Migration 20261202230000_campaign_lead_state.sql (F2 da reforma do disparo): tabela própria do andamento do lead,
// espelhada do JSON por gatilho. Postgres real (pglite) com a migration real.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { SQL_CANONICAL_PHONE } from "../services/canonicalPhone.js";

const MIGRATION = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations", "20261202230000_campaign_lead_state.sql");
const SCHEMA = `
  CREATE TABLE public.leads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, telefone TEXT, nome TEXT, dados JSONB DEFAULT '{}'::jsonb);
  CREATE TABLE public.lead_import_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), import_id UUID, client_id TEXT NOT NULL, lead_id UUID, telefone TEXT,
    normalized_data JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;
const C1 = "d9053786-d3d8-40ab-ba6d-43ec70b0ab16";
const C2 = "2e046cc3-b9fb-4385-89f8-a9f696a20a97";
const D1 = "ab5e6667-8bc2-4e2e-a307-795e23e8b82e";
const prog = (over = {}) => ({
  status: "aguardando_usuario", dispatchId: D1, leadName: "Rose Mary Silva Santos", nextStepIndex: 1, totalSteps: 3,
  waitForReply: true, updatedAt: "2026-12-02T17:29:11.160Z", completedAt: null, ...over,
});

let db;
beforeEach(async () => {
  db = await createPgliteDb(SCHEMA);
});
afterEach(async () => {
  await db.close();
});
const migrar = async () => db.exec(await readFile(MIGRATION, "utf8"));
const estado = async () => (await db.query("SELECT * FROM campaign_lead_state ORDER BY campaign_id, phone_canon")).rows;
const item = async (telefone, progresso, cliente = "advocacia-almeida") =>
  (await db.query("INSERT INTO lead_import_items (client_id, telefone, normalized_data) VALUES ($1, $2, $3::jsonb) RETURNING id", [
    cliente, telefone, JSON.stringify({ nome: "x", campaign_progress: progresso }),
  ])).rows[0].id;

describe("vexo_phone_canon = SQL_CANONICAL_PHONE (services/canonicalPhone.js)", () => {
  it("[OBRIGATÓRIO] mesma saída para todas as grafias", async () => {
    await migrar();
    const amostras = [
      "5534991892122", "553491892122", "34991892122", "3491892122", "+55 (34) 99189-2122", "5534991892122@s.whatsapp.net",
      "553438319158", "3438319158", "123456789012345@lid", "120363409709011820@g.us", "13522812440", "5491172120663", "", "abc",
    ];
    for (const p of amostras) {
      const { rows } = await db.query(`SELECT public.vexo_phone_canon($1) AS sql, ${SQL_CANONICAL_PHONE("$1::text")} AS js`, [p]);
      expect(rows[0].sql, p).toBe(rows[0].js);
    }
  });
});

describe("backfill", () => {
  it("[OBRIGATÓRIO] copia o andamento existente; o mesmo telefone em duas grafias fica com o mais novo", async () => {
    await item("553491892122", { [C1]: prog({ updatedAt: "2026-11-25T10:00:00Z", status: "finalizado", nextStepIndex: null }) });
    const novo = await item("5534991892122", { [C1]: prog() });
    await db.query("INSERT INTO leads (client_id, telefone, dados) VALUES ('container-led', '5534984413702', $1::jsonb)", [
      JSON.stringify({ campaign_progress: { [C2]: prog({ dispatchId: "a235ff4d-73ce-4cbc-ad71-6b3f1fe0173b", totalSteps: 4 }) } }),
    ]);
    await migrar();
    const linhas = await estado();
    expect(linhas).toHaveLength(2);
    const rose = linhas.find((l) => l.campaign_id === C1);
    expect(rose).toMatchObject({ phone_canon: "5534991892122", status: "aguardando_usuario", next_step_index: 1, total_steps: 3, source: "planilha", lead_import_item_id: novo, dispatch_id: D1, wait_for_reply: true });
    expect(linhas.find((l) => l.campaign_id === C2)).toMatchObject({ client_id: "container-led", source: "crm", total_steps: 4 });
  });

  it("valor torto no JSON (texto em número/data, chave que não é uuid) não derruba a migration", async () => {
    await item("5534991892122", { [C1]: prog({ nextStepIndex: "um", updatedAt: "ontem", totalSteps: null }), "nao-e-uuid": prog() });
    await migrar();
    const linhas = await estado();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ next_step_index: null, progress_updated_at: null });
  });
});

describe("gatilho: o espelho acompanha toda gravação do JSON", () => {
  it("[OBRIGATÓRIO] abertura, etapa 2, outro lead, reset do lead", async () => {
    await migrar();
    const id = await item("5534991892122", { [C1]: prog() });
    expect((await estado())[0]).toMatchObject({ status: "aguardando_usuario", next_step_index: 1 });

    // etapa 2 saiu: o motor grava o JSON (jsonb_set, como queueClaim faz em SQL)
    await db.query(
      `UPDATE lead_import_items SET normalized_data = jsonb_set(normalized_data, ARRAY['campaign_progress', $2::text],
         normalized_data->'campaign_progress'->$2::text || '{"nextStepIndex": 2, "updatedAt": "2026-12-02T22:30:00Z"}'::jsonb) WHERE id = $1`,
      [id, C1]
    );
    expect((await estado())[0]).toMatchObject({ next_step_index: 2 });

    // outra campanha no mesmo lead
    await db.query(`UPDATE lead_import_items SET normalized_data = jsonb_set(normalized_data, ARRAY['campaign_progress', $2::text], $3::jsonb) WHERE id = $1`, [id, C2, JSON.stringify(prog())]);
    expect(await estado()).toHaveLength(2);

    // reset do lead (domains/campaigns/routes.js apaga a chave inteira)
    await db.query("UPDATE lead_import_items SET normalized_data = normalized_data - 'campaign_progress' WHERE id = $1", [id]);
    expect(await estado()).toHaveLength(0);
  });

  it("gravação mais VELHA de uma linha duplicada não volta o espelho para trás", async () => {
    await migrar();
    await item("5534991892122", { [C1]: prog({ nextStepIndex: 2, updatedAt: "2026-12-02T22:30:00Z" }) });
    await item("553491892122", { [C1]: prog({ nextStepIndex: 1, updatedAt: "2026-12-01T10:00:00Z" }) });
    expect(await estado()).toHaveLength(1);
    expect((await estado())[0].next_step_index).toBe(2);
  });

  it("[OBRIGATÓRIO] mudança que não é do andamento não toca o espelho; erro no espelho nunca impede a gravação", async () => {
    await migrar();
    const id = await item("5534991892122", { [C1]: prog() });
    const antes = (await estado())[0].synced_at;
    await db.query("UPDATE lead_import_items SET normalized_data = normalized_data || '{\"nome\": \"Rose\"}'::jsonb WHERE id = $1", [id]);
    expect((await estado())[0].synced_at).toEqual(antes);

    await db.exec("ALTER TABLE campaign_lead_state RENAME TO campaign_lead_state_x"); // espelho quebrado
    await db.query(`UPDATE lead_import_items SET normalized_data = jsonb_set(normalized_data, ARRAY['campaign_progress', $2::text, 'nextStepIndex'], '2') WHERE id = $1`, [id, C1]);
    const { rows } = await db.query("SELECT normalized_data->'campaign_progress'->$2::text->>'nextStepIndex' AS n FROM lead_import_items WHERE id = $1", [id, C1]);
    expect(rows[0].n).toBe("2");
  });

  it("colunas dos ramos por resposta existem e o gatilho não as apaga (o motor preenche a partir da R3)", async () => {
    await migrar();
    const id = await item("5534991892122", { [C1]: prog() });
    await db.query("UPDATE campaign_lead_state SET current_node = 'p2', wait_until = now() + interval '3 days', branch_taken = 'sim'");
    await expect(db.query("UPDATE campaign_lead_state SET end_reason = 'qualquer'")).rejects.toThrow();
    await db.query(`UPDATE lead_import_items SET normalized_data = jsonb_set(normalized_data, ARRAY['campaign_progress', $2::text, 'nextStepIndex'], '2') WHERE id = $1`, [id, C1]);
    expect((await estado())[0]).toMatchObject({ next_step_index: 2, current_node: "p2", branch_taken: "sim" });
  });

  it("migration roda duas vezes sem erro (idempotente)", async () => {
    await item("5534991892122", { [C1]: prog() });
    await migrar();
    await migrar();
    expect(await estado()).toHaveLength(1);
  });
});
