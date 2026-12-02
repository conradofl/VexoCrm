// 02/12/2026 (GD 1): "Campanhas Configuradas" mostrava Ativa e "Acompanhar Disparos" mostrava Pausada para a mesma
// campanha, e a lista só deixava excluir. Agora o estado vem dos lotes quando a campanha ficou "active" com todos os
// lotes pausados, e há Pausar / Retomar / Encerrar.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { CampaignsTable } from "@/pages/LeadImports/CampaignsTable";
import { campaignStateActions, effectiveCampaignStatus } from "@/lib/leadImports/campaignState";
import type { Campaign, CampaignDispatch } from "@/hooks/useCampanhas";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ getIdToken: async () => "token", isAuthenticated: true, clientId: "gd", accessProfile: { role: "client" } }),
}));
vi.mock("@/pages/LeadImports/DispatchKpiCards", () => ({ DispatchKpiCards: () => <div /> }));

const campanha: Campaign = {
  id: "gd1",
  name: "GANHO DE SEGUIDORES – GD 1",
  client_id: "geracao-digital",
  client_name: "Geracao Digital",
  import_id: null,
  limit_per_run: 5,
  webhook_url: null,
  webhook_token: null,
  status: "active",
  scheduled_for: null,
  last_triggered_at: null,
  archived_at: null,
  created_by_uid: "u",
  created_by_email: "u@u",
  created_at: "2026-11-06T15:42:00.000Z",
  starts_at: null,
  ends_at: null,
  chatbot_prompt_type: "padrao",
  campaign_prompt_id: null,
  mode: "disparo",
  is_recurring: false,
} as Campaign;

const lote = (id: string, status: string): CampaignDispatch =>
  ({
    id,
    campaign_id: "gd1",
    client_id: "geracao-digital",
    name: id,
    steps: [],
    trigger_type: "scheduled",
    scheduled_at: null,
    status,
    sent_count: 0,
    failed_count: 0,
    triggered_at: null,
    finished_at: null,
    error_message: null,
    created_at: "2026-11-06T15:42:00.000Z",
    updated_at: "2026-11-06T15:42:00.000Z",
  }) as CampaignDispatch;

const GD1_LOTES = [lote("l1", "done"), lote("l2", "paused"), lote("l3", "paused")];

describe("estado da campanha igual nas duas abas", () => {
  it("campanha 'active' com todos os lotes pausados ou concluídos aparece Pausada", () => {
    expect(effectiveCampaignStatus(campanha, GD1_LOTES)).toBe("paused");
    expect(effectiveCampaignStatus(campanha, [...GD1_LOTES, lote("l4", "scheduled")])).toBe("active");
    expect(effectiveCampaignStatus(campanha, [])).toBe("active");
    expect(effectiveCampaignStatus({ ...campanha, status: "cancelled" }, GD1_LOTES)).toBe("cancelled");
  });

  it("botões por estado", () => {
    expect(campaignStateActions("active")).toEqual({ pause: true, resume: false, end: true });
    expect(campaignStateActions("paused")).toEqual({ pause: false, resume: true, end: true });
    expect(campaignStateActions("cancelled")).toEqual({ pause: false, resume: false, end: false });
  });

  it("na lista: mostra Pausada, oferece Retomar e Encerrar, e Encerrar chama a ação", () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    const onEnd = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <CampaignsTable
            clientId="geracao-digital"
            campaigns={[campanha]}
            loadingCampaigns={false}
            dispatches={GD1_LOTES}
            onEditCampaign={vi.fn()}
            onDuplicateCampaign={vi.fn()}
            onDeleteCampaign={vi.fn()}
            onPauseCampaign={onPause}
            onResumeCampaign={onResume}
            onEndCampaign={onEnd}
          />
        </BrowserRouter>
      </QueryClientProvider>
    );
    expect(screen.getByTestId("campaign-status-gd1").textContent).toBe("Pausada");
    fireEvent.click(screen.getAllByRole("button", { name: /Ver detalhes de GANHO DE SEGUIDORES/i })[0]);
    expect(screen.queryByTestId("campaign-pause-gd1")).toBeNull();
    fireEvent.click(screen.getByTestId("campaign-resume-gd1"));
    expect(onResume).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("campaign-end-gd1"));
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onPause).not.toHaveBeenCalled();
  });
});
