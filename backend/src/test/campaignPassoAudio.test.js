// Passo de áudio na campanha (03/12/2026, pedido do Conrado para o teste completo da Jornada). Até aqui só o follow-up
// mandava áudio. O arquivo vai como dataUrl no analytics_meta (igual à imagem) e sai como mensagem de voz pela Evolution
// (sendWhatsAppAudio, encoding true). Dublê só no HTTP da Evolution.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_MAX_BYTES,
  buildAudioPayload,
  dispatchCampaignSequence,
  normalizeCampaignAnalyticsMeta,
  validateCampaignAnalyticsMeta,
} from "../campaign-outbound.js";

const OPUS = "T2dnUwACAAAAAAAAAAA="; // bytes fictícios ("OggS...")
const audio = (o = {}) => ({ name: "recado.opus", type: "audio/ogg", size: 14, dataUrl: `data:audio/ogg;base64,${OPUS}`, ...o });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("passo de áudio: guardar e validar", () => {
  it("o áudio sobrevive a salvar; passo de texto continua sem o campo", () => {
    const seq = normalizeCampaignAnalyticsMeta({
      sequence: [
        { id: "s1", type: "text", order: 1, text: "Oi" },
        { id: "s2", type: "audio", order: 2, triggerMode: "after_reply", audio: audio() },
      ],
    }).sequence;
    expect(seq[1]).toMatchObject({ type: "audio", audio: { name: "recado.opus", dataUrl: `data:audio/ogg;base64,${OPUS}` } });
    expect("audio" in seq[0]).toBe(false);
  });

  it("passo de áudio sem arquivo, com arquivo que não é áudio ou acima de 5 MB é recusado", () => {
    const valida = (a) =>
      validateCampaignAnalyticsMeta({ sequence: [{ id: "s1", type: "text", text: "Oi" }, { id: "s2", type: "audio", triggerMode: "after_reply", audio: a }] });
    expect(valida(null)).toMatchObject({ valid: false, message: expect.stringMatching(/audio valido/) });
    expect(valida(audio({ dataUrl: "data:image/png;base64,AAAA" }))).toMatchObject({ valid: false });
    const grande = "A".repeat(Math.ceil(AUDIO_MAX_BYTES * 1.4));
    expect(valida(audio({ dataUrl: `data:audio/ogg;base64,${grande}` }))).toMatchObject({ valid: false });
    expect(valida(audio())).toMatchObject({ valid: true });
  });

  it("monta o pedido de mensagem de voz: base64 puro e encoding true", () => {
    const p = buildAudioPayload("5534999990000", { id: "s2", audio: audio() });
    expect(p).toMatchObject({ type: "audio", number: "5534999990000", audio: OPUS, encoding: true, stepId: "s2" });
  });
});

describe("passo de áudio: envio de verdade pelo laço da campanha", () => {
  it("[OBRIGATÓRIO] sai pelo sendWhatsAppAudio do mesmo chip, junto do texto anterior, e a conversa grava [Áudio: nome]", async () => {
    const chamadas = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        chamadas.push({ url: String(url), body: JSON.parse(init?.body || "{}") });
        return { ok: true, status: 201, text: async () => '{"key":{"id":"x"}}' };
      })
    );
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const gravados = [];
    const { summary } = await dispatchCampaignSequence({
      webhookUrl: "https://evo.teste/message/sendText/chip-exemplo",
      webhookToken: "t",
      leads: [{ id: "l1", telefone: "5534999990000", nome: "Pessoa Exemplo" }],
      analyticsMeta: {
        sequence: [
          { id: "s1", type: "text", order: 1, enabled: true, triggerMode: "immediate", text: "Oi {{nome}}, escuta esse recado:" },
          { id: "s2", type: "audio", order: 2, enabled: true, triggerMode: "with_previous", audio: audio() },
        ],
        dispatchOptions: { leadDelaySeconds: 0 },
      },
      context: { campaign: { id: "c" }, client: { id: "t" } },
      onStepDispatched: async ({ step, sentText }) => gravados.push({ stepId: step.id, type: step.type, sentText }),
    });
    expect(summary.successCount).toBe(1);
    expect(chamadas.map((c) => c.url)).toEqual([
      "https://evo.teste/message/sendText/chip-exemplo",
      "https://evo.teste/message/sendWhatsAppAudio/chip-exemplo",
    ]);
    expect(chamadas[1].body).toMatchObject({ number: "5534999990000", audio: OPUS, encoding: true });
    expect(gravados.map((g) => g.stepId)).toEqual(["s1", "s2"]);
  });
});

describe("passo de áudio que falha não derruba o lead", () => {
  it("[OBRIGATÓRIO] Evolution recusa o áudio: o link seguinte sai, o lead não é falha e fica o aviso", async () => {
    const chamadas = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        chamadas.push(String(url));
        if (String(url).includes("sendWhatsAppAudio")) return { ok: false, status: 400, text: async () => '{"error":"invalid audio"}' };
        return { ok: true, status: 201, text: async () => '{"key":{"id":"x"}}' };
      })
    );
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { summary } = await dispatchCampaignSequence({
      webhookUrl: "https://evo.teste/message/sendText/chip-exemplo",
      webhookToken: "t",
      leads: [{ id: "l1", telefone: "5534999990000", nome: "Pessoa Exemplo" }],
      analyticsMeta: {
        sequence: [
          { id: "s1", type: "text", order: 1, enabled: true, triggerMode: "immediate", text: "Oi!" },
          { id: "s2", type: "audio", order: 2, enabled: true, triggerMode: "with_previous", audio: audio() },
          { id: "s3", type: "link", order: 3, enabled: true, triggerMode: "with_previous", text: "Veja", linkUrl: "https://exemplo.com" },
        ],
        dispatchOptions: { leadDelaySeconds: 0, stopOnStepFailure: true },
      },
      context: { campaign: { id: "c" }, client: { id: "t" } },
    });
    expect(chamadas.filter((u) => u.includes("sendText"))).toHaveLength(2);
    expect(summary.successCount).toBe(1);
    expect(summary.failureCount).toBe(0);
    expect(summary.warnings.some((w) => w.stepType === "audio" && /Áudio não saiu/.test(w.reason))).toBe(true);
  });
});
