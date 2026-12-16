/**
 * valoresDaProposta.js
 *
 * Valores que o cliente vê na página pública da proposta GD, calculados no servidor para o contrato.
 *
 * Fonte da regra: frontend/src/lib/geracaoDigital/proposalCalculator.ts (calculateProposalValues).
 * As duas contas têm de bater: frontend/src/test/contratoValoresParidade.test.ts compara uma com a outra.
 * `gd_proposals.valor_total` NÃO serve para o contrato: em umas propostas soma a entrada, em outras não,
 * e ignora os descontos do prazo e da entrada.
 *
 * Puro: sem banco e sem rede.
 */

const MESES = { mensal: 1, trimestral: 3, semestral: 6, anual: 12 };
const UNICAS = new Set(["unico", "único", "pontual", "avulso", "unica", "única"]);

const num = (v) => {
  const n = Number(v || 0);
  return Number.isFinite(n) ? n : 0;
};
const centavos = (v) => Math.round(v * 100) / 100;
const pct = (v) => Math.max(0, Math.min(100, num(v)));
const desc = (i) => String(i?.descricao || "");

const ehPacoteGd = (i) => desc(i).startsWith("Pacote:");
const ehPacoteVexo = (i) => desc(i).startsWith("Pacote Vexo:");
const ehPacote = (i) => ehPacoteGd(i) || ehPacoteVexo(i);
const ehOrfaoLegado = (i) => !i?.product_id && desc(i).includes("Inteligência de Atendimento");
const ehUnica = (i) => UNICAS.has(String(i?.recorrencia ?? "mensal").trim().toLowerCase());

function mesesDo(periodo) {
  const k = String(periodo || "mensal").trim().toLowerCase();
  return k === "unico" ? null : MESES[k] ?? 1;
}

function idsInclusos(itens) {
  return new Set(
    itens
      .filter((i) => i?.product_id && num(i.valor) === 0 && !ehPacote(i) && !desc(i).startsWith("GD:") && !desc(i).startsWith("Vexo OS:"))
      .map((i) => i.product_id)
  );
}

/** VP informado em valor: descobre se está por mês ou no período inteiro (mesma regra da página). */
function separarVp(bruto, meses, mensalidade) {
  const porMes = centavos(bruto / meses);
  if (bruto < mensalidade) return { vpMensal: bruto, vpPeriodo: centavos(bruto * meses) };
  return { vpMensal: porMes, vpPeriodo: bruto };
}

export function calcularValoresDaProposta(proposta = {}, pacotes = []) {
  const gdPkg = pacotes.find((p) => p.id === proposta.package_id && (p.tipo === "gd" || !p.tipo));
  const vexoPkg = pacotes.find((p) => p.id === proposta.package_vexo_id && p.tipo === "vexo");
  const itens = (Array.isArray(proposta.itens) ? proposta.itens : []).filter((i) => !ehOrfaoLegado(i));
  const inclusos = idsInclusos(itens);
  const naoIncluso = (i) => !(i?.product_id && inclusos.has(i.product_id));
  const pacoteFechado = itens.some(ehPacote) || Boolean(gdPkg) || Boolean(vexoPkg);

  // ── Entrada (setup) ──
  const setupVexo = num(proposta.valor_setup_vexo);
  const cobraSetup = proposta.cobrar_setup === undefined ? setupVexo > 0 : Boolean(proposta.cobrar_setup);
  let setupOriginal = cobraSetup ? setupVexo : 0;
  if (!pacoteFechado) {
    setupOriginal += itens.filter((i) => ehUnica(i) && naoIncluso(i)).reduce((s, i) => s + num(i.valor), 0);
  }
  if (itens.length === 0) {
    if (gdPkg?.periodo === "unico") setupOriginal += num(gdPkg.valor);
    if (vexoPkg?.periodo === "unico") setupOriginal += num(vexoPkg.valor);
  }
  const setupFinal = Math.max(0, setupOriginal * (1 - pct(proposta.desconto_setup_pct) / 100));

  // ── Mensalidade ──
  const itemPacote = itens.find(ehPacote);
  const periodo = String(
    proposta.periodo_plano || gdPkg?.periodo || vexoPkg?.periodo || itemPacote?.periodo || "mensal"
  ).toLowerCase();

  let descontos = proposta.descontos_por_periodo;
  if (typeof descontos === "string") {
    try { descontos = JSON.parse(descontos); } catch { descontos = null; }
  }
  const temDescontoPorPrazo = descontos && typeof descontos === "object" && Object.keys(descontos).length > 0;
  const descontoMensal = temDescontoPorPrazo ? pct(descontos[periodo]) : pct(proposta.desconto_mensal_pct);

  const mensalDoPacote = (pkg, item) => {
    if (item?.valor_override === true) return num(item.valor);
    if (pkg && pkg.periodo !== "unico") return num(pkg.valor) / (mesesDo(pkg.periodo) || 1);
    return item ? num(item.valor) : 0;
  };
  const itemGd = itens.find((i) => i.categoria === "gd" && i.recorrencia === "mensal" && ehPacoteGd(i));
  const itemVexo = itens.find((i) => i.categoria === "vexo" && i.recorrencia === "mensal" && ehPacoteVexo(i));
  const gdMensal = mensalDoPacote(gdPkg, itemGd);

  let avulsos = 0;
  if (!pacoteFechado) {
    for (const i of itens) {
      if (ehUnica(i)) continue;
      const v = num(i.valor);
      if (i.categoria === "vexo" && i.product_id !== null && naoIncluso(i)) avulsos += v;
      if (i.categoria === "gd" && v > 0 && naoIncluso(i)) avulsos += v;
      if (i.product_id === null) avulsos += v;
    }
  }
  const mensalidadeOriginal = gdMensal + mensalDoPacote(vexoPkg, itemVexo) + avulsos;
  const mensalidade = Math.max(0, mensalidadeOriginal * (1 - descontoMensal / 100));
  const meses = num(itemPacote?.meses) > 0 ? num(itemPacote.meses) : mesesDo(periodo) || 1;
  const compromisso = mensalidade * meses;

  // ── Permuta (VP$) ──
  const vpPct = num(proposta.vp_percent);
  let vp = { vpMensal: 0, vpPeriodo: 0 };
  let vpDeduzido = false;
  if (vpPct > 0) {
    vp = { vpMensal: centavos(mensalidade * (vpPct / 100)), vpPeriodo: centavos(compromisso * (vpPct / 100)) };
  } else {
    if (num(gdPkg?.valor_vp) > 0) vp = separarVp(num(gdPkg.valor_vp), mesesDo(gdPkg.periodo) || 1, gdMensal);
    if (!vp.vpMensal && num(itemGd?.valor_vp) > 0) {
      vp = separarVp(num(itemGd.valor_vp), num(itemGd.meses) || meses, mensalidade);
    }
    if (!vp.vpMensal && num(proposta.valor_vp) > 0) vp = separarVp(num(proposta.valor_vp), meses, mensalidade);
    if (!vp.vpMensal) {
      // A página deduz a permuta pela proporção de outro pacote. Ninguém combinou isso: o contrato recusa.
      const outro = pacotes.find((p) => num(p.valor_vp) > 0 && num(p.valor) > 0);
      const proporcao = outro ? num(outro.valor_vp) / num(outro.valor) : 0;
      if (proporcao > 0 && proporcao < 1) {
        const m = centavos(mensalidade * proporcao);
        vp = { vpMensal: m, vpPeriodo: centavos(m * meses) };
        vpDeduzido = m > 0;
      }
    }
  }
  const temVp = vp.vpMensal > 0 && vp.vpMensal < mensalidade;

  return {
    periodo,
    meses,
    setupFinal: centavos(setupFinal),
    mensalidade: centavos(mensalidade),
    compromisso: centavos(compromisso),
    temVp,
    vpMensal: vp.vpMensal,
    vpPeriodo: vp.vpPeriodo,
    dinheiroMensal: temVp ? centavos(mensalidade - vp.vpMensal) : centavos(mensalidade),
    dinheiroPeriodo: temVp ? centavos(compromisso - vp.vpPeriodo) : centavos(compromisso),
    vpPercent: vpPct > 0 ? vpPct : temVp ? Math.round((vp.vpMensal / mensalidade) * 1000) / 10 : 0,
    totalGeral: centavos(setupFinal + compromisso),
    vpDeduzido,
  };
}

/**
 * O que impede o contrato de sair com valor certo. Lista vazia = pode sair.
 * Regra: faltou dado ou a proposta se contradiz, o contrato NÃO sai e a equipe é avisada. Nunca inventa.
 */
export function problemasParaContrato(proposta = {}, valores = calcularValoresDaProposta(proposta)) {
  const p = [];
  const periodo = String(proposta.periodo_plano || "").trim().toLowerCase();
  if (!MESES[periodo]) p.push("a proposta está sem o prazo do plano (mensal, trimestral, semestral ou anual)");
  else if (MESES[periodo] !== valores.meses) {
    p.push(`o prazo do plano é ${periodo}, mas o pacote está com ${valores.meses} mês(es)`);
  }
  if (!(valores.mensalidade > 0)) p.push("a proposta está sem o valor da mensalidade");
  if (proposta.cobrar_setup === true && !(num(proposta.valor_setup_vexo) > 0)) {
    p.push("a proposta cobra entrada, mas está sem o valor da entrada");
  }
  if (valores.vpDeduzido) p.push("a página mostrou parte em VP$, mas a proposta não diz quanto é");
  else if (valores.mensalidade > 0 && valores.vpMensal >= valores.mensalidade) {
    p.push("a parte em VP$ cobre a mensalidade inteira; confira, porque a página mostra o valor em reais");
  }
  return p;
}
