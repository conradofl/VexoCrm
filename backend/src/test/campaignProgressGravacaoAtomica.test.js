// Andamento gravado por chave, atômico (campaign/progressSql.js). Caso real: Advocacia Almeida, 26/11/2026. A Terço 1 e
// a Terço 3 mandavam para os mesmos leads ao mesmo tempo; cada gravação lia o JSON inteiro do lead, mudava a sua chave e
// regravava o objeto todo, e a última apagava a chave da outra. 53 das 58 pessoas da Terço 3 ficaram sem andamento.
// Postgres real (pglite) com a migration da F2 (o espelho campaign_lead_state tem de acompanhar).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { _setPgDatabasePoolForTesting } from "../services/database.js";
import { updateLeadImportItemCampaignProgress } from "../campaign/dispatch.js";
import { isFirstCampaignReply } from "../chatbot-ai-engine.js";
import { gravarDadosDoLead, mesclarDadosDoLead } from "../campaign/progressSql.js";

const MIGRATION = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations", "20261202230000_campaign_lead_state.sql");
const SCHEMA = `
  CREATE TABLE public.leads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, telefone TEXT, nome TEXT, dados JSONB DEFAULT '{}'::jsonb);
  CREATE TABLE public.lead_import_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), import_id UUID, client_id TEXT NOT NULL, lead_id UUID, telefone TEXT,
    normalized_data JSONB NOT NULL DEFAULT '{}'::jsonb, status_conversa TEXT, ultima_interacao_bot TIMESTAMPTZ,
    ultima_interacao_usuario TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;
const T = "advocacia-almeida";
const TERCO1 = "2c8f6e3e-1374-419b-99bb-4a151008c70f";
const TERCO3 = "d9053786-d3d8-40ab-ba6d-43ec70b0ab16";
const prog = (over = {}) => ({ status: "aguardando_usuario", nextStepIndex: 1, totalSteps: 3, waitForReply: true, updatedAt: "2026-11-26T17:23:13Z", ...over });

let db;
let pool;
beforeEach(async () => {
  db = await createPgliteDb(SCHEMA);
  await db.exec(await readFile(MIGRATION, "utf8"));
  // Pool que cede a vez entre consultas, como um pool de verdade com várias conexões: é aí que a gravação "lê tudo,
  // regrava tudo" de duas campanhas se intercala.
  pool = { query: async (sql, params) => { await new Promise((r) => setImmediate(r)); return db.query(sql, params); } };
  _setPgDatabasePoolForTesting(pool);
});
afterEach(async () => {
  _setPgDatabasePoolForTesting(null);
  await db.close();
});

const item = async (normalized = { nome: "Servidor" }) =>
  (await db.query("INSERT INTO lead_import_items (client_id, telefone, normalized_data) VALUES ($1, '5534999916756', $2::jsonb) RETURNING id", [T, JSON.stringify(normalized)])).rows[0].id;
const json = async (id) => (await db.query("SELECT normalized_data FROM lead_import_items WHERE id = $1", [id])).rows[0].normalized_data;

describe("andamento gravado por chave: uma campanha não apaga a outra", () => {
  it("[OBRIGATÓRIO] Terço 1 e Terço 3 gravam o mesmo lead ao mesmo tempo: as duas chaves ficam (e o espelho tem as duas)", async () => {
    const id = await item();
    await Promise.all([
      updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: id, campaignId: TERCO1, progressPatch: prog({ dispatchId: "a" }) }),
      updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: id, campaignId: TERCO3, progressPatch: prog({ dispatchId: "b" }) }),
      updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: id, campaignId: TERCO1, progressPatch: { lastReplyAt: "2026-11-26T18:00:00Z" }, statusConversa: "aguardando_usuario" }),
    ]);
    const d = await json(id);
    expect(d.nome).toBe("Servidor");
    expect(d.campaign_progress[TERCO1]).toMatchObject({ dispatchId: "a", lastReplyAt: "2026-11-26T18:00:00Z" });
    expect(d.campaign_progress[TERCO3]).toMatchObject({ dispatchId: "b", nextStepIndex: 1 });
    const { rows } = await db.query("SELECT campaign_id FROM campaign_lead_state ORDER BY campaign_id");
    expect(rows.map((r) => r.campaign_id)).toEqual([TERCO1, TERCO3]);
  });

  it("[OBRIGATÓRIO] patch mescla na chave (mantém o resto), undefined apaga a chave, colunas de conversa gravam junto", async () => {
    const id = await item({ nome: "X", campaign_progress: { [TERCO3]: prog({ claimedAt: "2026-11-26T17:00:00Z" }) } });
    const r = await updateLeadImportItemCampaignProgress({
      clientId: T, leadImportItemId: id, campaignId: TERCO3,
      progressPatch: { nextStepIndex: 2, claimedAt: undefined }, statusConversa: "aguardando_usuario", ultimaInteracaoBot: "2026-11-26T18:00:00Z",
    });
    expect(r.normalized_data.campaign_progress[TERCO3]).toMatchObject({ nextStepIndex: 2, totalSteps: 3, status: "aguardando_usuario" });
    expect(r.normalized_data.campaign_progress[TERCO3]).not.toHaveProperty("claimedAt");
    expect(r.status_conversa).toBe("aguardando_usuario");
  });

  it("JSON torto (campaign_progress não é objeto) não derruba: vira objeto com a chave", async () => {
    const id = await item({ nome: "Y", campaign_progress: "lixo" });
    await updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: id, campaignId: TERCO3, progressPatch: prog() });
    expect((await json(id)).campaign_progress[TERCO3]).toMatchObject({ nextStepIndex: 1 });
  });

  it("[OBRIGATÓRIO] base CRM (id de public.leads): grava em leads.dados por chave, sem apagar outra campanha", async () => {
    const { rows: [l] } = await db.query("INSERT INTO leads (client_id, telefone, dados) VALUES ($1, '5534988887777', $2::jsonb) RETURNING id", [
      T, JSON.stringify({ origem: "crm", campaign_progress: { [TERCO1]: prog({ dispatchId: "a" }) } }),
    ]);
    const r = await updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: l.id, campaignId: TERCO3, progressPatch: prog({ dispatchId: "b" }) });
    expect(r.id).toBe(l.id);
    const { rows: [depois] } = await db.query("SELECT dados FROM leads WHERE id = $1", [l.id]);
    expect(depois.dados.origem).toBe("crm");
    expect(Object.keys(depois.dados.campaign_progress).sort()).toEqual([TERCO1, TERCO3]);
  });

  it("id que não existe em lugar nenhum devolve null", async () => {
    expect(await updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: "00000000-0000-4000-8000-000000000000", campaignId: TERCO3, progressPatch: prog() })).toBeNull();
    expect(await updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: "nao-e-uuid", campaignId: TERCO3, progressPatch: prog() })).toBeNull();
  });

  it("[OBRIGATÓRIO] primeira resposta: marca uma vez só, mesmo com duas chegando juntas, sem apagar outra campanha", async () => {
    const id = await item({ nome: "Z", campaign_progress: { [TERCO1]: prog({ dispatchId: "a" }), [TERCO3]: prog() } });
    const supabase = {}; // só precisa existir: com Postgres direto, a marca vai por SQL
    const r = await Promise.all([
      isFirstCampaignReply({ itemId: id, campaignId: TERCO3, supabase }),
      isFirstCampaignReply({ itemId: id, campaignId: TERCO3, supabase }),
    ]);
    expect(r.filter((x) => x.isFirst)).toHaveLength(1);
    const d = await json(id);
    expect(d.campaign_progress[TERCO3].first_campaign_reply_handled).toBe(true);
    expect(d.campaign_progress[TERCO1]).toMatchObject({ dispatchId: "a" });
  });
});

// Container LED (base CRM, BLACK FRIDAY): o agente lê o lead, espera o modelo e regrava leads.dados inteiro. Se a
// campanha gravou o andamento nesse meio-tempo, a regravação apagava. Quem não é a campanha guarda o andamento do banco.
describe("quem não é a campanha não apaga o andamento em leads.dados", () => {
  it("[OBRIGATÓRIO] agente regrava dados lidos ANTES da campanha gravar: o andamento novo fica, o resto do agente entra", async () => {
    const { rows: [l] } = await db.query("INSERT INTO leads (client_id, telefone, dados) VALUES ($1, '5534988887777', $2::jsonb) RETURNING id, dados", [
      T, JSON.stringify({ historico: ["oi"] }),
    ]);
    const lidoPeloAgente = l.dados; // sem andamento
    await updateLeadImportItemCampaignProgress({ clientId: T, leadImportItemId: l.id, campaignId: TERCO3, progressPatch: prog() }); // campanha grava
    await gravarDadosDoLead(pool, { clientId: T, leadId: l.id, dados: { ...lidoPeloAgente, historico: ["oi", "tudo bem?"] } }); // agente regrava
    const { rows: [d] } = await db.query("SELECT dados FROM leads WHERE id = $1", [l.id]);
    expect(d.dados.historico).toEqual(["oi", "tudo bem?"]);
    expect(d.dados.campaign_progress[TERCO3]).toMatchObject({ nextStepIndex: 1 });
  });

  it("agente com andamento velho no que leu não volta o andamento para trás; reset (sem andamento no banco) não ressuscita", async () => {
    const { rows: [l] } = await db.query("INSERT INTO leads (client_id, telefone, dados) VALUES ($1, '5534988887777', $2::jsonb) RETURNING id", [
      T, JSON.stringify({ campaign_progress: { [TERCO3]: prog({ nextStepIndex: 2 }) } }),
    ]);
    await gravarDadosDoLead(pool, { clientId: T, leadId: l.id, dados: { campaign_progress: { [TERCO3]: prog({ nextStepIndex: 1 }) } } });
    expect((await db.query("SELECT dados FROM leads WHERE id = $1", [l.id])).rows[0].dados.campaign_progress[TERCO3].nextStepIndex).toBe(2);
    await db.query("UPDATE leads SET dados = dados - 'campaign_progress' WHERE id = $1", [l.id]); // reset do lead
    await gravarDadosDoLead(pool, { clientId: T, leadId: l.id, dados: { campaign_progress: { [TERCO3]: prog() }, x: 1 } });
    expect((await db.query("SELECT dados FROM leads WHERE id = $1", [l.id])).rows[0].dados).toEqual({ x: 1 });
  });

  it("mesclar acrescenta só a chave pedida, nunca mexe no andamento", async () => {
    const { rows: [l] } = await db.query("INSERT INTO leads (client_id, telefone, dados) VALUES ($1, '5534988887777', $2::jsonb) RETURNING id", [
      T, JSON.stringify({ campaign_progress: { [TERCO3]: prog() } }),
    ]);
    await mesclarDadosDoLead(pool, { clientId: T, leadId: l.id, patch: { briefing_enviado_em: "2026-12-03T15:00:00Z", campaign_progress: {} } });
    const { rows: [d] } = await db.query("SELECT dados FROM leads WHERE id = $1", [l.id]);
    expect(d.dados).toMatchObject({ briefing_enviado_em: "2026-12-03T15:00:00Z", campaign_progress: { [TERCO3]: { nextStepIndex: 1 } } });
  });
});
