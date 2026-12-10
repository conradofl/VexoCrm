// Planilha exportada pelo próprio Vexo voltava com "0 linhas na planilha" na importação (Tinge Brasil, 10/12/2026):
// o leitor pulava como "cabeçalho repetido" qualquer linha com "whatsapp" + "cliente" em alguma célula, e a coluna
// Tags da Tinge traz "agenda-whatsapp, Clientes CL". Agora só pula a linha que repete o cabeçalho de verdade.
import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { montarXlsx } from "@/lib/planilha";
import { isRepeatedHeaderRow, parseSpreadsheetFile } from "@/lib/leadImports/spreadsheet";

function arquivo(wb: XLSX.WorkBook, nome = "Contatos - Clientes Tinge Brasil.xlsx"): File {
  const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  return new File([buf], nome, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// Mesmas colunas da exportação do Banco de Dados (handleExportXLSX).
const CAB = ["ID", "Nome", "Telefone (E.164)", "Estágio", "Temperatura", "Tags", "Resumo IA", "Última Interação", "Data de Cadastro"];

describe("importar planilha exportada pelo Vexo", () => {
  it("traz todas as linhas, mesmo com tag 'agenda-whatsapp, Clientes CL', estágio 'lead' e resumo citando cliente e telefone", async () => {
    const linhas = [
      ["a1", "Maria", "+5534999990001", "cold", "warm", "agenda-whatsapp, Clientes CL", "", "", "06/11/2026 14:14"],
      ["a2", "João", "+5534999990002", "lead", "warm", 'LEADS - "clientes" - TINGE BRASIL', "", "", ""],
      ["a3", "Ana", "+5534999990003", "cold", "warm", "Clientes CL", "Cliente pediu o telefone do vendedor no whatsapp", "", ""],
      ["a4", "Lead", "+5534999990004", "cold", "warm", "Contato", "", "", ""],
    ];
    const rows = await parseSpreadsheetFile(arquivo(montarXlsx(CAB, linhas, "Leads")));
    expect(rows.map((r) => r["Nome"])).toEqual(["Maria", "João", "Ana", "Lead"]);
    expect(rows[0]["Telefone (E.164)"]).toBe("+5534999990001");
    expect(rows[0]["Tags"]).toBe("agenda-whatsapp, Clientes CL");
  });

  it("continua pulando o cabeçalho colado de novo no meio da planilha", async () => {
    const linhas = [
      ["a1", "Maria", "+5534999990001", "cold", "warm", "", "", "", ""],
      CAB,
      ["a2", "João", "+5534999990002", "cold", "warm", "", "", "", ""],
    ];
    const rows = await parseSpreadsheetFile(arquivo(montarXlsx(CAB, linhas, "Leads")));
    expect(rows.map((r) => r["Nome"])).toEqual(["Maria", "João"]);
  });

  it("isRepeatedHeaderRow: ignora caixa e acento; uma célula só não basta", () => {
    expect(isRepeatedHeaderRow(["nome", "TELEFONE"], ["Nome", "Telefone"])).toBe(true);
    expect(isRepeatedHeaderRow(["", "Estagio"], ["Nome", "Estágio"])).toBe(false);
    expect(isRepeatedHeaderRow(["Nome", "whatsapp cliente"], ["Nome", "Telefone"])).toBe(false);
  });
});
