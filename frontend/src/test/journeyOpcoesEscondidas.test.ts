// Opções que o lead não lê (12/12/2026, campanha de enquete da Tinge). O Vex montou a imagem com a pergunta e as opções
// escritas na legenda ("1. ... 2. ... 3. ...") e guardou os caminhos em step.reply, sem botões. Depois a legenda foi
// apagada (imagem sem legenda) e a pergunta virou uma mensagem nova com botões. As opções antigas continuaram guardadas
// na imagem, invisíveis no editor: a Jornada (e o motor) tratavam a imagem como a pergunta e a mensagem nova ia para
// "Fora do caminho". Nomes fictícios.
import { describe, expect, it } from "vitest";
import { buildJourneyLayout, dropHiddenReply, replyVisibleToLead } from "@/lib/journey";
import { normalizeCampaignSequence } from "@/lib/leadImports/spreadsheet";

type S = Parameters<typeof dropHiddenReply>[0];
const opcoes = (prefixo: string) => [
  { id: `${prefixo}-1`, number: 1, label: "Busca em casa", aliases: [], goTo: "coleta", end: null },
  { id: `${prefixo}-2`, number: 2, label: "Levo na loja", aliases: [], goTo: "loja", end: null },
  { id: `${prefixo}-3`, number: 3, label: "Tenho dúvida", aliases: [], goTo: "duvida", end: null },
];
const passo = (id: string, extra: Partial<S> = {}): S => ({
  id, type: "text", order: 1, text: `texto ${id}`, enabled: true, delayAfterSeconds: 3, triggerMode: "after_reply", buttons: [], ...extra,
}) as S;
const botoes = (prefixo: string) => opcoes(prefixo).map((o) => ({ id: o.id, type: "reply" as const, displayText: o.label, label: o.label, replyText: o.label, value: "", url: "" }));

// Como estava na tela do print: abertura, imagem "logo depois" com as opções escondidas, pergunta "após resposta".
function campanhaDoPrint(): S[] {
  return [
    passo("abre", { triggerMode: "immediate", then: "wait" } as Partial<S>),
    passo("foto", { type: "image", text: "", image: { name: "foto.jpg" } as any, triggerMode: "with_previous", reply: { options: opcoes("foto"), other: "agent", timeout: null } } as Partial<S>),
    passo("pergunta", { text: "Como fica mais fácil pra você?", buttons: botoes("perg"), reply: { options: opcoes("perg"), other: "agent", timeout: null } } as Partial<S>),
    passo("coleta", { then: "handoff" } as Partial<S>),
    passo("loja", { then: "handoff" } as Partial<S>),
    passo("duvida", { then: "handoff" } as Partial<S>),
  ];
}

describe("opções que o lead não lê", () => {
  it("imagem sem legenda e sem botões, com opções guardadas: não conta como pergunta", () => {
    const [, foto] = campanhaDoPrint();
    expect(replyVisibleToLead(foto)).toBe(false);
    expect(dropHiddenReply(foto).reply).toBeUndefined();
  });

  it("a Jornada põe a pergunta de verdade no caminho, depois da espera, e nada fica fora do caminho", () => {
    const layout = buildJourneyLayout(campanhaDoPrint(), { handoffEnabled: true });
    expect(layout.branched).toBe(true);
    if (!layout.branched) return;
    expect(layout.askingId).toBe("pergunta");
    expect(layout.trunk).toEqual([
      { kind: "step", stepId: "abre", edge: "sai primeiro" },
      { kind: "step", stepId: "foto", edge: "logo depois" },
      { kind: "step", stepId: "pergunta", edge: "espera o lead responder" },
    ]);
    expect(layout.branches.map((b) => b.items[0])).toEqual([
      { kind: "step", stepId: "coleta", edge: null },
      { kind: "step", stepId: "loja", edge: null },
      { kind: "step", stepId: "duvida", edge: null },
    ]);
    expect(layout.outside).toEqual([]);
  });

  it("campanha do Vex com as opções escritas no texto (sem botões) continua valendo", () => {
    const vex = passo("abre", {
      triggerMode: "immediate",
      text: "Qual prefere?\n\n1. Busca em casa\n2. Levo na loja\n3. Tenho dúvida",
      reply: { options: opcoes("vex"), other: "agent", timeout: null },
    } as Partial<S>);
    expect(replyVisibleToLead(vex)).toBe(true);
    expect(dropHiddenReply(vex)).toBe(vex);
  });

  it("passo com botões de resposta continua valendo", () => {
    const p = campanhaDoPrint()[2];
    expect(replyVisibleToLead(p)).toBe(true);
    expect(dropHiddenReply(p)).toBe(p);
  });

  it("ao abrir a campanha salva, as opções escondidas saem (e o salvar seguinte grava sem elas)", () => {
    const seq = normalizeCampaignSequence({ sequence: campanhaDoPrint() } as any);
    expect(seq.find((s) => s.id === "foto")?.reply).toBeUndefined();
    expect(seq.find((s) => s.id === "pergunta")?.reply?.options).toHaveLength(3);
  });
});
