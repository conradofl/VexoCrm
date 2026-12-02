// Exportação em .xlsx (02/12/2026, aviso do Gabriel: "nova auditoria - Almeida adv" abria toda na coluna A no Excel em
// português, com aspas dobradas no motivo). O arquivo é lido de volta para provar colunas separadas, telefone como texto
// e motivo inteiro. Com PLANILHA_PROVA_DIR, grava o .xlsx para abrir no Numbers/Excel.
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { csvPtBrParaLinhas, formatDataHoraBR, montarXlsx, nomeArquivoSeguro } from "@/lib/planilha";

const CABECALHO = ["Nome", "Telefone", "Status", "Lote", "Data de Envio", "Data de Resposta", "Preview da Mensagem", "Motivo da Falha"];
const MOTIVO = 'Já recebeu a campanha "Terço de férias: como calcular e quando pagar ao colaborador" (pulado por decisão)';
const LINHAS = [
  ["Maria Aparecida", "5534999990001", "Respondido", "Lote 1", formatDataHoraBR("2026-12-01T12:05:00Z"), formatDataHoraBR("2026-12-01T12:40:00Z"), "Oi, tenho interesse; pode me ligar?", ""],
  ["João Silva", "5534999990002", "skipped", "Lote 1", "", "", "", MOTIVO],
  ["=cmd|' /C calc'!A0", "+5534999990003", "failed", "Lote 2", formatDataHoraBR("2026-12-02T13:00:00Z"), "", "", "Número não existe no WhatsApp"],
];

function lerDeVolta(wb: XLSX.WorkBook) {
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  const lido = XLSX.read(buf, { type: "buffer" });
  const ws = lido.Sheets[lido.SheetNames[0]];
  return { ws, linhas: XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: true }), buf };
}

describe("planilha .xlsx", () => {
  it("abre com cada coluna no lugar, telefone como texto e motivo inteiro", () => {
    const { ws, linhas, buf } = lerDeVolta(montarXlsx(CABECALHO, LINHAS, "Auditoria"));
    expect(linhas[0]).toEqual(CABECALHO);
    expect(linhas[0]).toHaveLength(8);
    expect(linhas[2][7]).toBe(MOTIVO);
    expect(String(linhas[2][7])).not.toContain('""');
    // telefone continua texto (sem 5,53E+12)
    expect(ws["B2"].t).toBe("s");
    expect(ws["B2"].v).toBe("5534999990001");
    expect(ws["B4"].v).toBe("+5534999990003");
    // texto que parece fórmula fica texto
    expect(ws["A4"].t).toBe("s");
    expect(ws["A4"].f).toBeUndefined();
    expect(linhas[1][4]).toBe("01/12/2026 09:05");
    if (process.env.PLANILHA_PROVA_DIR) writeFileSync(join(process.env.PLANILHA_PROVA_DIR, "auditoria-campanha-almeida_adv.xlsx"), buf);
  });

  it("converte o CSV pt-BR do backend (BOM, ponto e vírgula, aspas dobradas, quebra de linha)", () => {
    const csv = '﻿Nome;Telefone;Motivo\r\nAna;5534999990001;"Já recebeu a campanha ""Terço"" (pulado por decisão)"\r\n"Bia; Souza";\'+5534;"linha 1\r\nlinha 2"\r\n';
    expect(csvPtBrParaLinhas(csv)).toEqual([
      ["Nome", "Telefone", "Motivo"],
      ["Ana", "5534999990001", 'Já recebeu a campanha "Terço" (pulado por decisão)'],
      ["Bia; Souza", "+5534", "linha 1\r\nlinha 2"],
    ]);
  });

  it("nome de arquivo sem acento nem espaço", () => {
    expect(nomeArquivoSeguro("Nova auditoria - Almeida adv")).toBe("nova_auditoria_-_almeida_adv");
    expect(nomeArquivoSeguro("")).toBe("planilha");
  });
});
