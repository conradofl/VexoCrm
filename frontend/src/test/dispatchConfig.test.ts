// Resumo de como o disparo foi configurado (22/12/2026). O que importa: mostrar o que VALE no envio (lotes criados,
// cota real do chip, janela da empresa), nunca o número digitado que o envio não lê, e nunca o limit_per_run padrão de
// campanha antiga como se fosse escolha. Dados fictícios.
import { describe, expect, it } from "vitest";
import { limiteDoChip, montarConfigDisparo, ritmoDosLotes, textoJanela } from "@/lib/dispatchConfig";

const chipFrio = { id: "c1", name: "Chip Vendas", chip_state: "cold", daily_limit_override: null };
const chipQuente = { id: "c2", name: "Chip Loja", chip_state: "warm", daily_limit_override: null };
const chipFixo = { id: "c3", name: "Chip Fixo", chip_state: "cold", daily_limit_override: 300 };

/** 3 lotes por dia, 1 h entre eles, durante `dias` dias úteis a partir de 22/12 (11h, 12h, 13h em Brasília). */
function lotes(porLote: number, dias: number, chip = "c2", status = "scheduled") {
  const out = [];
  for (let d = 0; d < dias; d += 1) {
    for (let h = 0; h < 3; h += 1) {
      const t = new Date(Date.UTC(2026, 11, 22 + d, 14 + h)); // 11h, 12h, 13h em Brasília
      out.push({ status, scheduledAt: t.toISOString(), limitPerRun: porLote, targetCount: porLote, evolutionInstanceId: chip });
    }
  }
  return out;
}

describe("regras do envio que o resumo segue", () => {
  it("limite do chip: valor fixo vence; senão 50 frio e 500 aquecido", () => {
    expect(limiteDoChip(chipFixo)).toBe(300);
    expect(limiteDoChip(chipFrio)).toBe(50);
    expect(limiteDoChip(chipQuente)).toBe(500);
  });

  it("janela da empresa em palavras; padrão seg a sex 8h às 20h", () => {
    expect(textoJanela(null)).toBe("seg a sex, das 8h às 20h");
    expect(textoJanela({ enabled: true, start: "09:30", end: "18:00", days: ["mon", "tue", "wed", "thu", "fri", "sat"] })).toBe("seg a sáb, das 9h30 às 18h");
    expect(textoJanela({ enabled: false })).toMatch(/Sem janela/);
  });

  it("ritmo tirado dos lotes: tamanho mais comum, espaço entre lotes do mesmo dia, soma por dia", () => {
    expect(ritmoDosLotes(lotes(100, 2))).toEqual({ unico: false, porLote: 100, intervaloHoras: 1, porDia: 300 });
  });
});

describe("resumo do cartão", () => {
  it("[OBRIGATÓRIO] frase do cartão fechado com lote, intervalo, por dia e chip", () => {
    const c = montarConfigDisparo({
      opcoes: { batching: { enabled: true, size: 100, intervalHours: 1, maxPerDay: 300 }, evolutionInstanceId: "c2" },
      lotes: lotes(100, 2),
      chips: [chipQuente],
    });
    expect(c.resumo).toBe("100 por lote · a cada 1 hora · até 300 por dia · Chip Loja");
    expect(c.ritmo.fonte).toBe("lotes");
    expect(c.avisos).toEqual([]);
  });

  it("sem máximo diário salvo e um lote só: envio único", () => {
    const c = montarConfigDisparo({
      opcoes: { batching: { enabled: false } },
      lotes: [{ status: "scheduled", scheduledAt: null, limitPerRun: 40, evolutionInstanceId: "c2" }],
      chips: [chipQuente],
    });
    expect(c.resumo).toBe("envio único · Chip Loja");
  });

  it("[OBRIGATÓRIO] campanha antiga sem ritmo salvo e um lote de 50: 'não registrado', nunca '50 por lote'", () => {
    const c = montarConfigDisparo({
      opcoes: {},
      lotes: [{ status: "done", scheduledAt: null, limitPerRun: 50, evolutionInstanceId: "c2" }],
      chips: [chipQuente],
    });
    expect(c.resumo).toBe("ritmo não registrado · Chip Loja");
    expect(c.resumo).not.toMatch(/50/);
    expect(c.quemResponde).toBe("não registrado");
  });

  it("[OBRIGATÓRIO] ritmo salvo diferente dos lotes: mostra o dos lotes e avisa a diferença", () => {
    const c = montarConfigDisparo({
      opcoes: { batching: { enabled: true, size: 200, intervalHours: 2, maxPerDay: null } },
      lotes: lotes(100, 2),
      chips: [chipQuente],
    });
    expect(c.resumo).toMatch(/^100 por lote · a cada 1 hora/);
    expect(c.divergencia).toMatch(/200 por lote · a cada 2 horas.*vale o dos lotes/);
  });

  it("[OBRIGATÓRIO] avisos: lote maior que o limite do chip, e prazo longo pela conta real", () => {
    const c = montarConfigDisparo({
      opcoes: { batching: { enabled: true, size: 100, intervalHours: 1, maxPerDay: 300 }, evolutionInstanceId: "c1" },
      lotes: lotes(100, 2, "c1"),
      chips: [chipFrio],
      pendentes: 19000,
    });
    expect(c.limiteChip).toBe(50);
    expect(c.avisos[0]).toMatch(/Cada lote tem 100 pessoas, mas o Chip Vendas manda no máximo 50 mensagens por dia/);
    // a conta usa o menor teto real (50 do chip), não os 300 dos lotes
    expect(c.avisos[1]).toBe("19.000 pessoas a 50 por dia levam uns 380 dias de envio.");
  });

  it("prazo longo com o chip aguentando: 19 mil a 300 por dia levam uns 64 dias", () => {
    const c = montarConfigDisparo({
      opcoes: { batching: { enabled: true, size: 100, intervalHours: 1, maxPerDay: 300 } },
      lotes: lotes(100, 2, "c3"),
      chips: [chipFixo],
      pendentes: 19000,
    });
    expect(c.avisos).toEqual(["19.000 pessoas a 300 por dia levam uns 64 dias de envio."]);
  });

  it("aberto: janela, tempo entre pessoas (do lote primeiro), quem responde e chip que recebe a conversa", () => {
    const l = lotes(100, 1).map((x) => ({ ...x, dispatchOptions: { minWaitSeconds: 210, maxWaitSeconds: 480 } }));
    const c = montarConfigDisparo({
      opcoes: { replyAgent: "passos", handoffEnabled: true, handoffChipIds: ["c1", "c3"], minWaitSeconds: 60, maxWaitSeconds: 60 },
      lotes: l,
      chips: [chipFrio, chipQuente, chipFixo],
      janela: { enabled: true, start: "08:00", end: "20:00", days: ["mon", "tue", "wed", "thu", "fri"] },
    });
    expect(c.janela).toBe("seg a sex, das 8h às 20h");
    expect(c.intervaloPessoas).toBe("de 3 min 30 s a 8 min entre uma pessoa e outra, sorteado");
    expect(c.quemResponde).toMatch(/só saem as mensagens da campanha/);
    expect(c.chipConversa).toBe("Passa para Chip Vendas e Chip Fixo (alternando) quando a pessoa pede atendimento");
  });

  it("sem tempo salvo: padrão de 3 a 8 min (o atraso fixo antigo não vale no envio)", () => {
    const c = montarConfigDisparo({ opcoes: { batching: { enabled: false } }, lotes: [], chips: [] });
    expect(c.intervaloPessoas).toMatch(/de 3 a 8 min .*padrão/);
    expect(c.chipConversa).toBe("O mesmo chip que enviou");
  });

  it("nome do chip sem \"chip\" no começo ganha o prefixo", () => {
    const c = montarConfigDisparo({ opcoes: { batching: { enabled: false }, evolutionInstanceId: "x" }, lotes: [], chips: [{ id: "x", name: "Container Led", chip_state: "warm" }] });
    expect(c.resumo).toBe("envio único · chip Container Led");
  });

  it("rodízio de chips: soma os limites e nomeia os dois", () => {
    const c = montarConfigDisparo({
      opcoes: { batching: { enabled: true, size: 100, intervalHours: 1 }, dispatchChipIds: ["c1", "c2"] },
      lotes: lotes(100, 1),
      chips: [chipFrio, chipQuente],
    });
    expect(c.limiteChip).toBe(550);
    expect(c.resumo).toMatch(/chips Chip Vendas e Chip Loja$/);
  });
});
