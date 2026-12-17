import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const chamadas: Array<{ url: string; corpo: any }> = [];
let resposta = { ok: true, erro: "" };
vi.mock("@/lib/api", () => ({
  fetchApi: vi.fn(async (url: string, o: any) => { chamadas.push({ url, corpo: JSON.parse(o?.body || "null") }); return { ok: resposta.ok, json: async () => ({}) }; }),
  readApiErrorMessage: async () => resposta.erro,
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ isAuthenticated: true, clientId: "t", getIdToken: async () => "tk" }) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/use-toast", () => ({ toast }));
import { AssinaturaContrato } from "@/pages/GeracaoDigitalContracts/AssinaturaContrato";

const ligada = { modo: "ligada" as const, pode_aprovar: true };
const base = { id: "c1", status: "gerado", dados: { razao_social: "Loja Teste" } };
const abrir = (contract: any, config: any = ligada) =>
  render(<QueryClientProvider client={new QueryClient()}><AssinaturaContrato contract={contract} config={config} /></QueryClientProvider>);
const botao = (nome: RegExp) => screen.queryByRole("button", { name: nome });

beforeEach(() => { chamadas.length = 0; resposta = { ok: true, erro: "" }; toast.mockClear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("assinatura na tela de contratos", () => {
  it("desligada não mostra nada; em teste só o contrato [TESTE]", () => {
    expect(abrir(base, { ...ligada, modo: "desligada" }).container.textContent).toBe("");
    cleanup();
    expect(abrir(base, { ...ligada, modo: "teste" }).container.textContent).toBe("");
    cleanup();
    expect(abrir({ ...base, dados: { teste: true } }, { ...ligada, modo: "teste" }).container.textContent).toContain("Aprovar e assinar");
  });

  it("o Caio tem as duas saídas na mesma tela; assinar pede confirmação", async () => {
    const ok = vi.spyOn(window, "confirm").mockReturnValue(false);
    abrir(base);
    expect(botao(/Devolver para correção/)).toBeTruthy();
    fireEvent.click(botao(/Aprovar e assinar/)!);
    expect(chamadas).toHaveLength(0);
    ok.mockReturnValue(true);
    fireEvent.click(botao(/Aprovar e assinar/)!);
    await waitFor(() => expect(chamadas[0].url).toContain("/contracts/c1/assinatura?"));
  });

  it("devolver exige o motivo e manda ele junto", async () => {
    abrir(base);
    fireEvent.click(botao(/Devolver para correção/)!);
    const enviar = screen.getByRole("button", { name: "Devolver" }) as HTMLButtonElement;
    expect(enviar.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/precisa ser corrigido/), { target: { value: "São 3 postagens por semana" } });
    fireEvent.click(enviar);
    await waitFor(() => expect(chamadas[0].url).toContain("/assinatura/devolver?"));
    expect(chamadas[0].corpo).toEqual({ motivo: "São 3 postagens por semana" });
  });

  it("em correção: mostra o motivo, não deixa assinar e tem como voltar ao Caio", () => {
    abrir({ ...base, status: "em_correcao", dados: { assinatura: { situacao: "em_correcao", motivo: "valor errado" } } });
    expect(screen.getByText(/O que corrigir: valor errado/)).toBeTruthy();
    expect(botao(/Aprovar e assinar/)).toBeNull();
    expect(botao(/devolver ao Caio/)).toBeTruthy();
  });

  it("quem não é o Caio só acompanha", () => {
    abrir(base, { ...ligada, pode_aprovar: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Com o Caio/)).toBeTruthy();
  });

  it("GD já assinou: link do cliente, erro visível e ainda dá para devolver", () => {
    abrir({ ...base, status: "aguardando_assinatura", provider_name: "autentique", provider_id: "d1", sign_url: "https://assina.ae/x",
      dados: { assinatura: { situacao: "aguardando_cliente", erro: "o Autentique não respondeu" } } });
    expect(screen.getByText(/Falta o cliente assinar/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("não respondeu");
    expect(botao(/Copiar link/)).toBeTruthy();
    expect(botao(/Aprovar e assinar/)).toBeNull();
    expect(botao(/Devolver para correção/)).toBeTruthy();
  });
});
