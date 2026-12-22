// Harness do resumo "como o disparo foi configurado" (22/12/2026) na aba Lotes (avançado): o DispatchCampaignTracker
// REAL com os hooks reais; o servidor é de mentira (o teste responde /api/**). ?tema=escuro liga o modo escuro.
// Empresa, chips e campanhas fictícios.
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import "@/index.css";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CrmClientContext } from "@/contexts/crm-client-context";
import { DispatchCampaignTracker } from "@/pages/LeadImports/DispatchCampaignTracker";

if (new URLSearchParams(location.search).get("tema") === "escuro") document.documentElement.classList.add("dark");

const empresa = {
  id: "loja-exemplo",
  name: "Loja Exemplo",
  created_at: "",
  n8n_settings: {
    send_window_enabled: true,
    send_window_start: "08:00",
    send_window_end: "20:00",
    send_window_days: ["mon", "tue", "wed", "thu", "fri"],
    evolution_instances: [
      { id: "chip-vendas", name: "Chip Vendas", chip_state: "warm", daily_limit_override: 300, active: true, is_default: true, dispatch_webhook_url: "https://evo.invalid/message/sendText/vendas" },
      { id: "chip-novo", name: "Chip Novo", chip_state: "cold", daily_limit_override: null, active: true, is_default: false, dispatch_webhook_url: "https://evo.invalid/message/sendText/novo" },
      { id: "chip-ana", name: "Chip Ana", chip_state: "warm", daily_limit_override: null, active: true, is_default: false, dispatch_webhook_url: "https://evo.invalid/message/sendText/ana" },
    ],
  },
};
const crm = { clients: [empresa], selectedClientId: "loja-exemplo", selectedClient: empresa, isLoading: false, error: null, setSelectedClientId: () => {} } as any;
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={qc}>
    <MemoryRouter>
      <CrmClientContext.Provider value={crm}>
        <TooltipProvider>
          <div className="min-h-screen bg-background p-3 text-foreground sm:p-6">
            <DispatchCampaignTracker clientId="loja-exemplo" onOpenDispatch={() => {}} />
          </div>
        </TooltipProvider>
      </CrmClientContext.Provider>
    </MemoryRouter>
  </QueryClientProvider>
);
