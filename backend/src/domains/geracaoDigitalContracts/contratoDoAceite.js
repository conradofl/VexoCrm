/**
 * contratoDoAceite.js
 *
 * Regras puras do contrato que nasce do aceite público da proposta GD
 * (POST /api/gd/public/proposals/:id/assinar) e dos ajustes pedidos pelo Caio
 * à Wandinha. Sem banco e sem rede: o aceite, o PDF e a Wandinha chamam daqui.
 *
 * Antes deste módulo o aceite gravava sempre "Em permuta: Não aplicável",
 * prazo de 12 meses e o texto livre de `condicoes` como pagamento, mesmo
 * quando a proposta tinha parte em VP$, era mensal e pagava por Pix.
 */
import { formatBrl } from "./contractMerge.js";

/** Proposta de teste: nome começa com [TESTE]. Não avisa ninguém de verdade. */
export function ehPropostaDeTeste(proposta) {
  return /^\s*\[TESTE\]/i.test(String(proposta?.prospect_name || ""));
}

const MESES_DO_PERIODO = { mensal: 1, trimestral: 3, semestral: 6, anual: 12 };
const EXTENSO = {
  1: "um", 2: "dois", 3: "três", 4: "quatro", 5: "cinco", 6: "seis",
  7: "sete", 8: "oito", 9: "nove", 10: "dez", 11: "onze", 12: "doze",
  18: "dezoito", 24: "vinte e quatro", 36: "trinta e seis",
};

export function prazoMesesDoPeriodo(periodo) {
  return MESES_DO_PERIODO[String(periodo || "").trim().toLowerCase()] || 12;
}

/** "1 (um) mês" · "6 (seis) meses" */
export function textoPrazo(meses) {
  const n = Math.max(1, Math.trunc(Number(meses) || 0));
  const ext = EXTENSO[n] ? ` (${EXTENSO[n]})` : "";
  return `${n}${ext} ${n === 1 ? "mês" : "meses"}`;
}

const POR_PERIODO = { mensal: "por mês", trimestral: "por trimestre", semestral: "por semestre", anual: "por ano" };
function porPeriodo(periodo) {
  return POR_PERIODO[String(periodo || "").trim().toLowerCase()] || "no período";
}

function numero(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function formatarData(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

/** Valor em VP$ e em reais separados (VP$ 1 = R$ 1). */
export function valoresDaProposta(proposta) {
  const total = numero(proposta?.valor_total);
  const vp = Math.min(Math.max(numero(proposta?.valor_vp), 0), total || Infinity);
  return { total, vp, reais: Math.max(total - vp, 0) };
}

export function montarCondicaoPermuta(proposta) {
  const { total, vp } = valoresDaProposta(proposta);
  if (!(vp > 0)) return "Não aplicável";
  const pct = total > 0 ? Math.round((vp / total) * 100) : null;
  const vpTxt = formatBrl(vp).replace("R$", "VP$");
  return `${vpTxt} ${porPeriodo(proposta?.periodo_plano)}${pct ? ` (${pct}% do valor)` : ""}, pagos em permuta pela rede Via Permuta (VP$ 1 = R$ 1).`;
}

/** Condição de pagamento que vale para a mensalidade (a escolhida, se for dela; senão a ofertada para mensalidade). */
export function condicaoDaMensalidade(proposta) {
  const cp = proposta?.condicoes_pagamento || {};
  const ofertadas = Array.isArray(cp.ofertadas) ? cp.ofertadas : [];
  const ehDaMensalidade = (c) => c && (!c.aplica_a || c.aplica_a === "mensalidade" || c.aplica_a === "ambos");
  if (ehDaMensalidade(cp.escolhida)) return cp.escolhida;
  return ofertadas.find(ehDaMensalidade) || null;
}

/** Data do 1º pagamento: a data exata da proposta; senão hoje + carência (vazio/0 = na assinatura). */
export function primeiroVencimento(proposta, hoje = new Date()) {
  const exata = proposta?.condicoes_pagamento?.primeiro_vencimento;
  if (exata && /^\d{4}-\d{2}-\d{2}/.test(String(exata))) return formatarData(exata);
  const dias = Math.trunc(numero(proposta?.carencia_dias));
  if (dias > 0) {
    const d = new Date(hoje.getTime() + dias * 86400000);
    return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  }
  return "";
}

export function montarPagamentoEmReais(proposta, hoje = new Date()) {
  const { reais, vp } = valoresDaProposta(proposta);
  if (!(reais > 0)) return vp > 0 ? "Não aplicável (valor integral em permuta)." : "";
  const condicao = condicaoDaMensalidade(proposta);
  const meio = condicao?.nome || "";
  const venc = primeiroVencimento(proposta, hoje);
  const linhas = [
    `${formatBrl(reais)} ${porPeriodo(proposta?.periodo_plano)}${meio ? `, via ${meio}` : ""}.`,
    venc ? `1º pagamento em ${venc}.` : "1º pagamento na assinatura.",
  ];
  const obs = String(proposta?.condicoes || "").trim();
  if (obs) linhas.push(`Observações da proposta: ${obs}`);
  return linhas.join("\n");
}

/** Serviços da proposta (itens, sem a linha-resumo "Pacote: ..."). */
export function escopoDaProposta(proposta) {
  const itens = Array.isArray(proposta?.itens) ? proposta.itens : [];
  const vistos = new Set();
  const lista = [];
  for (const it of itens) {
    const d = String(it?.descricao || "").trim();
    if (!d || /^pacote\s*:/i.test(d) || vistos.has(d.toLowerCase())) continue;
    vistos.add(d.toLowerCase());
    lista.push(d);
  }
  return lista;
}

/**
 * Campos do contrato que dependem da proposta. O aceite junta com o cadastro
 * do cliente e os dados da contratada.
 */
export function dadosDoContratoDaProposta(proposta, hoje = new Date()) {
  const { total, vp, reais } = valoresDaProposta(proposta);
  const meses = prazoMesesDoPeriodo(proposta?.periodo_plano);
  return {
    valor_total: total,
    valor_vp: vp,
    valor_reais: reais,
    prazo_meses: String(meses),
    prazo_texto: textoPrazo(meses),
    condicao_permuta: montarCondicaoPermuta(proposta),
    pagamento_em_reais: montarPagamentoEmReais(proposta, hoje),
    escopo_contratado: escopoDaProposta(proposta),
    ajustes_caio: [],
    versao: 1,
  };
}

/**
 * Ajusta o texto do modelo antes de mesclar os dados (só para contratos que
 * trazem os campos novos; contrato antigo sai igual):
 * - "{{prazo_meses}} meses" vira o prazo por extenso ("1 (um) mês");
 * - insere os serviços contratados no fim da cláusula do objeto;
 * - insere os ajustes combinados com o Caio antes da cláusula do prazo.
 */
export function prepararTextoDoContrato(conteudo, dados = {}) {
  let texto = String(conteudo || "");
  if (dados.prazo_texto) {
    texto = texto.replace(/\{\{\s*prazo_meses\s*\}\}\s*meses/g, "{{prazo_texto}}");
  }

  const escopo = Array.isArray(dados.escopo_contratado) ? dados.escopo_contratado.filter(Boolean) : [];
  if (escopo.length && !/\{\{\s*escopo/.test(texto)) {
    const bloco = `Parágrafo único. Serviços contratados:\n${escopo.map((s) => `• ${s}`).join("\n")}\n\n`;
    texto = inserirAntesDaClausula(texto, /Cl[áa]usula\s+Terceira/i, bloco);
  }

  const ajustes = Array.isArray(dados.ajustes_caio) ? dados.ajustes_caio.filter(Boolean) : [];
  if (ajustes.length) {
    const bloco = `Condições específicas acordadas:\n${ajustes.map((a) => `• ${a}`).join("\n")}\n\n`;
    texto = inserirAntesDaClausula(texto, /Cl[áa]usula\s+\S+\s+[–-]\s+Do\s+Prazo/i, bloco);
  }
  return texto;
}

function inserirAntesDaClausula(texto, padrao, bloco) {
  const m = texto.match(padrao);
  if (!m || m.index == null) return `${texto.trimEnd()}\n\n${bloco}`;
  return `${texto.slice(0, m.index)}${bloco}${texto.slice(m.index)}`;
}

/** No contrato, "Em reais" usa o pagamento montado da proposta quando não há parcelas. */
export function cronogramaDoContrato(dados) {
  if (Array.isArray(dados?.parcelas) && dados.parcelas.length > 0) return null;
  return dados?.pagamento_em_reais || null;
}

/**
 * Aplica um ajuste do Caio em `dados` (nova versão). Não mexe no status.
 * Campos aceitos: prazo_meses, condicao_permuta, pagamento_em_reais,
 * escopo (lista que substitui), ajustes (lista que soma), remover_ajustes (lista de textos).
 */
export function aplicarAjusteDoCaio(dados = {}, ajuste = {}, { por = null, agora = new Date() } = {}) {
  const novo = { ...dados };
  const mudancas = [];

  if (ajuste.prazo_meses != null && ajuste.prazo_meses !== "") {
    const m = Math.trunc(Number(ajuste.prazo_meses));
    if (m >= 1 && m <= 60) {
      novo.prazo_meses = String(m);
      novo.prazo_texto = textoPrazo(m);
      mudancas.push(`prazo: ${novo.prazo_texto}`);
    }
  }
  if (typeof ajuste.condicao_permuta === "string" && ajuste.condicao_permuta.trim()) {
    novo.condicao_permuta = ajuste.condicao_permuta.trim();
    mudancas.push(`permuta: ${novo.condicao_permuta}`);
  }
  if (typeof ajuste.pagamento_em_reais === "string" && ajuste.pagamento_em_reais.trim()) {
    novo.pagamento_em_reais = ajuste.pagamento_em_reais.trim();
    novo.cronograma_pagamento = novo.pagamento_em_reais;
    mudancas.push(`pagamento: ${novo.pagamento_em_reais}`);
  }
  if (Array.isArray(ajuste.escopo) && ajuste.escopo.some((s) => String(s || "").trim())) {
    novo.escopo_contratado = ajuste.escopo.map((s) => String(s || "").trim()).filter(Boolean);
    mudancas.push(`serviços: ${novo.escopo_contratado.join("; ")}`);
  }
  let lista = Array.isArray(novo.ajustes_caio) ? [...novo.ajustes_caio] : [];
  if (Array.isArray(ajuste.remover_ajustes) && ajuste.remover_ajustes.length) {
    const tirar = ajuste.remover_ajustes.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean);
    const antes = lista.length;
    lista = lista.filter((a) => !tirar.some((t) => a.toLowerCase().includes(t)));
    if (lista.length !== antes) mudancas.push(`removidos ${antes - lista.length} ajuste(s)`);
  }
  if (Array.isArray(ajuste.ajustes)) {
    for (const a of ajuste.ajustes) {
      const t = String(a || "").trim();
      if (t && !lista.includes(t)) {
        lista.push(t);
        mudancas.push(t);
      }
    }
  }
  novo.ajustes_caio = lista;

  if (!mudancas.length) return { dados: dados, mudancas };

  novo.versao = (Number(dados.versao) || 1) + 1;
  novo.historico_ajustes = [
    ...(Array.isArray(dados.historico_ajustes) ? dados.historico_ajustes : []),
    { versao: novo.versao, em: agora.toISOString(), por, mudancas },
  ];
  return { dados: novo, mudancas };
}
