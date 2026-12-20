// Harness do seletor de empresas no topo REAL (src/components/PageShell.tsx), com o CrmClientProvider de verdade.
// O servidor é de mentira: o teste responde /api/lead-clients e /api/lead-clients/selos pelo Playwright.
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import { CrmClientProvider } from "@/contexts/CrmClientContext";
import { PageShell } from "@/components/PageShell";

if (new URLSearchParams(window.location.search).get("tema") === "escuro") {
  document.documentElement.classList.add("dark");
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter>
      <CrmClientProvider>
        <PageShell title="Dashboard" subtitle="Visão geral da empresa">
          <div className="h-[600px] rounded-2xl border border-dashed border-border" />
        </PageShell>
      </CrmClientProvider>
    </MemoryRouter>
  </QueryClientProvider>
);
