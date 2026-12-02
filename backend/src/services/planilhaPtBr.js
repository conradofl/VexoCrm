// Planilha CSV que abre certo no Excel em português (02/12/2026, aviso do Gabriel: "nova auditoria" abria toda na
// coluna A, com aspas dobradas). Regras únicas para todas as exportações do backend:
// - separador ";" (o Excel pt-BR usa ponto e vírgula; com vírgula tudo cai na coluna A);
// - BOM UTF-8 no começo (acentos certos);
// - aspas só quando a célula precisa (tem ; " ou quebra de linha), com aspas internas dobradas pelo padrão do CSV;
// - célula que começa com = + - @ ganha apóstrofo, para não virar fórmula (nome de contato vem de fora);
// - datas em dd/mm/aaaa hh:mm no horário de Brasília.
// A tela baixa estes CSVs e entrega .xlsx (frontend/src/lib/planilha.ts); o CSV continua certo para quem baixar direto.

export const CSV_BOM = "\uFEFF";
export const CSV_SEPARATOR = ";";

export function csvCell(value) {
  let v = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[";\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function csvLine(values) {
  return values.map(csvCell).join(CSV_SEPARATOR);
}

/** Arquivo inteiro: BOM + cabeçalho + linhas, quebra de linha \r\n (padrão do Excel). */
export function buildCsv(header, rows) {
  return CSV_BOM + [header, ...rows].map(csvLine).join("\r\n") + "\r\n";
}

const formatador = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** "02/12/2026 14:05" no horário de Brasília; vazio quando não há data válida. */
export function formatDataHoraBR(value) {
  if (value === null || value === undefined || value === "") return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return formatador.format(d).replace(",", "");
}
