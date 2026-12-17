// Subir o contrato assinado pela tela, contra Postgres de verdade com as migrations reais de gd_contracts.
// O teste antigo usa um banco de mentira, que aceitava a coluna `empresa` (ela nunca existiu) e deixou a tela quebrada.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import { _setPgDatabasePoolForTesting } from "../services/database.js";
import { uploadSignedContract } from "../domains/geracaoDigitalContracts/contractHandlers.js";

const T = "00000000-0000-0000-0000-000000000000";
let db;
const sql = (nome) => readFileSync(resolve("supabase/migrations", nome), "utf8");

beforeAll(async () => {
  db = await createPgliteDb(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.tenants (id uuid PRIMARY KEY, name text);
    INSERT INTO public.tenants VALUES ('${T}', 'Geração Digital');
    CREATE TABLE public.gd_proposals (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE TABLE public.gd_clientes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), nome text, cnpj text, grupo_cliente_jid text);
    INSERT INTO public.gd_clientes (nome, cnpj) VALUES ('Empresa de Mentira', '00000000000000');
  `);
  await db.exec(sql("20260715140000_create_gd_contracts_tables.sql"));
  await db.exec(`ALTER TABLE public.gd_contracts ADD COLUMN IF NOT EXISTS owner_company text NOT NULL DEFAULT 'geracao-digital',
    ADD COLUMN IF NOT EXISTS arquivado boolean DEFAULT false, ADD COLUMN IF NOT EXISTS template_id uuid;`);
  await db.exec(sql("20260913150000_add_signed_file_to_gd_contracts.sql"));
});
afterAll(() => db.close());
beforeEach(() => {
  _setPgDatabasePoolForTesting({ query: (q, p) => db.query(q, p) });
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("nenhuma chamada deveria sair"); }));
});
afterEach(() => vi.unstubAllGlobals());

async function subir(dados) {
  const { rows } = await db.query(`INSERT INTO public.gd_contracts (tenant_id, dados, status) VALUES ($1, $2, 'gerado') RETURNING id`, [T, JSON.stringify(dados)]);
  const saida = {};
  const res = { headersSent: false, status(c) { saida.status = c; return this; }, json(j) { saida.json = j; return this; } };
  await uploadSignedContract({
    params: { id: rows[0].id }, query: { client_id: T }, headers: { "x-file-name": "assinado.pdf", authorization: "Bearer teste" },
    authAccess: { role: "superadmin", email: "pessoa@exemplo.com" }, body: Buffer.from("%PDF-1.7 contrato de mentira"),
  }, res);
  await new Promise((r) => setTimeout(r, 50));
  return saida;
}

describe("Subir o contrato assinado", () => {
  it("guarda o PDF e marca como assinado no banco de verdade", async () => {
    const r = await subir({ razao_social: "Empresa de Mentira", cnpj: "00000000000000" });
    expect(r.json?.error).toBeUndefined();
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "assinado", signed_file_name: "assinado.pdf", signed_uploaded_by: "pessoa@exemplo.com" });
  });

  it("não cria grupo, pasta nem mensagem sozinho", async () => {
    await subir({ razao_social: "Empresa de Mentira", contratante_cnpj: "00000000000000" });
    expect(fetch).not.toHaveBeenCalled();
  });
});
