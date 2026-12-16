// 15/12/2026: aceite recusado na frente do cliente. 3 vezes pelo telefone, depois porque a proposta estava vencida.
// A tela só mostrava um aviso rápido, sem apontar o campo, e deixava preencher tudo numa proposta vencida.
// Dados fictícios.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

let proposta: any;
let respostaAceite: { status: number; json: any };
const envios: any[] = [];
vi.mock("@/lib/api", () => ({
  API_BASE_URL: "",
  fetchApi: vi.fn(async (url: string, init?: any) => {
    if (url.endsWith("/assinar")) {
      envios.push(JSON.parse(init.body));
      return { ok: respostaAceite.status < 400, status: respostaAceite.status, json: async () => respostaAceite.json };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: proposta }) };
  }),
}));
vi.mock("@/lib/supabase", () => ({
  supabase: { channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel: () => {} },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ isAuthenticated: false }) }));
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<any>()), useParams: () => ({ id: "p1" }), useNavigate: () => () => {} }));

import GeracaoDigitalPublicProposal from "@/pages/GeracaoDigitalPublicProposal";
import { erroDoTelefone, lerRascunho, RASCUNHO_VALE_MS } from "@/lib/geracaoDigital/aceiteProposta";

const campo = (nome: string) => document.getElementById(`aceite-${nome}`) as HTMLInputElement;
const digitar = (nome: string, value: string) => fireEvent.change(campo(nome), { target: { value } });
const aceitar = () => fireEvent.click(screen.getByRole("button", { name: /Registrar Assinatura de Aceite/ }));

async function abrirEPreencher(telefone = "(11) 90000-0000") {
  render(<GeracaoDigitalPublicProposal />);
  await waitFor(() => expect(campo("cnpj")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Digitar Nome" }));
  digitar("cnpj", "11.222.333/0001-81");
  digitar("telefone", telefone);
  digitar("responsavel_nome", "Pessoa Teste");
  digitar("email_contratante", "contrato@exemplo.com");
  digitar("email_agenda_google", "agenda@exemplo.com");
}

beforeEach(() => {
  envios.length = 0;
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
  respostaAceite = { status: 200, json: { success: true, contract_id: "c1" } };
  proposta = {
    id: "p1", prospect_name: "Loja Teste", status: "enviada", valor_total: 1000, created_at: "2026-12-01T12:00:00Z",
    itens: [], condicoes: "", condicoes_pagamento: { ofertadas: [] }, periodo_plano: "mensal", pacotes_ofertados: [],
    validade_ate: new Date(Date.now() + 5 * 86400000).toISOString(),
  };
});
afterEach(cleanup);

describe("aceite da proposta pública: erros claros", () => {
  it("proposta vencida avisa antes: não mostra formulário nem botão de aceite", async () => {
    proposta.validade_ate = "2026-12-01T02:59:59Z";
    render(<GeracaoDigitalPublicProposal />);
    expect(await screen.findByText(/Esta proposta venceu em/)).toBeTruthy();
    expect(campo("cnpj")).toBeNull();
    expect(screen.queryByRole("button", { name: /Registrar Assinatura/ })).toBeNull();
  });

  it("telefone com número a mais: aponta o campo, não chama o servidor e mantém o que foi digitado", async () => {
    await abrirEPreencher("119000000000");
    aceitar();
    expect(await screen.findByText(/Há números a mais/)).toBeTruthy();
    expect(campo("telefone").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(campo("telefone"));
    expect(envios).toHaveLength(0);
    expect(campo("cnpj").value).toBe("11.222.333/0001-81");
    digitar("telefone", "11900000000");
    expect(screen.queryByText(/Há números a mais/)).toBeNull();
    aceitar();
    await waitFor(() => expect(envios).toHaveLength(1));
  });

  it("recusa do servidor com `campo` aparece no campo certo e os dados ficam", async () => {
    respostaAceite = { status: 422, json: { error: "CNPJ_INVALIDO", campo: "cnpj", message: "CNPJ inválido ou zerado." } };
    await abrirEPreencher();
    aceitar();
    await waitFor(() => expect(document.getElementById("aceite-cnpj-erro")?.textContent).toContain("CNPJ inválido"));
    expect(campo("email_contratante").value).toBe("contrato@exemplo.com");
  });

  it("venceu durante o preenchimento: diz que venceu e, renovada, os dados voltam ao reabrir", async () => {
    respostaAceite = { status: 410, json: { error: "PROPOSTA_VENCIDA", message: "Esta proposta venceu." } };
    await abrirEPreencher();
    aceitar();
    expect(await screen.findByText(/não pode ser aceita agora/)).toBeTruthy();
    cleanup();
    render(<GeracaoDigitalPublicProposal />);
    await waitFor(() => expect(campo("cnpj")?.value).toBe("11.222.333/0001-81"));
    expect(campo("telefone").value).toBe("(11) 90000-0000");
  });

  it("aceite registrado apaga o rascunho deste aparelho", async () => {
    await abrirEPreencher();
    expect(localStorage.length).toBe(1);
    proposta = { ...proposta, status: "aceita" };
    aceitar();
    await waitFor(() => expect(localStorage.length).toBe(0));
  });

  it("quadro de assinatura em branco não vale como aceite", async () => {
    await abrirEPreencher();
    fireEvent.click(screen.getByRole("button", { name: "Desenhar Assinatura" }));
    aceitar();
    expect(await screen.findByText(/Falta assinar/)).toBeTruthy();
    expect(envios).toHaveLength(0);
  });

  it("todo campo aceita ficar vazio, inclusive depois de digitar letra por letra", async () => {
    render(<GeracaoDigitalPublicProposal />);
    await waitFor(() => expect(campo("cnpj")).toBeTruthy());
    for (const input of [...document.querySelectorAll("input")]) {
      for (const v of ["L", "Lu", "L", ""]) fireEvent.change(input, { target: { value: v } });
      expect(input.value, input.id || input.placeholder).toBe("");
    }
  });

  it("assinante acompanha o responsável até ser editado, e aí aceita ficar vazio", async () => {
    render(<GeracaoDigitalPublicProposal />);
    await waitFor(() => expect(campo("cnpj")).toBeTruthy());
    for (const v of ["P", "Pe", "Pessoa Teste"]) digitar("responsavel_nome", v);
    expect(campo("signer_name").value).toBe("Pessoa Teste"); // antes ficava só "P"
    digitar("signer_name", "");
    digitar("responsavel_nome", "Outra Pessoa");
    expect(campo("signer_name").value).toBe("");
  });

  it("salva enquanto digita, por proposta, sem a assinatura; limpar apaga tudo", async () => {
    await abrirEPreencher();
    expect(screen.getByText(/Salvo neste aparelho/)).toBeTruthy();
    expect(Object.keys(localStorage)).toEqual(["gd-aceite-rascunho:p1"]);
    const guardado = localStorage.getItem("gd-aceite-rascunho:p1")!;
    expect(guardado).not.toMatch(/assin|signer|digitado|desenho/i);
    expect(lerRascunho("p2")).toBeNull();
    cleanup();
    render(<GeracaoDigitalPublicProposal />);
    expect(await screen.findByText(/Recuperamos o que você já tinha digitado/)).toBeTruthy();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Limpar dados" }));
    expect(campo("cnpj").value).toBe("");
    expect(localStorage.length).toBe(0);
  });

  it("rascunho vence em 24 horas, inclusive o de outra proposta", () => {
    const velho = JSON.stringify({ em: Date.now() - RASCUNHO_VALE_MS - 1000, dados: { cnpj: "1" } });
    localStorage.setItem("gd-aceite-rascunho:p1", velho);
    localStorage.setItem("gd-aceite-rascunho:outra", velho);
    localStorage.setItem("outra-coisa", "fica");
    expect(lerRascunho("p1")).toBeNull();
    expect(Object.keys(localStorage)).toEqual(["outra-coisa"]);
  });

  it.each([["11900000000", true], ["(11) 3000-0000", true], ["5511900000000", true], ["1190000", false], ["119000000000", false], ["01900000000", false], ["", false]])(
    "telefone %s válido=%s, igual ao servidor", (t, ok) => expect(erroDoTelefone(t) === null).toBe(ok)
  );
});
