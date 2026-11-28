import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buscarColaboradorGd } from "../domains/goclaw/heloisaEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe("buscarColaboradorGd lê a equipe só do banco", () => {
  it("devolve a linha de gd_colaboradores quando o banco acha", async () => {
    const linha = { id: 1, nome: "Duda", funcao: "Gerente de operações", trello_username: "duda", ativo: true };
    const pool = { query: vi.fn().mockResolvedValue({ rows: [linha] }) };
    await expect(buscarColaboradorGd("duda", pool)).resolves.toEqual(linha);
    expect(pool.query.mock.calls[0][0]).toContain("FROM public.gd_colaboradores");
  });

  it("devolve null quando o banco não acha ninguém (sem lista de reserva)", async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    await expect(buscarColaboradorGd("Caio", pool)).resolves.toBeNull();
  });

  it("devolve null quando o banco falha", async () => {
    const pool = { query: vi.fn().mockRejectedValue(new Error("db fora")) };
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(buscarColaboradorGd("Humberto", pool)).resolves.toBeNull();
    aviso.mockRestore();
  });

  it("devolve null sem pool e sem termo", async () => {
    await expect(buscarColaboradorGd("Carlos", null)).resolves.toBeNull();
    await expect(buscarColaboradorGd("", null)).resolves.toBeNull();
  });

  it("o corpo da função não tem telefone escrito no código", () => {
    const fonte = fs.readFileSync(path.resolve(__dirname, "../domains/goclaw/heloisaEngine.js"), "utf8");
    const inicio = fonte.indexOf("export async function buscarColaboradorGd(");
    const fim = fonte.indexOf("\n}\n", inicio);
    const corpo = fonte.slice(inicio, fim);
    expect(inicio).toBeGreaterThan(-1);
    expect(corpo).not.toMatch(/55\d{10,11}/);
    expect(corpo).not.toMatch(/colabsFallback/);
  });
});
