// Ramos por resposta (Jornada) — fases R1 (o passo guarda os ramos) e R2 (entender a resposta do lead).
// Regras decididas com o Conrado em 03/12/2026: na duvida e "outra coisa"; "Nao" encerra so esta campanha;
// depois de "outra coisa", so a mensagem exata "1" volta ao ramo.
import { describe, expect, it } from "vitest";
import { normalizeCampaignAnalyticsMeta, validateCampaignAnalyticsMeta } from "../campaign-outbound.js";
import {
  afterSegment,
  decideTimeout,
  pendingReplyTimeoutDays,
  branchTargets,
  decideBranchReply,
  findAskingStep,
  matchReplyOption,
  sequenceHasBranches,
  normalizeReplyText,
  resolveReplyRoute,
  resolveTimeoutRoute,
  walkSegment,
} from "../campaign/replyBranch.js";

const SIM = { id: "o1", number: 1, label: "Sim", aliases: [], goTo: "s2", end: null };
const NAO = { id: "o2", number: 2, label: "Não", aliases: [], goTo: null, end: "close" };
const OPCOES = [SIM, NAO];

describe("R2 — qual opção o lead escolheu (1 Sim / 2 Não)", () => {
  const casos = [
    // número
    ["1", "o1"], ["2", "o2"], ["1.", "o1"], ["1)", "o1"], ["(2)", "o2"], [" 1 ", "o1"], ["1!", "o1"],
    ["1 - sim", "o1"], ["1 sim", "o1"], ["2 não", "o2"], ["2 - não quero", "o2"], ["opção 1", "o1"],
    // palavra
    ["Sim", "o1"], ["sim!", "o1"], ["SIM", "o1"], ["Sim.", "o1"], ["s", "o1"], ["claro", "o1"], ["quero", "o1"],
    ["pode ser", "o1"], ["Com certeza!", "o1"], ["ok", "o1"], ["Tenho interesse", "o1"], ["👍 sim", "o1"],
    ["Não", "o2"], ["nao", "o2"], ["NÃO!", "o2"], ["n", "o2"], ["não quero", "o2"], ["Não, obrigado", "o2"],
    ["agora não", "o2"], ["sem interesse", "o2"],
    // começo curto
    ["sim quero", "o1"], ["sim, quero sim", "o1"], ["não obrigado viu", "o2"],
    // na dúvida: outra coisa
    ["não sei", null], ["Sim, mas quanto custa?", null], ["talvez", null], ["depende do valor", null],
    ["3", null], ["10", null], ["2 filhos", null], ["1 - não", null], ["quanto custa?", null],
    ["Oi, quem é?", null], ["sim e não", null], ["", null], ["   ", null],
    ["quero saber mais sobre o processo do meu pai", null], ["claro que não", null],
  ];
  it.each(casos)("%j → %s", (texto, esperado) => {
    const { option } = matchReplyOption(OPCOES, texto);
    expect(option?.id ?? null).toBe(esperado);
  });

  it("botão de resposta do WhatsApp vale pelo id, antes do texto", () => {
    expect(matchReplyOption(OPCOES, "qualquer coisa", { buttonId: "o2" }).option?.id).toBe("o2");
  });

  it("lead que já estava conversando: só a mensagem exata com o número volta ao ramo", () => {
    expect(matchReplyOption(OPCOES, "1", { numberOnly: true }).option?.id).toBe("o1");
    expect(matchReplyOption(OPCOES, "1.", { numberOnly: true }).option?.id).toBe("o1");
    expect(matchReplyOption(OPCOES, "sim", { numberOnly: true }).option).toBeNull();
    expect(matchReplyOption(OPCOES, "1 sim", { numberOnly: true }).option).toBeNull();
  });

  it("apelido escrito pela pessoa conta; rótulo que não é sim/não não ganha as palavras de sim", () => {
    const opcoes = [
      { id: "a", number: 1, label: "Agendar", aliases: ["marcar", "quero marcar"] },
      { id: "b", number: 2, label: "Só informação", aliases: [] },
    ];
    expect(matchReplyOption(opcoes, "Marcar").option?.id).toBe("a");
    expect(matchReplyOption(opcoes, "só informação").option?.id).toBe("b");
    expect(matchReplyOption(opcoes, "sim").option).toBeNull();
  });

  it("rótulo 'Sim, quero' também entende 'sim'", () => {
    const opcoes = [{ id: "a", number: 1, label: "Sim, quero", aliases: [] }, { id: "b", number: 2, label: "Não, obrigado", aliases: [] }];
    expect(matchReplyOption(opcoes, "sim").option?.id).toBe("a");
    expect(matchReplyOption(opcoes, "não").option?.id).toBe("b");
  });

  it("normaliza acento, caixa, emoji e pontuação nas pontas", () => {
    expect(normalizeReplyText("  NÃO!!! ")).toBe("nao");
    expect(normalizeReplyText("👍 Sim.")).toBe("sim");
  });
});

describe("R2 — para onde a resposta leva", () => {
  const passo = { id: "s1", reply: { options: OPCOES, other: "agent", timeout: { days: 3, goTo: "s4", end: null } } };

  it("passo sem ramos: o motor segue linear, como hoje", () => {
    expect(resolveReplyRoute({ id: "x" }, "1")).toEqual({ kind: "linear" });
  });
  it("Sim vai para o trecho da Etapa 2", () => {
    expect(resolveReplyRoute(passo, "sim")).toMatchObject({ kind: "option", goTo: "s2", end: null });
  });
  it("Não encerra (só esta campanha)", () => {
    expect(resolveReplyRoute(passo, "não")).toMatchObject({ kind: "option", goTo: null, end: "close" });
  });
  it("qualquer outra coisa vai para a IA / Conversas", () => {
    expect(resolveReplyRoute(passo, "quanto custa?")).toEqual({ kind: "other" });
  });
  it("conversando: 'sim' solto não volta ao ramo, '1' volta", () => {
    expect(resolveReplyRoute(passo, "sim", { conversando: true })).toEqual({ kind: "other" });
    expect(resolveReplyRoute(passo, "1", { conversando: true })).toMatchObject({ kind: "option", goTo: "s2" });
  });
  it("prazo sem resposta", () => {
    expect(resolveTimeoutRoute(passo)).toEqual({ days: 3, goTo: "s4", end: null });
    expect(resolveTimeoutRoute({ id: "x" })).toBeNull();
  });
});

describe("R2 — trecho: o passo que abre e os que saem logo depois", () => {
  const seq = [
    { id: "s1", triggerMode: "immediate" },
    { id: "s2", triggerMode: "after_reply" },
    { id: "s3", triggerMode: "with_previous" },
    { id: "s3b", triggerMode: "immediate", enabled: false },
    { id: "s4", triggerMode: "after_reply" },
    { id: "s5", triggerMode: "immediate" },
  ];
  it("abertura sozinha até a primeira espera", () => {
    expect(walkSegment(seq).map((s) => s.id)).toEqual(["s1"]);
  });
  it("Etapa 2 + link, sem o passo desligado, até a próxima espera", () => {
    expect(walkSegment(seq, "s2").map((s) => s.id)).toEqual(["s2", "s3"]);
  });
  it("último trecho vai até o fim; id que não existe dá vazio", () => {
    expect(walkSegment(seq, "s4").map((s) => s.id)).toEqual(["s4", "s5"]);
    expect(walkSegment(seq, "nao-existe")).toEqual([]);
  });
});

// ---------------- R1: o passo guarda os ramos ----------------

function jornadaDoPrototipo(overrides = {}) {
  return [
    {
      id: "s1", type: "text", order: 1, text: "Oi {{nome}}! 1. Sim 2. Não", enabled: true, triggerMode: "immediate",
      reply: {
        options: [
          { id: "o1", number: 1, label: "Sim", goTo: "s2" },
          { id: "o2", number: 2, label: "Não", end: "close" },
        ],
        timeout: { days: 3, goTo: "s4" },
        ...overrides.reply,
      },
    },
    { id: "s2", type: "text", order: 2, text: "Que bom! Etapa 2", enabled: true, triggerMode: "after_reply", then: "handoff" },
    { id: "s3", type: "link", order: 3, text: "Agenda", linkUrl: "https://exemplo.com/agenda", enabled: true, triggerMode: "with_previous" },
    { id: "s4", type: "text", order: 4, text: "Conseguiu ver minha mensagem?", enabled: true, triggerMode: "after_reply", then: "close" },
  ];
}

describe("R1 — normalização guarda os ramos", () => {
  it("reply e then sobrevivem a salvar e reler", () => {
    const seq = normalizeCampaignAnalyticsMeta({ sequence: jornadaDoPrototipo() }).sequence;
    expect(seq[0].reply).toEqual({
      options: [
        { id: "o1", number: 1, label: "Sim", aliases: [], goTo: "s2", end: null },
        { id: "o2", number: 2, label: "Não", aliases: [], goTo: null, end: "close" },
      ],
      other: "agent",
      timeout: { days: 3, goTo: "s4", end: null },
    });
    expect(seq[1].then).toBe("handoff");
    expect(seq[3].then).toBe("close");
    // E continua igual numa segunda passada (lote congelado relê o que foi salvo).
    const again = normalizeCampaignAnalyticsMeta({ sequence: seq }).sequence;
    expect(again[0].reply).toEqual(seq[0].reply);
  });

  it("passo sem ramos não ganha campo novo (campanha antiga fica igual)", () => {
    const [p] = normalizeCampaignAnalyticsMeta({ sequence: [{ id: "a", type: "text", text: "oi" }] }).sequence;
    expect(p).not.toHaveProperty("reply");
    expect(p).not.toHaveProperty("then");
  });

  it("lixo some: fim desconhecido, then desconhecido, reply sem opções", () => {
    const [p] = normalizeCampaignAnalyticsMeta({
      sequence: [{ id: "a", type: "text", text: "oi", then: "explodir", reply: { options: [] } }],
    }).sequence;
    expect(p).not.toHaveProperty("reply");
    expect(p).not.toHaveProperty("then");
    const [q] = normalizeCampaignAnalyticsMeta({
      sequence: [{ id: "a", type: "text", text: "oi", reply: { options: [{ label: "Sim", end: "apagar_tudo" }] } }],
    }).sequence;
    expect(q.reply.options[0].end).toBeNull();
  });

  it("botão de resposta guarda id e replyText; botão antigo não ganha campos", () => {
    const [p] = normalizeCampaignAnalyticsMeta({
      sequence: [{ id: "a", type: "text", text: "oi", buttons: [{ type: "reply", displayText: "Sim", id: "o1", replyText: "Sim" }, { type: "reply", displayText: "Não" }] }],
    }).sequence;
    expect(p.buttons[0]).toMatchObject({ id: "o1", replyText: "Sim" });
    expect(p.buttons[1]).not.toHaveProperty("id");
    expect(p.buttons[1]).not.toHaveProperty("replyText");
  });
});

describe("R1 — validação do grafo", () => {
  const validar = (sequence) => validateCampaignAnalyticsMeta({ sequence });

  it("a jornada do protótipo é válida", () => {
    expect(validar(jornadaDoPrototipo())).toMatchObject({ valid: true });
  });
  it("opção sem caminho e sem fim é recusada", () => {
    const r = validar(jornadaDoPrototipo({ reply: { options: [{ id: "o1", number: 1, label: "Sim" }] } }));
    expect(r.valid).toBe(false);
    expect(r.message).toMatch(/caminho ou de um fim/);
  });
  it("destino para trás (laço) é recusado", () => {
    const seq = jornadaDoPrototipo();
    seq[3].reply = { options: [{ id: "x", number: 1, label: "De novo", goTo: "s2" }] };
    expect(validar(seq)).toMatchObject({ valid: false, message: expect.stringMatching(/vem depois/) });
  });
  it("destino que não espera resposta é recusado", () => {
    const r = validar(jornadaDoPrototipo({ reply: { options: [{ id: "o1", number: 1, label: "Sim", goTo: "s3" }] } }));
    expect(r).toMatchObject({ valid: false, message: expect.stringMatching(/espera a resposta/) });
  });
  it("destino inexistente ou desligado é recusado", () => {
    const seq = jornadaDoPrototipo();
    seq[1].enabled = false;
    expect(validar(seq)).toMatchObject({ valid: false, message: expect.stringMatching(/nao existe ou esta desligado/) });
  });
  it("números ou palavras repetidas entre opções são recusados", () => {
    expect(
      validar(jornadaDoPrototipo({ reply: { options: [{ id: "a", number: 1, label: "Sim", end: "close" }, { id: "b", number: 1, label: "Não", end: "close" }] } }))
    ).toMatchObject({ valid: false, message: expect.stringMatching(/numero 1/) });
    expect(
      validar(jornadaDoPrototipo({ reply: { options: [{ id: "a", number: 1, label: "Sim", end: "close" }, { id: "b", number: 2, label: "sim", end: "close" }] } }))
    ).toMatchObject({ valid: false, message: expect.stringMatching(/mais de uma opcao/) });
  });
  it("prazo fora de 1 a 6 dias é recusado (a resposta só vale 7 dias)", () => {
    expect(validar(jornadaDoPrototipo({ reply: { timeout: { days: 9, goTo: "s4" } } }))).toMatchObject({
      valid: false,
      message: expect.stringMatching(/1 a 6 dias/),
    });
  });
  it("pergunta só com fins (nenhuma opção leva a outra mensagem) é recusada", () => {
    const r = validar(jornadaDoPrototipo({ reply: { options: [{ id: "a", number: 1, label: "Sim", end: "handoff" }, { id: "b", number: 2, label: "Não", end: "close" }], timeout: null } }));
    expect(r).toMatchObject({ valid: false, message: expect.stringMatching(/pelo menos uma opcao/) });
  });
  it("campanha linear antiga continua válida", () => {
    expect(
      validar([
        { id: "a", type: "text", text: "oi", triggerMode: "immediate" },
        { id: "b", type: "text", text: "etapa 2", triggerMode: "after_reply" },
      ])
    ).toMatchObject({ valid: true });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// R3 — o caminho do lead (o motor usa estas funções para decidir o que manda depois da resposta).

// Sim -> s2 (etapa 2 + link) -> s5 (etapa 3, segue reto); Não -> s4 (contraproposta, ramo próprio que acaba ali).
function jornadaComDoisRamos() {
  return [
    {
      id: "s1", type: "text", order: 1, text: "1. Sim 2. Não 3. Falar com alguém", enabled: true, triggerMode: "immediate",
      reply: {
        options: [
          { id: "o1", number: 1, label: "Sim", aliases: [], goTo: "s2", end: null },
          { id: "o2", number: 2, label: "Não", aliases: [], goTo: "s4", end: null },
          { id: "o3", number: 3, label: "Falar com alguém", aliases: [], goTo: null, end: "handoff" },
        ],
      },
    },
    { id: "s2", type: "text", order: 2, text: "Etapa 2", enabled: true, triggerMode: "after_reply" },
    { id: "s3", type: "link", order: 3, text: "Agenda", enabled: true, triggerMode: "with_previous" },
    { id: "s4", type: "text", order: 4, text: "Tem certeza?", enabled: true, triggerMode: "after_reply", then: "close" },
    { id: "s5", type: "text", order: 5, text: "Etapa 3", enabled: true, triggerMode: "after_reply" },
  ];
}

describe("R3 — qual pergunta o lead está respondendo", () => {
  const passos = jornadaDoPrototipo();
  it("campanha linear não tem ramos (motor segue como antes)", () => {
    const linear = [
      { id: "a", type: "text", triggerMode: "immediate" },
      { id: "b", type: "text", triggerMode: "after_reply" },
    ];
    expect(sequenceHasBranches(linear)).toBe(false);
    expect(decideBranchReply(linear, { nextStepIndex: 1 }, "2")).toEqual({ kind: "linear", index: 1 });
  });
  it("depois da abertura (sem waitingStepId), a pergunta é o passo com opções do trecho anterior", () => {
    expect(findAskingStep(passos, { nextStepIndex: 1 })).toMatchObject({ index: 0, step: { id: "s1" } });
  });
  it("não atravessa o começo do trecho: passo com opções de um trecho anterior não conta", () => {
    const seq = jornadaComDoisRamos();
    // lead está no trecho s2+s3 (sem pergunta); próximo trecho é s4
    expect(findAskingStep(seq, { nextStepIndex: 3 })).toBeNull();
  });
  it("waitingStepId gravado pelo motor vale mais que o índice; null quer dizer sem pergunta", () => {
    expect(findAskingStep(passos, { nextStepIndex: 3, waitingStepId: "s1" })).toMatchObject({ index: 0 });
    expect(findAskingStep(passos, { nextStepIndex: 1, waitingStepId: null })).toBeNull();
  });
  it("os destinos das opções e do prazo são começos de ramo", () => {
    expect([...branchTargets(passos)].sort()).toEqual(["s2", "s4"]);
  });
});

describe("R3 — o que fazer com a resposta", () => {
  const seq = jornadaComDoisRamos();
  const abertura = { nextStepIndex: 1, status: "aguardando_usuario" };
  it("\"1\" / \"sim\" leva ao ramo Sim", () => {
    expect(decideBranchReply(seq, abertura, "1")).toMatchObject({ kind: "goto", index: 1, option: { id: "o1" } });
    expect(decideBranchReply(seq, abertura, "Sim, quero")).toMatchObject({ kind: "goto", index: 1 });
  });
  it("\"não\" leva ao ramo Não (pula o ramo Sim)", () => {
    expect(decideBranchReply(seq, abertura, "não")).toMatchObject({ kind: "goto", index: 3, option: { id: "o2" } });
  });
  it("opção que acaba ali (bastão) não manda nada", () => {
    expect(decideBranchReply(seq, abertura, "3")).toMatchObject({ kind: "end", end: "handoff", option: { id: "o3" } });
    expect(decideBranchReply(jornadaDoPrototipo(), { nextStepIndex: 1 }, "Não")).toMatchObject({ kind: "end", end: "close" });
  });
  it("dúvida é \"outra coisa\"", () => {
    expect(decideBranchReply(seq, abertura, "quanto custa?")).toMatchObject({ kind: "other", asking: { index: 0 } });
    expect(decideBranchReply(seq, abertura, "não sei")).toMatchObject({ kind: "other" });
    expect(decideBranchReply(seq, abertura, "")).toMatchObject({ kind: "other" });
  });
  it("lead conversando: só a mensagem exata com o número volta ao ramo", () => {
    const conversando = { ...abertura, conversandoDesde: "2026-12-03T12:00:00.000Z" };
    expect(decideBranchReply(seq, conversando, "sim")).toMatchObject({ kind: "other" });
    expect(decideBranchReply(seq, conversando, "1")).toMatchObject({ kind: "goto", index: 1 });
  });
  it("destino desligado depois do envio vira \"outra coisa\" (ninguém chuta ramo)", () => {
    const semS2 = seq.filter((s) => s.id !== "s2");
    expect(decideBranchReply(semS2, abertura, "1")).toMatchObject({ kind: "other" });
  });
  it("sem pergunta pendente (trecho sem opções), segue reto", () => {
    expect(decideBranchReply(seq, { nextStepIndex: 4, waitingStepId: null }, "ok")).toEqual({ kind: "linear", index: 4 });
  });
});

describe("R3 — depois de mandar um trecho, o lead espera o quê", () => {
  const seq = jornadaComDoisRamos();
  it("trecho com pergunta: espera a resposta a ela", () => {
    expect(afterSegment(seq, 0)).toEqual({ nextStepIndex: 1, waitingStepId: "s1", end: null });
  });
  it("ramo Sim (s2+link): o próximo trecho é outro ramo (s4) — acaba como a última etapa de hoje", () => {
    expect(afterSegment(seq, 1)).toEqual({ nextStepIndex: null, waitingStepId: null, end: "finish" });
  });
  it("then do primeiro passo do trecho manda: close / handoff", () => {
    expect(afterSegment(seq, 3)).toEqual({ nextStepIndex: null, waitingStepId: null, end: "close" });
    expect(afterSegment(jornadaDoPrototipo(), 1)).toEqual({ nextStepIndex: null, waitingStepId: null, end: "handoff" });
  });
  it("trecho seguinte que não é começo de ramo: segue reto", () => {
    const reto = jornadaComDoisRamos().map((s) => (s.id === "s1" ? { ...s, reply: { options: [{ id: "o1", number: 1, label: "Sim", aliases: [], goTo: "s2" }] } } : s));
    // s4 não é destino de ninguém agora: depois de s2+s3 o lead segue para s4
    expect(afterSegment(reto, 1)).toEqual({ nextStepIndex: 3, waitingStepId: null, end: null });
  });
  it("último trecho: acaba", () => {
    expect(afterSegment(seq, 4)).toEqual({ nextStepIndex: null, waitingStepId: null, end: "finish" });
  });
});

describe("R4 — sem resposta em N dias", () => {
  it("prazo da pergunta pendente; pergunta sem prazo não arma nada", () => {
    expect(pendingReplyTimeoutDays(jornadaDoPrototipo(), { nextStepIndex: 1 })).toBe(3);
    expect(pendingReplyTimeoutDays(jornadaComDoisRamos(), { nextStepIndex: 1 })).toBeNull();
    expect(pendingReplyTimeoutDays(jornadaDoPrototipo(), { nextStepIndex: 1, waitingStepId: null })).toBeNull();
  });
  it("prazo vencido leva ao lembrete (goTo) ou ao fim; sem prazo não faz nada", () => {
    expect(decideTimeout(jornadaDoPrototipo(), { nextStepIndex: 1 })).toMatchObject({ kind: "goto", index: 3, option: { id: "sem_resposta" } });
    expect(decideTimeout(jornadaDoPrototipo({ reply: { timeout: { days: 2, end: "close" } } }), { nextStepIndex: 1 })).toMatchObject({ kind: "end", end: "close" });
    expect(decideTimeout(jornadaComDoisRamos(), { nextStepIndex: 1 })).toEqual({ kind: "none" });
    expect(decideBranchReply(jornadaDoPrototipo(), { nextStepIndex: 1 }, "", { trigger: "timeout" })).toMatchObject({ kind: "goto", index: 3 });
  });
});
