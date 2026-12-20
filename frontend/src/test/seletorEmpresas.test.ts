import { describe, expect, it } from "vitest";
import {
  MAX_RECENTES,
  bateNaBusca,
  montarGrupos,
  registrarRecente,
  textoSelos,
  type EmpresaDoSeletor,
} from "@/components/seletorEmpresas/regrasSeletor";

const empresas: EmpresaDoSeletor[] = [
  { id: "vexo-adm", name: "Vexo Adm", operacao: "conrado" },
  { id: "daflo", name: "Daflo", operacao: "gd" },
  { id: "advocacia-almeida", name: "Advocacia Almeida", operacao: "gd" },
  { id: "geracao-digital", name: "Geração Digital", operacao: "gd" },
  { id: "antiga", name: "Empresa Antiga", operacao: null },
];

describe("seletor de empresas: grupos", () => {
  it("separa Vexo direto e GD parceria, em ordem alfabética, e Encerradas sempre existe", () => {
    const g = montarGrupos(empresas);
    expect(g.map((x) => x.key)).toEqual(["conrado", "gd", "encerradas"]);
    expect(g[0].empresas.map((e) => e.id)).toEqual(["vexo-adm"]);
    expect(g[1].empresas.map((e) => e.name)).toEqual(["Advocacia Almeida", "Daflo", "Empresa Antiga", "Geração Digital"]);
    expect(g[2].empresas).toEqual([]);
  });

  it("Recentes vêm primeiro, na ordem de uso, no máximo 3, ignorando id que não existe", () => {
    const g = montarGrupos(empresas, { recentes: ["daflo", "sumiu", "vexo-adm", "geracao-digital", "advocacia-almeida"] });
    expect(g[0].key).toBe("recentes");
    expect(g[0].empresas.map((e) => e.id)).toEqual(["daflo", "vexo-adm", "geracao-digital"]);
  });

  it("buscando, os Recentes somem e a busca ignora acento e maiúscula", () => {
    const g = montarGrupos(empresas, { busca: "GERAÇAO", recentes: ["daflo"] });
    expect(g.map((x) => x.key)).toEqual(["conrado", "gd", "encerradas"]);
    expect(g[1].empresas.map((e) => e.id)).toEqual(["geracao-digital"]);
    expect(bateNaBusca(empresas[2], "da")).toBe(true);
    expect(bateNaBusca(empresas[3], "geracao")).toBe(true);
  });

  it("empresa encerrada sai dos grupos ativos e só aparece em Encerradas", () => {
    const g = montarGrupos(empresas, { recentes: ["daflo"], encerradas: new Set(["daflo"]) });
    expect(g.find((x) => x.key === "recentes")).toBeUndefined();
    expect(g.find((x) => x.key === "gd")!.empresas.map((e) => e.id)).not.toContain("daflo");
    expect(g.find((x) => x.key === "encerradas")!.empresas.map((e) => e.id)).toEqual(["daflo"]);
  });
});

describe("seletor de empresas: recentes e selos", () => {
  it("registrar põe no topo, sem repetir, até 3", () => {
    let r: string[] = [];
    for (const id of ["a", "b", "c", "a", "d"]) r = registrarRecente(r, id);
    expect(r).toEqual(["d", "a", "c"]);
    expect(r.length).toBeLessThanOrEqual(MAX_RECENTES);
  });

  it("texto dos selos em pt-BR, singular e plural, e nada quando zerado", () => {
    expect(textoSelos({ chipsDesconectados: 1, esperando: 1 })).toEqual(["1 chip desconectado", "1 pessoa esperando resposta"]);
    expect(textoSelos({ chipsDesconectados: 4, esperando: 32 })).toEqual(["4 chips desconectados", "32 pessoas esperando resposta"]);
    expect(textoSelos({ chipsDesconectados: 0, esperando: 0 })).toEqual([]);
    expect(textoSelos(undefined)).toEqual([]);
  });
});
