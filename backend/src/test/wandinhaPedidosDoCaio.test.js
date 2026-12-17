// Pedidos reais do Caio que a Wandinha errou (15/12/2026 e 18 a 20/11/2026), com nomes e números trocados.
//
// SQL de verdade (PGlite) em heloisa_execucoes e events. Dublê só no que sai do processo: a IA e o Google (fetch) e o
// envio pela Evolution. Nenhuma mensagem, convite ou evento real.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

vi.mock("../services/evolution.js", async (original) => ({
  ...(await original()),
  sendTextMessageViaEvolution: vi.fn(async () => ({ waMessageId: "msg-teste" })),
}));
vi.mock("../chatbot-ai-engine.js", async (original) => ({ ...(await original()), transcribeAudio: vi.fn(async () => null) }));

import {
  avisarPedidoAtrasado,
  executarAtualizarCompromisso,
  executarCancelarCompromisso,
  executarCriarFollowup,
  processarMensagemHeloisa,
  processarVozHeloisa,
} from "../domains/goclaw/heloisaEngine.js";
import {
  afirmaQueFez,
  agruparPedido,
  contatoSolto,
  definirEsperasWandinha,
  drenarPedidosWandinha,
  interpretarConfirmacao,
  temOrdemDeEnvio,
} from "../domains/goclaw/wandinhaConversa.js";
import { transcribeAudio } from "../chatbot-ai-engine.js";
import { sendTextMessageViaEvolution } from "../services/evolution.js";

const CAIO = "5534997719779";
const TERCEIRO = "5534900001111";
const AGENDA_CAIO = "caioalmeidamrk@gmail.com";
const ambiente = { ...process.env };

let db;
let pool;
let ia; // respostas da IA, em ordem; função recebe o corpo enviado
let pedidosIa;
let google; // { gravar: status, eventos: Map, chamadas: [] }

const fala = (content) => ({ role: "assistant", content });
let nCall = 0;
const chama = (...tools) => ({
  role: "assistant",
  content: null,
  tool_calls: tools.map(([name, args]) => ({ id: `call_${++nCall}`, type: "function", function: { name, arguments: JSON.stringify(args) } })),
});
const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE public.heloisa_execucoes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), canal VARCHAR(50), solicitante_nome VARCHAR(150),
      solicitante_telefone VARCHAR(50), solicitante_papel VARCHAR(100), client_id VARCHAR(100), texto_entrada TEXT,
      tipo_entrada VARCHAR(50), ferramenta_executada VARCHAR(100), parametros JSONB DEFAULT '{}', resultado JSONB DEFAULT '{}',
      resposta_saida TEXT, status VARCHAR(50), erro_detalhes TEXT, tempo_execucao_ms INTEGER, created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE public.events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id TEXT, name TEXT, date TIMESTAMPTZ, location TEXT,
      description TEXT, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
    );
    CREATE TABLE public.heloisa_usuarios_autorizados (id UUID DEFAULT gen_random_uuid(), client_id TEXT, nome TEXT, telefone TEXT, papel TEXT, ativo BOOLEAN DEFAULT true);
    CREATE TABLE public.heloisa_agendas (id UUID DEFAULT gen_random_uuid(), nome TEXT, email TEXT, telefone TEXT, papel TEXT, ativo BOOLEAN DEFAULT true, notificar_whatsapp BOOLEAN DEFAULT true, created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE public.gd_colaboradores (id UUID DEFAULT gen_random_uuid(), nome TEXT, funcao TEXT, telefone TEXT, email TEXT,
      trello_username TEXT, recebe_cobranca_whatsapp BOOLEAN DEFAULT true, ativo BOOLEAN DEFAULT true);
    INSERT INTO public.gd_colaboradores (nome, funcao, telefone) VALUES ('Fulano Arte', 'Arte', '5534900002222');
  `);
  pool = {
    query: async (sql, params) => {
      try {
        return await db.query(sql, params);
      } catch (err) {
        if (err?.code === "42P01") return { rows: [], rowCount: 0 };
        throw err;
      }
    },
  };
});
afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  await db.exec("DELETE FROM public.heloisa_execucoes; DELETE FROM public.events;");
  process.env = { ...ambiente, GEMINI_API_KEY: "chave-teste", GOOGLE_CALENDAR_ACCESS_TOKEN: "token-teste", ALLOW_LIVE_GOOGLE_CALENDAR: "true" };
  delete process.env.GROQ_API_KEY;
  delete process.env.LLM_MODEL_LADDER;
  sendTextMessageViaEvolution.mockReset().mockResolvedValue({ waMessageId: "msg-teste" });
  transcribeAudio.mockReset().mockResolvedValue(null);
  ia = [];
  pedidosIa = [];
  google = { gravar: 200, some: false, eventos: new Map(), chamadas: [] };
  for (const m of ["log", "warn", "error"]) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/calendar/v3/")) {
      const metodo = init.method || "GET";
      const [, cal, id] = u.match(/calendars\/([^/]+)\/events(?:\/([^?]+))?/);
      const agenda = decodeURIComponent(cal);
      google.chamadas.push({ metodo, agenda, id, corpo: init.body ? JSON.parse(init.body) : null });
      if (metodo === "POST") {
        // A agenda 'primary' é a do próprio robô: sempre aceita, e ninguém vê.
        if (agenda !== "primary" && google.gravar !== 200) return json({ error: { code: google.gravar } }, google.gravar);
        if (google.semConvite && JSON.parse(init.body).attendees) return json({ error: { code: 403 } }, 403);
        const novo = { htmlLink: `https://www.google.com/calendar/event?eid=${google.eventos.size + 1}`, id: `evt${google.eventos.size + 1}`, status: "confirmed", ...JSON.parse(init.body) };
        if (!google.some) google.eventos.set(novo.id, { ...novo, agenda });
        return json(novo);
      }
      if (!id) return json({ items: [...google.eventos.values()].filter((e) => e.agenda === agenda) });
      const ev = google.eventos.get(id);
      if (!ev || ev.agenda !== agenda) return json({ error: { code: 404 } }, 404);
      if (metodo === "PATCH") Object.assign(ev, JSON.parse(init.body));
      if (metodo === "DELETE") { google.eventos.delete(id); return new Response(null, { status: 204 }); }
      return json(ev);
    }
    if (u.includes("generativelanguage")) {
      const corpo = JSON.parse(init.body);
      pedidosIa.push(corpo);
      const proxima = ia.shift();
      if (!proxima) return new Response("cota", { status: 429 });
      return json({ choices: [{ message: typeof proxima === "function" ? proxima(corpo) : proxima }] });
    }
    return new Response("fora", { status: 401 });
  }));
});
afterEach(() => {
  process.env = { ...ambiente };
  definirEsperasWandinha();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pedir = (texto, extra = {}) => processarMensagemHeloisa({ phone: CAIO, texto, instanceName: "vexo-adm-wandinha-gd", pool, ...extra });
const enviadasPara = (numero) => sendTextMessageViaEvolution.mock.calls.map((c) => c[0]).filter((m) => m.number === numero);
const registros = async () => (await db.query("SELECT * FROM public.heloisa_execucoes ORDER BY created_at")).rows;

describe("Nome + telefone nunca viram mensagem para o terceiro", () => {
  it("[CASO REAL 15/12 21:19] só o contato: ela pergunta o que fazer, sem chamar a IA nem enviar nada", async () => {
    ia = [chama(["enviar_mensagem_whatsapp", { destinatario: "Cliente", telefone: "34900001111", mensagem: "Estética Exemplo" }])];
    const r = await pedir("Estética Exemplo automotiva\n34900001111");
    expect(enviadasPara(TERCEIRO)).toHaveLength(0);
    expect(pedidosIa).toHaveLength(0);
    expect(r.resposta).toContain("O que você quer que eu faça");
    expect(enviadasPara(CAIO)).toHaveLength(1);
  });

  it("mesmo que a IA tente enviar, sem ordem de envio a ferramenta é recusada", async () => {
    ia = [
      chama(["enviar_mensagem_whatsapp", { destinatario: "Cliente", telefone: "34900001111", mensagem: "Estética Exemplo" }]),
      fala("Mensagem enviada para o cliente!"),
    ];
    const r = await pedir("cliente novo chegou hoje, Estética Exemplo, o número dele é o 34900001111, muito bom esse contato viu");
    expect(enviadasPara(TERCEIRO)).toHaveLength(0);
    expect(r.resposta).toContain("Nada foi enviado");
    expect(r.resposta).not.toContain("Mensagem enviada");
  });

  it("ordem clara: mostra destinatário e texto, e só envia depois do sim, uma vez só", async () => {
    ia = [chama(["enviar_mensagem_whatsapp", { destinatario: "Estética Exemplo", telefone: "34900001111", mensagem: "Bom dia! Podemos falar hoje?" }]), fala("Enviado!")];
    const r = await pedir("manda uma mensagem pra Estética Exemplo 34900001111 perguntando se podemos falar hoje");
    expect(enviadasPara(TERCEIRO)).toHaveLength(0);
    expect(r.resposta).toContain("Estética Exemplo");
    expect(r.resposta).toContain("+55 34 90000-1111");
    expect(r.resposta).toContain("Bom dia! Podemos falar hoje?");
    expect(r.resposta).toContain("Ainda não enviei nada");

    const [a, b] = await Promise.all([pedir("Sim, pode mandar."), pedir("sim")]);
    expect(enviadasPara(TERCEIRO)).toHaveLength(1);
    expect(enviadasPara(TERCEIRO)[0].text).toBe("Bom dia! Podemos falar hoje?");
    expect([a.resposta, b.resposta].some((t) => t.includes("Mensagem enviada para Estética Exemplo"))).toBe(true);
  });

  it("não: nada sai", async () => {
    ia = [chama(["enviar_mensagem_whatsapp", { destinatario: "X", telefone: "34900001111", mensagem: "Oi" }]), fala("ok")];
    await pedir("manda oi pro 34900001111");
    const r = await pedir("não, deixa");
    expect(r.resposta).toContain("não mandei nada");
    await pedir("sim");
    expect(enviadasPara(TERCEIRO)).toHaveLength(0);
  });

  it("cobrança de colaborador também espera o sim", async () => {
    ia = [chama(["cobrar_colaborador", { colaborador: "Fulano", mensagem: "Cadê a arte?" }]), fala("Cobrei!")];
    const r = await pedir("cobra o Fulano da arte");
    expect(enviadasPara("5534900002222")).toHaveLength(0);
    expect(r.resposta).toContain("Fulano Arte");
    await pedir("pode");
    expect(enviadasPara("5534900002222")).toHaveLength(1);
  });

  it("[CASO REAL 15/12 17:40] áudio pedindo para avisar o Conrado: pede confirmação, não fica mudo", async () => {
    ia = [chama(["enviar_mensagem_whatsapp", { destinatario: "Conrado", mensagem: "Deu erro ao assinar a proposta. Verifica, por favor?" }]), fala("ok")];
    const r = await pedir("aviso o Conrado que na hora de assinar a proposta aconteceu um erro. Você manda uma mensagem para ele, cobrando isso?", { audioBase64: "AAAA" });
    expect(r.resposta).toContain("Conrado Finzi");
    expect(enviadasPara("5534997817660")).toHaveLength(0);
    await pedir("sim");
    expect(enviadasPara("5534997817660")).toHaveLength(1);
  });

  it("pela voz do CRM vale a mesma regra", async () => {
    ia = [chama(["enviar_mensagem_whatsapp", { destinatario: "Caio", mensagem: "Reunião às 15h" }]), fala("Enviei!")];
    const r = await processarVozHeloisa({ text: "manda pro Caio que a reunião é às 15h", userName: "Conrado Finzi", pool, goclawDir: "/tmp/nao-existe" });
    expect(r.responseText).toContain("Ainda não enviei nada");
    expect(sendTextMessageViaEvolution).not.toHaveBeenCalled();
    const s = await processarVozHeloisa({ text: "sim", userName: "Conrado Finzi", pool, goclawDir: "/tmp/nao-existe" });
    expect(s.responseText).toContain("Mensagem enviada");
    expect(enviadasPara(CAIO)).toHaveLength(1);
  });
});

describe("Agenda: só diz que marcou depois de conferir", () => {
  const PEDIDO = "Estética Exemplo\n34900001111\nWandinha, coloca na minha agenda para eu entrar em contato com esse cliente amanhã, 10 horas da manhã, por favor.";
  const marcar = ["agendar_compromisso", { titulo: "Entrar em contato com Estética Exemplo (34 90000-1111)", data_hora: "2026-12-17 10:00" }];

  it("[CASO REAL 15/12 21:19] o pedido inteiro vira evento na agenda do Caio, conferido", async () => {
    ia = [chama(marcar), fala("Marquei para amanhã às 10h.")];
    const r = await pedir(PEDIDO);
    const [ev] = [...google.eventos.values()];
    expect(ev).toMatchObject({ agenda: AGENDA_CAIO, summary: marcar[1].titulo });
    expect(ev.start.dateTime).toBe("2026-12-17T13:00:00.000Z");
    expect(google.chamadas.map((c) => c.metodo)).toEqual(["POST", "GET"]);
    // Quem conta é o código, com a agenda certa e o link do evento lido de volta. O texto da IA não aparece.
    expect(r.resposta).toContain("Marcado na agenda de Caio Almeida");
    expect(r.resposta).toContain("https://www.google.com/calendar/event?eid=1");
    expect(r.resposta).not.toContain("Marquei");
    expect(enviadasPara(TERCEIRO)).toHaveLength(0);
    expect(JSON.stringify(pedidosIa[0].messages)).toContain("Estética Exemplo");
  });

  it("[CASO REAL 20/11] agenda só com leitura (403): diz que NÃO marcou e não grava na agenda do robô", async () => {
    google.gravar = 403;
    ia = [chama(marcar), fala("Compromisso agendado com sucesso!")];
    const r = await pedir(PEDIDO);
    expect(google.chamadas.some((c) => c.agenda === "primary")).toBe(false);
    expect(r.resposta).toContain("NÃO consegui marcar");
    expect(r.resposta).toContain("Fazer alterações nos eventos");
    expect(r.resposta).toContain("calendar.google.com/calendar/render");
    expect(r.resposta).not.toContain("com sucesso");
    expect((await db.query("SELECT 1 FROM public.events")).rows).toHaveLength(0);
    expect((await registros()).at(-1).status).toBe("aviso");
  });

  it("o Google aceita mas o evento não aparece na conferência: diz que falhou", async () => {
    google.some = true;
    ia = [chama(marcar), fala("Marquei!")];
    const r = await pedir(PEDIDO);
    expect(r.resposta).toContain("NÃO consegui marcar");
  });

  it("[CASO REAL 18/11] vários compromissos no mesmo pedido: cria todos e registra todos", async () => {
    const dias = ["2026-12-19 09:00", "2026-12-21 19:00", "2026-12-26 09:00", "2027-01-05 19:00", "2027-01-09 09:00", "2027-01-12 19:00"];
    ia = [...dias.map((d) => chama(["agendar_compromisso", { titulo: "Aula", data_hora: d }])), fala("Marquei as aulas.")];
    const r = await pedir("coloca na minha agenda estas aulas: 19, 21, 26, 5, 9 e 12");
    expect(google.eventos.size).toBe(dias.length);
    expect(r.resposta.match(/Marcado na agenda/g)).toHaveLength(dias.length);
    expect(Object.keys((await registros()).at(-1).resultado)).toHaveLength(dias.length);
  });

  it("sem duração no pedido, o compromisso tem 1 hora (saía com 10: lia '26-12' da data como horário)", async () => {
    ia = [chama(marcar), fala("ok")];
    expect((await pedir(PEDIDO)).resposta).toContain("(60 min)");
    const [ev] = [...google.eventos.values()];
    expect(new Date(ev.end.dateTime) - new Date(ev.start.dateTime)).toBe(3600000);
  });

  it("data que ela não entende não vira 'agora'; a IA corrige e o pedido sai certo", async () => {
    ia = [chama(["agendar_compromisso", { titulo: "Ligar", data_hora: "amanhã às 10h" }]), chama(["agendar_compromisso", { titulo: "Ligar", data_hora: "2026-12-17 10:00" }]), fala("Marquei para amanhã às 10h.")];
    const r = await pedir("marca na agenda ligar amanhã às 10h");
    expect(google.eventos.size).toBe(1);
    expect(r.resposta).toContain("Marcado na agenda");
    expect(r.resposta).not.toContain("não entendi");
  });

  it("IA diz que marcou sem chamar a ferramenta: não passa", async () => {
    ia = [fala("Prontinho, agendei!"), fala("Agendei com sucesso!"), fala("Prontinho!"), fala("Agendei!")];
    const r = await pedir("marca dentista na minha agenda amanhã às 10h");
    expect(r.resposta).toContain("NÃO fiz nada");
    expect((await registros()).at(-1).status).toBe("erro");
  });

  it("remarcar mexe no evento certo do Google e mantém a duração; sem achar, diz que não achou", async () => {
    ia = [chama(["agendar_compromisso", { titulo: "Aula Vox", data_hora: "2026-12-19 09:00", hora_fim: "12:00" }]), fala("Marquei.")];
    await pedir("marca aula vox na minha agenda sábado das 9 às 12");
    const ok = await executarAtualizarCompromisso({ termo_busca: "Aula Vox", nova_hora_inicio: "14:00" }, pool);
    expect(ok.sucesso).toBe(true);
    const [ev] = [...google.eventos.values()];
    expect(ev.start.dateTime).toBe("2026-12-19T17:00:00.000Z");
    expect(ev.end.dateTime).toBe("2026-12-19T20:00:00.000Z");

    const nada = await executarAtualizarCompromisso({ termo_busca: "Inexistente", nova_hora_inicio: "14:00" }, pool);
    expect(nada).toMatchObject({ sucesso: false });

    const semFiltro = await executarCancelarCompromisso({}, pool);
    expect(semFiltro.sucesso).toBe(false);
    expect(google.eventos.size).toBe(1);
    const cancelou = await executarCancelarCompromisso({ termo_ou_titulo: "Aula Vox" }, pool);
    expect(cancelou).toMatchObject({ sucesso: true, cancelados: 1 });
    expect(google.eventos.size).toBe(0);
  });

  it("[CASO REAL 20/11] 'conserta o horário das aulas': cada aula muda no seu próprio dia", async () => {
    ia = [chama(...["2026-12-19 09:00", "2026-12-26 09:00"].map((d) => ["agendar_compromisso", { titulo: "Aula Vox", data_hora: d }])), fala("ok")];
    await pedir("marca aula vox nos dois sábados às 9h na minha agenda");
    const r = await executarAtualizarCompromisso({ termo_busca: "Aula Vox", nova_hora_inicio: "09:00", nova_hora_fim: "12:00" }, pool);
    expect(r).toMatchObject({ sucesso: true, atualizados: 2 });
    expect([...google.eventos.values()].map((e) => [e.start.dateTime, e.end.dateTime])).toEqual([
      ["2026-12-19T12:00:00.000Z", "2026-12-19T15:00:00.000Z"],
      ["2026-12-26T12:00:00.000Z", "2026-12-26T15:00:00.000Z"],
    ]);
    const todosNoMesmoDia = await executarAtualizarCompromisso({ termo_busca: "Aula Vox", nova_data: "2026-12-30" }, pool);
    expect(todosNoMesmoDia.sucesso).toBe(false);
  });

  it("lembrete 'amanhã às 15h' não vira 'daqui a 15 horas'", async () => {
    const r = await executarCriarFollowup({ titulo: "Ligar", data_lembrete: "amanhã às 15h" }, pool);
    expect(r.sucesso).toBe(false);
  });
});

// 16/12/2026: "só funciona no número do Conrado". O cadastro e o caminho são os mesmos; mudava a sorte de cada pedido (cota
// de áudio do dia, agenda que só deixa ler). Aqui os dois fazem os mesmos pedidos e têm de receber o mesmo tratamento.
// Os números vêm do cadastro no banco, como em produção.
describe("Os dois diretores têm o mesmo comportamento", () => {
  const CADASTRO = [
    { nome: "Conrado Teste", telefone: "5534911110001", email: "conrado@teste.com" },
    { nome: "Caio Teste", telefone: "5534911110002", email: "caio@teste.com" },
  ];
  beforeEach(async () => {
    for (const d of CADASTRO) {
      await db.query("INSERT INTO public.heloisa_usuarios_autorizados (client_id, nome, telefone, papel) VALUES ('geracao-digital', $1, $2, 'Diretor')", [d.nome, d.telefone]);
      await db.query("INSERT INTO public.heloisa_agendas (nome, email, telefone) VALUES ($1, $2, $3)", [d.nome, d.email, d.telefone]);
    }
  });
  afterEach(() => db.exec("DELETE FROM public.heloisa_usuarios_autorizados; DELETE FROM public.heloisa_agendas;"));

  describe.each(CADASTRO)("$nome", ({ telefone, email }) => {
    // Com e sem o 55, e sem o 9: o WhatsApp entrega dos três jeitos.
    const formas = [telefone, telefone.slice(2), telefone.slice(0, 4) + telefone.slice(5)];
    const de = (phone, texto, extra = {}) => processarMensagemHeloisa({ phone, texto, instanceName: "vexo-adm-wandinha-gd", pool, ...extra });

    it.each(formas)("texto vindo de %s é atendido", async (phone) => {
      ia = [fala("Tudo certo por aqui.")];
      expect(await de(phone, "tudo bem por aí?")).toMatchObject({ autorizado: true, resposta: "Tudo certo por aqui." });
      expect(enviadasPara(telefone)).toHaveLength(1);
    });

    it("áudio que a Groq recusou é transcrito pela segunda via", async () => {
      transcribeAudio.mockImplementation(async (_b, _m, o) => (o?.reserva ? "que horas são?" : null));
      ia = [fala("São 17h.")];
      expect((await de(telefone, "[áudio]", { audioBase64: "AAAA", audioFalhou: true })).resposta).toBe("São 17h.");
    });

    it("agenda: grava na agenda de quem pediu", async () => {
      ia = [chama(["agendar_compromisso", { titulo: "Dentista", data_hora: "2026-12-17 10:00" }]), fala("Marquei.")];
      expect((await de(telefone, "marca dentista na minha agenda amanhã 10h")).resposta).toContain("Marcado na agenda");
      expect([...google.eventos.values()].map((e) => e.agenda)).toEqual([email]);
    });

    it("nome com telefone vira pergunta", async () => {
      expect((await de(telefone, "Estética Exemplo 34900001111")).resposta).toContain("O que você quer que eu faça");
      expect(enviadasPara(TERCEIRO)).toHaveLength(0);
    });
  });
});

// Regra do Conrado (17/12/2026): quem decide a agenda é a expressão usada, no código. A IA aqui sempre chuta errado de
// propósito (agenda_alvo "Conrado"), e o resultado tem de ser o que a pessoa falou.
describe("Em qual agenda: a expressão da pessoa decide", () => {
  const GD = "mrkgeracaodigital@gmail.com"; // o nome real importa: já foi lido como "chama a diretoria toda"
  const CADASTRO = [
    { nome: "Conrado Teste", telefone: "5534911110001", email: "conrado@teste.com" },
    { nome: "Caio Teste", telefone: "5534911110002", email: "caio@teste.com" },
  ];
  beforeEach(async () => {
    await db.query("INSERT INTO public.heloisa_agendas (nome, email, telefone) VALUES ('Geração Digital', $1, NULL)", [GD]);
    for (const d of CADASTRO) {
      await db.query("INSERT INTO public.heloisa_usuarios_autorizados (client_id, nome, telefone, papel) VALUES ('geracao-digital', $1, $2, 'Diretor / Sócio')", [d.nome, d.telefone]);
      await db.query("INSERT INTO public.heloisa_agendas (nome, email, telefone) VALUES ($1, $2, $3)", [d.nome, d.email, d.telefone]);
    }
    google.semConvite = true;
  });
  afterEach(() => db.exec("DELETE FROM public.heloisa_usuarios_autorizados; DELETE FROM public.heloisa_agendas;"));
  const onde = () => [...google.eventos.values()].map((e) => e.agenda).sort();
  const errada = () => chama(["agendar_compromisso", { titulo: "Dentista", data_hora: "2026-12-18 15:00", agenda_alvo: "Conrado", participantes_extras: "Conrado, Caio" }]);

  describe.each(CADASTRO)("$nome", ({ telefone, email }) => {
    const de = (texto, x = {}) => processarMensagemHeloisa({ phone: telefone, texto, instanceName: "vexo-adm-wandinha-gd", pool, ...x });
    const casos = [
      ["salva na minha agenda: dentista sexta 15h", [email]],
      ["salva na agenda da GD: dentista sexta 15h", [GD]],
      ["marca na agenda da agência dentista sexta 15h", [GD]],
      ["coloca na agenda da Geração Digital dentista sexta 15h", [GD]],
      ["agenda MRK, dentista sexta 15h", [GD]],
      ["marca dentista sexta 15h nas duas", [email, GD]],
      ["dentista sexta 15h na minha e na da GD", [email, GD]],
      ["marca na agenda do Caio dentista sexta 15h", ["caio@teste.com"]],
      ["marca na minha agenda da GD dentista sexta 15h", [GD]],
    ];
    it.each(casos)("texto: %s", async (frase, esperado) => {
      ia = [errada(), fala("Marquei!")];
      const r = await de(frase);
      expect(onde()).toEqual([...esperado].sort());
      // Diz em qual agenda ficou, com um link por agenda, lido de volta.
      expect(r.resposta.match(/calendar\/event\?eid=/g)).toHaveLength(esperado.length);
      expect(r.resposta).toContain("Marcado na agenda de");
    });

    it.each(casos)("áudio transcrito: %s", async (frase, esperado) => {
      transcribeAudio.mockImplementation(async (_b, _m, o) => (o?.reserva ? `Oi, Vandinha, ${frase}.` : null));
      ia = [errada(), fala("Marquei!")];
      await de("[áudio]", { audioBase64: "AAAA", audioFalhou: true });
      expect(onde()).toEqual([...esperado].sort());
    });

    it.each([["na minha", [email]], ["na da GD", [GD]], ["GD", [GD]], ["nas duas", [email, GD]]])("não disse qual: pergunta, espera e marca em %j", async (resposta, esperado) => {
      ia = [errada(), fala("Marquei!")];
      const r = await de("marca dentista sexta 15h");
      expect(r.resposta).toBe("Na sua agenda ou na da GD?");
      expect(google.eventos.size).toBe(0);
      ia = [errada(), fala("Marquei!")];
      await de(resposta);
      expect(onde()).toEqual([...esperado].sort());
    });

    it("agenda desconhecida: pergunta, não chuta", async () => {
      ia = [errada(), fala("Marquei!")];
      const r = await de("marca na agenda do Roberto dentista sexta 15h");
      expect(r.resposta).toContain('Não tenho a agenda "roberto"');
      expect(google.eventos.size).toBe(0);
    });

    it("consultar, mudar e cancelar seguem a mesma regra", async () => {
      ia = [errada(), fala("ok")];
      await de("marca dentista sexta 15h nas duas");
      ia = [chama(["consultar_agenda", { data_inicio: "2026-12-18" }]), fala("x")];
      expect((await de("o que tem na sexta?")).resposta).toBe("Na sua agenda ou na da GD?");
      ia = [chama(["consultar_agenda", { data_inicio: "2026-12-18", agenda_alvo: "Conrado" }]), fala("x")];
      expect((await de("o que tem na agenda da GD na sexta?")).resposta).toMatch(/^Agenda de Geração Digital.*\n• .*15:00 às 16:00: Dentista$/);

      ia = [chama(["atualizar_compromisso", { termo_busca: "Dentista", nova_hora_inicio: "16:00" }]), fala("x")];
      const m = await de("muda o dentista da agenda da GD para 16h");
      expect(m.resposta).toContain(GD);
      const hora = (a) => [...google.eventos.values()].find((e) => e.agenda === a)?.start.dateTime;
      expect(hora(GD)).toBe("2026-12-18T19:00:00.000Z");
      expect(hora(email)).toBe("2026-12-18T18:00:00.000Z");

      ia = [chama(["cancelar_compromisso", { termo_ou_titulo: "Dentista" }]), fala("x")];
      expect((await de("cancela o dentista")).resposta).toBe("Na sua agenda ou na da GD?");
      ia = [chama(["cancelar_compromisso", { termo_ou_titulo: "Dentista" }]), fala("x")];
      const c = await de("cancela o dentista da agenda da GD, deixa o resto");
      expect(onde()).toEqual([email]);
      expect(c.resposta).toContain("Continua em outra agenda");
      ia = [chama(["cancelar_compromisso", { termo_ou_titulo: "Dentista" }]), fala("x")];
      await de("agora cancela o dentista da minha agenda");
      expect(google.eventos.size).toBe(0);
      expect((await db.query("SELECT 1 FROM public.events")).rows).toHaveLength(0);
    });

    it("dois compromissos, cada um numa agenda: não mistura", async () => {
      ia = [
        chama(
          ["agendar_compromisso", { titulo: "Dentista", data_hora: "2026-12-18 10:00", agenda_alvo: email.startsWith("caio") ? "Caio" : "Conrado" }],
          ["agendar_compromisso", { titulo: "Reunião de pauta", data_hora: "2026-12-18 15:00", agenda_alvo: "GD" }]
        ),
        fala("ok"),
      ];
      await de("dentista sexta 10h na minha agenda e reunião de pauta 15h na agenda da GD");
      expect([...google.eventos.values()].map((e) => [e.summary, e.agenda])).toEqual([["Dentista", email], ["Reunião de pauta", GD]]);
    });
  });
});

describe("[CASO REAL 17/12 14:52] 'preciso do contrato do cliente pra assinar'", () => {
  const comContrato = { query: async (sql, p) => (String(sql).includes("FROM public.gd_contracts") ? { rows: [{ id: "c1", status: "gerado", cliente: "Perfumaria Exemplo" }] } : pool.query(sql, p)) };

  it("a busca enxerga que o contrato existe", async () => {
    ia = [chama(["consultar_cliente_ou_lead", { termo_busca: "Perfumaria Exemplo" }]), fala("O contrato existe e está na tela de contratos do Vexo.")];
    await processarMensagemHeloisa({ phone: CAIO, texto: "preciso do contrato da Perfumaria Exemplo pra assinar", pool: comContrato });
    const retorno = pedidosIa[1].messages.find((m) => m.role === "tool").content;
    expect(retorno).toContain("Existe contrato deste cliente");
    expect(retorno).toContain("Perfumaria Exemplo");
  });

  it("com contrato em aberto, não gera outro", async () => {
    ia = [chama(["gerar_contrato_gomes", { cliente_nome: "Perfumaria Exemplo", valor: 1500 }]), fala("Gerei!")];
    const r = await processarMensagemHeloisa({ phone: CAIO, texto: "gera o contrato do cliente Perfumaria Exemplo no valor de 1500", pool: comContrato });
    expect(r.resposta).toContain("Já existe contrato em aberto de Perfumaria Exemplo");
    expect(r.resposta).not.toContain("Gerei");
  });
});

describe("Link do Meet nunca é inventado", () => {
  const reuniao = ["agendar_compromisso", { titulo: "Reunião com Conrado", data_hora: "2026-12-17 19:00", participantes_extras: "com o Conrado" }];

  it("[CASO REAL 16/12 17:21] Google grava sem criar sala: marca sem link e avisa que falta a sala", async () => {
    ia = [chama(reuniao), fala("Reunião marcada para amanhã às 19h.")];
    const r = await pedir("marca reunião com o Conrado amanhã às 19h");
    expect(google.eventos.size).toBe(1);
    expect(r.resposta).toContain("Marcado na agenda");
    expect(r.resposta).toContain("Falta a sala");
    expect(JSON.stringify([...google.eventos.values()]) + r.resposta + JSON.stringify((await registros()).at(-1).resultado)).not.toContain("meet.google.com");
  });

  it("link falso devolvido pela IA também não passa; tarefa simples não cobra sala", async () => {
    ia = [chama(["agendar_compromisso", { titulo: "Ligar para cliente", data_hora: "2026-12-17 10:00", local_ou_link: "https://meet.google.com/vexo-gddiretori" }]), fala("Marquei.")];
    const r = await pedir("marca na agenda ligar para cliente amanhã 10h");
    expect(r.resposta).not.toMatch(/Falta a sala|meet\.google/);
    expect((await db.query("SELECT location FROM public.events")).rows[0].location).toBeNull();
  });
});

describe("Só o código conta o que foi feito", () => {
  beforeEach(() => db.exec("INSERT INTO public.heloisa_agendas (nome, email, telefone) VALUES ('Caio Almeida','caioalmeidamrk@gmail.com','5534997719779'), ('Conrado Finzi','conradofl@gmail.com','5534997817660'), ('Geração Digital','mrkgeracaodigital@gmail.com',NULL)"));
  afterEach(() => db.exec("DELETE FROM public.heloisa_agendas"));
  const agendas = () => [...google.eventos.values()].map((e) => e.agenda).sort();

  it("[CASO EXATO 16/12 18:07] 'teste da Wandinha 30 minutos': responde com o link do evento lido de volta", async () => {
    ia = [chama(["agendar_compromisso", { titulo: "Teste da Wandinha", data_hora: "2026-12-17 15:00", agenda_alvo: "Caio", duracao_minutos: 30 }]), fala("Pronto, Caio. Marquei na sua agenda para amanhã, dia 17, das 15h às 15h30.")];
    const r = await pedir("Wandinha marca na minha agenda amanhã às 15h00 teste da Wandinha 30 minutos");
    expect(agendas()).toEqual([AGENDA_CAIO]);
    expect(r.resposta).toMatch(/Marcado na agenda de Caio Almeida: \*Teste da Wandinha\*, .*15:00 \(30 min\)/);
    expect(r.resposta).toContain("calendar/event?eid=");
    expect(r.resposta).not.toContain("Pronto, Caio");
  });

  it("o mesmo texto da IA sem evento no Google vira 'não marquei'", async () => {
    google.some = true;
    ia = [chama(["agendar_compromisso", { titulo: "Teste da Wandinha", data_hora: "2026-12-17 15:00" }]), fala("Pronto, Caio. Marquei na sua agenda.")];
    const r = await pedir("Wandinha marca na minha agenda amanhã às 15h00 teste da Wandinha");
    expect(r.resposta).toContain("NÃO consegui marcar");
    expect(r.resposta).not.toMatch(/Marcado|Marquei/);
  });

  it.each(["Está marcado para amanhã às 15h.", "Já ficou agendado na sua agenda!", "Adicionei na sua agenda.", "Card criado com sucesso."])("IA afirma %j sem ferramenta: não passa", async (mentira) => {
    ia = [fala(mentira), fala(mentira), fala(mentira), fala(mentira)];
    expect((await pedir("marca dentista amanhã 15h")).resposta).toContain("NÃO fiz nada");
  });

  it("[ÁUDIO 16/12 16:59] 'na minha agenda e na da Geração Digital': grava nas duas", async () => {
    ia = [chama(["agendar_compromisso", { titulo: "Alinhamento", data_hora: "2026-12-17 17:00", agenda_alvo: "Caio" }], ["agendar_compromisso", { titulo: "Alinhamento", data_hora: "2026-12-17 17:00", agenda_alvo: "Geração Digital" }]), fala("ok")];
    const r = await pedir("coloca uma reunião de alinhamento às 17 horas na minha agenda e na agenda da Geração Digital");
    expect(agendas()).toEqual([AGENDA_CAIO, "mrkgeracaodigital@gmail.com"]);
    expect(r.resposta).toContain("agenda de Geração Digital");
  });

  it("[ÁUDIO 16/12 17:59] 'reunião com o Conrado': convite recusado, então grava na agenda dos dois; cancelar tira das duas", async () => {
    google.semConvite = true;
    ia = [chama(["agendar_compromisso", { titulo: "Reunião", data_hora: "2026-12-17 18:30", participantes_extras: "Conrado" }]), fala("ok")];
    const r = await pedir("marca na minha agenda uma reunião às 18h30 com o Conrado");
    expect(agendas()).toEqual([AGENDA_CAIO, "conradofl@gmail.com"]);
    expect(r.resposta).toContain("Marcado na agenda de Caio Almeida e na de Conrado Finzi");
    expect(r.resposta).not.toContain("Não entrou na agenda");
    expect((await executarCancelarCompromisso({ termo_ou_titulo: "Reunião" }, pool)).sucesso).toBe(true);
    expect(google.eventos.size).toBe(0);
  });

  it("[ÁUDIO 17/12 14:16] 'envia pra da agência e pro meu pessoal também': grava na do Caio e na da agência", async () => {
    google.semConvite = true;
    ia = [chama(["agendar_compromisso", { titulo: "Reunião Rostretec", data_hora: "2026-12-17 19:00", agenda_alvo: "Caio", duracao_minutos: 60, participantes_extras: "Agência, Pessoal Caio, Jason" }]), fala("Incluí também os convites para o pessoal da agência.")];
    const r = await pedir("coloca na minha agenda uma reunião pra hoje às 7 horas com a Rostretec, com Jason, e envia pra da agência e pra meu pessoal também");
    expect(agendas()).toEqual([AGENDA_CAIO, "mrkgeracaodigital@gmail.com"]);
    expect(r.resposta).toContain("Marcado na agenda de Caio Almeida e na de Geração Digital");
    expect(r.resposta).toContain("Não avisei nem convidei: Jason");
    expect(r.resposta).not.toContain("Incluí");
  });

  it("consulta de agenda responde com o que está no Google, não com o texto da IA", async () => {
    ia = [chama(["agendar_compromisso", { titulo: "Dentista", data_hora: "2026-12-17 10:00" }]), fala("ok")];
    await pedir("marca dentista na minha agenda amanhã 10h");
    ia = [chama(["consultar_agenda", { data_inicio: "2026-12-17" }]), fala("Você tem três reuniões amanhã.")];
    const r = await pedir("o que eu tenho na minha agenda amanhã?");
    expect(r.resposta).toMatch(/Agenda de Caio Almeida.*\n• .*10:00 às 11:00: Dentista/);
    expect(r.resposta).not.toContain("três reuniões");
  });

  it("'Diretor de arte' é cargo da equipe: não lê a agenda dos sócios", async () => {
    await db.query("INSERT INTO public.gd_colaboradores (nome, funcao, telefone) VALUES ('Beltrano Arte', 'Diretor de arte', '5534900003333')");
    ia = [chama(["consultar_agenda", { data_inicio: "2026-12-17", agenda_alvo: "Caio" }]), fala("x")];
    const r = await processarMensagemHeloisa({ phone: "5534900003333", texto: "o que tem na agenda do Caio amanhã?", pool });
    expect(r.resposta).toContain("Só posso mostrar a sua própria agenda");
    expect(google.chamadas).toHaveLength(0);
  });

  it("card no Trello: erro do Trello aparece como falha, mesmo com a IA dizendo que criou", async () => {
    ia = [chama(["abrir_card_trello", { titulo: "Arte de Natal", responsavel: "Fulano" }]), fala("Card criado!")];
    const r = await pedir("abre um card no Trello pro Fulano: arte de Natal");
    expect(r.resposta).not.toBe("Card criado!");
    expect(r.resposta).toMatch(/Card "Arte de Natal" aberto|⚠️/);
  });

  it.each([["limite", "limite de uso"], ["servico", "fora do ar"], ["inaudivel", "não consegui entender a fala"]])("áudio que falha por %s diz o motivo real", async (motivo, frase) => {
    transcribeAudio.mockImplementation(async (_b, _m, o) => { o?.aoFalhar?.(motivo); return null; });
    expect((await pedir("[áudio]", { audioBase64: "AAAA", audioFalhou: true })).resposta).toContain(frase);
  });
});

describe("Nunca fica sem resposta", () => {
  it("[CASO REAL 15/12] IA fora do ar (429 em tudo): tenta de novo e avisa que não fez, com status de erro", async () => {
    const r = await pedir("coloca na minha agenda dentista amanhã às 10h", { audioBase64: "AAAA" });
    expect(pedidosIa.length).toBeGreaterThanOrEqual(4); // dois modelos, duas tentativas
    expect(enviadasPara(CAIO)).toHaveLength(1);
    expect(enviadasPara(CAIO)[0].text).toContain("NÃO fiz nada ainda");
    expect(r.resposta.trim()).not.toBe("");
    expect((await registros())[0]).toMatchObject({ status: "erro" });
  });

  it("primeira tentativa cai e a segunda atende", async () => {
    let n = 0;
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (u, i) => (String(u).includes("generativelanguage") && ++n <= 2 ? new Response("x", { status: 429 }) : original(u, i))));
    ia = [fala("Oi! Tudo certo.")];
    expect((await pedir("oi, tudo bem por aí?")).resposta).toBe("Oi! Tudo certo.");
  });

  it("IA cai depois da primeira ação: conta o que foi feito e que pode faltar", async () => {
    ia = [chama(["agendar_compromisso", { titulo: "Aula 1", data_hora: "2026-12-19 09:00" }])];
    const r = await pedir("marca aula 1 sábado 9h e aula 2 domingo 9h na minha agenda");
    expect(r.resposta).toContain("Aula 1");
    expect(r.resposta).toContain("pode ter ficado algo de fora");
  });

  it("áudio que não deu para ouvir no meio do pedido: não executa o resto e avisa", async () => {
    const r = await pedir("Estética Exemplo\n34900001111", { audioBase64: "AAAA", audioFalhou: true });
    expect(pedidosIa).toHaveLength(0);
    expect(r.resposta).toContain("e também um áudio");
    expect(r.resposta).toContain("Não fiz nada ainda");
  });

  it("ferramenta que estoura erro vira aviso, não silêncio", async () => {
    ia = [chama(["enviar_link_proposta", { cliente: "Cliente Z" }]), fala("ok")];
    const quebrado = { query: async (sql, p) => (String(sql).includes("gd_proposals") ? Promise.reject(new Error("banco fora")) : pool.query(sql, p)) };
    const r = await processarMensagemHeloisa({ phone: CAIO, texto: "manda a proposta do Cliente Z", pool: quebrado });
    expect(r.resposta).toContain("banco fora");
  });

  it("mensagem presa por mais de 30 min: avisa uma vez só", async () => {
    expect(await avisarPedidoAtrasado({ phone: CAIO, pool })).toBe(true);
    expect(await avisarPedidoAtrasado({ phone: CAIO, pool })).toBe(false);
    expect(enviadasPara(CAIO)).toHaveLength(1);
  });
});

describe("Conversa: sequência, histórico e regras", () => {
  it("[CASO REAL 15/12] contato e, 11 s depois, o áudio: um pedido só, na ordem em que foram mandados", async () => {
    vi.useFakeTimers();
    const recebidos = [];
    const processar = async (p) => { recebidos.push(p); };
    agruparPedido({ chave: "a", id: "m1", item: { tipo: "text", texto: "Estética Exemplo\n34900001111", quando: 1000 }, processar });
    await vi.advanceTimersByTimeAsync(11000);
    expect(recebidos).toHaveLength(0);
    agruparPedido({ chave: "a", id: "m2", item: { tipo: "audio", texto: "coloca na minha agenda", quando: 12000, audioBase64: "AAAA" }, processar });
    await vi.advanceTimersByTimeAsync(5000);
    expect(recebidos).toEqual([{ texto: "Estética Exemplo\n34900001111\ncoloca na minha agenda", audioBase64: "AAAA", audioMimetype: "audio/ogg", audioFalhou: false }]);
  });

  it("[CASO REAL 20/11] a mesma mensagem recebida por duas instâncias entra uma vez", async () => {
    definirEsperasWandinha({ curta: 0, longa: 0 });
    const processar = vi.fn(async () => {});
    agruparPedido({ chave: "b", id: "dup", item: { texto: "oi" }, processar });
    agruparPedido({ chave: "b", id: "dup", item: { texto: "oi" }, processar });
    await drenarPedidosWandinha();
    expect(processar).toHaveBeenCalledTimes(1);
  });

  it("desligamento do servidor processa na hora o que estava esperando", async () => {
    const processar = vi.fn(async () => {});
    agruparPedido({ chave: "c", id: "x1", item: { texto: "marca dentista" }, processar });
    expect(await drenarPedidosWandinha()).toMatchObject({ terminou: true });
    expect(processar).toHaveBeenCalledTimes(1);
  });

  it("a conversa recente vai junto: 'esse cliente' tem a que se referir", async () => {
    await pedir("Estética Exemplo\n34900001111");
    ia = [fala("Qual horário?")];
    await pedir("marca na minha agenda de ligar pra esse cliente");
    const enviado = JSON.stringify(pedidosIa[0].messages);
    expect(enviado).toContain("Estética Exemplo");
    expect(enviado).toContain("O que você quer que eu faça");
    expect(enviado).toContain("REGRAS DE AÇÃO");
  });

  it("o prompt completo vai na imagem do backend e é igual ao da pasta goclaw", () => {
    const ler = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
    expect(ler("../domains/goclaw/prompts/wandinha_executiva.md")).toBe(ler("../../../goclaw/prompts/wandinha_executiva.md"));
  });

  it.each([
    ["sim", "sim"], ["Sim, pode mandar.", "sim"], ["ok", "sim"], ["👍", "sim"], ["não", "nao"], ["Não manda", "nao"], ["cancela", "nao"],
    ["sim, mas troca o nome", null], ["ok, e marca reunião amanhã", null], ["Estética Exemplo", null], ["", null],
  ])("confirmação %j → %s", (t, e) => expect(interpretarConfirmacao(t)).toBe(e));

  it("reconhece contato solto e ordem de envio", () => {
    expect(contatoSolto("Estética Exemplo 34900001111")).toEqual({ nome: "Estética Exemplo", telefone: TERCEIRO });
    expect(contatoSolto("+55 (34) 90000-1111")).toMatchObject({ telefone: TERCEIRO });
    expect(contatoSolto("cadastra Estética Exemplo 34900001111")).toBeNull();
    expect(contatoSolto("CNPJ 55146524000187")).toBeNull();
    expect(temOrdemDeEnvio("avisa o Conrado")).toBe(true);
    expect(temOrdemDeEnvio("coloca na agenda para eu entrar em contato com o cliente")).toBe(false);
    expect(afirmaQueFez("Qual o horário?")).toBe(false);
  });
});
