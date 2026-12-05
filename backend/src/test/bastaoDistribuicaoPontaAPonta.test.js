// backend/src/test/bastaoDistribuicaoPontaAPonta.test.js
//
// PASSAGEM DE BASTÃO + DISTRIBUIÇÃO DE LEADS (05/12/2026), DE PONTA A PONTA. O desenho que o Conrado pediu: um chip de
// disparo descartável (sem dono) só manda a campanha; quem pede para falar com alguém vai, pelo bastão, para o chip de
// um dos dois operadores, metade para cada um, e o lead passa a ser do operador que o recebeu.
//   - vez exata entre os chips fechadores (o que recebeu menos bastões na campanha), não mais pela posição na planilha;
//   - distribuição ligada: lead sem dono, ou do dono do chip de disparo, passa a ser do dono do chip que recebeu;
//     lead de outra pessoa não muda;
//   - distribuição desligada: a vez continua exata, mas ninguém ganha dono.
// Postgres real em pglite, as migrations de verdade (campaign_lead_state com o espelho, lead_owner_rotation), o bastão
// de verdade. Dublê só no HTTP da Evolution. Nomes, uids e telefones fictícios.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { _setPgDatabasePoolForTesting } from "../services/database.js";
import { executeCampaignChipHandoff } from "../campaign/dispatch.js";
import { applyEvolutionSchemaMigrations } from "./helpers/evolutionSchemaMigration.js";
import { CHIP_USAGE_MIGRATION_SQL } from "./helpers/chipUsageMigration.js";
import { _resetLeadStateShadowForTesting } from "../campaign/leadStateShadow.js";
import { menosCarregado } from "../campaign/handoffOwner.js";

const SLOW = 120_000;
const T = "loja-exemplo-bastao";
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations");

const ANA = "uid-ana-exemplo";
const BRUNO = "uid-bruno-exemplo";
const CARLA = "uid-carla-exemplo";
const DONO_DISPARO = "uid-dono-do-disparo-exemplo";
const CHIP_DISPARO = "cccccccc-0000-4000-8000-0000000000d0";
const CHIP_ANA = "cccccccc-0000-4000-8000-0000000000a1";
const CHIP_BRUNO = "cccccccc-0000-4000-8000-0000000000b2";
const CAMPANHA = "aaaaaaaa-0000-4000-8000-0000000000e1";
const IMP = "bbbbbbbb-0000-4000-8000-0000000000c1";

const SCHEMA = `
  SET TimeZone = 'UTC';
  CREATE TABLE public.leads_clients (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE public.leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, telefone TEXT NOT NULL, phone TEXT, nome TEXT,
    lead_temperature TEXT, assigned_chip TEXT, assigned_to TEXT, assigned_at TIMESTAMPTZ,
    dados JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (client_id, telefone)
  );
  CREATE TABLE public.lead_import_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), import_id UUID, client_id TEXT NOT NULL, lead_id UUID, telefone TEXT,
    imported BOOLEAN DEFAULT true, normalized_data JSONB NOT NULL DEFAULT '{}'::jsonb, status_conversa TEXT,
    ultima_interacao_bot TIMESTAMPTZ, ultima_interacao_usuario TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, name TEXT NOT NULL, import_id UUID,
    status TEXT NOT NULL DEFAULT 'active', archived_at TIMESTAMPTZ, analytics_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.campaign_dispatches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign_id UUID NOT NULL, client_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE public.lead_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, phone TEXT, raw_phone TEXT, sender_type TEXT NOT NULL DEFAULT 'agent',
    direction TEXT NOT NULL DEFAULT 'outbound', engagement_signal TEXT, message_text TEXT, campaign_id UUID, dispatch_id UUID,
    lead_id UUID, delivered_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    instance_name TEXT, wa_message_id TEXT, message_timestamp TIMESTAMPTZ, media_path TEXT, media_url TEXT, content_type TEXT,
    identifier TEXT, contact_name TEXT, is_group BOOLEAN DEFAULT false, deleted_for_all BOOLEAN DEFAULT false, deleted_at TIMESTAMPTZ, deleted_by TEXT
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
let aberturas;
beforeEach(() => {
  aberturas = [];
  _resetLeadStateShadowForTesting();
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url);
    if (/sendText/.test(u)) {
      const body = JSON.parse(init?.body || "{}");
      aberturas.push({ numero: String(body.number || ""), url: u });
      return { ok: true, status: 200, json: async () => ({ key: { id: `wa-${aberturas.length}` } }), text: async () => '{"key":{"id":"x"}}' };
    }
    // Saúde do chip (connectionState) e qualquer outra leitura da Evolution: conectado.
    return { ok: true, status: 200, json: async () => ({ instance: { state: "open" } }), text: async () => '{"instance":{"state":"open"}}' };
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  globalThis.fetch = fetchOriginal;
  vi.restoreAllMocks();
});

const abertos = [];
afterEach(async () => {
  while (abertos.length) await abertos.pop().close();
});

const urlDe = (slug) => `https://evo.teste/message/sendText/${slug}`;

async function mundo({ distribuicaoLigada, donoDoDisparo = null, leads }) {
  const db = await createPgliteDb(SCHEMA);
  abertos.push(db);
  for (const f of ["20261202230000_campaign_lead_state.sql", "20261203180000_lead_owner_rotation.sql"]) {
    await db.exec(await readFile(join(MIGRATIONS, f), "utf8"));
  }
  await db.query("INSERT INTO leads_clients (id, name) VALUES ($1, 'Loja Exemplo')", [T]);

  // Tabelas periféricas que este teste não monta respondem vazio; as do fluxo testado nunca são perdoadas.
  const DO_FLUXO = /\b(leads|lead_owner_rotation|lead_client_evolution_instances|campaign_lead_state|lead_import_items)\b/;
  const pool = {
    query: async (sql, params) => {
      try {
        return await db.query(sql, params);
      } catch (err) {
        const texto = typeof sql === "string" ? sql : sql?.text || "";
        if (DO_FLUXO.test(texto) && !/^\s*(INSERT INTO public\.lead_messages|ALTER TABLE|DO \$\$)/i.test(texto)) throw err;
        return { rows: [], rowCount: 0 };
      }
    },
  };
  _setPgDatabasePoolForTesting(pool);

  await applyEvolutionSchemaMigrations(db);
  await db.exec(CHIP_USAGE_MIGRATION_SQL);
  for (const [id, nome, slug, dono] of [
    [CHIP_DISPARO, "Chip de Disparo", "loja-exemplo-disparo", donoDoDisparo],
    [CHIP_ANA, "Chip Ana", "loja-exemplo-ana", ANA],
    [CHIP_BRUNO, "Chip Bruno", "loja-exemplo-bruno", BRUNO],
  ]) {
    await db.query(
      `INSERT INTO public.lead_client_evolution_instances
         (id, client_id, name, dispatch_webhook_url, dispatch_webhook_token, active, is_default, connection_state, owner_uid, chip_state)
       VALUES ($1, $2, $3, $4, 'tok', true, $5, 'open', $6, 'warm')`,
      [id, T, nome, urlDe(slug), id === CHIP_DISPARO, dono]
    );
  }
  await db.query(
    "INSERT INTO public.lead_owner_rotation (client_id, enabled, member_uids) VALUES ($1, $2, $3::text[])",
    [T, distribuicaoLigada, [ANA, BRUNO]]
  );

  const campaign = {
    id: CAMPANHA,
    client_id: T,
    name: "Campanha Exemplo",
    import_id: IMP,
    status: "active",
    analytics_meta: {
      dispatchOptions: {
        handoffEnabled: true,
        handoffChipIds: [CHIP_ANA, CHIP_BRUNO],
        handoffOpenerText: "Oi {{nome}}, aqui é do time! Peguei sua conversa.",
      },
    },
  };
  await db.query("INSERT INTO campaigns (id, client_id, name, import_id, analytics_meta) VALUES ($1, $2, $3, $4, $5::jsonb)", [
    CAMPANHA, T, campaign.name, IMP, JSON.stringify(campaign.analytics_meta),
  ]);

  const itens = [];
  for (const l of leads) {
    await db.query("INSERT INTO leads (client_id, telefone, phone, nome, assigned_to) VALUES ($1, $2, $2, 'Pessoa Exemplo', $3)", [
      T, l.tel, l.dono ?? null,
    ]);
    const progress = { status: "aguardando_usuario", leadIndex: l.leadIndex, leadName: "Pessoa Exemplo", campaignId: CAMPANHA };
    const { rows } = await db.query(
      "INSERT INTO lead_import_items (client_id, import_id, telefone, normalized_data) VALUES ($1, $2, $3, $4::jsonb) RETURNING id",
      [T, IMP, l.tel, JSON.stringify({ nome: "Pessoa Exemplo", campaign_progress: { [CAMPANHA]: progress } })]
    );
    itens.push({ ...l, itemId: rows[0].id, progress });
  }
  return { db, campaign, itens };
}

async function passarBastao({ campaign, item }) {
  return executeCampaignChipHandoff({
    clientId: T,
    campaign,
    lead: { telefone: item.tel },
    phone: item.tel,
    chipA: { name: "Chip de Disparo" },
    dispatchSettings: { webhookUrl: urlDe("loja-exemplo-disparo"), webhookToken: "tok" },
    progress: item.progress,
    leadImportItemId: item.itemId,
    delayMs: 0,
  });
}

const donoDe = async (db, tel) => (await db.query("SELECT assigned_to FROM leads WHERE client_id = $1 AND telefone = $2", [T, tel])).rows[0]?.assigned_to ?? null;

describe("vez do bastão (pura)", () => {
  it("vai para o chip com menos bastões; empate fica com o primeiro da tela", () => {
    expect(menosCarregado(["a", "b"], {})).toBe(0);
    expect(menosCarregado(["a", "b"], { a: 1 })).toBe(1);
    expect(menosCarregado(["a", "b"], { a: 3, b: 2 })).toBe(1);
    expect(menosCarregado(["a", "b", "c"], { a: 1, b: 1 })).toBe(2);
  });
});

describe("bastão + distribuição de leads, de ponta a ponta", () => {
  it(
    "[OBRIGATÓRIO] distribuição ligada: 4 bastões alternam Ana, Bruno, Ana, Bruno e cada lead fica com o dono do chip que recebeu",
    async () => {
      // Posições pares na planilha: pela regra antiga (leadIndex % 2) os 4 iam todos para o chip da Ana.
      const leads = [0, 2, 4, 6].map((leadIndex, i) => ({ tel: `551190000010${i + 1}`, leadIndex }));
      const { db, campaign, itens } = await mundo({ distribuicaoLigada: true, leads });

      const destinos = [];
      for (const item of itens) {
        const r = await passarBastao({ campaign, item });
        expect(r.executed).toBe(true);
        destinos.push(r.targetChipId);
      }
      expect(destinos).toEqual([CHIP_ANA, CHIP_BRUNO, CHIP_ANA, CHIP_BRUNO]);
      expect(aberturas.map((a) => a.url)).toEqual([
        urlDe("loja-exemplo-ana"), urlDe("loja-exemplo-bruno"), urlDe("loja-exemplo-ana"), urlDe("loja-exemplo-bruno"),
      ]);
      expect(await Promise.all(itens.map((i) => donoDe(db, i.tel)))).toEqual([ANA, BRUNO, ANA, BRUNO]);

      // A contagem que decide a vez é a do espelho do andamento.
      const { rows } = await db.query(
        "SELECT progress->>'handoffTargetChipId' AS chip, count(*)::int AS n FROM campaign_lead_state WHERE campaign_id = $1 GROUP BY 1 ORDER BY 1",
        [CAMPANHA]
      );
      expect(rows).toEqual([{ chip: CHIP_ANA, n: 2 }, { chip: CHIP_BRUNO, n: 2 }]);
    },
    SLOW
  );

  it(
    "[OBRIGATÓRIO] lead de outra pessoa não muda; lead do dono do chip de disparo passa para o operador que recebeu",
    async () => {
      const { db, campaign, itens } = await mundo({
        distribuicaoLigada: true,
        donoDoDisparo: DONO_DISPARO,
        leads: [
          { tel: "5511900000201", leadIndex: 0, dono: CARLA },
          { tel: "5511900000202", leadIndex: 1, dono: DONO_DISPARO },
        ],
      });
      const r1 = await passarBastao({ campaign, item: itens[0] });
      const r2 = await passarBastao({ campaign, item: itens[1] });
      expect([r1.targetChipId, r2.targetChipId]).toEqual([CHIP_ANA, CHIP_BRUNO]);
      expect(await donoDe(db, "5511900000201")).toBe(CARLA);
      expect(await donoDe(db, "5511900000202")).toBe(BRUNO);
    },
    SLOW
  );

  it(
    "[OBRIGATÓRIO] distribuição desligada: a vez continua exata, mas ninguém ganha dono",
    async () => {
      const leads = [0, 2].map((leadIndex, i) => ({ tel: `551190000030${i + 1}`, leadIndex }));
      const { db, campaign, itens } = await mundo({ distribuicaoLigada: false, leads });
      const destinos = [];
      for (const item of itens) destinos.push((await passarBastao({ campaign, item })).targetChipId);
      expect(destinos).toEqual([CHIP_ANA, CHIP_BRUNO]);
      expect(await Promise.all(itens.map((i) => donoDe(db, i.tel)))).toEqual([null, null]);
    },
    SLOW
  );
});
