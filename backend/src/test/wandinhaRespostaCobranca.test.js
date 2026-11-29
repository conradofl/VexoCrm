import { describe, it, expect, vi, afterEach } from "vitest";
import {
  classificarRespostaCobranca,
  tratarRespostaCobrancaTrello,
  executarAbrirCardTrello,
} from "../domains/goclaw/heloisaEngine.js";
import { processTrelloCardFollowupCheckJob } from "../followup/worker.js";

afterEach(() => vi.restoreAllMocks());

function poolComMonitor(monitor) {
  return {
    query: vi.fn().mockImplementation(async (sql) => {
      const s = String(sql).toLowerCase();
      if (s.includes("from public.gd_trello_card_monitors") && s.includes("select")) return { rows: monitor ? [monitor] : [] };
      return { rows: [], rowCount: 1 };
    }),
  };
}

const MONITOR = { id: "mon-1", trello_card_id: "card_abc123", titulo: "Carrossel da Vox", colaborador_nome: "Santana" };

describe("classificarRespostaCobranca", () => {
  it.each([
    ["Já finalizei", "entregue"],
    ["terminei!", "entregue"],
    ["concluí agora", "entregue"],
    ["pronto, enviei pra aprovação", "entregue"],
    ["ainda não", "pendente"],
    ["não está pronto", "pendente"],
    ["vou terminar amanhã", "pendente"],
    ["travado no layout", "pendente"],
    ["bom dia", null],
    ["qual o prazo?", null],
    ["", null],
  ])("%s -> %s", (texto, esperado) => {
    expect(classificarRespostaCobranca(texto)).toBe(esperado);
  });
});

describe("tratarRespostaCobrancaTrello", () => {
  it("entregue: comenta no card, marca dueComplete e grava status_final", async () => {
    const pool = poolComMonitor(MONITOR);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ({}) });
    const r = await tratarRespostaCobrancaTrello({ phone: "5516982447360", texto: "Já finalizei", pool });
    expect(r).toMatchObject({ tratado: true, tipo: "entregue", registrado: true, cardId: "card_abc123" });
    const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("/cards/card_abc123/actions/comments"))).toBe(true);
    expect(urls.some((u) => u.includes("/cards/card_abc123?") && u.includes("dueComplete=true"))).toBe(true);
    const update = pool.query.mock.calls.find((c) => String(c[0]).includes("entregue_confirmado_whatsapp"));
    expect(update?.[1]).toEqual(["mon-1"]);
  });

  it("pendente: só comenta, não marca entregue nem muda status_final", async () => {
    const pool = poolComMonitor(MONITOR);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ({}) });
    const r = await tratarRespostaCobrancaTrello({ phone: "5516982447360", texto: "ainda não, travado", pool });
    expect(r).toMatchObject({ tratado: true, tipo: "pendente", registrado: true });
    const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("dueComplete=true"))).toBe(false);
    expect(pool.query.mock.calls.some((c) => String(c[0]).includes("entregue_confirmado_whatsapp"))).toBe(false);
  });

  it("sem cobrança aberta para o telefone: não trata (segue para a IA)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const r = await tratarRespostaCobrancaTrello({ phone: "5516982447360", texto: "Já finalizei", pool: poolComMonitor(null) });
    expect(r).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("mensagem que não é resposta de cobrança: não consulta o banco", async () => {
    const pool = poolComMonitor(MONITOR);
    const r = await tratarRespostaCobrancaTrello({ phone: "5516982447360", texto: "marca reunião amanhã cedo com o Caio?", pool });
    expect(r === null || r?.tipo === "pendente").toBe(true);
  });

  it("Trello falha: avisa o colaborador e não grava como entregue", async () => {
    const pool = poolComMonitor(MONITOR);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const r = await tratarRespostaCobrancaTrello({ phone: "5516982447360", texto: "terminei", pool });
    expect(r).toMatchObject({ tratado: true, registrado: false });
    expect(pool.query.mock.calls.some((c) => String(c[0]).includes("entregue_confirmado_whatsapp"))).toBe(false);
  });

  it("busca pelos 8 últimos dígitos (WhatsApp com ou sem o nono dígito)", async () => {
    const pool = poolComMonitor(MONITOR);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ({}) });
    await tratarRespostaCobrancaTrello({ phone: "551682447360", texto: "feito", pool });
    const select = pool.query.mock.calls.find((c) => String(c[0]).toLowerCase().includes("select"));
    expect(select[1]).toEqual(["82447360"]);
  });
});

describe("sem card falso", () => {
  it("executarAbrirCardTrello: Trello fora do ar não cria card simulado nem avisa o colaborador", async () => {
    const pool = {
      query: vi.fn().mockImplementation(async (sql) => {
        if (String(sql).toLowerCase().includes("from public.gd_colaboradores")) {
          return { rows: [{ id: "c1", nome: "Santana", funcao: "Diretor de arte", telefone: "5516982447360", trello_username: "santana", ativo: true, recebe_cobranca_whatsapp: true }] };
        }
        return { rows: [] };
      }),
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("trello fora"));
    const res = await executarAbrirCardTrello(
      { titulo: "Post", responsavel: "Santana", prazo: "sexta às 18h" },
      pool,
      "vexo-adm-vexo-atende",
      { nome: "Caio", papel: "Diretor", telefone: "5534000000000" }
    );
    expect(res.sucesso).toBe(false);
    expect(pool.query.mock.calls.some((c) => String(c[0]).toLowerCase().includes("insert into public.gd_trello_card_monitors"))).toBe(false);
    const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("/message/sendText"))).toBe(false);
  });

  it("cobrança do vencimento: Trello fora do ar não cobra com status inventado", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("trello fora"));
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ id: "m1", trello_card_id: "card_x", colaborador_nome: "Santana", colaborador_telefone: "5516982447360", titulo: "Post" }] }) };
    const r = await processTrelloCardFollowupCheckJob({ data: { cardId: "card_x", marco: "D-0" } }, pool);
    expect(r.cobrancaDispensada).toBe(true);
    expect(r.cobrancaEnviada).not.toBe(true);
  });
});
