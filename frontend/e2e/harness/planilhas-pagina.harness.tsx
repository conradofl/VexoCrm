// Harness da PÁGINA REAL "Envios por Planilha" (src/pages/LeadImports.tsx) para Chromium de verdade.
// De mentira: quem está logado (stub de AuthContext), a empresa escolhida (contexto abaixo) e o servidor
// (o teste responde /api/**). Serve para provar que a Jornada e a página da campanha encaixam na página de verdade.
// Empresa e chips fictícios.
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import "@/index.css";
import { CrmClientContext, type CrmClientContextValue } from "@/contexts/crm-client-context";
import LeadImports from "@/pages/LeadImports";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const empresa = {
  id: "advocacia-exemplo",
  name: "Advocacia Exemplo",
  plan_tier: "avancado",
  n8n_settings: {
    evolution_instances: [
      { id: "chip-1", name: "Atendimento Exemplo", active: true, dispatch_webhook_url: "https://exemplo.test/hook", is_default: true, chip_state: "cold" },
      { id: "chip-2", name: "Comercial 3", active: true, dispatch_webhook_url: "https://exemplo.test/hook2", chip_state: "warm" },
    ],
  },
} as any;
const crm = {
  clients: [empresa],
  selectedClientId: empresa.id,
  selectedClient: empresa,
  isLoading: false,
  error: null,
  setSelectedClientId: () => {},
} as CrmClientContextValue;

createRoot(document.getElementById("root")!).render(
  <ThemeProvider attribute="class" defaultTheme="light">
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <CrmClientContext.Provider value={crm}>
          <LeadImports />
        </CrmClientContext.Provider>
      </BrowserRouter>
    </QueryClientProvider>
  </ThemeProvider>
);
