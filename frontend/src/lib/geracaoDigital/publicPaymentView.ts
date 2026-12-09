import { termAplicaA, type PaymentTermAplicaA } from "./paymentTerms";

// Visão de pagamento da proposta pública: quais meios valem em cada trilha,
// quando vence a 1ª mensalidade e quais condições aparecem para o cliente.
//
// A fonte da verdade são as formas marcadas no editor (condicoes_pagamento.ofertadas).
// A coluna antiga `meio_pagamento` não é mais gravada pelo editor: lida primeiro,
// ela deixava o meio velho (ex.: "cartao") na tela mesmo com "Pix Recorrente" marcado.

type Trilha = PaymentTermAplicaA;

const asArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x) : typeof v === "string" && v ? [v] : [];

const uniq = (arr: string[]) => Array.from(new Set(arr));

export function meiosDaTrilha(proposal: any, trilha: Trilha, opts: { setupIsento?: boolean } = {}): string[] {
  if (trilha === "setup" && opts.setupIsento) return [];
  const cp = proposal?.condicoes_pagamento || {};
  const escolhida = cp.escolhida && termAplicaA(cp.escolhida) === trilha ? cp.escolhida : null;
  const termos = escolhida
    ? [escolhida]
    : (Array.isArray(cp.ofertadas) ? cp.ofertadas : []).filter((t: any) => t && termAplicaA(t) === trilha);
  const meios = uniq(termos.map((t: any) => t?.config?.meio).filter((m: unknown): m is string => typeof m === "string" && !!m));
  if (meios.length > 0) return meios;
  return uniq(asArray(proposal?.meio_pagamento?.[trilha]));
}

export interface PrimeiroVencimento {
  data: Date;
  /** true = data informada pelo vendedor; false = calculada pela carência. */
  fixa: boolean;
  carenciaDias: number;
}

/** "AAAA-MM-DD" → Date no dia local (sem deslocar pelo fuso). */
function dataLocal(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function primeiroVencimento(proposal: any, agora: Date = new Date()): PrimeiroVencimento | null {
  const carenciaDias = Math.max(0, Number(proposal?.carencia_dias || 0)) || 0;
  const fixa = dataLocal(proposal?.condicoes_pagamento?.primeiro_vencimento);
  if (fixa) return { data: fixa, fixa: true, carenciaDias };
  if (carenciaDias > 0) {
    return { data: new Date(agora.getTime() + carenciaDias * 24 * 60 * 60 * 1000), fixa: false, carenciaDias };
  }
  return null;
}

/** Texto do vencimento: com data informada não fala em carência (não é "hoje + N"). */
export function textoPrimeiroVencimento(v: PrimeiroVencimento): string {
  const data = v.data.toLocaleDateString("pt-BR");
  return v.fixa ? data : `${data} (carência de ${v.carenciaDias} dias)`;
}

/** Com a entrada isenta, forma de entrada não aparece (viraria "10x de R$ 0,00"). */
export function condicoesVisiveis<T extends { id: string; aplica_a?: Trilha }>(
  ofertadas: T[],
  opts: { setupIsento: boolean; escolhidaId?: string | null }
): T[] {
  return (ofertadas || []).filter(
    (t) => !(opts.setupIsento && termAplicaA(t) === "setup" && t.id !== opts.escolhidaId)
  );
}

// ---------------------------------------------------------------------------
// Mensalidade com permuta: o cliente paga em dinheiro só a parte em reais.
// O total do plano (reais + permuta) é contexto, nunca o valor em destaque e
// nunca a base de uma condição de pagamento (senão "1x de R$ 3.000" no cartão
// para quem paga R$ 1.500 em reais).
// ---------------------------------------------------------------------------

type CalcMensal = {
  temVp: boolean;
  mensalidadeFinal: number;
  dinheiroMensal: number;
  dinheiroPeriodo: number;
  compromissoFinal: number;
};

export interface DestaqueMensalidade {
  /** Valor em destaque: o que o cliente paga por mês em dinheiro. */
  valor: number;
  /** Rótulo do destaque quando há permuta. */
  rotulo: string | null;
  /** Total do plano (reais + permuta), mostrado como contexto. Null sem permuta. */
  totalPlano: number | null;
}

export function destaqueMensalidade(calc: CalcMensal): DestaqueMensalidade {
  if (!calc.temVp) return { valor: calc.mensalidadeFinal, rotulo: null, totalPlano: null };
  return { valor: calc.dinheiroMensal, rotulo: "Você paga em reais", totalPlano: calc.mensalidadeFinal };
}

/** Base em dinheiro sobre a qual uma condição de pagamento da mensalidade incide. */
export function baseCobrancaMensal(calc: CalcMensal, termId?: string | null): number {
  const sobrePeriodo = termId === "cartao_total_parcelado" || termId === "cartao_parcelado_periodo";
  return sobrePeriodo ? calc.dinheiroPeriodo : calc.dinheiroMensal;
}
