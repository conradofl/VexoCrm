import type { CampaignSequenceStep } from "@/hooks/useCampanhas";
import type { StepActionButton } from "@/lib/leadImports/spreadsheet";

type SequenceStep = CampaignSequenceStep & { buttons?: StepActionButton[] };

/**
 * Pontos da Jornada. A ordem é a do caminho que o motor roda: quem recebe, as mensagens em sequência
 * (com "espera a resposta" antes de cada passo com gatilho after_reply), quem atende a resposta, o bastão
 * e quando começa. O motor não ramifica por opção de resposta, então o mapa também não: as opções
 * aparecem dentro da mensagem que as oferece.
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
  return step.text?.trim() || "";
}

/** O que falta para o passo sair. Vazio quando está pronto. */
export function stepProblem(step: SequenceStep): string | null {
  if (step.enabled === false) return null;
  if (step.type === "text" && !step.text?.trim()) return "Mensagem vazia";
  if (step.type === "image" && !step.image) return "Falta escolher a imagem";
  if (step.type === "link" && !step.linkUrl?.trim()) return "Falta o endereço do link";
  return null;
}

export function nodeKey(node: JourneyNode) {
  return node.kind === "passo" ? `passo:${node.stepId}` : node.kind;
}
