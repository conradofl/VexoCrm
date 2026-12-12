// Boas-vindas de quem preenche formulário de produto (03/12/2026): a captura inscreve o lead na campanha
// "Boas-vindas · <produto>" (planilha própria + lote agendado), só com a campanha ATIVA e no chip Zap Vendas.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerLeadCaptureRoutes } from "../domains/leads/captureRoutes.js";
import { CAPTURE_FORMS, resetCaptureRateLimit, resolveCaptureForm } from "../services/leadCapture.js";
import {
  BOAS_VINDAS_CAMPANHAS,
  BOAS_VINDAS_LOTE_NOME,
  inscreverNaBoasVindas,
} from "../services/boasVindasCaptura.js";
import { INSTANCIA_ZAP_VENDAS_VEXO_ADM } from "../services/defaultInstances.js";
import { dispatchCampaignSequence, validateCampaignAnalyticsMeta } from "../campaign-outbound.js";
import * as evolutionModule from "../services/evolution.js";
import * as leadUpsertModule from "../services/leadUpsert.js";

const EVO = "https://evo.example/message/sendText";
const CHIP_ZAP = { id: "11111111-1111-1111-1111-111111111111", dispatch_webhook_url: `${EVO}/vexo-adm-zap-vendas`, active: true };
const CHIP_PESSOAL = { id: "22222222-2222-2222-2222-222222222222", dispatch_webhook_url: `${EVO}/vexo-adm-conrado-extracao`, active: true };
const PLANILHA = "33333333-3333-3333-3333-333333333333";

function campanha(over = {}) {
  return {
    id: "c-tz",
    name: "Boas-vindas · Turno Zero Kit",
    status: "active",
    import_id: PLANILHA,
    analytics_meta: { dispatchOptions: { evolutionInstanceId: CHIP_ZAP.id } },
    ...over,
  };
}

/** Pool falso que responde pelo texto do SQL e guarda as escritas. */
function poolFalso({ campanhas = [campanha()], chips = [CHIP_ZAP], planilhas = [{ id: PLANILHA }], itemNovo = true, lotes = [] } = {}) {
  const escritas = [];
  const pool = {
    escritas,
    query: vi.fn(async (sql, params) => {
      if (sql.includes("FROM public.campaigns")) return { rows: campanhas };
      if (sql.includes("FROM public.lead_client_evolution_instances")) {
        const ids = params[1];
        return { rows: chips.filter((c) => ids.includes(c.id)) };
      }
      if (sql.includes("FROM public.lead_imports")) return { rows: planilhas };
      if (sql.includes("INSERT INTO public.lead_import_items")) {
        escritas.push({ tabela: "lead_import_items", params });
        return { rows: itemNovo ? [{ id: "item-1" }] : [] };
      }
      if (sql.includes("FROM public.campaign_dispatches")) return { rows: lotes };
      if (sql.includes("INSERT INTO public.campaign_dispatches")) {
        escritas.push({ tabela: "campaign_dispatches", sql, params });
        return { rows: [{ id: "lote-novo" }] };
      }
      return { rows: [], rowCount: 1 };
    }),
  };
  return pool;
}

const FORM_TZ = resolveCaptureForm("turno-zero-kit");
const inscrever = (pool, form = FORM_TZ) =>
  inscreverNaBoasVindas(pool, { clientId: "vexo-adm", phone: "(34) 99812-3456", fullName: "Marta Lima", form });

describe("CAPTURE_FORMS: formulários de produto", () => {
  it("as quatro chaves existem, sem diagnóstico, sem aviso ao dono, com boas-vindas pelo Zap Vendas", () => {
    const esperado = {
      "turno-zero-kit": ["turno-zero", "turno-zero-kit"],
      "turno-zero-ferramenta": ["turno-zero", "turno-zero"],
      "agenda-cheia": ["agenda-cheia", "agenda-cheia"],
      painel: ["painel", "painel"],
    };
    // whatsapp-anuncio só grava o lead (sem boas-vindas): fica fora desta lista.
    expect(Object.keys(CAPTURE_FORMS).filter((k) => CAPTURE_FORMS[k].boasVindas).sort()).toEqual(Object.keys(esperado).sort());
    for (const [chave, [tag, produto]] of Object.entries(esperado)) {
      expect(resolveCaptureForm(chave)).toMatchObject({
        key: chave,
        tag,
        autoReply: false,
        ownerAlert: false,
        boasVindas: { produto, chip: "vexo-adm-zap-vendas" },
      });
      expect(BOAS_VINDAS_CAMPANHAS[produto]).toBeTruthy();
    }
    expect(INSTANCIA_ZAP_VENDAS_VEXO_ADM).toBe("vexo-adm-zap-vendas");
    expect(JSON.stringify(CAPTURE_FORMS)).not.toMatch(/conrado-extracao|wandinha/i);
  });
});

describe("inscreverNaBoasVindas: interruptor e travas", () => {
  it("campanha ativa, chip Zap Vendas e planilha própria: telefone entra na planilha e nasce um lote agendado", async () => {
    const pool = poolFalso();
    const r = await inscrever(pool);
    expect(r).toMatchObject({ inscrito: true, motivo: "lote_novo", campanhaId: "c-tz", loteId: "lote-novo", loteNovo: true });

    const item = pool.escritas.find((e) => e.tabela === "lead_import_items");
    expect(item.params[0]).toBe(PLANILHA);
    expect(item.params[1]).toBe("vexo-adm");
    expect(item.params[2]).toBe("5534998123456");
    expect(JSON.parse(item.params[3])).toMatchObject({ nome: "Marta Lima", formulario: "turno-zero-kit" });

    const lote = pool.escritas.find((e) => e.tabela === "campaign_dispatches");
    const [campaignId, clientId, nome, opcoes, , chipId] = lote.params;
    expect({ campaignId, clientId, nome, chipId }).toEqual({ campaignId: "c-tz", clientId: "vexo-adm", nome: BOAS_VINDAS_LOTE_NOME, chipId: CHIP_ZAP.id });
    expect(JSON.parse(opcoes)).toEqual({ stopOnLeadReply: true });
    expect(lote.sql).toContain("'scheduled'");
  });

  it("campanha pausada ou rascunho: nada é escrito (lead salvo, nada enviado)", async () => {
    for (const status of ["paused", "draft", "cancelled"]) {
      const pool = poolFalso({ campanhas: [campanha({ status })] });
      expect(await inscrever(pool)).toMatchObject({ inscrito: false, motivo: "campanha_desligada" });
      expect(pool.escritas).toEqual([]);
    }
  });

  it("campanha não criada ou duplicada ativa: não inscreve", async () => {
    expect(await inscrever(poolFalso({ campanhas: [] }))).toMatchObject({ inscrito: false, motivo: "campanha_nao_criada" });
    const duas = poolFalso({ campanhas: [campanha(), campanha({ id: "c-2" })] });
    expect(await inscrever(duas)).toMatchObject({ inscrito: false, motivo: "campanha_duplicada" });
    expect(duas.escritas).toEqual([]);
  });

  it("chip da campanha é o pessoal do Conrado (ou o rodízio inclui ele): não inscreve", async () => {
    const pessoal = poolFalso({
      campanhas: [campanha({ analytics_meta: { dispatchOptions: { evolutionInstanceId: CHIP_PESSOAL.id } } })],
      chips: [CHIP_ZAP, CHIP_PESSOAL],
    });
    expect(await inscrever(pessoal)).toMatchObject({ inscrito: false, motivo: "chip_da_campanha_nao_e_o_do_formulario" });
    const rodizio = poolFalso({
      campanhas: [campanha({ analytics_meta: { dispatchOptions: { evolutionInstanceId: CHIP_ZAP.id, dispatchChipIds: [CHIP_ZAP.id, CHIP_PESSOAL.id] } } })],
      chips: [CHIP_ZAP, CHIP_PESSOAL],
    });
    expect(await inscrever(rodizio)).toMatchObject({ inscrito: false, motivo: "chip_da_campanha_nao_e_o_do_formulario" });
    const semChip = poolFalso({ campanhas: [campanha({ analytics_meta: {} })] });
    expect(await inscrever(semChip)).toMatchObject({ inscrito: false, motivo: "campanha_sem_chip" });
    expect([...pessoal.escritas, ...rodizio.escritas, ...semChip.escritas]).toEqual([]);
  });

  it("campanha sem planilha própria (Banco inteiro, todas ou várias planilhas): não inscreve", async () => {
    for (const over of [
      { import_id: null, analytics_meta: { importSource: "__crm__", dispatchOptions: { evolutionInstanceId: CHIP_ZAP.id } } },
      { import_id: null, analytics_meta: { importSource: "__all__", dispatchOptions: { evolutionInstanceId: CHIP_ZAP.id } } },
      { analytics_meta: { importIds: [PLANILHA, "outra"], dispatchOptions: { evolutionInstanceId: CHIP_ZAP.id } } },
      { import_id: null },
    ]) {
      const pool = poolFalso({ campanhas: [campanha(over)] });
      expect(await inscrever(pool)).toMatchObject({ inscrito: false, motivo: "campanha_sem_planilha_propria" });
      expect(pool.escritas).toEqual([]);
    }
  });

  it("telefone já estava na planilha: não cria lote (o motor não repete por campanha)", async () => {
    const pool = poolFalso({ itemNovo: false });
    expect(await inscrever(pool)).toMatchObject({ inscrito: false, motivo: "ja_inscrito" });
    expect(pool.escritas.filter((e) => e.tabela === "campaign_dispatches")).toEqual([]);
  });

  it("lote automático esperando (agendado ou pausado por cota): reaproveita, não cria outro", async () => {
    for (const lote of [
      { id: "lote-a", status: "scheduled", error_message: null },
      { id: "lote-b", status: "paused", error_message: "Pausado — cota diária do chip atingida. Retoma amanhã." },
    ]) {
      const pool = poolFalso({ lotes: [lote] });
      expect(await inscrever(pool)).toMatchObject({ inscrito: true, motivo: "lote_existente", loteId: lote.id, loteNovo: false });
      expect(pool.escritas.filter((e) => e.tabela === "campaign_dispatches")).toEqual([]);
    }
  });

  it("lote pausado pela equipe não é reaproveitado: nasce outro", async () => {
    const pool = poolFalso({ lotes: [{ id: "lote-c", status: "paused", error_message: "Pausado pela equipe em 03/12 10:00." }] });
    expect(await inscrever(pool)).toMatchObject({ inscrito: true, motivo: "lote_novo" });
  });

  it("formulário sem boas-vindas (diagnóstico do site) não consulta nada", async () => {
    const pool = poolFalso();
    expect(await inscrever(pool, null)).toMatchObject({ inscrito: false, motivo: "formulario_sem_boas_vindas" });
    expect(pool.query).not.toHaveBeenCalled();
  });
});

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(s) { this.statusCode = s; return this; },
    json(b) { this.body = b; return this; },
  };
}
function handler(pool) {
  const routes = {};
  registerLeadCaptureRoutes(
    { post: (p, ...h) => { routes[p] = h[h.length - 1]; } },
    { pgDatabasePool: pool, sendError: (res, status, code, message) => res.status(status).json({ error: code, message }) }
  );
  return routes["/api/public/leads/capture"];
}

describe("POST /api/public/leads/capture com formulário de produto", () => {
  beforeEach(() => {
    resetCaptureRateLimit();
    vi.restoreAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("turno-zero-ferramenta: grava com etiqueta turno-zero, não manda diagnóstico e inscreve na boas-vindas", async () => {
    const upsert = vi.spyOn(leadUpsertModule, "upsertLeadByPhone").mockResolvedValue("inserted");
    const send = vi.spyOn(evolutionModule, "sendTextMessageViaEvolution").mockResolvedValue({ success: true });
    const pool = poolFalso();
    const res = fakeRes();
    await handler(pool)(
      { headers: { "x-forwarded-for": "200.9.9.1" }, body: { formulario: "turno-zero-ferramenta", fullName: "Marta Lima", phone: "34998123456" } },
      res
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(res.statusCode).toBe(200);
    expect(upsert).toHaveBeenCalledWith(pool, "vexo-adm", "5534998123456", expect.objectContaining({ tags: ["turno-zero"], lead_origin: "turno-zero-ferramenta" }), expect.objectContaining({ ownerForNewLead: expect.any(Function) }));
    expect(send).not.toHaveBeenCalled();
    expect(pool.escritas.map((e) => e.tabela)).toEqual(["lead_import_items", "campaign_dispatches"]);
  });

  it("campanha desligada: o lead é salvo, a resposta é 200 e nada é escrito na campanha", async () => {
    vi.spyOn(leadUpsertModule, "upsertLeadByPhone").mockResolvedValue("inserted");
    const send = vi.spyOn(evolutionModule, "sendTextMessageViaEvolution").mockResolvedValue({ success: true });
    const pool = poolFalso({ campanhas: [campanha({ status: "paused" })] });
    const res = fakeRes();
    await handler(pool)({ headers: { "x-forwarded-for": "200.9.9.2" }, body: { formulario: "agenda-cheia", fullName: "Rui", phone: "34998123457" } }, res);
    expect(res.statusCode).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect(pool.escritas).toEqual([]);
  });

  it("diagnóstico do site na Vexo sai pelo Zap Vendas, mesmo se o corpo pedir outro chip", async () => {
    vi.spyOn(leadUpsertModule, "upsertLeadByPhone").mockResolvedValue("inserted");
    const send = vi.spyOn(evolutionModule, "sendTextMessageViaEvolution").mockResolvedValue({ success: true });
    const pool = poolFalso();
    const res = fakeRes();
    await handler(pool)(
      { headers: { "x-forwarded-for": "200.9.9.3" }, body: { fullName: "Ana", phone: "34998123458", instance_name: "vexo-adm-conrado-extracao" } },
      res
    );
    await new Promise((r) => setTimeout(r, 20));
    const chips = send.mock.calls.map(([a]) => a.instanceName);
    expect(chips.length).toBeGreaterThan(0);
    expect(chips.every((c) => c === "vexo-adm-zap-vendas")).toBe(true);
  });
});

describe("jornadas da boas-vindas (services/boasVindasJornadas.json)", () => {
  const aqui = dirname(fileURLToPath(import.meta.url));
  const jornadas = JSON.parse(readFileSync(resolve(aqui, "../services/boasVindasJornadas.json"), "utf8"));

  // O áudio no JSON é só a referência (dataUrl nulo): para validar com o motor, entra um Ogg mínimo no lugar.
  const comArquivo = (meta) => ({
    ...meta,
    sequence: meta.sequence.map((p) =>
      p.type === "audio" ? { ...p, audio: { ...p.audio, dataUrl: "data:audio/ogg;base64,T2dnUwACAAAAAAAAAAA=" } } : p
    ),
  });

  it("uma por produto, com o nome que a captura procura, válida para o motor, link só no passo de link", () => {
    for (const [produto, nome] of Object.entries(BOAS_VINDAS_CAMPANHAS)) {
      const j = jornadas[produto];
      expect(j.name).toBe(nome);
      expect(validateCampaignAnalyticsMeta(comArquivo(j.analyticsMeta)).valid).toBe(true);
      for (const p of j.analyticsMeta.sequence) {
        expect(p.text || "").not.toMatch(/https?:\/\/|www\.|\.com/i);
        expect((p.text || "").replace(/\{\{[^}]+\}\}/g, "")).not.toMatch(/[—–_]| - /);
        if (p.type === "link") expect(p.linkUrl).toMatch(/^https:\/\//);
      }
      expect(j.analyticsMeta.sequence[0].text.startsWith("Oi, {{primeiro_nome}}!")).toBe(true);
      expect(JSON.stringify(j)).not.toContain("www.vexoia.com"); // site da Vexo saiu (economia de cota)
    }
  });

  it("o que sai no chip frio: texto + áudio (+ link do Kit) + página; vídeo desligado", () => {
    const saem = (produto) =>
      jornadas[produto].analyticsMeta.sequence
        .filter((p) => p.enabled)
        .map((p) => (p.type === "link" ? p.linkUrl : p.type === "audio" ? `audio:${p.audio.arquivo}` : p.type));
    const tz = "audio:solo-marketing/conversa/audios/2026-12-03_turno-zero_boas-vindas_37s.ogg";
    expect(saem("turno-zero-kit")).toEqual(["text", tz, "https://demo.vexoia.com/kit-madrugada", "https://demo.vexoia.com/turno-zero"]);
    expect(saem("turno-zero")).toEqual(["text", tz, "https://demo.vexoia.com/turno-zero"]);
    expect(saem("agenda-cheia")).toEqual(["text", "audio:solo-marketing/conversa/audios/2026-12-03_agenda-cheia_boas-vindas_33s.ogg", "https://demo.vexoia.com/agenda-cheia"]);
    expect(saem("painel")).toEqual(["text", "audio:solo-marketing/conversa/audios/2026-12-03_painel_boas-vindas_25s.ogg", "https://demo.vexoia.com/painel"]);
    const kit = jornadas["turno-zero-kit"].analyticsMeta.sequence[2];
    expect(kit).toMatchObject({ text: "Seu Kit Madrugada, com as 10 respostas prontas:", triggerMode: "with_previous" });
    for (const produto of Object.keys(BOAS_VINDAS_CAMPANHAS)) {
      const seq = jornadas[produto].analyticsMeta.sequence;
      expect(seq[0].text).toMatch(/áudio/);
      expect(seq[0].delayAfterSeconds).toBe(5);
      expect(seq[1]).toMatchObject({ type: "audio", audio: { type: "audio/ogg", dataUrl: null } });
      expect(seq[seq.length - 1].enabled).toBe(false);
      expect(seq.filter((p) => p.enabled).at(-1).delayAfterSeconds).toBe(600);
      expect(seq.filter((p) => p.enabled).at(-2).delayAfterSeconds).toBe(120);
    }
  });
});

describe("stopOnLeadReply: a sequência para quando o lead responde", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function rodar({ respondeu, stopOnLeadReply = true }) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const enviados = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      enviados.push(JSON.parse(init.body).stepId);
      return { ok: true, status: 201, text: async () => '{"key":{"id":"x"}}' };
    }));
    const leadReplied = vi.fn(async () => respondeu);
    const p = dispatchCampaignSequence({
      webhookUrl: `${EVO}/vexo-adm-zap-vendas`,
      webhookToken: "t",
      leads: [{ id: "l1", telefone: "5534998123456", nome: "Marta" }],
      analyticsMeta: {
        sequence: [
          { id: "s1", type: "text", order: 1, enabled: true, triggerMode: "immediate", text: "Oi", delayAfterSeconds: 120 },
          { id: "s2", type: "link", order: 2, enabled: true, triggerMode: "immediate", text: "Página", linkUrl: "https://demo.vexoia.com/turno-zero", delayAfterSeconds: 600 },
          { id: "s3", type: "text", order: 3, enabled: true, triggerMode: "immediate", text: "Vídeo" },
        ],
        dispatchOptions: { leadDelaySeconds: 0, stopOnLeadReply },
      },
      context: { campaign: { id: "c-tz" }, client: { id: "vexo-adm" } },
      optOutPool: null,
      leadReplied,
    });
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(700_000);
    const r = await p;
    return { r, enviados, leadReplied };
  }

  it("respondeu depois do passo 1: os passos 2 e 3 não saem", async () => {
    const { r, enviados, leadReplied } = await rodar({ respondeu: true });
    expect(enviados).toEqual(["s1"]);
    expect(leadReplied).toHaveBeenCalledWith(expect.objectContaining({ clientId: "vexo-adm", phone: "5534998123456" }));
    expect(r.summary.successCount).toBe(1);
  });

  it("não respondeu: a sequência inteira sai", async () => {
    const { enviados, leadReplied } = await rodar({ respondeu: false });
    expect(enviados).toEqual(["s1", "s2", "s3"]);
    expect(leadReplied).toHaveBeenCalledTimes(2);
  });

  it("campanha sem a marca: não consulta resposta (nenhuma campanha antiga muda)", async () => {
    const { enviados, leadReplied } = await rodar({ respondeu: true, stopOnLeadReply: false });
    expect(enviados).toEqual(["s1", "s2", "s3"]);
    expect(leadReplied).not.toHaveBeenCalled();
  });
});
