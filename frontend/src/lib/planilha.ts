// Exportação de planilha da tela (02/12/2026, aviso do Gabriel: a "nova auditoria" abria toda na coluna A no Excel
// em português). Toda exportação baixa .xlsx de verdade: abre com as colunas separadas em qualquer Excel/LibreOffice,
// telefone fica como texto (sem 5,51E+12) e o texto vai inteiro.
//
// O backend continua gerando CSV no padrão pt-BR (";", BOM, datas dd/mm/aaaa hh:mm). Quando a tela baixa um desses,
// converte para .xlsx com csvPtBrParaLinhas + baixarXlsx.
import * as XLSX from "xlsx";

export type Celula = string | number | null | undefined;

const formatador = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** "02/12/2026 14:05" no horário de Brasília; vazio sem data válida. */
export function formatDataHoraBR(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return formatador.format(d).replace(",", "");
}

/** Lê o CSV pt-BR do backend (BOM, ";", aspas dobradas, quebra de linha dentro de aspas). Tudo volta como texto. */
export function csvPtBrParaLinhas(texto: string): string[][] {
  const s = texto.replace(/^\uFEFF/, "");
  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = "";
  let entreAspas = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (entreAspas) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          campo += '"';
          i += 1;
        } else entreAspas = false;
      } else campo += c;
      continue;
    }
    if (c === '"') entreAspas = true;
    else if (c === ";") {
      linha.push(campo);
      campo = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i += 1;
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = "";
    } else campo += c;
  }
  if (campo !== "" || linha.length > 0) {
    linha.push(campo);
    linhas.push(linha);
  }
  // Apóstrofo da trava de fórmula do CSV não é preciso no .xlsx (célula de texto não vira fórmula).
  return linhas.map((l) => l.map((v) => (/^'[=+\-@]/.test(v) ? v.slice(1) : v)));
}

/** Monta o .xlsx (toda célula como texto, largura de coluna pelo conteúdo). Exportado para teste. */
export function montarXlsx(cabecalho: string[], linhas: Celula[][], aba = "Planilha"): XLSX.WorkBook {
  const dados = [cabecalho, ...linhas].map((l) => l.map((v) => (v === null || v === undefined ? "" : String(v))));
  const ws = XLSX.utils.aoa_to_sheet(dados);
  // aoa_to_sheet já grava string como tipo "s"; reforça para nada virar número nem data.
  for (const ref of Object.keys(ws)) {
    if (ref.startsWith("!")) continue;
    const cell = ws[ref] as XLSX.CellObject;
    cell.t = "s";
    cell.v = String(cell.v ?? "");
    cell.z = "@";
  }
  ws["!cols"] = cabecalho.map((_, c) => {
    const maior = dados.reduce((m, l) => Math.max(m, Math.min(80, String(l[c] ?? "").length)), 8);
    return { wch: maior + 2 };
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, aba.slice(0, 31) || "Planilha");
  return wb;
}

export function nomeArquivoSeguro(base: string): string {
  return (
    String(base || "planilha")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "planilha"
  );
}

/** Baixa o .xlsx. nomeArquivo sem extensão. */
export function baixarXlsx(nomeArquivo: string, cabecalho: string[], linhas: Celula[][], aba?: string): void {
  const wb = montarXlsx(cabecalho, linhas, aba);
  XLSX.writeFile(wb, `${nomeArquivo.replace(/\.(csv|xlsx)$/i, "")}.xlsx`);
}

/** Texto CSV pt-BR do backend -> download .xlsx. Devolve quantas linhas de dados saíram. */
export function baixarTextoCsvComoXlsx(texto: string, nomeArquivo: string, aba?: string): number {
  const linhas = csvPtBrParaLinhas(texto).filter((l) => l.some((v) => v !== ""));
  const [cabecalho = [], ...dados] = linhas;
  baixarXlsx(nomeArquivo, cabecalho, dados, aba);
  return dados.length;
}

/** Resposta CSV do backend -> download .xlsx. */
export async function baixarCsvDoServidorComoXlsx(resposta: Response, nomeArquivo: string, aba?: string): Promise<number> {
  return baixarTextoCsvComoXlsx(await resposta.text(), nomeArquivo, aba);
}
