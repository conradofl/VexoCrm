// Ramos por resposta na Jornada (R6): o mapa em colunas e o editor das opções seguem as mesmas regras do motor
// (backend/src/campaign/replyBranch.js). Nomes fictícios.
import { describe, expect, it } from "vitest";
import {
  branchProblem,
  buildJourneyLayout,
  remapBranchTargets,
  replyOptionsOf,
  routeOf,
  setOptionRoute,
  setReplyTimeout,
  syncStepReply,
} from "@/lib/journey";

type S = Parameters<typeof replyOptionsOf>[0];
const passo = (id: string, extra: Partial<S> = {}): S => ({
  id,
  type: "text",
  order: 1,
  text: `texto ${id}`,
  enabled: true,
  delayAfterSeconds: 0,
  triggerMode: "after_reply",
  buttons: [],
  ...extra,
}) as S;

function simNao(): S[] {
  let abertura = passo("a", {
    triggerMode: "immediate",
    buttons: [
      { type: "reply", displayText: "Sim" },
      { type: "reply", displayText: "Não" },
      { type: "reply", displayText: "Falar com alguém" },
    ],
  });
  abertura = setOptionRoute(abertura, 0, { goTo: "b" });
  abertura = setOptionRoute(abertura, 1, { end: "close" });
  abertura = setOptionRoute(abertura, 2, { end: "handoff" });
  return [abertura, passo("b"), passo("b2", { triggerMode: "with_previous" }), passo("c")];
}

describe("opções e destinos", () => {
  it("numera só os botões de resposta com texto, como sai no WhatsApp", () => {
    const s = passo("x", { buttons: [{ type: "reply", displayText: "Sim" }, { type: "url", displayText: "Site", url: "https://exemplo.com" }, { type: "reply", displayText: "" }, { type: "reply", displayText: "Não" }] });
    expect(replyOptionsOf(s).map((o) => [o.number, o.label, o.buttonIndex])).toEqual([[1, "Sim", 0], [2, "Não", 3]]);
  });
  it("definir destino dá id ao botão e monta reply com número e texto", () => {
    const [a] = simNao();
    expect(a.buttons!.every((b) => b.id)).toBe(true);
    expect(a.reply!.options.map((o) => [o.number, o.label, o.goTo, o.end])).toEqual([
      [1, "Sim", "b", null],
      [2, "Não", null, "close"],
      [3, "Falar com alguém", null, "handoff"],
    ]);
    expect(routeOf(a, a.buttons![1].id)).toEqual({ end: "close" });
  });
  it("trocar o texto ou apagar um botão renumera e mantém o destino pelo id", () => {
    const [a] = simNao();
    const semNao = syncStepReply({ ...a, buttons: a.buttons!.filter((_, i) => i !== 1).map((b, i) => (i === 0 ? { ...b, displayText: "Quero" } : b)) });
    expect(semNao.reply!.options.map((o) => [o.number, o.label, o.goTo, o.end])).toEqual([
      [1, "Quero", "b", null],
      [2, "Falar com alguém", null, "handoff"],
    ]);
  });
  it("sem nenhum destino, o passo volta a ser linear (sem reply)", () => {
    const [a] = simNao();
    let s = setOptionRoute(a, 0, null);
    s = setOptionRoute(s, 1, null);
    s = setOptionRoute(s, 2, null);
    expect(s.reply).toBeUndefined();
  });
  it("cópia com ids novos leva os destinos junto", () => {
    const seq = simNao();
    const ids = new Map(seq.map((s) => [s.id, `novo-${s.id}`]));
    const copia = remapBranchTargets(seq.map((s) => ({ ...s, id: ids.get(s.id)! })), ids);
    expect(copia[0].reply!.options[0].goTo).toBe("novo-b");
  });
});

describe("o que impede os ramos (as mesmas recusas do servidor)", () => {
  it("jornada certa não tem problema", () => {
    const seq = simNao();
    expect(branchProblem(seq, seq[0])).toBeNull();
  });
  it("opção sem caminho, destino que sumiu, que vem antes ou que não espera resposta", () => {
    const seq = simNao();
    const semCaminho = { ...seq[0], reply: { ...seq[0].reply!, options: seq[0].reply!.options.map((o, i) => (i === 1 ? { ...o, end: null } : o)) } };
    expect(branchProblem(seq, semCaminho)).toMatch(/Opção 2 \(Não\) sem caminho/);
    expect(branchProblem(seq.filter((s) => s.id !== "b"), seq[0])).toMatch(/não existe mais/);
    const paraLink = setOptionRoute(seq[0], 0, { goTo: "b2" });
    expect(branchProblem(seq, paraLink)).toMatch(/espera a resposta/);
  });
  it("pergunta só com fins precisa de uma opção que leve a outra mensagem", () => {
    const seq = simNao();
    const soFins = setOptionRoute(seq[0], 0, { end: "close" });
    expect(branchProblem(seq, soFins)).toMatch(/Pelo menos uma opção/);
  });
});

describe("mapa em colunas", () => {
  it("campanha sem opções com destino: mapa reto de sempre", () => {
    expect(buildJourneyLayout([passo("a", { triggerMode: "immediate" }), passo("b")], { handoffEnabled: false })).toEqual({ branched: false });
  });
  it("tronco até a pergunta; uma coluna por opção com o trecho e o fim", () => {
    const layout = buildJourneyLayout(simNao(), { handoffEnabled: true });
    if (!layout.branched) throw new Error("devia ter ramos");
    expect(layout.askingId).toBe("a");
    expect(layout.trunk).toEqual([{ kind: "step", stepId: "a", edge: "sai primeiro" }]);
    expect(layout.branches.map((b) => b.label)).toEqual(["Respondeu 1 · Sim", "Respondeu 2 · Não", "Respondeu 3 · Falar com alguém"]);
    // Sim: b + b2 (junto), depois c (segue reto: c não é destino de ninguém), fim com bastão
    expect(layout.branches[0].items).toEqual([
      { kind: "step", stepId: "b", edge: null },
      { kind: "step", stepId: "b2", edge: "logo depois" },
      { kind: "step", stepId: "c", edge: "espera o lead responder" },
      { kind: "end", end: "bastao" },
    ]);
    expect(layout.branches[1].items).toEqual([{ kind: "end", end: "sem_interesse" }]);
    expect(layout.branches[2].items).toEqual([{ kind: "end", end: "bastao" }]);
    expect(layout.outside).toEqual([]);
  });
  it("o ramo para no começo de outro ramo; then encerra; mensagem que ninguém alcança fica de fora", () => {
    const seq = simNao();
    const a = setOptionRoute(seq[0], 1, { goTo: "c" });
    const c = { ...seq[3], then: "close" as const };
    const solta = passo("d");
    const layout = buildJourneyLayout([a, seq[1], seq[2], c, solta], { handoffEnabled: false });
    if (!layout.branched) throw new Error("devia ter ramos");
    expect(layout.branches[0].items.at(-1)).toEqual({ kind: "end", end: "fim" });
    expect(layout.branches[1].items).toEqual([{ kind: "step", stepId: "c", edge: null }, { kind: "end", end: "encerra" }]);
    expect(layout.outside).toEqual(["d"]);
  });
});

describe("sem resposta em N dias (R4)", () => {
  it("prazo vira a última coluna com o lembrete e o fim dele", () => {
    const seq = simNao();
    const a = setReplyTimeout(seq[0], { days: 3, route: { goTo: "c" } });
    const layout = buildJourneyLayout([a, seq[1], seq[2], { ...seq[3], then: "close" as const }], { handoffEnabled: false });
    if (!layout.branched) throw new Error("devia ter ramos");
    const ultima = layout.branches.at(-1)!;
    expect(ultima.label).toBe("Sem resposta em 3 dias");
    expect(ultima.items).toEqual([{ kind: "step", stepId: "c", edge: null }, { kind: "end", end: "encerra" }]);
    // c agora é começo de ramo: o ramo Sim para antes dele
    expect(layout.branches[0].items.at(-1)).toEqual({ kind: "end", end: "fim" });
  });
  it("prazo inválido ou lembrete que não espera resposta são recusados; tirar o prazo volta ao que era", () => {
    const seq = simNao();
    expect(branchProblem(seq, setReplyTimeout(seq[0], { days: 9, route: { end: "close" } }))).toMatch(/1 a 6 dias/);
    expect(branchProblem(seq, setReplyTimeout(seq[0], { days: 3, route: { goTo: "b2" } }))).toMatch(/espera a resposta/);
    const semPrazo = setReplyTimeout(setReplyTimeout(seq[0], { days: 2, route: { end: "close" } }), null);
    expect(semPrazo.reply!.timeout).toBeNull();
    expect(branchProblem(seq, semPrazo)).toBeNull();
  });
});

describe("passo de áudio na Jornada", () => {
  it("sem arquivo, o ponto pede o áudio; com arquivo, mostra o nome", async () => {
    const { stepProblem, stepSummary } = await import("@/lib/journey");
    const vazio = passo("au", { type: "audio", audio: null } as Partial<S>);
    expect(stepProblem(vazio)).toBe("Falta escolher o áudio");
    const cheio = passo("au", { type: "audio", audio: { name: "recado.opus", type: "audio/ogg", size: 10, dataUrl: "data:audio/ogg;base64,AA" } } as Partial<S>);
    expect(stepProblem(cheio)).toBeNull();
    expect(stepSummary(cheio)).toBe("Áudio: recado.opus");
  });
});
