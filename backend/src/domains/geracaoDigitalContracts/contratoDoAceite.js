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
import { calcularValoresDaProposta, problemasParaContrato } from "./valoresDaProposta.js";

/** Proposta de teste: nome começa com [TESTE]. Não avisa ninguém de verdade. */
export function ehPropostaDeTeste(proposta) {
  return /^\s*\[TESTE\]/i.test(String(proposta?.prospect_name || ""));
}

const EXTENSO = {
  1: "um", 2: "dois", 3: "três", 4: "quatro", 5: "cinco", 6: "seis",
  7: "sete", 8: "oito", 9: "nove", 10: "dez", 11: "onze", 12: "doze",
  18: "dezoito", 24: "vinte e quatro", 36: "trinta e seis",
};

/** "1 (um) mês" · "6 (seis) meses" */
export function textoPrazo(meses) {
  const n = Math.max(1, Math.trunc(Number(meses) || 0));
  const ext = EXTENSO[n] ? ` (${EXTENSO[n]})` : "";
  return `${n}${ext} ${n === 1 ? "mês" : "meses"}`;
}

function numero(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function formatarData(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

const emVp = (v) => formatBrl(v).replace("R$", "VP$");

/** Parte em permuta: sempre por mês, com o total quando o plano passa de 1 mês. */
export function montarCondicaoPermuta(valores) {
  if (!valores?.temVp) return "Não aplicável";
  const { vpMensal, vpPeriodo, vpPercent, meses } = valores;
  const linhas = [
    `${emVp(vpMensal)} por mês (${String(vpPercent).replace(".", ",")}% do valor), pagos em permuta pela rede Via Permuta (VP$ 1 = R$ 1).`,
  ];
  if (meses > 1) linhas.push(`Total em permuta no período: ${emVp(vpPeriodo)}.`);
  return linhas.join("\n");
}

/** Sem `aplica_a`, a condição é da entrada: mesma regra da página (termAplicaA em paymentTerms.ts). */
const trilhaDaCondicao = (c) => (c?.aplica_a === "mensalidade" ? "mensalidade" : "setup");

/** Forma de pagamento da trilha: a escolhida; senão a única oferecida; com várias, fica a combinar entre elas. */
export function formaDePagamento(proposta, trilha) {
  const cp = proposta?.condicoes_pagamento || {};
  if (cp.escolhida && trilhaDaCondicao(cp.escolhida) === trilha) return String(cp.escolhida.nome || "").trim();
  const nomes = [
    ...new Set(
      (Array.isArray(cp.ofertadas) ? cp.ofertadas : [])
        .filter((c) => c && trilhaDaCondicao(c) === trilha)
        .map((c) => String(c.nome || "").trim())
        .filter(Boolean)
    ),
  ];
  if (nomes.length > 1) return `forma a confirmar entre: ${nomes.join("; ")}`;
  return nomes[0] || "";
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

const complemento = (forma) => (!forma ? "" : forma.startsWith("forma a confirmar") ? ` (${forma})` : `, via ${forma}`);

// Texto que o servidor gravava sozinho em `condicoes` até o PR #410 (o editor não mostrava o campo).
// Ninguém combinou isso com o cliente e contradiz os planos que não são de 6 meses: não vai ao contrato.
const CONDICAO_PADRAO_ANTIGA = "Contrato de 6 meses. Faturamento recorrente mensal.";

export function observacaoDaProposta(proposta) {
  const obs = String(proposta?.condicoes || "").trim();
  return obs === CONDICAO_PADRAO_ANTIGA ? "" : obs;
}

/** Guarda o que é preciso para reescrever o pagamento quando o Caio muda o prazo. */
function basePagamento(proposta, valores, hoje) {
  return {
    mensalidade: valores.mensalidade,
    dinheiroMensal: valores.dinheiroMensal,
    vpMensal: valores.temVp ? valores.vpMensal : 0,
    vpPercent: valores.vpPercent,
    setup: valores.setupFinal,
    formaMensalidade: formaDePagamento(proposta, "mensalidade"),
    formaSetup: formaDePagamento(proposta, "setup"),
    primeiroVencimento: primeiroVencimento(proposta, hoje),
    observacao: observacaoDaProposta(proposta),
  };
}

function textoPagamento(base, meses, dinheiroPeriodo) {
  const linhas = [
    `${formatBrl(base.dinheiroMensal)} por mês${complemento(base.formaMensalidade)}.`,
    base.primeiroVencimento ? `1º pagamento em ${base.primeiroVencimento}.` : "1º pagamento na assinatura.",
  ];
  if (meses > 1) linhas.push(`Total em reais no período: ${formatBrl(dinheiroPeriodo)} (${meses} mensalidades).`);
  if (base.setup > 0) {
    linhas.push(
      `Entrada (implantação): ${formatBrl(base.setup)}, cobrada uma única vez${complemento(base.formaSetup)}. Não está somada no compromisso do período.`
    );
  }
  if (base.observacao) linhas.push(`Observações da proposta: ${base.observacao}`);
  return linhas.join("\n");
}

/** Serviços da proposta (itens, sem a linha-resumo "Pacote: ..."). */
export function escopoDaProposta(proposta) {
  const itens = Array.isArray(proposta?.itens) ? proposta.itens : [];
  const vistos = new Set();
  const lista = [];
  for (const it of itens) {
    // A fonte do PDF não tem emoji: "🟢 Plano" saía como "Ø=ßâ Plano".
    const d = String(it?.descricao || "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim();
    if (!d || /^pacote\s*:/i.test(d) || vistos.has(d.toLowerCase())) continue;
    vistos.add(d.toLowerCase());
    lista.push(d);
  }
  return lista;
}

/**
 * Campos do contrato que dependem da proposta. O aceite junta com o cadastro
 * do cliente e os dados da contratada.
 *
 * `pacotes` são os pacotes ativos da proposta (os mesmos que a página pública usa na conta).
 * Com algo em `problemas`, o contrato não pode ser gravado: os textos de valor não são montados.
 */
export function dadosDoContratoDaProposta(proposta, { pacotes = [], hoje = new Date() } = {}) {
  const valores = calcularValoresDaProposta(proposta, pacotes);
  const problemas = problemasParaContrato(proposta, valores);
  if (problemas.length) return { problemas, valores };

  const base = basePagamento(proposta, valores, hoje);
  return {
    problemas: [],
    valores,
    // "Compromisso do Período" do modelo: soma das mensalidades, sem a entrada.
    valor_total: valores.compromisso,
    valor_mensalidade: valores.mensalidade,
    valor_setup: valores.setupFinal,
    valor_vp: valores.temVp ? valores.vpMensal : 0,
    valor_reais: valores.dinheiroMensal,
    prazo_meses: String(valores.meses),
    prazo_texto: textoPrazo(valores.meses),
    condicao_permuta: montarCondicaoPermuta(valores),
    pagamento_em_reais: textoPagamento(base, valores.meses, valores.dinheiroPeriodo),
    base_pagamento: base,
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
  // Já enviado para assinatura: mudar os dados deixaria o CRM diferente do PDF que o cliente está assinando.
  if (["enviado", "aguardando_cliente", "recusado", "assinado"].includes(dados.assinatura?.situacao)) return { dados, mudancas: [], bloqueio: "contrato já enviado para assinatura" };

  const novo = { ...dados };
  const mudancas = [];

  if (ajuste.prazo_meses != null && ajuste.prazo_meses !== "") {
    const m = Math.trunc(Number(ajuste.prazo_meses));
    if (m >= 1 && m <= 60) {
      novo.prazo_meses = String(m);
      novo.prazo_texto = textoPrazo(m);
      mudancas.push(`prazo: ${novo.prazo_texto}`);
      // Prazo novo muda o total do período: refaz a conta com a MESMA mensalidade.
      const base = dados.base_pagamento;
      if (base?.mensalidade > 0) {
        const doPeriodo = (v) => Math.round(v * m * 100) / 100;
        novo.valor_total = doPeriodo(base.mensalidade);
        if (!dados.permuta_manual) {
          novo.condicao_permuta = montarCondicaoPermuta({
            temVp: base.vpMensal > 0, vpMensal: base.vpMensal, vpPeriodo: doPeriodo(base.vpMensal), vpPercent: base.vpPercent, meses: m,
          });
        }
        if (!dados.pagamento_manual) {
          novo.pagamento_em_reais = textoPagamento(base, m, doPeriodo(base.dinheiroMensal));
          novo.cronograma_pagamento = novo.pagamento_em_reais;
        }
        mudancas.push(
          `total do período: ${formatBrl(novo.valor_total)}, com a mensalidade mantida em ${formatBrl(base.mensalidade)} (confira se o desconto muda com o prazo)`
        );
      }
    }
  }
  if (typeof ajuste.condicao_permuta === "string" && ajuste.condicao_permuta.trim()) {
    novo.condicao_permuta = ajuste.condicao_permuta.trim();
    novo.permuta_manual = true;
    mudancas.push(`permuta: ${novo.condicao_permuta}`);
  }
  if (typeof ajuste.pagamento_em_reais === "string" && ajuste.pagamento_em_reais.trim()) {
    novo.pagamento_em_reais = ajuste.pagamento_em_reais.trim();
    novo.cronograma_pagamento = novo.pagamento_em_reais;
    novo.pagamento_manual = true;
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

/**
 * Quadro de pagamento do contrato em linhas de WhatsApp.
 *
 * Lê as MESMAS linhas que o PDF imprime (valor_total, cronograma_pagamento e condicao_permuta): não recalcula nada, então
 * mensagem e PDF não têm como divergir, nem quando o Caio muda o texto. Linha que o contrato não tem não aparece; linha
 * que não é do formato conhecido sai como está no PDF. Contrato com o texto editado à mão na tela não tem quadro
 * confiável: devolve null.
 */
export function quadroDoContrato(dados = {}) {
  // Versão aprovada também tem texto_final (congelado a partir dos mesmos dados): o quadro continua valendo.
  if (String(dados.texto_final || "").trim() && !dados.aprovacao?.sha256_pdf) return null;
  const linhas = (v) => String(v || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const semPonto = (v) => v.replace(/\.$/, "");
  const quadro = { total: [], reais: [], totalReais: [], primeiro: [], entrada: [], outras: [], permuta: [], totalPermuta: [] };

  const total = formatBrl(dados.valor_total);
  if (total) {
    const meses = Math.trunc(Number(dados.prazo_meses));
    quadro.total.push(`Valor total: ${total}${meses > 0 ? ` em ${meses} ${meses === 1 ? "mês" : "meses"}` : ""}`);
  }

  for (const l of linhas(cronogramaDoContrato(dados) || dados.cronograma_pagamento)) {
    let m;
    if ((m = /^Total em reais no período: (R\$ [\d.,]*\d)/.exec(l))) quadro.totalReais.push(`Total em reais: ${m[1]}`);
    else if ((m = /^1º pagamento (.+)$/.exec(l))) quadro.primeiro.push(`1º pagamento: ${semPonto(m[1])}`);
    else if ((m = /^Entrada \(implantação\): (R\$ [\d.,]*\d), cobrada uma única vez(.*?)\. Não está somada/.exec(l))) {
      quadro.entrada.push(`Entrada: ${m[1]}, uma vez${m[2]} (não está no total)`);
    } else if ((m = /^Observações da proposta: (.+)$/.exec(l))) quadro.outras.push(`Observação: ${m[1]}`);
    else if (!quadro.reais.length) quadro.reais.push(`Em reais: ${semPonto(l)}`);
    else quadro.outras.push(l);
  }

  for (const l of linhas(dados.condicao_permuta)) {
    let m;
    if (/^Não aplicável/i.test(l)) continue;
    if ((m = /^(VP\$ [\d.,]*\d por mês) \(([\d,]+%) do valor\), pagos em permuta/.exec(l))) quadro.permuta.push(`Em permuta: ${m[1]} (${m[2]}), Via Permuta`);
    else if ((m = /^Total em permuta no período: (VP\$ [\d.,]*\d)/.exec(l))) quadro.totalPermuta.push(`Total em permuta: ${m[1]}`);
    else quadro.permuta.push(quadro.permuta.length ? l : `Em permuta: ${semPonto(l)}`);
  }
  return Object.values(quadro).flat();
}

/** Mensagem única de todo contrato enviado ao Caio. Texto fixo: nada aqui passa pela IA. */
export function mensagemDoContrato({ id, dados = {} }) {
  const quadro = quadroDoContrato(dados);
  return [
    `Contrato da ${dados.razao_social || dados.empresa || "empresa"} para você analisar.`,
    "",
    ...(quadro || ["Este contrato foi editado à mão na tela. Confira os valores direto no PDF."]),
    "",
    `https://crm.vexoia.com/api/gd/contracts/${id}/pdf`,
    "",
    "Está tudo certo ou tem algo para corrigir?",
  ].join("\n");
}
