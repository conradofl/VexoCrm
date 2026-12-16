// O contrato (backend) tem de dizer os mesmos valores que o cliente viu na página da proposta (frontend).
// Se alguém mudar uma das contas, este teste quebra até a outra acompanhar.
import { describe, expect, it } from "vitest";
import { calculateProposalValues } from "@/lib/geracaoDigital/proposalCalculator";
import { calcularValoresDaProposta } from "../../../backend/src/domains/geracaoDigitalContracts/valoresDaProposta.js";

const PERIODOS = { mensal: 1, trimestral: 3, semestral: 6, anual: 12 } as const;
const descontos = { mensal: 0, trimestral: 10, semestral: 15, anual: 30 };

function casos() {
  const lista: Array<{ nome: string; proposta: any; pacotes: any[] }> = [];
  for (const [periodo, meses] of Object.entries(PERIODOS)) {
    const pacote = { descricao: "Pacote: X", categoria: "gd", recorrencia: "mensal", product_id: null, meses, valor: 3333.33 };
    const base = { package_id: "g1", periodo_plano: periodo, itens: [pacote] };
    const doCatalogo = { id: "g1", tipo: "gd", periodo, valor: 4000 * meses };
    lista.push(
      { nome: `${periodo} simples`, proposta: base, pacotes: [] },
      { nome: `${periodo} preço do catálogo`, proposta: base, pacotes: [doCatalogo] },
      { nome: `${periodo} catálogo com VP no período`, proposta: base, pacotes: [{ ...doCatalogo, valor_vp: 1500 * meses }] },
      { nome: `${periodo} valor travado na proposta`, proposta: { ...base, itens: [{ ...pacote, valor_override: true }] }, pacotes: [doCatalogo] },
      { nome: `${periodo} desconto, entrada e VP em %`, proposta: { ...base, cobrar_setup: true, valor_setup_vexo: 3000, desconto_setup_pct: 50, descontos_por_periodo: descontos, vp_percent: 50 }, pacotes: [doCatalogo] },
      { nome: `${periodo} descontos em texto`, proposta: { ...base, descontos_por_periodo: JSON.stringify(descontos), desconto_mensal_pct: 99 }, pacotes: [] },
      { nome: `${periodo} desconto antigo`, proposta: { ...base, desconto_mensal_pct: 12.5 }, pacotes: [] },
      { nome: `${periodo} VP no item, período inteiro`, proposta: { ...base, itens: [{ ...pacote, valor_vp: 1000 * meses }] }, pacotes: [] },
      { nome: `${periodo} VP na proposta, por mês`, proposta: { ...base, valor_vp: 1000 }, pacotes: [] },
      { nome: `${periodo} VP de 100%`, proposta: { ...base, vp_percent: 100 }, pacotes: [] },
      { nome: `${periodo} entrada isenta`, proposta: { ...base, cobrar_setup: false, valor_setup_vexo: 3000 }, pacotes: [] },
      { nome: `${periodo} VP deduzido de outro pacote`, proposta: base, pacotes: [doCatalogo, { id: "g2", tipo: "gd", periodo, valor: 1000, valor_vp: 400 }] },
      { nome: `${periodo} combo com Vexo`, proposta: { ...base, package_vexo_id: "v1", itens: [pacote, { ...pacote, descricao: "Pacote Vexo: Y", categoria: "vexo", valor: 397 }] }, pacotes: [doCatalogo, { id: "v1", tipo: "vexo", periodo, valor: 500 * meses }] },
      { nome: `${periodo} avulsos sem pacote`, proposta: { periodo_plano: periodo, itens: [
        { product_id: "a", categoria: "gd", recorrencia: "pontual", valor: 2500, descricao: "Landing page" },
        { product_id: "b", categoria: "gd", recorrencia: "mensal", valor: 900, descricao: "Redes" },
        { product_id: "c", categoria: "vexo", recorrencia: "mensal", valor: 397, descricao: "Módulo: CRM" },
        { product_id: null, categoria: "gd", recorrencia: "mensal", valor: 100, descricao: "Extra" },
        { product_id: null, categoria: "vexo", recorrencia: "mensal", valor: 980, descricao: "Inteligência de Atendimento" },
      ] }, pacotes: [] }
    );
  }
  lista.push({ nome: "vazia", proposta: {}, pacotes: [] });
  return lista;
}

describe("valores do contrato = valores da página da proposta", () => {
  it.each(casos())("$nome", ({ proposta, pacotes }) => {
    const p = calculateProposalValues(proposta, pacotes);
    const centavos = (v: number) => Math.round(v * 100) / 100; // sem VP, a página só arredonda na hora de mostrar
    expect(calcularValoresDaProposta(proposta, pacotes)).toMatchObject({
      meses: p.mesesPeriodo,
      setupFinal: p.setupFinal,
      mensalidade: p.mensalidadeFinal,
      compromisso: p.compromissoFinal,
      temVp: p.temVp,
      vpMensal: p.vpMensal,
      vpPeriodo: p.vpPeriodo,
      dinheiroMensal: centavos(p.dinheiroMensal),
      dinheiroPeriodo: centavos(p.dinheiroPeriodo),
      vpPercent: p.vpPercent,
      totalGeral: p.totalGeral,
    });
  });
});
