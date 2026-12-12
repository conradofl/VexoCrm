import type { CampaignSequenceStep } from "@/hooks/useCampanhas";
import type { StepActionButton } from "@/lib/leadImports/spreadsheet";

type SequenceStep = CampaignSequenceStep & { buttons?: StepActionButton[] };

/**
 * Pontos da Jornada. A ordem é a do caminho que o motor roda: quem recebe, as mensagens em sequência
 * (com "espera a resposta" antes de cada passo com gatilho after_reply), quem atende a resposta, o bastão
 * e quando começa. Mensagem com opções que levam a caminhos (step.reply, Jornada R3/R6) abre o mapa em
 * colunas, uma por resposta, igual ao motor (backend/src/campaign/replyBranch.js).
 */
export type JourneyNode =
  | { kind: "publico" }
  | { kind: "passo"; stepId: string }
  | { kind: "resposta" }
  | { kind: "bastao" }
  | { kind: "ritmo" }
  | { kind: "inicio" };

export function stepSummary(step: SequenceStep) {
  if (step.type === "image") return step.text?.trim() || (step.image ? "Imagem sem legenda" : "");
  if (step.type === "link") return step.linkUrl?.trim() || "";
  if (step.type === "audio") return step.audio ? `Áudio: ${step.audio.name}` : "";
  return step.text?.trim() || "";
}

/** O que falta para o passo sair. Vazio quando está pronto. */
export function stepProblem(step: SequenceStep): string | null {
  if (step.enabled === false) return null;
  if (step.type === "text" && !step.text?.trim()) return "Mensagem vazia";
  if (step.type === "image" && !step.image) return "Falta escolher a imagem";
  if (step.type === "link" && !step.linkUrl?.trim()) return "Falta o endereço do link";
  if (step.type === "audio" && !step.audio) return "Falta escolher o áudio";
  return null;
}

export function nodeKey(node: JourneyNode) {
  return node.kind === "passo" ? `passo:${node.stepId}` : node.kind;
}

// ---------------------------------------------------------------------------------------------------------------------
// Ramos por resposta (Jornada R6). Mesmas regras do motor (backend/src/campaign/replyBranch.js e
// campaign-outbound.js validateStepBranching): a opção vive no botão de resposta (o número é a posição entre os botões
// de resposta com texto, igual ao texto "1. Sim" que sai no WhatsApp) e o destino vive em step.reply.options pelo id.

export type BranchRoute = { goTo: string } | { end: "close" | "handoff" } | null;

function optionLabel(btn: StepActionButton) {
  return (btn.displayText || "").trim();
}

export function makeOptionId() {
  return `opt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Botões de resposta com texto, numerados como saem no WhatsApp ("1. Sim", "2. Não"). */
export function replyOptionsOf(step: SequenceStep) {
  return (step.buttons || [])
    .map((btn, buttonIndex) => ({ btn, buttonIndex }))
    .filter(({ btn }) => btn.type === "reply" && optionLabel(btn))
    .map((o, i) => ({ ...o, number: i + 1, label: optionLabel(o.btn) }));
}

export function routeOf(step: SequenceStep, buttonId: string | undefined): BranchRoute {
  if (!buttonId) return null;
  const opt = step.reply?.options?.find((o) => o.id === buttonId);
  if (!opt) return null;
  if (opt.goTo) return { goTo: opt.goTo };
  if (opt.end === "close" || opt.end === "handoff") return { end: opt.end };
  return null;
}

/**
 * Remonta step.reply a partir dos botões (texto e número em dia) guardando o destino de cada opção pelo id do botão.
 * Nenhuma opção com destino: o passo volta a ser linear (sem reply), exatamente como as campanhas antigas.
 */
export function syncStepReply<T extends SequenceStep>(step: T): T {
  const prev = step.reply?.options || [];
  const options = replyOptionsOf(step)
    .filter(({ btn }) => Boolean(btn.id))
    .map(({ btn, number, label }) => {
      const old = prev.find((o) => o.id === btn.id);
      return { id: btn.id as string, number, label, aliases: old?.aliases || [], goTo: old?.goTo || null, end: old?.end || null };
    });
  const next = { ...step };
  if (!options.some((o) => o.goTo || o.end)) {
    delete (next as SequenceStep).reply;
    return next;
  }
  (next as SequenceStep).reply = { options, other: "agent", timeout: step.reply?.timeout ?? null };
  return next;
}

/** Define para onde a opção (botão) leva. Dá id ao botão se ele ainda não tiver. */
export function setOptionRoute<T extends SequenceStep>(step: T, buttonIndex: number, route: BranchRoute): T {
  const buttons = [...(step.buttons || [])];
  const btn = buttons[buttonIndex];
  if (!btn) return step;
  const id = btn.id || makeOptionId();
  buttons[buttonIndex] = { ...btn, id };
  const others = (step.reply?.options || []).filter((o) => o.id !== id);
  const mine = {
    id,
    number: 0,
    label: optionLabel(btn),
    aliases: [],
    goTo: route && "goTo" in route ? route.goTo : null,
    end: route && "end" in route ? route.end : null,
  };
  return syncStepReply({ ...step, buttons, reply: { options: [...others, mine], other: "agent", timeout: step.reply?.timeout ?? null } });
}

/** "Sem resposta em N dias" da pergunta (Jornada R4). null tira o prazo. Só vale com opções que levam a caminhos. */
export function setReplyTimeout<T extends SequenceStep>(step: T, timeout: { days: number; route: BranchRoute } | null): T {
  if (!step.reply) return step;
  const t =
    timeout && timeout.route
      ? {
          days: timeout.days,
          goTo: "goTo" in timeout.route ? timeout.route.goTo : null,
          end: "end" in timeout.route ? timeout.route.end : null,
        }
      : null;
  return { ...step, reply: { ...step.reply, timeout: t } };
}

/** Passos copiados com ids novos: os destinos das opções acompanham. */
export function remapBranchTargets<T extends SequenceStep>(steps: T[], idMap: Map<string, string>): T[] {
  const map = (id?: string | null) => (id && idMap.has(id) ? (idMap.get(id) as string) : id || null);
  return steps.map((step) =>
    step.reply
      ? {
          ...step,
          reply: {
            ...step.reply,
            options: step.reply.options.map((o) => ({ ...o, goTo: map(o.goTo) })),
            timeout: step.reply.timeout ? { ...step.reply.timeout, goTo: map(step.reply.timeout.goTo) } : step.reply.timeout ?? null,
          },
        }
      : step
  );
}

/**
 * O lead lê as opções deste passo? Elas aparecem como botões de resposta (que saem escritos "1. Sim") ou já vêm
 * escritas no próprio texto, como a campanha montada pelo Vex ("Pergunta\n\n1. Sim\n2. Não", sem botões).
 * Passo sem opções conta como visível.
 */
export function replyVisibleToLead(step?: SequenceStep): boolean {
  const options = step?.reply?.options || [];
  if (options.length === 0) return true;
  if (replyOptionsOf(step as SequenceStep).length > 0) return true;
  const text = step?.text || "";
  return options.every((o) => new RegExp(`(^|\\n)\\s*${Number(o.number)}\\s*[.)\\-:]`).test(text));
}

/**
 * Tira as opções que o lead não lê. Acontece quando o texto que as escrevia é apagado (ex.: a legenda da imagem do
 * Vex virou "sem legenda"): as opções ficavam guardadas no passo, sem aparecer no editor, e o motor e a Jornada
 * tratavam aquele passo como a pergunta. Resultado: a pergunta de verdade ia para "Fora do caminho".
 */
export function dropHiddenReply<T extends SequenceStep>(step: T): T {
  if (replyVisibleToLead(step)) return step;
  const next = { ...step };
  delete (next as SequenceStep).reply;
  return next;
}

function hasOptions(step?: SequenceStep) {
  return Boolean(step?.reply?.options?.length) && replyVisibleToLead(step);
}

export function sequenceHasBranches(steps: SequenceStep[]) {
  return steps.some((s) => s.enabled !== false && hasOptions(s));
}

/** O que impede os ramos deste passo de valer (as mesmas recusas do servidor), ou null. */
export function branchProblem(steps: SequenceStep[], step: SequenceStep): string | null {
  if (step.enabled === false || !hasOptions(step)) return null;
  const enabled = steps.filter((s) => s.enabled !== false);
  const pos = new Map(enabled.map((s, i) => [s.id, i]));
  const here = pos.get(step.id) ?? -1;
  for (const o of step.reply!.options) {
    if (!o.goTo && !o.end) return `Opção ${o.number} (${o.label}) sem caminho`;
    if (o.goTo) {
      const at = pos.get(o.goTo);
      if (at === undefined) return `Opção ${o.number} leva a uma mensagem que não existe mais`;
      if (at <= here) return `Opção ${o.number} precisa levar a uma mensagem que vem depois`;
      if (enabled[at].triggerMode !== "after_reply") return `Opção ${o.number} precisa levar a uma mensagem que espera a resposta`;
    }
  }
  if (!step.reply!.options.some((o) => o.goTo)) return "Pelo menos uma opção precisa levar a outra mensagem";
  const t = step.reply!.timeout;
  if (t) {
    if (!(t.days >= 1 && t.days <= 6)) return "O prazo sem resposta precisa ser de 1 a 6 dias";
    if (!t.goTo && !t.end) return "Escolha o que acontece com quem não responder";
    if (t.goTo) {
      const at = pos.get(t.goTo);
      if (at === undefined) return "O lembrete leva a uma mensagem que não existe mais";
      if (at <= here) return "O lembrete precisa ser uma mensagem que vem depois";
      if (enabled[at].triggerMode !== "after_reply") return "O lembrete precisa ser uma mensagem que espera a resposta";
    }
  }
  return null;
}

export type BranchItem =
  | { kind: "step"; stepId: string; edge: string | null }
  | { kind: "ask"; stepId: string }
  | { kind: "end"; end: "sem_interesse" | "encerra" | "bastao" | "fim" };

export interface JourneyBranch {
  key: string;
  label: string;
  /** O que o motor grava em branch_taken para quem foi por aqui (texto da opção, ou "Sem resposta"). */
  taken?: string;
  items: BranchItem[];
}

export type JourneyLayout =
  | { branched: false }
  | { branched: true; trunk: BranchItem[]; askingId: string; branches: JourneyBranch[]; outside: string[] };

/**
 * O mapa em colunas, a partir das mesmas regras do motor: o tronco vai da abertura até a primeira mensagem com
 * opções; cada opção vira uma coluna com o trecho para onde ela leva (segue reto enquanto o próximo trecho não for
 * começo de outro ramo) e o fim dele. Mensagens que nenhum caminho alcança ficam em `outside`.
 */
export function buildJourneyLayout(steps: SequenceStep[], opts: { handoffEnabled: boolean }): JourneyLayout {
  const enabled = steps.filter((s) => s.enabled !== false).map(dropHiddenReply);
  if (!sequenceHasBranches(enabled)) return { branched: false };
  const targets = new Set<string>();
  enabled.forEach((s) => {
    s.reply?.options?.forEach((o) => o.goTo && targets.add(o.goTo));
    if (s.reply?.timeout?.goTo) targets.add(s.reply.timeout.goTo);
  });
  const index = new Map(enabled.map((s, i) => [s.id, i]));
  const used = new Set<string>();
  const finish = (): BranchItem => ({ kind: "end", end: opts.handoffEnabled ? "bastao" : "fim" });

  const segEnd = (start: number) => {
    let end = start;
    for (let i = start + 1; i < enabled.length && enabled[i].triggerMode !== "after_reply"; i += 1) end = i;
    return end;
  };
  // Anda a partir de um trecho; para na primeira pergunta (devolve o id dela) ou num fim.
  const walk = (start: number, firstEdge: string | null, stopAtAsk: boolean): { items: BranchItem[]; askingId: string | null } => {
    const items: BranchItem[] = [];
    let i = start;
    let edge = firstEdge;
    for (let guard = 0; guard < enabled.length + 1; guard += 1) {
      const end = segEnd(i);
      let askingId: string | null = null;
      for (let k = i; k <= end; k += 1) {
        used.add(enabled[k].id);
        items.push({ kind: "step", stepId: enabled[k].id, edge: k === i ? edge : "logo depois" });
        if (hasOptions(enabled[k])) askingId = enabled[k].id;
      }
      if (askingId) {
        if (!stopAtAsk) items.push({ kind: "ask", stepId: askingId });
        return { items, askingId };
      }
      const then = enabled[i].then;
      if (then === "close") return { items: [...items, { kind: "end", end: "encerra" }], askingId: null };
      if (then === "handoff") return { items: [...items, { kind: "end", end: "bastao" }], askingId: null };
      const next = end + 1;
      if (next < enabled.length && !targets.has(enabled[next].id) && !used.has(enabled[next].id)) {
        i = next;
        edge = "espera o lead responder";
        continue;
      }
      return { items: [...items, finish()], askingId: null };
    }
    return { items, askingId: null };
  };

  const trunk = walk(0, "sai primeiro", true);
  if (!trunk.askingId) return { branched: false };
  const asking = enabled[index.get(trunk.askingId) as number];
  const branches: JourneyBranch[] = asking.reply!.options.map((o) => {
    const label = `Respondeu ${o.number} · ${o.label || "…"}`;
    const taken = o.label || o.id;
    if (o.goTo && index.has(o.goTo)) {
      return { key: o.id, label, taken, items: walk(index.get(o.goTo) as number, null, false).items };
    }
    if (o.end === "close") return { key: o.id, label, taken, items: [{ kind: "end", end: "sem_interesse" }] };
    if (o.end === "handoff") return { key: o.id, label, taken, items: [{ kind: "end", end: "bastao" }] };
    return { key: o.id, label, taken, items: [] };
  });
  // "Sem resposta em N dias" (R4) vira a última coluna, como no protótipo.
  const t = asking.reply!.timeout;
  if (t && (t.goTo || t.end)) {
    const label = `Sem resposta em ${t.days} ${t.days === 1 ? "dia" : "dias"}`;
    const items: BranchItem[] =
      t.goTo && index.has(t.goTo)
        ? walk(index.get(t.goTo) as number, null, false).items
        : [{ kind: "end", end: t.end === "handoff" ? "bastao" : "encerra" }];
    branches.push({ key: "sem_resposta", label, taken: "Sem resposta", items });
  }
  const outside = steps.filter((s) => !used.has(s.id)).map((s) => s.id);
  return { branched: true, trunk: trunk.items, askingId: asking.id, branches, outside };
}
