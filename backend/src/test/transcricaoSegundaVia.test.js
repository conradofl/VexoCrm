// 16/12/2026: a Groq recusou 71 áudios no dia (cota de 100 por dia da conta) e a Wandinha disse ao Caio que "não ouviu".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeAudio } from "../chatbot-ai-engine.js";

describe("transcribeAudio: segunda via", () => {
  const ambiente = { ...process.env };
  let urls;
  const preparar = (gemini) => vi.stubGlobal("fetch", vi.fn(async (u) => {
    urls.push(String(u));
    if (String(u).includes("groq")) return new Response("Rate limit reached: requests per day", { status: 429 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: gemini }] } }] }), { status: 200 });
  }));
  beforeEach(() => {
    process.env = { ...ambiente, GROQ_API_KEY: "g", GEMINI_API_KEY: "k" };
    urls = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { process.env = { ...ambiente }; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("com reserva, o Gemini transcreve quando a Groq recusa", async () => {
    preparar(" marca reunião amanhã ");
    expect(await transcribeAudio("AAAA", "audio/ogg; codecs=opus", { reserva: true, prioritario: true })).toBe("marca reunião amanhã");
  });
  it("[CASO REAL 17/12 16:32] a primeira reserva estoura o tempo: a segunda transcreve", async () => {
    const corpos = [];
    vi.stubGlobal("fetch", vi.fn(async (u, i) => {
      if (String(u).includes("groq")) return new Response("Rate limit", { status: 429 });
      corpos.push([String(u), JSON.parse(i.body).generationConfig]);
      if (corpos.length === 1) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "validade de 60 dias" }] } }] }), { status: 200 });
    }));
    const aoFalhar = vi.fn();
    expect(await transcribeAudio("AAAA", "audio/ogg", { reserva: true, prioritario: true, aoFalhar })).toBe("validade de 60 dias");
    expect(aoFalhar).not.toHaveBeenCalled();
    expect(corpos[0][1].thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(corpos[1][0]).toContain("gemini-flash-lite-latest");
  });

  it("todas as vias no limite: o motivo chega a quem pediu", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("cota", { status: 429 })));
    const aoFalhar = vi.fn();
    expect(await transcribeAudio("AAAA", "audio/ogg", { reserva: true, prioritario: true, aoFalhar })).toBeNull();
    expect(aoFalhar).toHaveBeenCalledWith("limite");
  });

  it("sem reserva, nada muda para as outras empresas", async () => {
    preparar("x");
    expect(await transcribeAudio("AAAA")).toBeNull();
    expect(urls).toHaveLength(1);
  });
  it("sem fala compreensível não inventa pedido", async () => {
    preparar("[inaudível]");
    expect(await transcribeAudio("AAAA", "audio/ogg", { reserva: true, prioritario: true })).toBeNull();
  });
});
