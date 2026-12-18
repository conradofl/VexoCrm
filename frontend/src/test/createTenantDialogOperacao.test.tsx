// Empresa nova escolhe a operação (leads_clients.operacao, 18/12/2026): sem escolha não cria, e nada vem marcado.
import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CreateTenantDialog } from "@/pages/Tenants/CreateTenantDialog";

const mutateAsync = vi.fn(async (payload: { id: string; name: string }) => ({
  id: payload.id,
  name: payload.name,
  leads_table: { exists: true, tableName: "leads" },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => true, isAdminUser: false }),
}));
vi.mock("@/hooks/useLeadClients", () => ({
  useCreateLeadClient: () => ({ mutateAsync, isPending: false }),
}));

function abrirComNome(nome: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CreateTenantDialog onTenantCreated={vi.fn()} />
    </QueryClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: /Nova empresa/i }));
  fireEvent.change(screen.getByLabelText(/Nome da empresa/i), { target: { value: nome } });
}

describe("criar empresa — operação obrigatória", () => {
  beforeEach(() => {
    mutateAsync.mockClear();
  });

  it("nenhuma operação vem marcada e o botão fica travado até escolher", () => {
    abrirComNome("Padaria Beta");
    const gd = screen.getByRole("radio", { name: /Cliente GD em parceria/i }) as HTMLInputElement;
    const direto = screen.getByRole("radio", { name: /Vexo direto/i }) as HTMLInputElement;
    expect(gd.checked).toBe(false);
    expect(direto.checked).toBe(false);
    expect((screen.getByRole("button", { name: /Criar empresa e tabela/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("escolhendo Vexo direto, a empresa é criada com operacao 'conrado'", async () => {
    abrirComNome("Padaria Beta");
    fireEvent.click(screen.getByRole("radio", { name: /Vexo direto/i }));
    fireEvent.click(screen.getByRole("button", { name: /Criar empresa e tabela/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0]).toMatchObject({ name: "Padaria Beta", operacao: "conrado" });
  });

  it("escolhendo Cliente GD, a empresa é criada com operacao 'gd'", async () => {
    abrirComNome("Ótica Gama");
    fireEvent.click(screen.getByRole("radio", { name: /Cliente GD em parceria/i }));
    fireEvent.click(screen.getByRole("button", { name: /Criar empresa e tabela/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0]).toMatchObject({ operacao: "gd" });
  });
});
