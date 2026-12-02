// Intervalo entre contatos do disparo (campaign/leadInterval.js): sorteado entre mínimo e máximo, padrão 3 a 8 min,
// com segundos quebrados, nunca abaixo de 2 min, e sem repetir quase o mesmo valor em seguida.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LEAD_INTERVAL_ABSOLUTE_MIN_SECONDS,
  createLeadIntervalProvider,
  getNextLeadSend,
  pickLeadIntervalMs,
  resolveLeadInterval,
  setLeadIntervalOverrideForTesting,
  validateLeadInterval,
} from "../campaign/leadInterval.js";

beforeEach(() => setLeadIntervalOverrideForTesting(null));
afterEach(() => setLeadIntervalOverrideForTesting(() => 0));

describe("validação do mínimo e do máximo", () => {
  it("aceita 2 a 60 min com máximo >= mínimo; sem campos não reclama", () => {
    expect(validateLeadInterval({})).toBeNull();
    expect(validateLeadInterval({ minWaitSeconds: 180, maxWaitSeconds: 480 })).toBeNull();
    expect(validateLeadInterval({ minWaitSeconds: 120, maxWaitSeconds: 120 })).toBeNull();
    expect(validateLeadInterval({ minWaitSeconds: "200", maxWaitSeconds: "3600" })).toBeNull();
  });

  it("recusa abaixo de 2 min, acima de 60 min, máximo menor que mínimo e campo faltando", () => {
    expect(validateLeadInterval({ minWaitSeconds: 15, maxWaitSeconds: 45 })).toMatch(/2 minutos/);
    expect(validateLeadInterval({ minWaitSeconds: 119, maxWaitSeconds: 480 })).toMatch(/2 minutos/);
    expect(validateLeadInterval({ minWaitSeconds: 180, maxWaitSeconds: 3601 })).toMatch(/60 minutos/);
    expect(validateLeadInterval({ minWaitSeconds: 300, maxWaitSeconds: 200 })).toMatch(/maior ou igual/);
    expect(validateLeadInterval({ minWaitSeconds: 180 })).toMatch(/mínimo e o máximo/);
    expect(validateLeadInterval({ minWaitSeconds: "abc", maxWaitSeconds: 480 })).toMatch(/mínimo e o máximo/);
  });

  it("faixa efetiva: a da campanha quando válida; senão o padrão 3–8 min (inclusive os antigos 15/45 s)", () => {
    expect(resolveLeadInterval({ minWaitSeconds: 200, maxWaitSeconds: 300 })).toMatchObject({ minSeconds: 200, maxSeconds: 300 });
    expect(resolveLeadInterval({ minWaitSeconds: 15, maxWaitSeconds: 45 })).toMatchObject({ minSeconds: 180, maxSeconds: 480 });
    expect(resolveLeadInterval(undefined, { minWaitSeconds: 240, maxWaitSeconds: 600 })).toMatchObject({ minSeconds: 240, maxSeconds: 600 });
    expect(resolveLeadInterval({ leadDelaySeconds: 15 })).toMatchObject({ minSeconds: 180, maxSeconds: 480 });
  });
});

describe("sorteio", () => {
  it("1000 sorteios ficam dentro de 3–8 min, em segundos inteiros, e variam de verdade", () => {
    const provider = createLeadIntervalProvider(resolveLeadInterval({}));
    const valores = Array.from({ length: 1000 }, () => provider());
    for (const ms of valores) {
      expect(ms).toBeGreaterThanOrEqual(180_000);
      expect(ms).toBeLessThanOrEqual(480_000);
      expect(ms % 1000).toBe(0);
    }
    const distintos = new Set(valores);
    expect(distintos.size).toBeGreaterThan(200); // não é um ritmo fixo
    // segundos quebrados: aparecem valores que não são minuto cheio nem meio minuto
    expect(valores.some((ms) => (ms / 1000) % 30 !== 0)).toBe(true);
    // espalha pela faixa: tem espera curta e espera longa
    expect(Math.min(...valores)).toBeLessThan(220_000);
    expect(Math.max(...valores)).toBeGreaterThan(440_000);
  });

  it("duas esperas seguidas nunca ficam a menos de 20 s uma da outra", () => {
    const provider = createLeadIntervalProvider({ minSeconds: 180, maxSeconds: 480 });
    let anterior = provider();
    for (let i = 0; i < 2000; i += 1) {
      const atual = provider();
      expect(Math.abs(atual - anterior)).toBeGreaterThanOrEqual(20_000);
      anterior = atual;
    }
  });

  it("mesmo com sorteio viciado (sempre o mesmo número) não repete o valor anterior", () => {
    const provider = createLeadIntervalProvider({ minSeconds: 180, maxSeconds: 480 }, { random: () => 0.5 });
    const a = provider();
    const b = provider();
    const c = provider();
    expect(b).not.toBe(a);
    expect(c).not.toBe(b);
    for (const ms of [a, b, c]) {
      expect(ms).toBeGreaterThanOrEqual(180_000);
      expect(ms).toBeLessThanOrEqual(480_000);
    }
  });

  it("nunca abaixo de 2 minutos, mesmo pedindo menos", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(pickLeadIntervalMs({ minSeconds: 10, maxSeconds: 30 })).toBeGreaterThanOrEqual(LEAD_INTERVAL_ABSOLUTE_MIN_SECONDS * 1000);
    }
  });

  it("faixa da campanha é respeitada", () => {
    const provider = createLeadIntervalProvider({ minSeconds: 200, maxSeconds: 260 });
    for (let i = 0; i < 300; i += 1) {
      const ms = provider();
      expect(ms).toBeGreaterThanOrEqual(200_000);
      expect(ms).toBeLessThanOrEqual(260_000);
    }
  });

  it("anota a previsão do próximo envio do lote", () => {
    const provider = createLeadIntervalProvider({ minSeconds: 180, maxSeconds: 480 }, { dispatchId: "lote-1", now: () => Date.parse("2026-12-02T12:00:00Z") });
    const ms = provider();
    expect(getNextLeadSend("lote-1")).toBe(new Date(Date.parse("2026-12-02T12:00:00Z") + ms).toISOString());
  });
});
