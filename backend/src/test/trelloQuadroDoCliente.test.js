import { describe, it, expect, vi, afterEach } from "vitest";
import { resolveTrelloBoard, createTrelloCard, ehQuadroDeGestao, TRELLO_QUADRO_NAO_ACHADO } from "../services/trelloService.js";

// Quadros como a workspace da GD tem hoje (o filtro de fechados também é aplicado no código).
const QUADROS = [
  { id: "a".repeat(24), name: "GESTÃO - GD", shortLink: "gest0001", closed: false },
  { id: "b".repeat(24), name: "GESTÃO HOSTERY", shortLink: "gest0002", closed: false },
  { id: "c".repeat(24), name: "Geração Digital", shortLink: "oLurW041", closed: false },
  { id: "d".repeat(24), name: "Agência Geração Digital", shortLink: "agen0001", closed: true },
  { id: "e".repeat(24), name: "UdiCapas", shortLink: "udic0001", closed: false },
  { id: "f".repeat(24), name: "VP Litoral Norte", shortLink: "vplt0001", closed: false },
  { id: "1".repeat(24), name: "Nous Gestão", shortLink: "nous0001", closed: false },
];

function mockWorkspace(quadros = QUADROS) {
  const urls = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    urls.push(String(url));
    if (String(url).includes("/organizations/socialmediagdigital/boards")) return { ok: true, json: async () => quadros };
    return { ok: true, json: async () => [] };
  });
  return { spy, urls };
}

afterEach(() => vi.restoreAllMocks());

describe("Wandinha: demanda de cliente vai para o quadro do cliente, nunca para o de Gestão", () => {
  it("ehQuadroDeGestao: Gestão GD não é Geração Digital; Gestão Hostery não é Hostery", () => {
    for (const n of ["GESTÃO - GD", "GESTÃO HOSTERY", "Gestão Hoster"]) expect(ehQuadroDeGestao(n)).toBe(true);
    for (const n of ["Geração Digital", "Hostery", "UdiCapas", "Gestora Ana", "Nous Gestão"]) expect(ehQuadroDeGestao(n)).toBe(false);
  });

  it("compara o nome inteiro sem acento e sem espaço, só em quadros abertos", async () => {
    const { urls } = mockWorkspace();
    expect(await resolveTrelloBoard({ clientName: "UDI Capas" })).toBe("e".repeat(24));
    expect(await resolveTrelloBoard({ clientName: "Geracao Digital" })).toBe("c".repeat(24)); // não o fechado "Agência Geração Digital"
    expect(urls[0]).toContain("filter=open");
    expect(await resolveTrelloBoard({ clientName: "Nous Gestão" })).toBe("1".repeat(24)); // cliente, mesmo com Gestão no fim
  });

  it("cliente 'GD' não cai no GESTÃO - GD: falha pedindo o quadro", async () => {
    mockWorkspace();
    await expect(resolveTrelloBoard({ clientName: "GD" })).rejects.toMatchObject({ code: TRELLO_QUADRO_NAO_ACHADO });
  });

  it("cliente sem quadro falha com mensagem para perguntar, em vez do quadro padrão", async () => {
    mockWorkspace();
    const prev = process.env.TRELLO_BOARD_ID;
    process.env.TRELLO_BOARD_ID = "a".repeat(24);
    try {
      await expect(resolveTrelloBoard({ clientName: "Iluminus" })).rejects.toThrow(/Pergunte qual é o quadro do cliente/);
    } finally {
      if (prev === undefined) delete process.env.TRELLO_BOARD_ID; else process.env.TRELLO_BOARD_ID = prev;
    }
  });

  it("nome de uma palavra não vira identificador; só link, shortLink de 8 ou id de 24", async () => {
    mockWorkspace();
    await expect(resolveTrelloBoard({ boardIdOrUrl: "Iluminus Moveis" })).resolves.toBeDefined(); // sem cliente: interno
    expect(await resolveTrelloBoard({ boardIdOrUrl: "https://trello.com/b/oLurW041/geracao-digital" })).toBe("oLurW041");
    expect(await resolveTrelloBoard({ boardIdOrUrl: "oLurW041" })).toBe("oLurW041");
    expect(await resolveTrelloBoard({ boardIdOrUrl: "c".repeat(24) })).toBe("c".repeat(24));
    // "Iluminus" (8 letras sem ser link) com cliente: busca pelo nome e falha, não usa como id
    await expect(resolveTrelloBoard({ boardIdOrUrl: "Iluminus Ltda", clientName: "Iluminus" })).rejects.toMatchObject({ code: TRELLO_QUADRO_NAO_ACHADO });
  });

  it("demanda interna (sem cliente) continua no quadro padrão de Gestão", async () => {
    mockWorkspace();
    const prev = process.env.TRELLO_BOARD_ID;
    process.env.TRELLO_BOARD_ID = "a".repeat(24);
    try {
      expect(await resolveTrelloBoard({})).toBe("a".repeat(24));
    } finally {
      if (prev === undefined) delete process.env.TRELLO_BOARD_ID; else process.env.TRELLO_BOARD_ID = prev;
    }
  });

  it("createTrelloCard com cliente não usa o quadro padrão quando o cliente não tem quadro", async () => {
    const { urls } = mockWorkspace();
    await expect(
      createTrelloCard({ name: "Arte", clientName: "Iluminus", boardId: "a".repeat(24), apiKey: "k", token: "t", allowMock: false })
    ).rejects.toMatchObject({ code: TRELLO_QUADRO_NAO_ACHADO });
    expect(urls.some((u) => u.includes(`/boards/${"a".repeat(24)}/`))).toBe(false);
  });

  it("createTrelloCard sem cliente vai ao quadro padrão", async () => {
    const { urls } = mockWorkspace();
    await createTrelloCard({ name: "Interna", boardId: "a".repeat(24), apiKey: "k", token: "t", allowMock: true }).catch(() => {});
    expect(urls.some((u) => u.includes(`/boards/${"a".repeat(24)}/lists`))).toBe(true);
  });
});

describe("Coluna da Wandinha", () => {
  it("ensureHeloisaList acha 'Wandinha' e o nome antigo 'Agente Heloisa' sem criar coluna nova", async () => {
    const { ensureHeloisaList } = await import("../services/trelloService.js");
    for (const nome of ["Wandinha", "Agente Heloisa", "Heloísa"]) {
      let criou = false;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, opts) => {
        if (opts?.method === "POST") { criou = true; return { ok: true, json: async () => ({ id: "nova", name: "Wandinha" }) }; }
        return { ok: true, json: async () => [{ id: "gaveta", name: "Gaveta" }, { id: "col", name: nome }] };
      });
      const r = await ensureHeloisaList({ boardId: "q", apiKey: "k", token: "t", allowMock: false });
      expect(r.id).toBe("col");
      expect(criou).toBe(false);
      vi.restoreAllMocks();
    }
  });
});

describe("Demanda pedida pelo cliente (regra do Caio)", () => {
  async function abrir(params, colunas) {
    const { executarAbrirCardTrello } = await import("../domains/goclaw/heloisaEngine.js");
    const COLABS = {
      santana: { id: "c1", nome: "Santana", telefone: "5516900000001", trello_username: "felipesantanamoraes", ativo: true },
      caio: { id: "c2", nome: "Caio", telefone: "5534900000002", trello_username: "caio", ativo: true },
    };
    const pool = { query: vi.fn().mockImplementation(async (sql, args = []) => {
      if (sql.includes("gd_colaboradores")) {
        const termo = String(args[1] || "").toLowerCase();
        return { rows: [termo.includes("caio") ? COLABS.caio : COLABS.santana] };
      }
      if (sql.includes("gd_trello_card_monitors")) return { rows: [{ id: "mon-1" }] };
      return { rows: [] };
    }) };
    let card = null;
    const envios = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, opts) => {
      const u = String(url);
      if (u.includes("/organizations/socialmediagdigital/boards")) return { ok: true, json: async () => QUADROS };
      if (u.includes("/lists") && !opts?.method) return { ok: true, json: async () => colunas };
      if (u.includes("/members")) return { ok: true, json: async () => [{ id: "m1", username: "felipesantanamoraes" }] };
      if (u.includes("api.trello.com/1/cards") && opts?.method === "POST") {
        card = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ id: "card1", ...card, shortUrl: "https://trello.com/c/card1" }) };
      }
      if (opts?.method === "POST" && opts?.body) envios.push(String(opts.body));
      return { ok: true, json: async () => ({ key: { id: "msg1" } }) };
    });
    const res = await executarAbrirCardTrello(params, pool, "vexo-adm-wandinha-gd", { nome: "Conrado" });
    // Em teste o WhatsApp real é suprimido; quem é avisado fica gravado no monitor do card (nome e telefone).
    const monitor = pool.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.gd_trello_card_monitors"));
    const avisados = monitor ? monitor[1].map(String) : [];
    return { res, card, envios: avisados };
  }
  const COLS_CLIENTE = [{ id: "gaveta", name: "Gaveta" }, { id: "wand", name: "Wandinha" }, { id: "edit", name: "Vídeos para editar" }];

  it("vai para a coluna Wandinha do quadro do cliente, sem atribuir ninguém, e avisa o Caio", async () => {
    const { res, card, envios } = await abrir({ titulo: "Arte de Natal", responsavel: "Santana", prazo: "20/12 às 18h", cliente: "UDI Capas", lista_destino: "Criação de Artes" }, COLS_CLIENTE);
    expect(res.sucesso).toBe(true);
    expect(card.idList).toBe("wand");
    expect(card.idMembers || []).toHaveLength(0);
    expect(envios).toContain("5534900000002");
    expect(envios.includes("5516900000001")).toBe(false);
    expect(res.mensagem).toMatch(/Avisei o Caio para aprovar a data e encaminhar/);
  });

  it("sem coluna Wandinha, vai para a primeira coluna (não cria coluna) e o Caio é avisado igual", async () => {
    const { card, envios } = await abrir({ titulo: "Vídeo", responsavel: "Santana", prazo: "20/12 às 18h", cliente: "UDI Capas" }, [{ id: "gaveta", name: "Gaveta" }, { id: "edit", name: "Vídeos para editar" }]);
    expect(card.idList).toBe("gaveta");
    expect(envios.includes("5534900000002")).toBe(true);
  });

  it("demanda interna (sem cliente) segue para o responsável", async () => {
    process.env.TRELLO_BOARD_ID = "a".repeat(24);
    try {
      const { card, envios } = await abrir({ titulo: "Interna", responsavel: "Santana", prazo: "20/12 às 18h", lista_destino: "Felipe Santana" }, [{ id: "felipe", name: "Felipe Santana" }, { id: "caio", name: "Caio Almeida" }]);
      expect(card.idList).toBe("felipe");
      expect(envios.includes("5516900000001")).toBe(true);
      expect(envios.includes("5534900000002")).toBe(false);
    } finally { delete process.env.TRELLO_BOARD_ID; }
  });
});

describe("Regra do Caio (10/12): GESTÃO organiza; criação de arte/vídeo vai ao quadro do cliente", () => {
  it("ehCriacaoDeArteOuVideo: pelo tipo; sem tipo, pelo título", async () => {
    const { ehCriacaoDeArteOuVideo } = await import("../domains/goclaw/heloisaEngine.js");
    expect(ehCriacaoDeArteOuVideo("arte")).toBe(true);
    expect(ehCriacaoDeArteOuVideo("video")).toBe(true);
    expect(ehCriacaoDeArteOuVideo("Vídeo")).toBe(true);
    expect(ehCriacaoDeArteOuVideo("interna", "Arte de Natal")).toBe(false);
    expect(ehCriacaoDeArteOuVideo("organizacao")).toBe(false);
    expect(ehCriacaoDeArteOuVideo(null, "Carrossel institucional")).toBe(true);
    expect(ehCriacaoDeArteOuVideo(null, "Felipe restaurar talheres das fotos do Cafeeiro")).toBe(false);
    expect(ehCriacaoDeArteOuVideo(null, "Organizar a parte de postagens")).toBe(false); // "parte" não é "arte"
  });

  it("tarefa interna que cita o cliente fica no GESTÃO, para o responsável", async () => {
    const { executarAbrirCardTrello } = await import("../domains/goclaw/heloisaEngine.js");
    const santana = { id: "c1", nome: "Santana", telefone: "5516900000001", trello_username: "felipesantanamoraes", ativo: true };
    const pool = { query: vi.fn().mockImplementation(async (sql) => {
      if (sql.includes("gd_colaboradores")) return { rows: [santana] };
      if (sql.includes("gd_trello_card_monitors")) return { rows: [{ id: "m" }] };
      return { rows: [] };
    }) };
    const urls = []; let card = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, opts) => {
      const u = String(url); urls.push(u);
      if (u.includes("/organizations/")) return { ok: true, json: async () => QUADROS };
      if (u.includes("/lists") && !opts?.method) return { ok: true, json: async () => [{ id: "felipe", name: "Felipe Santana" }] };
      if (u.includes("/members")) return { ok: true, json: async () => [{ id: "m1", username: "felipesantanamoraes" }] };
      if (u.includes("api.trello.com/1/cards") && opts?.method === "POST") { card = JSON.parse(opts.body); return { ok: true, json: async () => ({ id: "k", ...card, shortUrl: "https://trello.com/c/k" }) }; }
      return { ok: true, json: async () => ({}) };
    });
    process.env.TRELLO_BOARD_ID = "a".repeat(24);
    try {
      const res = await executarAbrirCardTrello({ titulo: "Felipe restaurar talheres das fotos do Cafeeiro", responsavel: "Santana", prazo: "20/12 às 18h", cliente: "Cafeeiro", tipo_demanda: "interna", lista_destino: "Felipe Santana" }, pool, "vexo-adm-wandinha-gd", { nome: "Caio" });
      expect(res.sucesso).toBe(true);
      expect(urls.some((u) => u.includes(`/boards/${"a".repeat(24)}/lists`))).toBe(true); // quadro padrão (GESTÃO)
      expect(urls.some((u) => u.includes("/organizations/"))).toBe(false); // nem procurou o quadro do cliente
      expect(card.idList).toBe("felipe");
      const monitor = pool.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO public.gd_trello_card_monitors"));
      expect(monitor[1]).toContain("5516900000001");
    } finally { delete process.env.TRELLO_BOARD_ID; }
  });
});
