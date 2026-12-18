// Diário de eventos da camada de agentes (Etapa 1). Planta: ~/Desktop/projetos/camada-agentes/ETAPA-1-DIARIO.md.
//
// Duas operações que não se enxergam: a do Conrado (Turno Zero dele, Vander, Vexo) e a da GD (Wandinha, Turno Zero
// da GD). Cada uma tem esquema próprio (diario_conrado / diario_gd) e papel próprio no banco (diario_*_rw, NOLOGIN).
// A separação é do BANCO, não de filtro por coluna: todo acesso passa por comPapel(), que abre uma transação e faz
// SET LOCAL ROLE no papel da operação. Dentro dela o papel só tem USAGE no próprio esquema e SELECT/INSERT na
// própria tabela: ler o outro esquema, o public (leads, conversas) ou apagar/alterar o diário dá "permission denied".
//
// Rota: POST /api/diario/:operacao/eventos. Só grava. A operação sai do TOKEN, nunca do corpo:
//   - o servidor guarda só o SHA-256 de cada token (DIARIO_TOKEN_CONRADO_SHA256, DIARIO_TOKEN_GD_SHA256);
//   - sem a variável, a porta daquela operação fica fechada (401); token da outra operação = 403;
//   - os dois hashes iguais fecham as duas portas (um token não pode abrir as duas operações).
// Robô nunca trava por causa do diário: se a rota falhar, ele guarda em diario-pendente.jsonl e reenvia depois
// com a mesma chave_idem (a repetição volta como "duplicado", sem gravar de novo).

import crypto from "node:crypto";
import { pgDatabasePool } from "../services/database.js";

// Nomes de esquema e papel são FIXOS aqui: nunca vêm do pedido.
export const OPERACOES = Object.freeze({
  conrado: Object.freeze({ esquema: "diario_conrado", papel: "diario_conrado_rw", envHash: "DIARIO_TOKEN_CONRADO_SHA256" }),
  gd: Object.freeze({ esquema: "diario_gd", papel: "diario_gd_rw", envHash: "DIARIO_TOKEN_GD_SHA256" }),
});

export const MIN_TOKEN = 32;
export const MAX_LOTE = 100;
export const MAX_DETALHE_BYTES = 16000;
export const ATOR_TIPOS = Object.freeze(["robo", "secretario", "humano", "sistema"]);
export const RESULTADOS = Object.freeze(["ok", "falhou", "pulou", "aguarda_aprovacao"]);

export const sha256Hex = (texto) => crypto.createHash("sha256").update(String(texto), "utf8").digest("hex");

function hashDaOperacao(operacao, env) {
  const h = String(env?.[OPERACOES[operacao].envHash] || "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(h) ? h : null;
}

/**
 * De qual operação é o token? Devolve "conrado", "gd" ou null. Nunca loga token nem hash.
 * Hashes iguais nas duas operações = nenhuma abre.
 */
export function operacaoDoToken(authorization, env = process.env) {
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;
  const apresentado = authorization.slice("Bearer ".length).trim();
  if (apresentado.length < MIN_TOKEN) return null;
  const hashes = Object.keys(OPERACOES).map((op) => [op, hashDaOperacao(op, env)]);
  const validos = hashes.filter(([, h]) => h);
  if (new Set(validos.map(([, h]) => h)).size !== validos.length) return null;
  const meu = Buffer.from(sha256Hex(apresentado), "hex");
  for (const [op, h] of validos) {
    if (crypto.timingSafeEqual(meu, Buffer.from(h, "hex"))) return op;
  }
  return null;
}

/**
 * Roda fn(client) numa transação com o papel da operação. É o ÚNICO caminho do código até as tabelas do diário.
 * pool: pg.Pool (ou algo com connect() -> {query, release}).
 */
export async function comPapel(pool, operacao, fn) {
  const op = OPERACOES[operacao];
  if (!op) throw new Error(`operação desconhecida: ${operacao}`);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Identificador fixo da tabela OPERACOES (não vem de fora), por isso pode ir no texto do SQL.
    await client.query(`SET LOCAL ROLE ${op.papel}`);
    const saida = await fn(client, op);
    await client.query("COMMIT");
    return saida;
  } catch (erro) {
    try { await client.query("ROLLBACK"); } catch { /* conexão já caída: o pool descarta */ }
    throw erro;
  } finally {
    client.release();
  }
}

const SEGREDO_NA_CHAVE = /(token|senha|password|secret|segredo|api[_-]?key|authorization|bearer|cookie)/i;
const SLUG = /^[a-z0-9][a-z0-9._:-]{0,79}$/i;

function texto(v, max) {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t && t.length <= max ? t : undefined;
}

function data(v) {
  if (v === undefined || v === null || v === "") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function chaveComSegredo(obj, prof = 0) {
  if (!obj || typeof obj !== "object" || prof > 5) return null;
  for (const [k, v] of Object.entries(obj)) {
    if (SEGREDO_NA_CHAVE.test(k)) return k;
    const dentro = chaveComSegredo(v, prof + 1);
    if (dentro) return dentro;
  }
  return null;
}

/** Valida e normaliza um evento. Devolve { evento } ou { erro }. */
export function validarEvento(bruto, agora = Date.now()) {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return { erro: "evento deve ser um objeto" };
  const ator = texto(bruto.ator, 80);
  if (!ator || !SLUG.test(ator)) return { erro: "ator obrigatório (letras, números, . _ : -; até 80)" };
  if (!ATOR_TIPOS.includes(bruto.ator_tipo)) return { erro: `ator_tipo deve ser um de: ${ATOR_TIPOS.join(", ")}` };
  const acao = texto(bruto.acao, 60);
  if (!acao || !SLUG.test(acao)) return { erro: "acao obrigatória (verbo curto, até 60)" };
  const cliente = texto(bruto.cliente, 80);
  if (cliente === undefined || (cliente && !SLUG.test(cliente))) return { erro: "cliente deve ser o slug do cliente (ou vazio)" };
  const ocorrido = data(bruto.ocorrido_em);
  if (!ocorrido) return { erro: "ocorrido_em obrigatório (data ISO)" };
  if (Date.parse(ocorrido) > agora + 5 * 60_000) return { erro: "ocorrido_em no futuro" };
  if (!RESULTADOS.includes(bruto.resultado)) return { erro: `resultado deve ser um de: ${RESULTADOS.join(", ")}` };
  const proximoPasso = texto(bruto.proximo_passo, 500);
  const proximoQuem = texto(bruto.proximo_quem, 80);
  const proximoAte = data(bruto.proximo_ate);
  const origemRef = texto(bruto.origem_ref, 160);
  const chaveIdem = texto(bruto.chave_idem, 200);
  for (const [nome, v] of Object.entries({ proximo_passo: proximoPasso, proximo_quem: proximoQuem, proximo_ate: proximoAte, origem_ref: origemRef, chave_idem: chaveIdem })) {
    if (v === undefined) return { erro: `${nome} inválido` };
  }
  const detalhe = bruto.detalhe ?? {};
  if (typeof detalhe !== "object" || Array.isArray(detalhe)) return { erro: "detalhe deve ser um objeto" };
  const suspeita = chaveComSegredo(detalhe);
  if (suspeita) return { erro: `detalhe não aceita campo com cara de segredo (${suspeita})` };
  const detalheJson = JSON.stringify(detalhe);
  if (Buffer.byteLength(detalheJson, "utf8") > MAX_DETALHE_BYTES) return { erro: `detalhe passa de ${MAX_DETALHE_BYTES} bytes` };
  return {
    evento: {
      ator, ator_tipo: bruto.ator_tipo, acao, cliente, ocorrido_em: ocorrido, resultado: bruto.resultado,
      proximo_passo: proximoPasso, proximo_quem: proximoQuem, proximo_ate: proximoAte,
      origem_ref: origemRef, chave_idem: chaveIdem, detalhe: detalheJson,
    },
  };
}

/** Grava eventos já validados no diário da operação. Devolve { gravados, duplicados }. */
export async function gravarEventos(pool, operacao, eventos) {
  return comPapel(pool, operacao, async (client, op) => {
    let gravados = 0;
    let duplicados = 0;
    for (const e of eventos) {
      const { rows } = await client.query(
        `INSERT INTO ${op.esquema}.eventos
           (ator, ator_tipo, acao, cliente, ocorrido_em, resultado, proximo_passo, proximo_quem, proximo_ate, origem_ref, chave_idem, detalhe)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
         ON CONFLICT (chave_idem) DO NOTHING
         RETURNING seq`,
        [e.ator, e.ator_tipo, e.acao, e.cliente, e.ocorrido_em, e.resultado, e.proximo_passo, e.proximo_quem, e.proximo_ate, e.origem_ref, e.chave_idem, e.detalhe],
      );
      if (rows.length) gravados += 1; else duplicados += 1;
    }
    return { gravados, duplicados };
  });
}

function deny(res, status, code, message) {
  return res.status(status).json({ success: false, error: { code, message } });
}

// pool só no teste; em produção o pool é lido a cada pedido (o binding de database.js é preenchido no boot).
export function registerDiarioRoutes(app, { pool: poolDeTeste, env = process.env } = {}) {
  app.post("/api/diario/:operacao/eventos", async (req, res) => {
    const pedida = String(req.params.operacao || "");
    if (!Object.hasOwn(OPERACOES, pedida)) return deny(res, 404, "DIARIO_OPERACAO_DESCONHECIDA", "Operação desconhecida.");
    const doToken = operacaoDoToken(req.headers.authorization, env);
    if (!doToken) return deny(res, 401, "DIARIO_TOKEN_INVALIDO", "Token do diário inválido ou não configurado.");
    if (doToken !== pedida) return deny(res, 403, "DIARIO_OPERACAO_ERRADA", "Este token não escreve neste diário.");

    const corpo = req.body;
    const lista = Array.isArray(corpo?.eventos) ? corpo.eventos : [corpo];
    if (!lista.length || lista.length > MAX_LOTE) return deny(res, 400, "DIARIO_LOTE_INVALIDO", `De 1 a ${MAX_LOTE} eventos por pedido.`);
    const eventos = [];
    for (let i = 0; i < lista.length; i += 1) {
      const { evento, erro } = validarEvento(lista[i]);
      if (erro) return deny(res, 400, "DIARIO_EVENTO_INVALIDO", `evento ${i}: ${erro}`);
      eventos.push(evento);
    }

    const pool = poolDeTeste || pgDatabasePool;
    if (!pool) return deny(res, 503, "DATABASE_UNAVAILABLE", "Banco indisponível.");
    try {
      const r = await gravarEventos(pool, pedida, eventos);
      res.set("Cache-Control", "no-store");
      return res.status(r.gravados ? 201 : 200).json({ success: true, ...r });
    } catch (erro) {
      // Só a mensagem do banco (sem o corpo do pedido, que pode ter telefone).
      console.error(`[diario] falha ao gravar (${pedida}):`, erro?.message || erro);
      return deny(res, 500, "DIARIO_FALHA_AO_GRAVAR", "Falha ao gravar no diário.");
    }
  });
}
