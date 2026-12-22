// Bolinha vermelha do seletor de empresas em tempo real (22/12/2026). Caso: na tela Canais & Chips da Vexo Adm o chip
// Secretario aparecia "Desconectado" e o seletor seguia sem bolinha; só aparecia depois de minutos.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const fetchApiMock = vi.fn();
vi.mock("@/lib/api", () => ({
  fetchApi: (...args: unknown[]) => fetchApiMock(...args),
  readApiJson: async (res: Response) => res.json(),
  readApiErrorMessage: async () => "erro",
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ isInternalUser: true, isAuthenticated: true, getIdToken: async () => "token-de-teste" }),
}));

import { useSelosEmpresas } from "@/hooks/useSelosEmpresas";
import { useLeadClientEvolutionInstanceStatus } from "@/hooks/useLeadClients";
import { chipForaDoAr, contarChipsDaEmpresa, textoFaixaDeChips } from "@/components/seletorEmpresas/regrasSeletor";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

describe("seletor de empresas acompanha a tela de chips sem recarregar", () => {
  beforeEach(() => fetchApiMock.mockReset());

  it("status do chip com stateChanged refaz os selos na hora: a bolinha vermelha aparece", async () => {
    let desconectados = 0;
    let statusChamadas = 0;
    fetchApiMock.mockImplementation(async (url: string) => {
      if (!url) return json({});
      if (url === "/api/lead-clients/selos") {
        return json({ items: [{ clientId: "vexo-adm", chipsDesconectados: desconectados, esperando: 2 }] });
      }
      if (String(url || "").endsWith("/status")) {
        statusChamadas += 1;
        desconectados = 1; // o servidor gravou 'close' nesta consulta
        return json({ connected: false, sessionLost: false, stateChanged: true, profileName: null, ownerJid: null });
      }
      return json({});
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;

    const selos = renderHook(() => useSelosEmpresas(), { wrapper });
    await waitFor(() => expect(selos.result.current.data?.["vexo-adm"]?.esperando).toBe(2));
    expect(selos.result.current.data?.["vexo-adm"]?.chipsDesconectados).toBe(0);

    renderHook(() => useLeadClientEvolutionInstanceStatus("vexo-adm", "af460f19-2872-465d-bba8-9dce54801ee0"), { wrapper });
    await waitFor(() => expect(selos.result.current.data?.["vexo-adm"]?.chipsDesconectados).toBe(1));
    // Só uma consulta de status: invalidar os selos não refaz o status dos chips (cada status consulta a Evolution).
    expect(statusChamadas).toBe(1);
  });

  it("status sem mudança não refaz os selos", async () => {
    let selosChamadas = 0;
    fetchApiMock.mockImplementation(async (url: string) => {
      if (!url) return json({});
      if (url === "/api/lead-clients/selos") {
        selosChamadas += 1;
        return json({ items: [] });
      }
      return json({ connected: true, profileName: null, ownerJid: null });
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const selos = renderHook(() => useSelosEmpresas(), { wrapper });
    await waitFor(() => expect(selos.result.current.isSuccess).toBe(true));
    const status = renderHook(() => useLeadClientEvolutionInstanceStatus("vexo-adm", "chip-1"), { wrapper });
    await waitFor(() => expect(status.result.current.isSuccess).toBe(true));
    expect(selosChamadas).toBe(1);
  });

  it("os selos se refazem sozinhos a cada 60 s (aba visível), para pegar o diário do chip", () => {
    const qc = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    fetchApiMock.mockResolvedValue(json({ items: [] }));
    renderHook(() => useSelosEmpresas(), { wrapper });
    const q = qc.getQueryCache().find({ queryKey: ["lead-clients", "selos"] });
    expect((q?.options as { refetchInterval?: number }).refetchInterval).toBe(60_000);
  });
});

describe("faixa 'chips conectados' da tela de chips usa a mesma regra da bolinha", () => {
  it("Vexo Adm 22/12: 4 chips com o Secretario caído não é '4 chips conectados'", () => {
    const chips = [
      { active: true, connection_state: "open" },
      { active: true, connection_state: "open" },
      { active: true, connection_state: "open" },
      { active: true, connection_state: "close" },
    ];
    const c = contarChipsDaEmpresa(chips);
    expect(c).toEqual({ total: 4, conectados: 3, desconectados: 1 });
    expect(textoFaixaDeChips(c, "4")).toBe("4 chips de 4 · 3 conectados, 1 desconectado");
  });

  it("sem estado ainda ('unknown') e chip inativo não contam como caídos", () => {
    expect(chipForaDoAr({ active: true, connection_state: "unknown" })).toBe(false);
    expect(chipForaDoAr({ active: true, connection_state: null })).toBe(false);
    expect(chipForaDoAr({ active: false, connection_state: "close" })).toBe(false);
    expect(chipForaDoAr({ active: true, connection_state: "connecting" })).toBe(true);
    expect(textoFaixaDeChips(contarChipsDaEmpresa([]), "ilimitado")).toBe("0 chips de ilimitado");
    expect(textoFaixaDeChips(contarChipsDaEmpresa([{ connection_state: "open" }, { connection_state: "open" }]), "4")).toBe(
      "2 chips de 4 · todos conectados"
    );
  });
});
