// Confirmação antes de criar os grupos da GD, em Chromium de verdade. Telas REAIS (lista de contratos e clientes GD);
// o servidor é de mentira: o teste responde a /api/** pelo Playwright.
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import { ContractsList } from "@/pages/GeracaoDigitalContracts/ContractsList";
import GeracaoDigitalClientes from "@/pages/GeracaoDigitalClientes";
import { Toaster } from "@/components/ui/toaster";
import { useAuth } from "@/contexts/AuthContext";

// O dublê de login não traz perfil; a tela de clientes só abre para quem cuida da GD.
useAuth().accessProfile = { role: "internal", isAdmin: true };

const cena = new URLSearchParams(window.location.search).get("cena");

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div className="p-3">{cena === "ficha" ? <GeracaoDigitalClientes /> : <ContractsList />}</div>
      <Toaster />
    </QueryClientProvider>
  </MemoryRouter>
);
