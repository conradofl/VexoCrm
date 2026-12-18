import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CriarGruposDialog } from "@/components/CriarGruposDialog";
import { fetchApi } from "@/lib/api";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ getIdToken: async () => "t", isAuthenticated: true }) }));
vi.mock("@/lib/api", () => ({ fetchApi: vi.fn() }));

const pessoas = [
  { nome: "Pessoa Diretora", funcao: "Diretor - proprietário", telefone: "5534900000001", sugerida: true },
  { nome: "Pessoa da Arte", funcao: "Diretor de arte", telefone: "5534900000002", sugerida: false },
];
const previa = (mais = {}) => ({
  cliente: { id: "c1", nome: "Loja de Mentira", aprovador_nome: "Fulana Teste", telefone: "5534911112222", telefone_ok: true, tem_pasta: true },
  pode_criar: true, chip_conectado: true, segurado: false,
  grupos: {
    interno: { nome: "PASTA: LOJA DE MENTIRA", ja_existe: false, pessoas: pessoas.map((p) => ({ ...p, sugerida: true })) },
    cliente: { nome: "MÁQUINA DE VENDAS: LOJA DE MENTIRA", ja_existe: false, pessoas },
  },
  textos: { interno: "Texto da equipe", boas_vindas: "Oi, Fulana!", horarios: "" },
  ...mais,
});
const resposta = (corpo: unknown, status = 200) => ({ ok: status < 400, status, json: async () => corpo }) as Response;
let posts: any[];
let atual: any;

function abrir(props = {}) {
  const onFechar = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CriarGruposDialog clienteId="c1" onFechar={onFechar} {...props} />
    </QueryClientProvider>
  );
  return onFechar;
}

beforeEach(() => {
  posts = [];
  atual = previa();
  vi.mocked(fetchApi).mockImplementation(async (_url: any, init: any) => {
    if (init?.method !== "POST") return resposta(atual);
    posts.push(JSON.parse(init.body));
    return resposta({ status: "created", avisos: [], cliente: {} }, 201);
  });
});
afterEach(cleanup);

describe("Confirmação dos grupos", () => {
  it("mostra grupos, pessoas, número e textos; abrir não cria nada, e 'Agora não' fecha", async () => {
    const onFechar = abrir({ depoisDoContrato: true });
    expect(await screen.findByText("MÁQUINA DE VENDAS: LOJA DE MENTIRA")).toBeTruthy();
    expect(screen.getByText("Criar os grupos agora?")).toBeTruthy();
    expect(screen.getAllByText(/Fulana Teste, \(34\) 91111-2222/).length).toBe(2);
    expect((screen.getByLabelText("Mensagem de boas-vindas") as HTMLTextAreaElement).value).toBe("Oi, Fulana!");
    expect((screen.getByLabelText("Pessoa da Arte no grupo do cliente") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByText("Agora não"));
    expect(onFechar).toHaveBeenCalled();
    expect(posts).toEqual([]);
  });

  it("manda exatamente o que está na tela, uma vez só no clique duplo", async () => {
    abrir();
    fireEvent.change(await screen.findByLabelText("Mensagem de boas-vindas"), { target: { value: "Texto editado" } });
    fireEvent.click(screen.getByLabelText("Pessoa da Arte no grupo interno"));
    const botao = screen.getByText("Criar os grupos e enviar");
    fireEvent.click(botao);
    fireEvent.click(botao);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      confirmado: true, grupos: ["interno", "cliente"], pessoas_interno: ["5534900000001"], pessoas_cliente: ["5534900000001"],
      cliente_telefone: "5534911112222", textos: { interno: "Texto da equipe", boas_vindas: "Texto editado", horarios: "" }, criar_pasta: false,
    });
  });

  it("dá para criar só o grupo interno", async () => {
    abrir();
    fireEvent.click(await screen.findByLabelText("Criar o grupo do cliente"));
    expect(screen.queryByLabelText("Mensagem de boas-vindas")).toBeNull();
    fireEvent.click(screen.getByText("Criar o grupo e enviar"));
    await waitFor(() => expect(posts[0]?.grupos).toEqual(["interno"]));
  });

  it("quem não é diretor vê, mas não tem botão de criar", async () => {
    atual = previa({ pode_criar: false });
    abrir();
    expect((await screen.findByRole("alert")).textContent).toContain("Só o Caio ou o Conrado");
    expect(screen.queryByText("Criar os grupos e enviar")).toBeNull();
    expect((screen.getByLabelText("Mensagem de boas-vindas") as HTMLTextAreaElement).disabled).toBe(true);
  });

  it("chip desconectado: avisa, trava o botão e conferir de novo não apaga o texto editado", async () => {
    atual = previa({ chip_conectado: false });
    abrir();
    fireEvent.change(await screen.findByLabelText("Mensagem de boas-vindas"), { target: { value: "Meu texto" } });
    expect(screen.getByRole("alert").textContent).toContain("desconectado");
    expect((screen.getByText("Criar os grupos e enviar") as HTMLButtonElement).disabled).toBe(true);
    atual = previa();
    fireEvent.click(screen.getByText("Conferir de novo"));
    await waitFor(() => expect((screen.getByText("Criar os grupos e enviar") as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByLabelText("Mensagem de boas-vindas") as HTMLTextAreaElement).value).toBe("Meu texto");
  });

  it("cliente segurado: o grupo dele não pode ser marcado", async () => {
    atual = previa({ segurado: true });
    abrir();
    const cliente = within(await screen.findByLabelText("grupo do cliente"));
    expect(cliente.getByText("Segurado até a aprovação dos textos.")).toBeTruthy();
    expect((cliente.getByLabelText("Criar o grupo do cliente") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Criar o grupo e enviar")).toBeTruthy();
  });

  it("erro do servidor aparece na janela e ela continua aberta", async () => {
    vi.mocked(fetchApi).mockImplementation(async (_u: any, init: any) =>
      init?.method === "POST" ? resposta({ error: { code: "FALHOU", message: "O grupo do cliente não foi confirmado." } }, 502) : resposta(atual));
    const onFechar = abrir();
    fireEvent.click(await screen.findByText("Criar os grupos e enviar"));
    expect((await screen.findByRole("alert")).textContent).toContain("não foi confirmado");
    expect(onFechar).not.toHaveBeenCalled();
  });

  it("grupo segurado criado à mão: confere o link, mostra o grupo e só liga no segundo clique, sem enviar nada", async () => {
    atual = previa({ segurado: true, a_mao: { interno: "Coloque o grupo interno na comunidade GD Operação Interna.", cliente: "Coloque o grupo do cliente na comunidade Máquinas de Vendas GD, como grupo oculto." } });
    const ligacoes: any[] = [];
    vi.mocked(fetchApi).mockImplementation(async (url: any, init: any) => {
      if (init?.method !== "POST") return resposta(atual);
      const corpo = JSON.parse(init.body);
      if (String(url).includes("ligar-grupo")) {
        ligacoes.push(corpo);
        return resposta({ status: corpo.confirmado ? "linked" : "previa", grupo: { jid: "1@g.us", nome: "MÁQUINA DE VENDAS: LOJA DE MENTIRA", pessoas: 12, nome_esperado: "MÁQUINA DE VENDAS: LOJA DE MENTIRA", nome_confere: true }, avisos: [], a_mao: [], cliente: {} });
      }
      posts.push(corpo);
      return resposta({ status: "created", avisos: [], cliente: {} }, 201);
    });
    abrir();
    expect(await screen.findByText(/como grupo oculto/)).toBeTruthy();
    fireEvent.click(screen.getByText("Já criou o grupo do cliente à mão? Ligar pelo link"));
    fireEvent.change(screen.getByLabelText("Link de convite do grupo do cliente"), { target: { value: "https://chat.whatsapp.com/AbCdEfGhIjKl" } });
    fireEvent.click(screen.getByText("Conferir o link"));
    expect(await screen.findByText(/12 pessoas\. A Wandinha está nele/)).toBeTruthy();
    expect(ligacoes).toEqual([{ grupo: "cliente", link: "https://chat.whatsapp.com/AbCdEfGhIjKl", confirmado: false }]);
    fireEvent.click(screen.getByText("Ligar este grupo à ficha"));
    await waitFor(() => expect(ligacoes).toHaveLength(2));
    expect(ligacoes[1].confirmado).toBe(true);
    expect(posts).toEqual([]);
  });

  it("Wandinha fora do grupo: mostra o motivo e não liga", async () => {
    atual = previa({ segurado: true });
    vi.mocked(fetchApi).mockImplementation(async (_url: any, init: any) => {
      if (init?.method !== "POST") return resposta(atual);
      return resposta({ error: { code: "WANDINHA_FORA", message: "A Wandinha não está no grupo. Adicione o número dela e tente de novo." } }, 409);
    });
    abrir();
    fireEvent.click(await screen.findByText("Já criou o grupo do cliente à mão? Ligar pelo link"));
    fireEvent.change(screen.getByLabelText("Link de convite do grupo do cliente"), { target: { value: "https://chat.whatsapp.com/AbCdEfGhIjKl" } });
    fireEvent.click(screen.getByText("Conferir o link"));
    expect((await screen.findAllByRole("alert")).some((a) => /Wandinha não está no grupo/.test(a.textContent || ""))).toBe(true);
    expect(screen.queryByText("Ligar este grupo à ficha")).toBeNull();
  });
});
