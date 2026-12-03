// Harness da distribuição de leads (03/12/2026) para abrir em Chromium de verdade: o painel de chips da empresa REAL
// (src/components/EvolutionChipsPanel.tsx, o mesmo da página Conexões), com os hooks reais. O servidor é de mentira:
// o teste responde a /api/** pelo Playwright. Empresa, pessoas e chips fictícios.
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import { EvolutionChipsPanel } from "@/components/EvolutionChipsPanel";
import type { LeadClient } from "@/hooks/useLeadClients";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const chip = (id: string, name: string, owner: string | null, isDefault = false) => ({
  id, client_id: "loja-exemplo", name, dispatch_webhook_url: `https://evo.invalid/message/sendText/${id}`,
  owner_uid: owner, active: true, is_default: isDefault, webhook_enabled: true, chip_state: "warm",
  connection_state: "open", daily_limit_override: null,
});
const tenant = {
  id: "loja-exemplo",
  name: "Loja Exemplo",
  n8n_settings: {
    evolution_instances: [
      chip("chip-ana", "Chip Ana", "uid-ana", true),
      chip("chip-bruno", "Chip Bruno", "uid-bruno"),
    ],
  },
} as unknown as LeadClient;

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <div className="p-3 sm:p-6">
        <EvolutionChipsPanel tenant={tenant} />
      </div>
      <Toaster />
    </TooltipProvider>
  </QueryClientProvider>
);
