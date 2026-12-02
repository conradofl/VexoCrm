// Exportação CSV pt-BR (02/12/2026, aviso do Gabriel: "nova auditoria - Almeida adv" abria toda na coluna A no Excel
// em português e o motivo saía com aspas dobradas e cortado em "pulado por de...").
import { describe, expect, it } from "vitest";
import { buildCsv, csvCell, csvLine, formatDataHoraBR } from "../services/planilhaPtBr.js";

describe("planilha CSV pt-BR", () => {
  it("usa ponto e vírgula, BOM e \\r\\n", () => {
    const csv = buildCsv(["Nome", "Telefone"], [["Ana", "5511999990000"]]);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toBe("﻿Nome;Telefone\r\nAna;5511999990000\r\n");
  });

  it("só põe aspas quando precisa, e dobra as internas pelo padrão do CSV", () => {
    expect(csvCell('Já recebeu a campanha "Terço de férias" (pulado por decisão)')).toBe(
      '"Já recebeu a campanha ""Terço de férias"" (pulado por decisão)"'
    );
    expect(csvCell("texto simples, com vírgula")).toBe("texto simples, com vírgula");
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell("linha1\nlinha2")).toBe('"linha1\nlinha2"');
    expect(csvCell("linha1\r\nlinha2")).toBe('"linha1\r\nlinha2"');
    expect(csvCell(null)).toBe("");
  });

  it("célula que começa com = + - @ não vira fórmula", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("@nome")).toBe("'@nome");
    expect(csvLine(["a", "=1+1"])).toBe("a;'=1+1");
  });

  it("data em dd/mm/aaaa hh:mm no horário de Brasília", () => {
    expect(formatDataHoraBR("2026-12-02T17:05:00Z")).toBe("02/12/2026 14:05");
    expect(formatDataHoraBR(new Date("2026-01-01T02:30:00Z"))).toBe("31/12/2025 23:30");
    expect(formatDataHoraBR(null)).toBe("");
    expect(formatDataHoraBR("lixo")).toBe("");
  });
});
