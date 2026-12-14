// ?previa=1: a equipe confere a proposta como o cliente vê, sem trocar plano nem dar o aceite.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

const chamadas: string[] = [];
vi.mock("@/lib/api", () => ({
  API_BASE_URL: "",
  fetchApi: vi.fn(async (url: string) => {
    chamadas.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          id: "p1",
          prospect_name: "Mestre dos Jogos",
          status: "enviada",
          valor_total: 3000,
          valor_vp: 1500,
          itens: [{ descricao: "Gestão de redes sociais - Instagram", valor: 0 }],
          condicoes: "",
          condicoes_pagamento: { ofertadas: [] },
          periodo_plano: "mensal",
          pacotes_ofertados: [],
        },
      }),
    };
  }),
}));
vi.mock("@/lib/supabase", () => ({
  supabase: { channel: () => ({ on: function () { return this; }, subscribe: function () { return this; } }), removeChannel: () => {} },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ isAuthenticated: false }) }));
vi.mock("react-router-dom", async (orig) => {
  const actual: any = await orig();
  return { ...actual, useParams: () => ({ id: "p1" }), useNavigate: () => () => {} };
});

import GeracaoDigitalPublicProposal from "@/pages/GeracaoDigitalPublicProposal";

describe("proposta pública em pré-visualização", () => {
  beforeEach(() => { chamadas.length = 0; });
  afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); });

  it("com ?previa=1 mostra a faixa e desliga o aceite", async () => {
    window.history.replaceState({}, "", "/proposta/p1?previa=1");
    render(<GeracaoDigitalPublicProposal />);
    expect(await screen.findByText(/PRÉ-VISUALIZAÇÃO da equipe/)).toBeTruthy();
    const botao = await screen.findByRole("button", { name: /Aceite desligado na pré-visualização/ });
    expect((botao as HTMLButtonElement).disabled).toBe(true);
    expect(chamadas.every((u) => !/assinar|select-package/.test(u))).toBe(true);
  });

  it("sem ?previa o cliente vê o botão de aceite normal", async () => {
    window.history.replaceState({}, "", "/proposta/p1");
    render(<GeracaoDigitalPublicProposal />);
    await waitFor(() => expect(screen.queryByText(/Registrar Assinatura de Aceite/)).toBeTruthy());
    expect(screen.queryByText(/PRÉ-VISUALIZAÇÃO da equipe/)).toBeNull();
  });
});
