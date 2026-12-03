// Vigia da etapa de campanha (campaign/vigiaEtapa.js): lead respondeu, a próxima etapa não saiu em 15 min -> aviso.
// Postgres real (pglite). Dublê só no envio do aviso (WhatsApp).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { _resetVigiaEtapaForTesting, getVigiaEtapaStatus, montarAviso, runVigiaEtapaTick } from "../campaign/vigiaEtapa.js";

const SCHEMA = `
  SET TimeZone = 'UTC';
  CREATE TABLE public.leads_clients (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE public.leads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, telefone TEXT, nome TEXT, dados JSONB DEFAULT '{}'::jsonb);
  CREATE TABLE public.lead_import_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), import_id UUID, client_id TEXT NOT NULL, telefone TEXT,
    normalized_data JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
    archived_at TIMESTAMPTZ
  );
  CREATE TABLE public.lead_optouts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, phone TEXT NOT NULL);
  CREATE TABLE public.lead_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, phone TEXT, sender_type TEXT, direction TEXT NOT NULL,
    message_text TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), meta JSONB NOT NULL DEFAULT '{}'::jsonb, is_group BOOLEAN DEFAULT false
  );
`;

const T = "advocacia-almeida";
const TEL = "5534991892122";
const minAtras = (m) => new Date(Date.now() - m * 60000).toISOString();

let db;
let avisos;
const enviar = async ({ texto }) => { avisos.push(texto); };
beforeEach(async () => {
  db = await createPgliteDb(SCHEMA);
  avisos = [];
  _resetVigiaEtapaForTesting();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.query("INSERT INTO leads_clients (id, name) VALUES ($1, 'Advocacia Almeida')", [T]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.close();
});

const pool = () => ({ query: (sql, params) => db.query(sql, params) });

async function cenario({ status = "active", progresso = {}, respostaHaMin = 20, texto = "Sim.", base = "planilha", aberturaHaMin = 100 } = {}) {
  const { rows: [c] } = await db.query("INSERT INTO campaigns (client_id, name, status) VALUES ($1, 'Terço de férias - Servidor Público - 3', $2) RETURNING id", [T, status]);
  const prog = {
    [c.id]: {
      status: "aguardando_usuario", waitForReply: true, nextStepIndex: 1, totalSteps: 3, completedAt: null,
      leadName: "Rose Mary Silva Santos", updatedAt: minAtras(aberturaHaMin), ...progresso,
    },
  };
  if (base === "crm") {
    await db.query("INSERT INTO leads (client_id, telefone, dados) VALUES ($1, $2, $3::jsonb)", [T, TEL, JSON.stringify({ campaign_progress: prog })]);
  } else {
    await db.query("INSERT INTO lead_import_items (client_id, telefone, normalized_data) VALUES ($1, $2, $3::jsonb)", [T, TEL, JSON.stringify({ campaign_progress: prog })]);
  }
  await db.query("INSERT INTO lead_messages (client_id, phone, direction, sender_type, message_text, created_at) VALUES ($1, $2, 'outbound', 'bot', 'Olá! Podemos enviar?', $3)", [T, TEL, minAtras(aberturaHaMin)]);
  const { rows: [m] } = await db.query(
    "INSERT INTO lead_messages (client_id, phone, direction, sender_type, message_text, created_at) VALUES ($1, $2, 'inbound', 'lead', $3, $4) RETURNING id",
    [T, TEL, texto, minAtras(respostaHaMin)]
  );
  return { campanhaId: c.id, msgId: m.id };
}

describe("vigia da etapa", () => {
  it("[OBRIGATÓRIO] caso Rose Mary: respondeu há 20 min, nada saiu -> um aviso com empresa, campanha e lead; não repete", async () => {
    const { msgId } = await cenario({ status: "paused" });
    const r = await runVigiaEtapaTick({ pool: pool(), enviar, env: {} });
    expect(r.casos).toHaveLength(1);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain("Advocacia Almeida");
    expect(avisos[0]).toContain("Terço de férias - Servidor Público - 3 [campanha pausada]");
    expect(avisos[0]).toContain("Rose Mary Silva Santos (34) 99189-2122");
    expect(avisos[0]).toContain("etapa 2 não saiu");
    const { rows } = await db.query("SELECT meta ? 'vigia_etapa_avisado_em' AS marcada FROM lead_messages WHERE id = $1", [msgId]);
    expect(rows[0].marcada).toBe(true);

    await runVigiaEtapaTick({ pool: pool(), enviar, env: {} });
    expect(avisos).toHaveLength(1); // marcada: o próximo ciclo (ou um deploy) não repete
    expect(getVigiaEtapaStatus()).toMatchObject({ casosAvisados: 1, avisosEnviados: 1 });
  });

  it("base CRM (progresso em leads.dados) também é vigiada", async () => {
    await cenario({ base: "crm" });
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(1);
  });

  it("não avisa: etapa saiu (ou a equipe respondeu) depois da resposta", async () => {
    await cenario();
    await db.query("INSERT INTO lead_messages (client_id, phone, direction, sender_type, message_text, created_at) VALUES ($1, $2, 'outbound', 'device', 'Oi Rose', $3)", [T, TEL, minAtras(5)]);
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    expect(avisos).toHaveLength(0);
  });

  it("não avisa antes de 15 min, nem campanha encerrada, nem abertura com mais de 7 dias, nem robô, nem opt-out, nem sem próxima etapa", async () => {
    await cenario({ respostaHaMin: 5 });
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    await db.exec("DELETE FROM lead_messages; DELETE FROM lead_import_items; DELETE FROM campaigns;");

    await cenario({ status: "cancelled" });
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    await db.exec("DELETE FROM lead_messages; DELETE FROM lead_import_items; DELETE FROM campaigns;");

    await cenario({ aberturaHaMin: 8 * 24 * 60, respostaHaMin: 20 });
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    await db.exec("DELETE FROM lead_messages; DELETE FROM lead_import_items; DELETE FROM campaigns;");

    await cenario({ texto: "✅ Olá, esse é o canal oficial da HS Consórcios para envio de sua Fatura. Vencimento: 10/12" });
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    await db.exec("DELETE FROM lead_messages; DELETE FROM lead_import_items; DELETE FROM campaigns;");

    await cenario();
    await db.query("INSERT INTO lead_optouts (client_id, phone) VALUES ($1, $2)", [T, TEL]);
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    await db.exec("DELETE FROM lead_messages; DELETE FROM lead_import_items; DELETE FROM campaigns; DELETE FROM lead_optouts;");

    await cenario({ progresso: { nextStepIndex: 3 } });
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    expect(avisos).toHaveLength(0);
  });

  it("telefone gravado sem o 9 na planilha ainda casa", async () => {
    await cenario();
    await db.query("UPDATE lead_import_items SET telefone = '553491892122'");
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(1);
  });

  it("aviso que não saiu (WhatsApp fora) não marca: tenta de novo no próximo ciclo", async () => {
    await cenario();
    const r = await runVigiaEtapaTick({ pool: pool(), enviar: async () => { throw new Error("chip fora"); }, env: {} });
    expect(r.avisado).toBe(false);
    expect(getVigiaEtapaStatus().ultimoErro).toContain("chip fora");
    await runVigiaEtapaTick({ pool: pool(), enviar, env: {} });
    expect(avisos).toHaveLength(1);
  });

  it("VIGIA_ETAPA_DESLIGADO=1 desliga", async () => {
    await cenario();
    expect(await runVigiaEtapaTick({ pool: pool(), enviar, env: { VIGIA_ETAPA_DESLIGADO: "1" } })).toMatchObject({ motivo: "desligado" });
    expect(avisos).toHaveLength(0);
  });

  // Container LED 03/12 (lead (11) 95481-7640): a equipe já conversava pelo aparelho (pausa manual), o webhook segurou a
  // etapa de propósito ("skipped_human_pause") e o vigia mandou 4 avisos: um por mensagem de cortesia e um pela reação.
  it("[OBRIGATÓRIO] conversa pausada por gente (atendimento humano): não avisa", async () => {
    await cenario();
    const r = await runVigiaEtapaTick({ pool: pool(), enviar, env: {}, pausada: async () => true });
    expect(r.casos).toHaveLength(0);
    expect(avisos).toHaveLength(0);
  });

  it("[OBRIGATÓRIO] um aviso por lead e etapa: mensagens seguintes do mesmo lead não repetem o aviso", async () => {
    await cenario({ respostaHaMin: 60, texto: "Bom dia meu amigo" });
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(1);
    // depois do aviso, o lead manda mais duas mensagens de cortesia
    for (const [texto, min] of [["Ótimo dia, e bom trabalho", 40], ["show de bola, conte conosco sempre!", 20]]) {
      await db.query("INSERT INTO lead_messages (client_id, phone, direction, sender_type, message_text, created_at) VALUES ($1, $2, 'inbound', 'lead', $3, $4)", [T, TEL, texto, minAtras(min)]);
    }
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
    expect(avisos).toHaveLength(1);
  });

  it("[OBRIGATÓRIO] reação (emoji) não é resposta", async () => {
    await cenario({ texto: "[reação]" });
    await db.query("UPDATE lead_messages SET meta = '{\"rawType\": \"reactionMessage\"}'::jsonb WHERE direction = 'inbound'");
    expect((await runVigiaEtapaTick({ pool: pool(), enviar, env: {} })).casos).toHaveLength(0);
  });

  it("aviso com muitos casos corta em 10 e diz quantos faltam", () => {
    const casos = Array.from({ length: 12 }, (_, i) => ({ client_id: T, empresa: "Advocacia Almeida", campanha: "C", phone: TEL, lead_nome: `L${i}`, message_text: "Sim", minutosParado: 20, etapa: 2 }));
    const texto = montarAviso(casos);
    expect(texto.split("\n•").length - 1).toBe(10);
    expect(texto).toContain("…e mais 2.");
  });
});
