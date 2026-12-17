// Reserva de transcrição para todas as empresas, com teto de US$ 3 por mês (17/12/2026). SQL de verdade (PGlite).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const banco = vi.hoisted(() => ({ pool: null }));
vi.mock("../services/database.js", async (o) => ({ ...(await o()), pgDatabasePool: { query: (...a) => banco.pool.query(...a) } }));
vi.mock("../services/inboundDelayAlert.js", async (o) => ({ ...(await o()), enviarAvisoWhatsApp: vi.fn(async () => {}) }));

import { resolveMessageContent, transcribeAudio } from "../chatbot-ai-engine.js";
import { enviarAvisoWhatsApp } from "../services/inboundDelayAlert.js";
import { _zerarCacheParaTeste, custoUsd, gastoDoMes } from "../services/reservaDeAudio.js";

const ambiente = { ...process.env };
let db, urls, groq, uso;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE public.llm_usage (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT, origem TEXT, phone TEXT, provider TEXT, model TEXT,
      prompt_tokens INT, completion_tokens INT, total_tokens INT, finish_reason TEXT, latency_ms INT, tentativas INT, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE public.heloisa_config (chave VARCHAR(100) PRIMARY KEY, valor JSONB, updated_at TIMESTAMPTZ DEFAULT now(), updated_by VARCHAR(150));
  `);
});
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec("DELETE FROM public.llm_usage; DELETE FROM public.heloisa_config;");
  banco.pool = { query: (q, p) => db.query(q, p) };
  _zerarCacheParaTeste();
  process.env = { ...ambiente, GROQ_API_KEY: "g", GEMINI_API_KEY: "k" };
  enviarAvisoWhatsApp.mockReset().mockResolvedValue(undefined);
  urls = [];
  groq = () => new Response("Rate limit: requests per day", { status: 429 });
  uso = { promptTokenCount: 700, candidatesTokenCount: 80, totalTokenCount: 780 };
  for (const m of ["log", "warn", "error"]) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async (u) => {
    urls.push(String(u));
    if (String(u).includes("groq")) return groq();
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "quero um orçamento" }] } }], usageMetadata: uso }), { status: 200 });
  }));
});
afterEach(() => { process.env = { ...ambiente }; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const audioDe = (clientId, instanceName = "chip-comercial") =>
  resolveMessageContent(
    { data: { key: { remoteJid: "5534900001111@s.whatsapp.net", id: "a1", fromMe: false }, message: { audioMessage: { base64: "AAAA", mimetype: "audio/ogg" } } } },
    { clientId, instanceName }
  );
const linhas = async () => (await db.query("SELECT client_id, origem, model, prompt_tokens, completion_tokens FROM public.llm_usage ORDER BY created_at")).rows;
const noGemini = () => urls.filter((u) => u.includes("generateContent"));
const gastar = (usd) => db.query("INSERT INTO public.llm_usage (client_id, origem, model, prompt_tokens, completion_tokens) VALUES ('x', 'transcricao', 'gemini-flash-lite-latest', $1, 0)", [Math.round((usd / 0.3) * 1e6)]);

describe("reserva de áudio", () => {
  it.each(["tinge-brasil", "advocacia-almeida"])("%s: Groq recusa, a reserva transcreve e o custo fica na empresa", async (empresa) => {
    expect(await audioDe(empresa)).toMatchObject({ text: "quero um orçamento", transcribed: true });
    expect(noGemini()).toHaveLength(1);
    expect(noGemini()[0]).toContain("gemini-flash-lite-latest");
    expect(await linhas()).toEqual([{ client_id: empresa, origem: "transcricao", model: "gemini-flash-lite-latest", prompt_tokens: 700, completion_tokens: 80 }]);
  });

  it("Groq demora: a reserva entra", async () => {
    groq = () => { throw new DOMException("timeout", "TimeoutError"); };
    expect((await audioDe("tinge-brasil")).transcribed).toBe(true);
  });

  it("Groq funcionando: a reserva não é usada nem cobrada", async () => {
    groq = () => new Response(JSON.stringify({ text: "oi" }), { status: 200 });
    expect((await audioDe("tinge-brasil")).text).toBe("oi");
    expect(noGemini()).toHaveLength(0);
    expect(await linhas()).toHaveLength(0);
  });

  it("80% do teto: avisa o Conrado uma vez só, mesmo depois de reiniciar", async () => {
    await gastar(2.41);
    await audioDe("tinge-brasil");
    _zerarCacheParaTeste();
    await audioDe("advocacia-almeida");
    expect(enviarAvisoWhatsApp).toHaveBeenCalledTimes(1);
    expect(enviarAvisoWhatsApp.mock.calls[0][0].texto).toContain("US$ 2,41 dos US$ 3,00");
  });

  it("aviso que não saiu é tentado de novo", async () => {
    await gastar(2.41);
    enviarAvisoWhatsApp.mockRejectedValueOnce(new Error("chip fora"));
    await audioDe("tinge-brasil");
    await audioDe("tinge-brasil");
    expect(enviarAvisoWhatsApp).toHaveBeenCalledTimes(2);
  });

  it("no limite das empresas: volta a ser como antes, sem gastar; a Wandinha ainda atende", async () => {
    await gastar(2.48);
    expect(await audioDe("tinge-brasil")).toMatchObject({ text: "[áudio]", transcribed: false });
    expect(noGemini()).toHaveLength(0);
    expect((await audioDe("vexo-adm", "vexo-adm-wandinha-gd")).transcribed).toBe(true);
  });

  it("no teto de US$ 3 nem a Wandinha gasta, e o motivo é dito", async () => {
    await gastar(2.98);
    const aoFalhar = vi.fn();
    expect(await transcribeAudio("AAAA", "audio/ogg", { reserva: true, prioritario: true, aoFalhar })).toBeNull();
    expect(aoFalhar).toHaveBeenCalledWith("limite");
    expect(noGemini()).toHaveLength(0);
  });

  it("gasto do mês passado e de outras origens não conta", async () => {
    await db.exec("INSERT INTO public.llm_usage (origem, model, prompt_tokens, created_at) VALUES ('transcricao','gemini-flash-lite-latest', 100000000, now() - interval '40 days'), ('visao','gemini-flash-latest', 100000000, now())");
    expect(await gastoDoMes()).toBe(0);
  });

  it("sem conseguir ler o gasto, as empresas não gastam", async () => {
    banco.pool = { query: async () => { throw new Error("banco fora"); } };
    expect((await audioDe("tinge-brasil")).transcribed).toBe(false);
    expect(noGemini()).toHaveLength(0);
  });

  it("conta: 1.000 áudios de 21 s custam perto de US$ 0,41", () => {
    expect(custoUsd({ model: "gemini-flash-lite-latest", promptTokens: 700_000, completionTokens: 80_000 })).toBeCloseTo(0.41, 2);
  });
});
