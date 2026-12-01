// Tela da Torre de Clientes (Fila de Hoje + gaveta + Lembretes). jsdom não mede layout: a posição na tela foi
// medida em Chromium pelo harness (e2e/harness/torre-clientes.harness.pw.ts). Aqui provamos o comportamento e que
// gaveta e lembretes abrem como diálogo, na camada por cima (fora do fluxo da página).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SuperAdmin from "@/pages/SuperAdmin";
import { torrePayload } from "./fixtures/torrePayload";

const fetchApi = vi.fn();
const setSelectedClientId = vi.fn();

vi.mock("@/lib/api", () => ({ fetchApi: (...args: unknown[]) => fetchApi(...args) }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: true, getIdToken: vi.fn().mockResolvedValue("token") }),
}));
vi.mock("@/hooks/useCrmClient", () => ({
  useOptionalCrmClient: () => ({ setSelectedClientId }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ok = (body: unknown) => ({ ok: true, json: async () => body });

function renderTela() {
  return render(
    <MemoryRouter>
      <SuperAdmin />
    </MemoryRouter>
  );
}

beforeEach(() => {
  fetchApi.mockReset();
  setSelectedClientId.mockReset();
  fetchApi.mockImplementation(async (url: string) => (url === "/api/superadmin/torre-clientes" ? ok(torrePayload()) : ok({ success: true })));
});

describe("Torre de Clientes · Fila de Hoje", () => {
  it("mostra os 5 contadores e a fila na ordem de gravidade, com uma ação por linha", async () => {
    renderTela();
    const casos = await screen.findByTestId("torre-casos");
    expect(within(casos).getByText("Chip caiu")).toBeInTheDocument();
    expect(within(casos).getByText("Lead esperando")).toBeInTheDocument();
    // 32 + 6 + 27 + 7 leads esperando
    expect(within(casos).getByText("72")).toBeInTheDocument();

    const linhas = screen.getAllByTestId(/^torre-linha-/);
    expect(linhas[0]).toHaveAttribute("data-testid", "torre-linha-alfa-advocacia");
    expect(within(linhas[0]).getByText("1 chip fora do ar")).toBeInTheDocument();
    expect(within(linhas[0]).getByRole("button", { name: "Reconectar" })).toBeInTheDocument();
    expect(linhas[linhas.length - 1]).toHaveAttribute("data-testid", "torre-linha-teta-digital");
    // "sem futuro contato agendado" não vira linha de alerta
    expect(screen.queryByText(/Sem futuro contato/i)).not.toBeInTheDocument();
  });

  it("clicar num contador filtra a fila só por aquele caso", async () => {
    renderTela();
    const casos = await screen.findByTestId("torre-casos");
    fireEvent.click(within(casos).getByText("Falha alta").closest("button")!);
    const ids = screen.getAllByTestId(/^torre-linha-/).map((l) => l.getAttribute("data-testid"));
    expect(ids).toEqual(["torre-linha-alfa-advocacia", "torre-linha-sigma-spa"]);
    expect(within(screen.getByTestId("torre-linha-sigma-spa")).getByRole("button", { name: "Ver falhas" })).toBeInTheDocument();
  });

  it("o botão da linha entra na empresa certa sem abrir a gaveta", async () => {
    renderTela();
    const linha = await screen.findByTestId("torre-linha-alfa-advocacia");
    fireEvent.click(within(linha).getByRole("button", { name: "Reconectar" }));
    expect(setSelectedClientId).toHaveBeenCalledWith("alfa-advocacia");
    expect(screen.queryByTestId("torre-gaveta")).not.toBeInTheDocument();
  });

  it("clicar na linha abre a gaveta como diálogo por cima da página", async () => {
    renderTela();
    fireEvent.click(await screen.findByTestId("torre-linha-alfa-advocacia"));
    const gaveta = await screen.findByRole("dialog");
    expect(gaveta).toHaveAttribute("data-testid", "torre-gaveta");
    expect(within(gaveta).getByText("Alfa Advocacia")).toBeInTheDocument();
    expect(within(gaveta).getByText("Precisa de você agora")).toBeInTheDocument();
    expect(within(gaveta).getByText("Terço de férias · Servidor 2")).toBeInTheDocument();
    // portal: fora da árvore da página
    expect(document.querySelector("h1")!.closest("[role=dialog]")).toBeNull();
  });
});

describe("Torre de Clientes · Lembretes", () => {
  it("lista atrasados, hoje e próximos; a linha leva direto ao contato da empresa", async () => {
    renderTela();
    const botao = await screen.findByTestId("torre-botao-lembretes");
    expect(within(botao).getByText("2")).toBeInTheDocument(); // 1 atrasado + 1 hoje
    fireEvent.click(botao);

    const painel = await screen.findByTestId("torre-lembretes");
    expect(within(painel).getByText("Atrasados · 1")).toBeInTheDocument();
    expect(within(painel).getByText("Hoje · 1")).toBeInTheDocument();
    expect(within(painel).getByText("Próximos dias · 2")).toBeInTheDocument();

    fireEvent.click(within(painel).getByText("Gama Tintas").closest("button")!);
    const gaveta = await screen.findByTestId("torre-gaveta");
    expect(screen.queryByTestId("torre-lembretes")).not.toBeInTheDocument();
    expect(within(gaveta).getByText("Gama Tintas")).toBeInTheDocument();
    const contato = within(gaveta).getByTestId("torre-gaveta-contato");
    expect(contato.className).toContain("ring-2");
    expect(within(contato).getByText("Assunto do próximo contato")).toBeInTheDocument();
  });

  it("registrar contato pela gaveta grava na empresa certa", async () => {
    renderTela();
    fireEvent.click(await screen.findByTestId("torre-botao-lembretes"));
    fireEvent.click(within(await screen.findByTestId("torre-lembretes")).getByText("Gama Tintas").closest("button")!);
    const gaveta = await screen.findByTestId("torre-gaveta");
    fireEvent.change(within(gaveta).getByPlaceholderText("Resumo da conversa"), { target: { value: "Lista aprovada" } });
    fireEvent.click(within(gaveta).getByRole("button", { name: "Salvar contato" }));

    await waitFor(() =>
      expect(fetchApi).toHaveBeenCalledWith("/api/superadmin/torre-clientes/gama-tintas/contatos", expect.objectContaining({ method: "POST" }))
    );
    const call = fetchApi.mock.calls.find((c) => c[0] === "/api/superadmin/torre-clientes/gama-tintas/contatos")!;
    const body = JSON.parse(call[1].body);
    expect(body).toMatchObject({ resumo: "Lista aprovada", demandaAtual: "Lista aprovada", proximoAssunto: "Aprovar nova lista de leads" });
    expect(new Date(body.futuroContato).getTime()).toBeGreaterThan(Date.now());
  });
});
