import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const fetchApiMock = vi.fn();
vi.mock("@/lib/api", () => ({
  fetchApi: (...args: unknown[]) => fetchApiMock(...args),
  readApiJson: async (res: Response) => res.json(),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ isInternalUser: true, getIdToken: async () => "token-de-teste" }),
}));

import { useSelosEmpresas } from "@/hooks/useSelosEmpresas";

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe("useSelosEmpresas", () => {
  beforeEach(() => fetchApiMock.mockReset());

  it("manda o token na chamada dos selos (sem ele a rota responde 401)", async () => {
    fetchApiMock.mockResolvedValue(
      new Response(JSON.stringify({ items: [{ clientId: "dalu", chipsDesconectados: 1, esperando: 2 }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    const { result } = renderHook(() => useSelosEmpresas(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchApiMock).toHaveBeenCalledWith(
      "/api/lead-clients/selos",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer token-de-teste" }) })
    );
    expect(result.current.data).toEqual({ dalu: { chipsDesconectados: 1, esperando: 2 } });
  });
});
