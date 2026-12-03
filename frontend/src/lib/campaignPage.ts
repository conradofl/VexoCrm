import { CAMPAIGN_STATUS_LABELS, type Campaign, type CampaignRecipientItem, type DispatchSummaryCampaign, type DispatchSummaryBatch } from "@/hooks/useCampanhas";
import { describeDispatchStop } from "@/components/campaigns/DispatchStopReason";

/**
 * Página da campanha (Gerenciar). Uma fonte só para os números: a lista de destinatários da campanha
 * (GET /api/campaigns/:id/recipients), que conta cada pessoa uma vez. Antes, a mesma campanha mostrava
 * "2538 leads em 90 lotes" (soma de lotes), "9758 · 369 lotes" (soma de lotes, cancelados inclusive) e
 * "2579 alvos" (pessoas). Só o terceiro é gente. Aqui:
 *   total = enviados + na fila + não vão receber
 * e "responderam" é parte dos enviados. Pulado ("já recebeu") NÃO conta como na fila: ele não vai receber.
 */

export interface CampaignPeopleSummary {
  total: number;
  enviados: number;
  responderam: number;
  naFila: number;
  naoVaoReceber: number;
  motivos: { texto: string; quantidade: number }[];
}

export type PersonGroup = "respondeu" | "enviado" | "fila" | "fora";

const FORA = new Set(["failed", "invalid_number", "skipped", "opted_out"]);
const FILA = new Set(["pending", "claimed"]);

export function personGroup(item: Pick<CampaignRecipientItem, "status" | "replied">): PersonGroup {
  if (item.status === "sent") return item.replied ? "respondeu" : "enviado";
  if (FORA.has(item.status)) return "fora";
  if (FILA.has(item.status)) return "fila";
  // Status novo que a tela não conhece: fica na fila, que é o que não aconteceu ainda.
  return "fila";
}

/** Motivo em português de gente. O texto técnico do motor vira uma frase curta; o resto passa como veio. */
export function plainReason(raw: string | null | undefined, statusLabel?: string | null): string {
  const t = (raw || "").trim();
  if (!t) {
    if (statusLabel === "Número inválido") return "Número sem WhatsApp";
    if (statusLabel === "Pulado") return "Pulado pelo sistema";
    return statusLabel || "Sem motivo registrado";
  }
  if (/HTTP 40[13]|token de autentica|unauthorized/i.test(t)) return "O chip recusou o envio (conexão com o WhatsApp precisa ser refeita)";
  const outra = t.match(/J[áa] recebeu a campanha\s+"([^"]+)"/i);
  if (outra) return `Já recebeu a campanha "${outra[1]}"`;
  if (/j[áa] recebeu em outro lote/i.test(t)) return "Já recebeu esta campanha";
  if (/limpeza antes do envio|n[ãa]o existe no whatsapp|sem whatsapp|exists.?false/i.test(t)) return "Número sem WhatsApp";
  if (/opt.?out|pediu para (sair|n[ãa]o receber)/i.test(t)) return "Pediu para não receber mais";
  if (/inv[áa]lido|rejeitado/i.test(t)) return "Número inválido";
  if (/desconectad|connection closed|instance.*(not found|404)/i.test(t)) return "O chip estava desconectado na hora do envio";
  if (/timeout|tempo limite/i.test(t)) return "O WhatsApp demorou a responder e o envio não saiu";
  const primeira = t.split(/(?<=[.;])\s+/)[0].replace(/[.;]$/, "");
  return primeira.length > 110 ? `${primeira.slice(0, 107)}…` : primeira;
}

export function summarizePeople(items: CampaignRecipientItem[]): CampaignPeopleSummary {
  let enviados = 0;
  let responderam = 0;
  let naFila = 0;
  let naoVaoReceber = 0;
  const motivos = new Map<string, number>();
  for (const item of items) {
    const grupo = personGroup(item);
    if (grupo === "respondeu") {
      enviados += 1;
      responderam += 1;
    } else if (grupo === "enviado") enviados += 1;
    else if (grupo === "fila") naFila += 1;
    else {
      naoVaoReceber += 1;
      const texto = plainReason(item.failureReason, item.statusLabel);
      motivos.set(texto, (motivos.get(texto) || 0) + 1);
    }
  }
  return {
    total: items.length,
    enviados,
    responderam,
    naFila,
    naoVaoReceber,
    motivos: [...motivos.entries()].map(([texto, quantidade]) => ({ texto, quantidade })).sort((a, b) => b.quantidade - a.quantidade),
  };
}

export type Tone = "ok" | "warn" | "bad" | "info" | "idle";
export type PrimaryAction = "retomar" | "trocar_chip" | "disparar_agora" | null;

export interface CampaignHeadline {
  tone: Tone;
  title: string;
  why: string;
  action: PrimaryAction;
  actionLabel: string | null;
}

/** O lote que explica o estado da campanha: enviando > parado com motivo > agendado > o mais recente. */
export function relevantBatch(batches: DispatchSummaryBatch[]): DispatchSummaryBatch | null {
  if (!batches.length) return null;
  const by = (st: string[]) => batches.find((b) => st.includes(b.status) && (b.errorMessage || b.status === "running"));
  return (
    batches.find((b) => b.status === "running") ||
    by(["paused", "interrupted", "failed"]) ||
    batches.find((b) => b.status === "scheduled") ||
    batches.find((b) => ["paused", "interrupted"].includes(b.status)) ||
    batches[0]
  );
}

function hora(iso: string | null | undefined) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function dataHora(iso: string | null | undefined) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${hora(iso)}`;
}

/**
 * Faixa do topo: o que está acontecendo e por quê, com no máximo um botão que resolve. O texto do motivo é o
 * mesmo que o motor grava no lote (describeDispatchStop); aqui só escolhemos o título e o tom.
 */
export function campaignHeadline(c: DispatchSummaryCampaign): CampaignHeadline {
  if (c.archivedAt) {
    return { tone: "idle", title: "Na lixeira", why: "Nada sai desta campanha. Restaure para voltar a usar.", action: null, actionLabel: null };
  }
  if (c.queueBlock) {
    return {
      tone: "bad",
      title: c.queueBlock.chipName ? `Parada: o chip ${c.queueBlock.chipName} está fora do ar` : "Parada: chip fora do ar",
      why: c.queueBlock.message,
      action: "trocar_chip",
      actionLabel: "Trocar chip",
    };
  }
  if (c.loteCount === 0 && c.batches.length === 0) {
    return {
      tone: "idle",
      title: c.statusLabel === CAMPAIGN_STATUS_LABELS.draft ? "Rascunho" : "Sem envio ainda",
      why: "Esta campanha ainda não tem lote de envio. Abra em Editar para escolher quem recebe e disparar.",
      action: null,
      actionLabel: null,
    };
  }
  const lote = relevantBatch(c.batches);
  const motivo = lote ? describeDispatchStop(lote.status, lote.errorMessage) : null;
  const m = (motivo || "").toLowerCase();

  if (c.status === "enviando") {
    const proximo = hora(c.nextSendAt);
    const fim = c.eta?.label ? ` Término previsto: ${c.eta.label}.` : "";
    return {
      tone: "ok",
      title: "Enviando agora",
      why: `${proximo ? `Próximo envio às ${proximo}${c.chipName ? ` pelo ${c.chipName}` : ""}.` : "Enviando."}${fim}`,
      action: null,
      actionLabel: null,
    };
  }
  if (c.status === "agendada" || c.status === "aguardando_disparo") {
    const quando = dataHora(c.nextScheduledAt);
    return {
      tone: "info",
      title: c.status === "agendada" ? "Agendada" : "Esperando para começar",
      why: motivo || (quando ? `Começa em ${quando}${c.chipName ? ` pelo ${c.chipName}` : ""}.` : "Esperando o próximo horário de envio."),
      action: "disparar_agora",
      actionLabel: "Disparar agora",
    };
  }
  if (c.status === "pausada") {
    if (m.includes("cota")) {
      return { tone: "warn", title: "Parou por hoje: o chip chegou no limite do dia", why: motivo!, action: null, actionLabel: null };
    }
    if (m.includes("janela")) {
      return { tone: "info", title: "Esperando o horário de envio", why: motivo!, action: null, actionLabel: null };
    }
    if (/desconect|nenhum chip|chip .*n[ãa]o encontrado|token|recus/.test(m)) {
      return { tone: "bad", title: "Parada: problema no chip", why: motivo!, action: "trocar_chip", actionLabel: "Trocar chip" };
    }
    if (m.includes("pela equipe") || m.includes("manualmente")) {
      return { tone: "idle", title: "Pausada pela equipe", why: motivo!, action: "retomar", actionLabel: "Retomar" };
    }
    return { tone: "warn", title: "Pausada", why: motivo || "Parada sem motivo registrado.", action: "retomar", actionLabel: "Retomar" };
  }
  if (c.status === "concluida") {
    return { tone: "idle", title: "Concluída", why: "Todos os lotes terminaram.", action: null, actionLabel: null };
  }
  if (c.status === "cancelada") {
    return { tone: "idle", title: "Encerrada", why: motivo || "Encerrada pela equipe. Nada mais sai desta campanha.", action: null, actionLabel: null };
  }
  return { tone: "idle", title: c.statusLabel || "Sem envio", why: motivo || "Sem lote para enviar.", action: null, actionLabel: null };
}

export interface TimelineEvent {
  at: string;
  label: string;
  tone: Tone;
}

function mesmoDia(iso: string, now: Date) {
  const d = new Date(iso);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/** "O que aconteceu hoje": envios do dia, cada resposta do dia e o estado de agora. Sem endpoint de eventos, monta do que existe. */
export function todayTimeline(items: CampaignRecipientItem[], headline: CampaignHeadline, now: Date = new Date()): TimelineEvent[] {
  const enviadosHoje = items.filter((i) => i.sentAt && mesmoDia(i.sentAt, now)).map((i) => i.sentAt!).sort();
  const respostasHoje = items
    .filter((i) => i.repliedAt && mesmoDia(i.repliedAt, now))
    .sort((a, b) => (a.repliedAt! < b.repliedAt! ? -1 : 1));
  const eventos: TimelineEvent[] = [];
  if (enviadosHoje.length) {
    const primeiro = hora(enviadosHoje[0]);
    const ultimo = hora(enviadosHoje[enviadosHoje.length - 1]);
    eventos.push({
      at: primeiro || "",
      label: enviadosHoje.length === 1 ? `1 mensagem enviada` : `${enviadosHoje.length} mensagens enviadas, a última às ${ultimo}`,
      tone: "info",
    });
  }
  for (const r of respostasHoje.slice(-6)) {
    const texto = (r.lastInboundText || "").trim();
    eventos.push({
      at: hora(r.repliedAt) || "",
      label: `${r.nome || r.telefone} respondeu${texto ? `: "${texto.length > 60 ? `${texto.slice(0, 57)}…` : texto}"` : ""}`,
      tone: "ok",
    });
  }
  if (respostasHoje.length > 6) {
    eventos.push({ at: "", label: `e mais ${respostasHoje.length - 6} respostas hoje`, tone: "ok" });
  }
  eventos.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  eventos.push({ at: "agora", label: `${headline.title}. ${headline.why}`, tone: headline.tone });
  return eventos;
}

/**
 * Campanha sem lote (rascunho, ou criada e nunca disparada) não aparece no resumo de lotes. A lista de Campanhas
 * antiga mostrava todas; a nova também: estas entram com a conta zerada e o estado "Rascunho"/"Sem envio ainda".
 */
export function campaignWithoutBatches(c: Campaign): DispatchSummaryCampaign {
  return {
    campaignId: c.id,
    campaignName: c.name,
    archivedAt: c.archived_at,
    chipName: c.chip_name ?? null,
    loteCount: 0,
    leadsTotal: 0,
    leadsPending: 0,
    sentTotal: 0,
    failedTotal: 0,
    repliedCount: 0,
    status: c.archived_at ? "arquivada" : "aguardando_disparo",
    statusLabel: c.archived_at ? "Na Lixeira" : CAMPAIGN_STATUS_LABELS[c.status] || "Sem envio",
    nextScheduledAt: c.scheduled_for,
    eta: null,
    nextSendAt: null,
    leadsActionable: { pause: 0, resume: 0, cancel: 0 },
    batches: [],
    queueBlock: null,
  };
}

/** Junta o resumo de lotes com as campanhas que ainda não têm lote, sem repetir. */
export function mergeCampaignLists(
  scope: "active" | "ended" | "trashed",
  summary: DispatchSummaryCampaign[],
  allSummaryIds: Set<string>,
  campaigns: Campaign[]
): DispatchSummaryCampaign[] {
  const semLote = campaigns.filter((c) => !allSummaryIds.has(c.id));
  const extras = semLote.filter((c) => {
    if (scope === "trashed") return Boolean(c.archived_at);
    if (c.archived_at) return false;
    const encerrada = c.status === "cancelled" || c.status === "sent" || c.status === "failed";
    return scope === "ended" ? encerrada : !encerrada;
  });
  return [...summary, ...extras.map(campaignWithoutBatches)];
}

/** Números da campanha para cartão e lista: por PESSOA quando o servidor manda; senão, os dos lotes (servidor antigo). */
export function campaignPeopleNumbers(c: Pick<DispatchSummaryCampaign, "pessoas" | "sentTotal" | "repliedCount" | "failedTotal">) {
  if (c.pessoas) return { enviados: c.pessoas.receberam, responderam: c.pessoas.responderam, falharam: c.pessoas.falharam };
  return { enviados: c.sentTotal, responderam: c.repliedCount, falharam: c.failedTotal };
}
