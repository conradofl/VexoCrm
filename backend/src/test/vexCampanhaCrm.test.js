// "Criar campanha com o Vex" dentro do Vexo (05/12/2026). O motor do Vex escreve a campanha nos três formatos da tela
// e a sequência passa pelas MESMAS validações do POST /api/campaigns (normalize + validate), que é por onde a tela cria
// o rascunho. Dublê só na IA (sai do processo). Empresa e textos fictícios.
import { afterEach, describe, expect, it, vi } from "vitest";
import { escreverCampanhaVex, conferirPasso1 } from "../services/vexCampanha.js";
import { normalizeCampaignAnalyticsMeta, validateCampaignAnalyticsMeta } from "../campaign-outbound.js";
import { registerVexCampaignRoutes } from "../domains/campaigns/vexRoutes.js";

afterEach(() => vi.restoreAllMocks());

const aberturas = (pergunta = false) =>
  Array.from({ length: 12 }, (_, i) => (pergunta ? `Você ainda usa fita de LED na loja? (${i + 1})` : `Oi! Chegou novidade aqui na loja (${i + 1})`));

function iaFalsa({ pergunta = false, porta = ["Esta semana tem 15% de desconto nas fitas.", "Quer que eu separe para você?"] } = {}) {
  const chamadas = [];
  const llm = vi.fn(async (args) => {
    chamadas.push(args);
    const [abertura, ...variacoes] = aberturas(pergunta);
    return JSON.stringify({ abertura, variacoes, porta, resumo: "Abre curto e manda a oferta depois." });
  });
  return { llm, chamadas };
}

const validaComoATela = (analyticsMeta) => {
  const meta = normalizeCampaignAnalyticsMeta(analyticsMeta);
  return { meta, resultado: validateCampaignAnalyticsMeta(meta) };
};

describe("Vex na tela: os três formatos", () => {
  it("[OBRIGATÓRIO] conversa: abertura só texto, conteúdo depois da resposta, link num passo de link; passa na validação da tela", async () => {
    const { llm } = iaFalsa();
    const r = await escreverCampanhaVex({ empresa: "Loja Exemplo", oferta: "Fitas de LED com 15% de desconto esta semana.", link: "https://lojaexemplo.com.br/led", formato: "conversa" }, { llm });
    expect(r.ok).toBe(true);
    const seq = r.analyticsMeta.sequence;
    expect(seq.map((p) => [p.type, p.triggerMode])).toEqual([
      ["text", "immediate"], ["text", "after_reply"], ["text", "with_previous"], ["link", "with_previous"],
    ]);
    expect(seq[0].textVariants).toHaveLength(11);
    expect(seq.at(-1).linkUrl).toBe("https://lojaexemplo.com.br/led");
    expect(r.analyticsMeta.vex).toMatchObject({ origem: "crm", formato: "conversa" });
    expect(r.analyticsMeta.dispatchOptions.waitForReply).toBe(true);
    expect(validaComoATela(r.analyticsMeta).resultado).toMatchObject({ valid: true });
  });

  it("[OBRIGATÓRIO] pergunta: abertura vira 1 Sim / 2 Não em todas as variações; Sim abre o conteúdo, Não encerra; passa na validação", async () => {
    const { llm, chamadas } = iaFalsa({ pergunta: true });
    const r = await escreverCampanhaVex({ empresa: "Loja Exemplo", oferta: "Fitas de LED com 15% de desconto esta semana.", formato: "pergunta" }, { llm });
    expect(r.ok).toBe(true);
    const [abertura] = r.analyticsMeta.sequence;
    expect(abertura.text).toMatch(/\n\n1\. Sim\n2\. Não$/);
    expect(abertura.textVariants.every((t) => /1\. Sim\n2\. Não$/.test(t))).toBe(true);
    expect(abertura.reply.options.map((o) => [o.number, o.label, o.goTo, o.end])).toEqual([
      [1, "Sim", "vex-porta-1", null],
      [2, "Não", null, "close"],
    ]);
    expect(chamadas[0].messages[0].content).toMatch(/PERGUNTA de sim ou não/);
    const { meta, resultado } = validaComoATela(r.analyticsMeta);
    expect(resultado).toMatchObject({ valid: true });
    expect(meta.sequence[0].reply.options).toHaveLength(2);
  });

  it("[OBRIGATÓRIO] convite: uma frase só depois da resposta e o link; sem link é recusado antes de chamar a IA", async () => {
    const { llm } = iaFalsa({ porta: ["Separei a página com as fitas para você ver com calma.", "sobra"] });
    const r = await escreverCampanhaVex({ empresa: "Loja Exemplo", oferta: "Fitas de LED com 15% de desconto esta semana.", link: "https://lojaexemplo.com.br/led", formato: "convite" }, { llm });
    expect(r.ok).toBe(true);
    expect(r.analyticsMeta.sequence.map((p) => p.type)).toEqual(["text", "text", "link"]);
    expect(validaComoATela(r.analyticsMeta).resultado).toMatchObject({ valid: true });

    const semLink = iaFalsa();
    const r2 = await escreverCampanhaVex({ empresa: "Loja Exemplo", oferta: "Fitas de LED com 15% de desconto esta semana.", formato: "convite" }, { llm: semLink.llm });
    expect(r2).toMatchObject({ ok: false, erro: expect.stringMatching(/precisa do link/) });
    expect(semLink.llm).not.toHaveBeenCalled();
  });

  it("recusa oferta curta, link quebrado e IA que insiste em link na abertura (nada é devolvido)", async () => {
    const { llm } = iaFalsa();
    expect(await escreverCampanhaVex({ oferta: "LED", formato: "conversa" }, { llm })).toMatchObject({ ok: false });
    expect(await escreverCampanhaVex({ oferta: "Fitas de LED com desconto.", link: "lojaexemplo", formato: "conversa" }, { llm })).toMatchObject({ ok: false, erro: expect.stringMatching(/https/) });
    const teimosa = vi.fn(async () => JSON.stringify({ abertura: "Veja https://x.com", variacoes: aberturas(), porta: ["ok"], resumo: "" }));
    const r = await escreverCampanhaVex({ oferta: "Fitas de LED com desconto.", formato: "conversa" }, { llm: teimosa });
    expect(r.ok).toBe(false);
    expect(teimosa).toHaveBeenCalledTimes(3);
  });

  it("a trava do passo 1 continua valendo para o formato pergunta", () => {
    expect(conferirPasso1([{ id: "a", order: 1, type: "text", text: "Quer ver? https://x.com\n\n1. Sim\n2. Não", triggerMode: "immediate" }], { waitForReply: true })).toMatch(/link/);
  });
});

describe("rota /api/campaigns/vex/textos", () => {
  function montarRotas({ autorizada = "loja-exemplo", llm } = {}) {
    const rotas = {};
    const app = { post: (caminho, ...h) => (rotas[caminho] = h.at(-1)) };
    const resolveAuthorizedClientId = vi.fn((_req, res, pedido) => {
      if (pedido !== autorizada) {
        res.status(403).json({ error: { code: "FORBIDDEN" } });
        return null;
      }
      return pedido;
    });
    registerVexCampaignRoutes(app, {
      requireFirebaseAuth: () => {},
      requireCampaignDispatchAccess: () => {},
      resolveAuthorizedClientId,
      sendError: (res, status, code, message) => res.status(status).json({ error: { code, message } }),
      getClientName: async () => "Loja Exemplo",
      llm,
    });
    return { rotas, resolveAuthorizedClientId };
  }
  const resposta = () => {
    const out = { status: 200, body: null };
    const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
    return { out, res };
  };

  it("[OBRIGATÓRIO] escreve só para a empresa que o login pode ver; outra empresa não chega na IA", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { llm } = iaFalsa();
    const { rotas } = montarRotas({ llm });
    const req = { body: { clientId: "loja-exemplo", oferta: "Fitas de LED com 15% de desconto.", formato: "conversa" }, authAccess: { email: "gestor@exemplo.test" } };
    const ok = resposta();
    await rotas["/api/campaigns/vex/textos"](req, ok.res);
    expect(ok.out.status).toBe(200);
    expect(ok.out.body.item.analyticsMeta.vex).toMatchObject({ origem: "crm", pedidoPor: "gestor@exemplo.test" });

    const outra = resposta();
    await rotas["/api/campaigns/vex/textos"]({ ...req, body: { ...req.body, clientId: "outra-loja" } }, outra.res);
    expect(outra.out.status).toBe(403);
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it("pedido recusado pelo Vex responde 422 com o motivo para a tela", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { rotas } = montarRotas({ llm: iaFalsa().llm });
    const r = resposta();
    await rotas["/api/campaigns/vex/textos"]({ body: { clientId: "loja-exemplo", oferta: "LED" } }, r.res);
    expect(r.out.status).toBe(422);
    expect(r.out.body.error.message).toMatch(/Conte em poucas palavras/);
  });
});
