// Cartão "Distribuição de leads" (painel de chips da empresa). Nomes e uids fictícios.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";

const mutateAsync = vi.fn();
let dados: { enabled: boolean; memberUids: string[]; updatedAt: string | null; updatedBy: string | null } | undefined;

vi.mock("@/hooks/useLeadDistribution", () => ({
  useLeadDistribution: vi.fn(() => ({ data: dados, isLoading: false, isError: false })),
  useSaveLeadDistribution: vi.fn(() => ({ mutateAsync, isPending: false })),
}));
vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));

import { LeadDistributionCard } from "@/components/evolutionChips/LeadDistributionCard";

const operadores = [
  { uid: "uid-ana", displayName: "Ana Exemplo", email: "ana@exemplo.test" },
  { uid: "uid-bruno", displayName: "Bruno Exemplo", email: "bruno@exemplo.test" },
  { uid: "uid-carla", displayName: null, email: "carla@exemplo.test" },
];
const chips = [
  { id: "c1", name: "Chip Ana", owner_uid: "uid-ana" },
  { id: "c2", name: "Chip Bruno", owner_uid: "uid-bruno" },
  { id: "c3", name: "Chip Compartilhado", owner_uid: null },
];

describe("LeadDistributionCard", () => {
  beforeEach(() => {
    mutateAsync.mockReset();
    mutateAsync.mockResolvedValue({ enabled: true, memberUids: ["uid-ana", "uid-bruno"], updatedAt: null, updatedBy: null });
    dados = { enabled: false, memberUids: [], updatedAt: null, updatedBy: null };
  });

  it("não aparece para quem não é gestor", () => {
    const { container } = render(<LeadDistributionCard tenantId="loja-exemplo" operators={operadores} chips={chips} canManage={false} />);
    expect(container.innerHTML).toBe("");
  });

  it("mostra cada operador com o chip dele e salva ligada com os marcados, na ordem marcada", async () => {
    render(<LeadDistributionCard tenantId="loja-exemplo" operators={operadores} chips={chips} canManage />);
    expect(screen.getByText("Chip Ana")).toBeTruthy();
    expect(screen.getByText("Chip Bruno")).toBeTruthy();
    expect(screen.getByText("carla@exemplo.test")).toBeTruthy();
    expect(screen.getAllByText("sem chip")).toHaveLength(1);

    const salvar = screen.getByRole("button", { name: "Salvar distribuição" }) as HTMLButtonElement;
    expect(salvar.disabled).toBe(true);

    fireEvent.click(screen.getByRole("switch", { name: "Ligar distribuição de leads" }));
    expect(screen.getByText(/cada operador vê só os leads dele/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Bruno Exemplo/));
    fireEvent.click(screen.getByLabelText(/Ana Exemplo/));
    expect(screen.getByText("1º")).toBeTruthy();
    expect(screen.getByText("2º")).toBeTruthy();

    expect(salvar.disabled).toBe(false);
    fireEvent.click(salvar);
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ enabled: true, memberUids: ["uid-bruno", "uid-ana"] }));
  });

  it("avisa quando um marcado não tem chip e tira do rodízio quem saiu da empresa", async () => {
    dados = { enabled: true, memberUids: ["uid-carla", "uid-saiu"], updatedAt: null, updatedBy: null };
    render(<LeadDistributionCard tenantId="loja-exemplo" operators={operadores} chips={chips} canManage />);
    expect(screen.getByText(/Um operador marcado não tem chip/)).toBeTruthy();
    expect(screen.getByText(/1 usuário marcado não está mais/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Salvar distribuição" }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ enabled: true, memberUids: ["uid-carla"] }));
  });
});
