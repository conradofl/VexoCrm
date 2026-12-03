// Passo de áudio no motor de campanha (03/12/2026): mensagem de voz (sendWhatsAppAudio) da biblioteca de áudios, no chip
// do lote, contando cota como os outros passos e respeitando stopOnLeadReply. Áudio que falha não derruba o lote.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  countBurstSteps,
  dispatchCampaignSequence,
  normalizeCampaignAnalyticsMeta,
  validateCampaignAnalyticsMeta,
} from "../campaign-outbound.js";

const EVO = "https://evo.teste/message/sendText/vexo-adm-zap-vendas";
const AUDIO_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const seq = [
  { id: "s1", type: "text", order: 1, enabled: true, triggerMode: "immediate", text: "Oi, {{primeiro_nome}}!", delayAfterSeconds: 5 },
  { id: "s2", type: "audio", order: 2, enabled: true, triggerMode: "immediate", audioId: AUDIO_ID, delayAfterSeconds: 120 },
  { id: "s3", type: "link", order: 3, enabled: true, triggerMode: "immediate", text: "Página:", linkUrl: "https://demo.vexoia.com/turno-zero" },
];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function rodar({ responder = () => ({ ok: true, status: 201, text: async () => '{"key":{"id":"x"}}' }), loadStepAudio, leads, dispatchOptions = {}, leadReplied } = {}) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  for (const m of ["info", "warn", "error", "log"]) vi.spyOn(console, m).mockImplementation(() => {});
  const chamadas = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    const body = JSON.parse(init.body);
    chamadas.push({ url, body });
    return responder(url, body);
  }));
  const loader = loadStepAudio || vi.fn(async () => Buffer.from("OggS-audio").toString("base64"));
  const p = dispatchCampaignSequence({
    webhookUrl: EVO,
    webhookToken: "t",
    leads: leads || [{ id: "l1", telefone: "5534998123456", nome: "Marta" }],
    analyticsMeta: { sequence: seq, dispatchOptions: { leadDelaySeconds: 0, ...dispatchOptions } },
    context: { campaign: { id: "c" }, client: { id: "vexo-adm" } },
    optOutPool: null,
    loadStepAudio: loader,
    ...(leadReplied ? { leadReplied } : {}),
  });
  for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(200_000);
  return { r: await p, chamadas, loader };
}

describe("passo de áudio: normalização e validação", () => {
  it("guarda audioId só no passo de áudio; os outros passos não ganham campo novo", () => {
    const meta = normalizeCampaignAnalyticsMeta({ sequence: seq });
    expect(meta.sequence[1]).toMatchObject({ type: "audio", audioId: AUDIO_ID });
    expect(meta.sequence[0]).not.toHaveProperty("audioId");
    expect(meta.sequence[2]).not.toHaveProperty("audioId");
  });

  it("passo de áudio sem áudio da biblioteca é recusado; com id válido passa", () => {
    expect(validateCampaignAnalyticsMeta({ sequence: seq }).valid).toBe(true);
    const sem = seq.map((s) => (s.type === "audio" ? { ...s, audioId: "" } : s));
    expect(validateCampaignAnalyticsMeta({ sequence: sem })).toMatchObject({ valid: false });
  });

  it("o áudio conta na cota como mais uma mensagem", () => {
    expect(countBurstSteps(normalizeCampaignAnalyticsMeta({ sequence: seq }).sequence)).toBe(3);
  });
});

describe("passo de áudio: envio", () => {
  it("sai como mensagem de voz no chip do lote, entre o texto e o link; arquivo lido uma vez por lote", async () => {
    const { r, chamadas, loader } = await rodar({
      leads: [
        { id: "l1", telefone: "5534998123456", nome: "Marta" },
        { id: "l2", telefone: "5534998123457", nome: "Rui" },
      ],
    });
    const audios = chamadas.filter((c) => c.body.stepId === "s2");
    expect(audios).toHaveLength(2);
    expect(audios[0].url).toBe("https://evo.teste/message/sendWhatsAppAudio/vexo-adm-zap-vendas");
    expect(audios[0].body).toMatchObject({ type: "audio", number: "5534998123456", encoding: true, audio: Buffer.from("OggS-audio").toString("base64") });
    expect(chamadas.filter((c) => c.body.number === "5534998123456").map((c) => c.body.stepId)).toEqual(["s1", "s2", "s3"]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith(expect.objectContaining({ audioId: AUDIO_ID, clientId: "vexo-adm" }));
    expect(r.summary).toMatchObject({ successCount: 2, failureCount: 0 });
  });

  it("arquivo indisponível: registra, não manda o áudio e segue para o link; lead não falha", async () => {
    const err = Object.assign(new Error("audio do passo indisponivel: audio_arquivado"), { code: "AUDIO_INDISPONIVEL" });
    const { r, chamadas } = await rodar({ loadStepAudio: vi.fn(async () => { throw err; }) });
    expect(chamadas.map((c) => c.body.stepId)).toEqual(["s1", "s3"]);
    expect(r.summary).toMatchObject({ successCount: 1, failureCount: 0, paused: false });
    expect(r.summary.warnings.some((w) => w.stepType === "audio" && /audio_arquivado/.test(w.reason))).toBe(true);
  });

  it("Evolution recusa o áudio (HTTP 400): segue para o link; lote não pausa", async () => {
    const { r, chamadas } = await rodar({
      responder: (url) => (url.includes("sendWhatsAppAudio") ? { ok: false, status: 400, text: async () => "bad audio" } : { ok: true, status: 201, text: async () => "{}" }),
    });
    expect(chamadas.map((c) => c.body.stepId)).toEqual(["s1", "s2", "s3"]);
    expect(r.summary).toMatchObject({ successCount: 1, failureCount: 0, paused: false });
  });

  it("chip desconectado no áudio continua parando o lote (é o chip, não o áudio)", async () => {
    const { r, chamadas } = await rodar({
      responder: (url) => (url.includes("sendWhatsAppAudio") ? { ok: false, status: 409, text: async () => "Connection Closed" } : { ok: true, status: 201, text: async () => "{}" }),
    });
    expect(chamadas.map((c) => c.body.stepId)).toEqual(["s1", "s2"]);
    expect(r.summary).toMatchObject({ chipDisconnected: true, paused: true });
  });

  it("stopOnLeadReply: lead respondeu depois do texto, o áudio e o link não saem", async () => {
    const { chamadas } = await rodar({ dispatchOptions: { stopOnLeadReply: true }, leadReplied: vi.fn(async () => true) });
    expect(chamadas.map((c) => c.body.stepId)).toEqual(["s1"]);
  });
});
