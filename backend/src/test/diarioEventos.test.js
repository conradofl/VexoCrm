// Diário de eventos (Etapa 1 da camada de agentes): isolamento entre a operação do Conrado e a da GD provado pelo
// BANCO (papel + esquema), não por filtro. Postgres real (pglite) com a migration real, rota real, token real.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { OPERACOES, comPapel, gravarEventos, operacaoDoToken, registerDiarioRoutes, sha256Hex, validarEvento } from "../diario/diario.js";

const MIGRATION = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "supabase", "migrations", "20261218120000_diario_eventos.sql");
// Imita o public de produção nos pontos que importam: tabela com dado de lead que nenhum papel do diário pode ler.
const SCHEMA = `
  SET TimeZone = 'UTC';
  CREATE TABLE public.leads (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id text NOT NULL, telefone text);
  INSERT INTO public.leads (client_id, telefone) VALUES ('advocacia-almeida', '5534999990000');
`;
const TOKEN_C = "c".repeat(20) + "-token-diario-conrado-0001";
const TOKEN_G = "g".repeat(20) + "-token-diario-gd-000000001";
const ENV = { DIARIO_TOKEN_CONRADO_SHA256: sha256Hex(TOKEN_C), DIARIO_TOKEN_GD_SHA256: sha256Hex(TOKEN_G) };

// pglite é uma conexão só; o adaptador imita pg.Pool (connect -> query/release).
const poolDe = (db) => ({ connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }) });

const ev = (over = {}) => ({
  ator: "revisor", ator_tipo: "robo", acao: "revisou", cliente: "agenda-cheia",
  ocorrido_em: "2026-12-18T12:00:00Z", resultado: "ok", detalhe: { cartao: "abc" }, ...over,
});

let db;
let pool;
beforeEach(async () => {
  db = await createPgliteDb(SCHEMA);
  await db.exec(await readFile(MIGRATION, "utf8"));
  pool = poolDe(db);
});
afterEach(async () => {
  await db.close();
});

// Roda SQL cru dentro do papel, como o código faz.
const comoPapel = (papel, sql) => db.transaction(async (tx) => {
  await tx.query(`SET LOCAL ROLE ${papel}`);
  return tx.query(sql);
});

describe("migration", () => {
  it("é idempotente (rodar duas vezes não quebra)", async () => {
    await db.exec(await readFile(MIGRATION, "utf8"));
    const { rows } = await db.query("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname IN ('diario_conrado','diario_gd')");
    expect(rows[0].n).toBe(2);
  });
});

describe("[OBRIGATÓRIO] isolamento pelo banco", () => {
  for (const [meu, outro] of [["diario_gd_rw", "diario_conrado"], ["diario_conrado_rw", "diario_gd"]]) {
    it(`${meu} não lê ${outro}.eventos`, async () => {
      await expect(comoPapel(meu, `SELECT * FROM ${outro}.eventos`)).rejects.toThrow(/permission denied for schema/);
    });
    it(`${meu} não grava em ${outro}.eventos`, async () => {
      await expect(comoPapel(meu, `INSERT INTO ${outro}.eventos (ator, ator_tipo, acao, ocorrido_em, resultado)
        VALUES ('x','robo','y',now(),'ok')`)).rejects.toThrow(/permission denied for schema/);
    });
    it(`${meu} não lê public.leads`, async () => {
      await expect(comoPapel(meu, "SELECT * FROM public.leads")).rejects.toThrow(/permission denied for table/);
    });
  }

  it("ninguém altera nem apaga o próprio diário (só cresce)", async () => {
    await gravarEventos(pool, "gd", [validarEvento(ev({ ator: "aviso-aprovar", cliente: "nous-gestao" })).evento]);
    await expect(comoPapel("diario_gd_rw", "UPDATE diario_gd.eventos SET acao = 'x'")).rejects.toThrow(/permission denied/);
    await expect(comoPapel("diario_gd_rw", "DELETE FROM diario_gd.eventos")).rejects.toThrow(/permission denied/);
  });

  it("a coluna operacao não aceita a outra operação", async () => {
    await expect(db.query(`INSERT INTO diario_gd.eventos (operacao, ator, ator_tipo, acao, ocorrido_em, resultado)
      VALUES ('conrado','x','robo','y',now(),'ok')`)).rejects.toThrow(/check constraint/);
  });

  it("comPapel grava no próprio e volta o papel ao fim (fora da transação é o usuário de antes)", async () => {
    const r = await gravarEventos(pool, "conrado", [validarEvento(ev()).evento]);
    expect(r).toEqual({ gravados: 1, duplicados: 0 });
    expect((await db.query("SELECT current_user AS u")).rows[0].u).toBe("postgres");
    expect((await db.query("SELECT count(*)::int AS n FROM diario_conrado.eventos")).rows[0].n).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM diario_gd.eventos")).rows[0].n).toBe(0);
  });

  it("comPapel da GD tentando ler o diário do Conrado falha e desfaz a transação", async () => {
    await expect(comPapel(pool, "gd", (c) => c.query("SELECT * FROM diario_conrado.eventos"))).rejects.toThrow(/permission denied for schema/);
    expect((await db.query("SELECT current_user AS u")).rows[0].u).toBe("postgres");
  });

  it("chave_idem repetida não grava de novo (reenvio do pendente)", async () => {
    const e = validarEvento(ev({ chave_idem: "revisor:card1:2026-12-18" })).evento;
    expect(await gravarEventos(pool, "conrado", [e])).toEqual({ gravados: 1, duplicados: 0 });
    expect(await gravarEventos(pool, "conrado", [e, e])).toEqual({ gravados: 0, duplicados: 2 });
  });
});

describe("validarEvento", () => {
  it("aceita o formato do funil do Kit (secretário, telefone só em origem_ref)", () => {
    const r = validarEvento(ev({ ator: "vander", ator_tipo: "secretario", acao: "follow_up_2h", origem_ref: "wa:5534999990000",
      chave_idem: "kitvideo:5534999990000:follow_up_2h:1", detalhe: { funil: "kit-video", etapa: 3 } }));
    expect(r.erro).toBeUndefined();
  });
  it("recusa campo com cara de segredo no detalhe, mesmo aninhado", () => {
    expect(validarEvento(ev({ detalhe: { asaas: { api_key: "x" } } })).erro).toMatch(/segredo/);
    expect(validarEvento(ev({ detalhe: { token: "x" } })).erro).toMatch(/segredo/);
  });
  it("recusa tipo, resultado e data inválidos", () => {
    expect(validarEvento(ev({ ator_tipo: "chefe" })).erro).toMatch(/ator_tipo/);
    expect(validarEvento(ev({ resultado: "talvez" })).erro).toMatch(/resultado/);
    expect(validarEvento(ev({ ocorrido_em: "ontem" })).erro).toMatch(/ocorrido_em/);
    expect(validarEvento(ev({ ocorrido_em: "2999-01-01T00:00:00Z" })).erro).toMatch(/futuro/);
  });
  it("recusa detalhe grande demais", () => {
    expect(validarEvento(ev({ detalhe: { x: "a".repeat(17000) } })).erro).toMatch(/bytes/);
  });
});

describe("operacaoDoToken", () => {
  it("cada token abre só a sua operação", () => {
    expect(operacaoDoToken(`Bearer ${TOKEN_C}`, ENV)).toBe("conrado");
    expect(operacaoDoToken(`Bearer ${TOKEN_G}`, ENV)).toBe("gd");
  });
  it("sem variável, fechado; token curto, fechado", () => {
    expect(operacaoDoToken(`Bearer ${TOKEN_C}`, {})).toBeNull();
    expect(operacaoDoToken("Bearer curto", ENV)).toBeNull();
  });
  it("o mesmo hash nas duas operações fecha as duas", () => {
    const h = sha256Hex(TOKEN_C);
    expect(operacaoDoToken(`Bearer ${TOKEN_C}`, { DIARIO_TOKEN_CONRADO_SHA256: h, DIARIO_TOKEN_GD_SHA256: h })).toBeNull();
  });
  it("as operações conhecidas são só conrado e gd", () => {
    expect(Object.keys(OPERACOES)).toEqual(["conrado", "gd"]);
  });
});

describe("rota POST /api/diario/:operacao/eventos", () => {
  let server;
  let base;
  let dbRota;
  beforeAll(async () => {
    dbRota = await createPgliteDb(SCHEMA);
    await dbRota.exec(await readFile(MIGRATION, "utf8"));
    const app = express();
    app.use(express.json());
    registerDiarioRoutes(app, { pool: poolDe(dbRota), env: ENV });
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await dbRota.close();
  });
  const post = async (op, corpo, token) => {
    const r = await fetch(`${base}/api/diario/${op}/eventos`, {
      method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(corpo),
    });
    return { status: r.status, json: await r.json() };
  };

  it("token da GD no diário do Conrado: 403, nada gravado", async () => {
    const r = await post("conrado", ev(), TOKEN_G);
    expect(r.status).toBe(403);
    expect((await dbRota.query("SELECT count(*)::int AS n FROM diario_conrado.eventos")).rows[0].n).toBe(0);
  });
  it("sem token: 401; operação inventada: 404", async () => {
    expect((await post("conrado", ev())).status).toBe(401);
    expect((await post("public", ev(), TOKEN_C)).status).toBe(404);
  });
  it("grava um evento e um lote; reenvio do lote vem como duplicado", async () => {
    expect((await post("gd", ev({ ator: "aviso-aprovar", cliente: "nous-gestao" }), TOKEN_G)).status).toBe(201);
    const lote = { eventos: [ev({ chave_idem: "a1" }), ev({ chave_idem: "a2" })] };
    expect((await post("conrado", lote, TOKEN_C)).json).toMatchObject({ gravados: 2, duplicados: 0 });
    const de_novo = await post("conrado", lote, TOKEN_C);
    expect(de_novo.status).toBe(200);
    expect(de_novo.json).toMatchObject({ gravados: 0, duplicados: 2 });
  });
  it("evento inválido no lote recusa o lote inteiro com o índice", async () => {
    const r = await post("conrado", { eventos: [ev({ chave_idem: "b1" }), ev({ resultado: "?" })] }, TOKEN_C);
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/evento 1/);
    expect((await dbRota.query("SELECT count(*)::int AS n FROM diario_conrado.eventos WHERE chave_idem = 'b1'")).rows[0].n).toBe(0);
  });
});
