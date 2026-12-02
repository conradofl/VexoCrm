import type { Campaign, CampaignDispatch } from "@/hooks/useCampanhas";

// O estado que "Campanhas Configuradas" mostra tem de ser o mesmo de "Acompanhar Disparos" (02/12/2026: a GD 1
// aparecia Ativa numa aba e Pausada na outra). A campanha antiga ficou "active" no banco com todos os lotes pausados,
// porque pausar só mexia nos lotes. Daqui em diante pausar muda a campanha também; para as antigas, a tela lê os lotes.

const LOTE_VIVO = new Set(["scheduled", "running", "processing", "draft", "interrupted"]);

export function effectiveCampaignStatus(c: Campaign, dispatches: CampaignDispatch[] | undefined): Campaign["status"] {
  if (c.status !== "active") return c.status;
  const lotes = (dispatches ?? []).filter((d) => d.campaign_id === c.id);
  if (lotes.length === 0) return c.status;
  const temVivo = lotes.some((d) => LOTE_VIVO.has(String(d.status)));
  const temPausado = lotes.some((d) => String(d.status) === "paused");
  if (!temVivo && temPausado) return "paused";
  return c.status;
}

/** Quais botões de estado a campanha mostra. */
export function campaignStateActions(status: Campaign["status"]): { pause: boolean; resume: boolean; end: boolean } {
  const encerrada = status === "cancelled" || status === "sent" || status === "failed";
  return {
    pause: status === "active" || status === "scheduled" || status === "processing",
    resume: status === "paused",
    end: !encerrada && status !== "draft",
  };
}
