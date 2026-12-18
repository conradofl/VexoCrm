// Harness da criação de empresa (diálogo real e hook real useCreateLeadClient) para Chromium de verdade.
// De mentira só quem está logado (stubs/AuthContext) e o servidor (o teste responde a /api/** pelo Playwright).
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import { CreateTenantDialog } from "@/pages/Tenants/CreateTenantDialog";
import { Toaster } from "@/components/ui/toaster";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter>
      <div style={{ padding: 16 }}>
        <CreateTenantDialog onTenantCreated={() => {}} />
      </div>
      <Toaster />
    </MemoryRouter>
  </QueryClientProvider>
);
