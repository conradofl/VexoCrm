// Vex criador (06/12/2026): a conversa livre que propõe campanhas. A IA (único dublê: sai do processo) devolve o que
// quiser; o que importa é o que o Vexo faz com isso: converte para o formato da campanha, confere com as MESMAS regras
// do POST /api/campaigns, devolve o erro para a IA corrigir e nunca inventa arquivo nem chip. Empresa e textos fictícios.
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversarComVex, converterCampanha, marcasDeIa, sistemaDoVex } from "../services/vexCriador.js";
import { buildImagePayload, validateCampaignAnalyticsMeta } from "../campaign-outbound.js";
import { registerVexCampaignRoutes } from "../domains/campaigns/vexRoutes.js";

afterEach(() => vi.restoreAllMocks());

const ANEXOS = [
  { id: "a1", tipo: "imagem", nome: "vitrine.jpg" },
  { id: "a2", tipo: "video", nome: "instalacao.mp4" },
  { id: "a3", tipo: "audio", nome: "recado.ogg" },
];
const CHIPS = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Chip Ana" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Chip Bruno" },
];
const onze = (base) => Array.from({ length: 11 }, (_, i) => `${base} (${i + 1})`);

const campanhaA = {
  nome: "LED conversa", rotulo: "A", ideia: "gancho de novidade",
  passos: [
    { id: "abre", tipo: "texto", quando: "inicio", texto: "Oi! Chegou novidade na loja", variacoes: onze("Oi, novidade aqui") },
    { id: "oferta", tipo: "texto", quando: "apos_resposta", texto: "Fitas de LED com 15% esta semana." },
    { id: "foto", tipo: "imagem", quando: "junto", anexo: "a1", texto: "Olha a vitrine" },
    { id: "site", tipo: "link", quando: "junto", link: "https://lojaexemplo.com.br/led", texto: "Veja aqui" },
  ],
  bastao: null,
};
const campanhaB = {
  nome: "LED pergunta", rotulo: "B", ideia: "pergunta direta",
  passos: [
    { id: "abre", tipo: "texto", quando: "inicio", texto: "Você usa fita de LED na loja?", variacoes: onze("Usa LED na loja?"), opcoes: [{ numero: 1, rotulo: "Sim", vai_para: "video" }, { numero: 2, rotulo: "Não", fim: "encerra" }], sem_resposta: { dias: 2, vai_para: "lembra" } },
    { id: "video", tipo: "video", quando: "apos_resposta", anexo: "a2", texto: "Veja como fica instalado", depois: "bastao" },
    { id: "lembra", tipo: "texto", quando: "apos_resposta", texto: "Passando para lembrar da novidade", depois: "encerra" },
  ],
  bastao: { chip_ids: [CHIPS[0].id, CHIPS[1].id, "chip-inventado"], ponte: "Vou te passar para o time", abertura: "Oi! Aqui é do time da loja" },
};
const campanhaC = {
  nome: "LED áudio", rotulo: "C", ideia: "recado do dono",
  passos: [
    { id: "abre", tipo: "texto", quando: "inicio", texto: "Posso te mandar um recado rápido?", variacoes: onze("Recado rápido?") },
    { id: "audio", tipo: "audio", quando: "apos_resposta", anexo: "a3" },
  ],
  bastao: null,
};

const iaQueResponde = (...respostas) => {
  const chamadas = [];
  const llm = vi.fn(async (args) => {
    chamadas.push(args);
    const r = respostas[Math.min(chamadas.length - 1, respostas.length - 1)];
    return typeof r === "string" ? r : JSON.stringify(r);
  });
  return { llm, chamadas };
};

const pedido = (texto) => [{ autor: "pessoa", texto }];

describe("Vex criador: a IA propõe, o Vexo confere", () => {
  it("[OBRIGATÓRIO] teste A/B/C com foto, vídeo, áudio, pergunta, lembrete e bastão: tudo passa nas regras da tela", async () => {
    const { llm, chamadas } = iaQueResponde({ resposta: "Montei 3 ângulos para testar.", campanhas: [campanhaA, campanhaB, campanhaC] });
    const r = await conversarComVex({ empresa: "Loja Exemplo", mensagens: pedido("Quero testar 3 jeitos de vender LED"), anexos: ANEXOS, chips: CHIPS }, { llm });
    expect(r.ok).toBe(true);
    expect(r.campanhas.map((c) => c.rotulo)).toEqual(["A", "B", "C"]);
    for (const c of r.campanhas) {
      // com os arquivos de verdade no lugar, a campanha é aceita pela mesma validação do POST /api/campaigns
      const comArquivos = JSON.parse(JSON.stringify(c.analyticsMeta));
      for (const s of comArquivos.sequence) {
        if (c.anexosPorPasso[s.id] && s.image) s.image.dataUrl = "data:image/jpeg;base64,AAAA";
        if (c.anexosPorPasso[s.id] && s.audio) s.audio.dataUrl = "data:audio/ogg;base64,T2dnUw==";
      }
      expect(validateCampaignAnalyticsMeta(comArquivos)).toMatchObject({ valid: true });
      expect(c.analyticsMeta.dispatchOptions.minWaitSeconds).toBeUndefined(); // sem os 15 s que davam 400
    }
    const [a, b, c] = r.campanhas;
    expect(a.anexosPorPasso).toEqual({ foto: "a1" });
    expect(a.analyticsMeta.sequence.find((s) => s.id === "foto").image.dataUrl).toBe(""); // arquivo de mentira não sai
    expect(b.anexosPorPasso).toEqual({ video: "a2" });
    expect(b.analyticsMeta.sequence[0].text).toMatch(/\n\n1\. Sim\n2\. Não$/);
    expect(b.analyticsMeta.sequence[0].reply.timeout).toMatchObject({ days: 2, goTo: "lembra" });
    expect(b.analyticsMeta.dispatchOptions).toMatchObject({ handoffEnabled: true, handoffChipIds: [CHIPS[0].id, CHIPS[1].id], handoffOpenerText: "Oi! Aqui é do time da loja" });
    expect(c.anexosPorPasso).toEqual({ audio: "a3" });
    // a IA recebe os arquivos e os chips pelo id
    expect(chamadas[0].messages[0].content).toContain('a2: video "instalacao.mp4"');
    expect(chamadas[0].messages[0].content).toContain(`${CHIPS[1].id}: Chip Bruno`);
  });

  it("[OBRIGATÓRIO] campanha que quebra regra volta para a IA corrigir; a segunda resposta, certa, é a que sai", async () => {
    const comLinkNoTexto = { ...campanhaA, passos: [{ ...campanhaA.passos[0], texto: "Oi! Veja https://lojaexemplo.com.br" }, ...campanhaA.passos.slice(1)] };
    const { llm, chamadas } = iaQueResponde({ resposta: "ok", campanhas: [comLinkNoTexto] }, { resposta: "Corrigi.", campanhas: [campanhaA] });
    const r = await conversarComVex({ empresa: "Loja Exemplo", mensagens: pedido("Uma campanha de LED"), anexos: ANEXOS, chips: CHIPS }, { llm });
    expect(r.ok).toBe(true);
    expect(r.resposta).toBe("Corrigi.");
    expect(chamadas).toHaveLength(2);
    expect(chamadas[1].messages.at(-1).content).toMatch(/O sistema recusou: .*link/);
  });

  it("arquivo inventado ou de outro tipo é recusado; chip inventado some do bastão", () => {
    const inventado = converterCampanha({ ...campanhaC, passos: [campanhaC.passos[0], { id: "audio", tipo: "audio", quando: "apos_resposta", anexo: "a1" }] }, { anexos: ANEXOS, chips: CHIPS });
    expect(inventado).toMatchObject({ ok: false, erro: expect.stringMatching(/não existe ou não é audio/) });
    const semChip = converterCampanha({ ...campanhaB, bastao: { chip_ids: ["chip-inventado"] } }, { anexos: ANEXOS, chips: CHIPS });
    expect(semChip.ok).toBe(true);
    expect(semChip.campanha.analyticsMeta.dispatchOptions.handoffEnabled).toBe(false);
    expect(semChip.campanha.avisos[0]).toMatch(/escolha quem assume na Jornada/);
  });

  it("abertura com mídia é recusada (trava do passo 1)", () => {
    const r = converterCampanha({ nome: "x", passos: [{ id: "abre", tipo: "imagem", quando: "inicio", anexo: "a1" }, { id: "b", tipo: "texto", quando: "apos_resposta", texto: "oi" }] }, { anexos: ANEXOS });
    expect(r.ok).toBe(false);
  });

  it("conversa sem campanha (a IA só pergunta) e ajuste com a proposta anterior no histórico", async () => {
    const { llm, chamadas } = iaQueResponde({ resposta: "O que você vende?", campanhas: [] });
    const r = await conversarComVex({ empresa: "Loja Exemplo", mensagens: pedido("Monta uma campanha") }, { llm });
    expect(r).toMatchObject({ ok: true, resposta: "O que você vende?", campanhas: [] });

    const ajuste = iaQueResponde({ resposta: "Troquei a abertura.", campanhas: [campanhaA] });
    await conversarComVex(
      {
        empresa: "Loja Exemplo",
        anexos: ANEXOS,
        mensagens: [
          { autor: "pessoa", texto: "Uma campanha de LED" },
          { autor: "vex", texto: "Montei.", proposta: [{ nome: "LED conversa" }] },
          { autor: "pessoa", texto: "Deixa a abertura mais curta" },
        ],
      },
      { llm: ajuste.llm }
    );
    const enviadas = ajuste.chamadas[0].messages;
    expect(enviadas.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(enviadas[2].content).toContain('"nome":"LED conversa"');
    expect(chamadas).toHaveLength(1);
  });

  it("vídeo sai pelo passo de mídia com mediatype video", () => {
    const p = buildImagePayload("5534999990000", { id: "v", type: "image", text: "Veja", image: { name: "x.mp4", type: "video/mp4", dataUrl: "data:video/mp4;base64,AAAA" } });
    expect(p).toMatchObject({ mediatype: "video", mimetype: "video/mp4" });
    const foto = buildImagePayload("5534999990000", { id: "f", type: "image", text: "", image: { name: "x.jpg", type: "image/jpeg", dataUrl: "data:image/jpeg;base64,AAAA" } });
    expect(foto.mediatype).toBe("image");
  });
});

describe("regras de escrita (08/12/2026: storytelling, ganchos, simplificar, anti-IA; sem a voz do Conrado)", () => {
  it("[OBRIGATÓRIO] o prompt leva as regras na voz da empresa cliente, sem a voz do Conrado", () => {
    const p = sistemaDoVex({ empresa: "Loja Exemplo" });
    expect(p).toContain('VOZ: a da empresa "Loja Exemplo"');
    expect(p).toMatch(/gancho, tensão|tensão \(a dor numa cena concreta/);
    expect(p).toMatch(/pergunta de dinheiro ou de tempo/);
    expect(p).toMatch(/uma ideia por frase, até 15 palavras/);
    expect(p).toMatch(/proibido "não é X, é Y"/);
    expect(p).not.toMatch(/Conrado|ex-vendedor|"olha só"/);
  });

  it("revisor: travessão ou 2 marcas de IA recusam; 1 marca isolada passa", () => {
    expect(marcasDeIa(["Não é só uma loja, é uma experiência. O resultado? Vendas."])).toHaveLength(2);
    expect(marcasDeIa(["Chegou a fita — corre"])).toContain("travessão ou underline");
    expect(marcasDeIa(["Manda no e-mail ou no pós-venda", "Oi! Chegou a fita de LED que você pediu"])).toEqual([]);
    const umaMarca = converterCampanha({ ...campanhaC, passos: [{ ...campanhaC.passos[0], texto: "Posso te contar uma novidade crucial?" }, campanhaC.passos[1]] }, { anexos: ANEXOS });
    expect(umaMarca.ok).toBe(true);
    const duas = converterCampanha({ ...campanhaC, passos: [{ ...campanhaC.passos[0], texto: "Imagine só: uma jornada nova na loja" }, campanhaC.passos[1]] }, { anexos: ANEXOS });
    expect(duas).toMatchObject({ ok: false, erro: expect.stringMatching(/cara de IA/) });
  });

  it("[OBRIGATÓRIO] campanha com cara de IA volta para a IA reescrever; a versão limpa é a que sai", async () => {
    const comIa = { ...campanhaA, passos: [{ ...campanhaA.passos[0], texto: "Não é só LED, é uma jornada de luz — confira" }, ...campanhaA.passos.slice(1)] };
    const { llm, chamadas } = iaQueResponde({ resposta: "ok", campanhas: [comIa] }, { resposta: "Reescrevi.", campanhas: [campanhaA] });
    const r = await conversarComVex({ empresa: "Loja Exemplo", mensagens: pedido("Campanha de LED"), anexos: ANEXOS, chips: CHIPS }, { llm });
    expect(r).toMatchObject({ ok: true, resposta: "Reescrevi." });
    expect(chamadas[1].messages.at(-1).content).toMatch(/cara de IA .*travessão/);
  });
});

describe("rota /api/campaigns/vex/conversa", () => {
  function montar({ llm }) {
    const rotas = {};
    const app = { post: (caminho, ...h) => (rotas[caminho] = h.at(-1)) };
    registerVexCampaignRoutes(app, {
      requireFirebaseAuth: () => {},
      requireCampaignDispatchAccess: () => {},
      resolveAuthorizedClientId: (_req, res, pedidoId) => {
        if (pedidoId !== "loja-exemplo") {
          res.status(403).json({ error: { code: "FORBIDDEN" } });
          return null;
        }
        return pedidoId;
      },
      sendError: (res, status, code, message) => res.status(status).json({ error: { code, message } }),
      getClientName: async () => "Loja Exemplo",
      getLeadClientEvolutionInstances: async () => [{ id: CHIPS[0].id, name: "Chip Ana", active: true }, { id: "desligado", name: "Velho", active: false }],
      llm,
    });
    return rotas["/api/campaigns/vex/conversa"];
  }
  const resposta = () => {
    const out = { status: 200, body: null };
    const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
    return { out, res };
  };

  it("[OBRIGATÓRIO] só conversa na empresa que o login pode ver; chips desligados não vão para a IA", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { llm, chamadas } = iaQueResponde({ resposta: "Montei.", campanhas: [campanhaA] });
    const rota = montar({ llm });
    const ok = resposta();
    await rota({ body: { clientId: "loja-exemplo", mensagens: pedido("LED"), anexos: ANEXOS }, authAccess: { email: "gestor@exemplo.test" } }, ok.res);
    expect(ok.out.status).toBe(200);
    expect(ok.out.body.item.campanhas).toHaveLength(1);
    expect(chamadas[0].messages[0].content).not.toContain("Velho");

    const outra = resposta();
    await rota({ body: { clientId: "outra-loja", mensagens: pedido("LED") } }, outra.res);
    expect(outra.out.status).toBe(403);
    expect(llm).toHaveBeenCalledTimes(1);
  });
});
