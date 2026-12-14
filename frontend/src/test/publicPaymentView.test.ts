import { describe, it, expect } from "vitest";
import {
  meiosDaTrilha,
  primeiroVencimento,
  condicoesVisiveis,
} from "@/lib/geracaoDigital/publicPaymentView";
import { formasParaTerms } from "@/lib/geracaoDigital/formasPagamento";

// Caso real (Luderia, 09/12/2026): o vendedor marcou "Pix Recorrente" na mensalidade,
// mas a coluna antiga meio_pagamento ficou com "cartao" e a página mostrava Cartão.
const luderia = {
  meio_pagamento: { mensalidade: "cartao" },
  carencia_dias: 30,
  condicoes_pagamento: {
    ofertadas: formasParaTerms({ marcadas: ["pix_recorrente", "cartao_parcelado"], parcelas: { cartao_parcelado: 10 } }),
    escolhida: null,
    primeiro_vencimento: "2027-01-15",
  },
};

describe("meiosDaTrilha", () => {
  it("usa o meio das formas ofertadas e ignora a coluna antiga meio_pagamento", () => {
    expect(meiosDaTrilha(luderia, "mensalidade")).toEqual(["pix"]);
  });

  it("junta os meios de várias formas da mesma trilha, sem repetir", () => {
    const p = {
      condicoes_pagamento: {
        ofertadas: formasParaTerms({ marcadas: ["pix_recorrente", "cartao_recorrente", "boleto_recorrente"], parcelas: {} }),
      },
    };
    expect(meiosDaTrilha(p, "mensalidade")).toEqual(["cartao", "boleto", "pix"]);
  });

  it("forma escolhida pelo cliente vence as ofertadas", () => {
    const ofertadas = formasParaTerms({ marcadas: ["pix_recorrente", "cartao_recorrente"], parcelas: {} });
    const p = { condicoes_pagamento: { ofertadas, escolhida: ofertadas.find((t) => t.id === "cartao_recorrente") } };
    expect(meiosDaTrilha(p, "mensalidade")).toEqual(["cartao"]);
  });

  it("sem forma ofertada na trilha, cai na coluna antiga (propostas velhas)", () => {
    expect(meiosDaTrilha({ meio_pagamento: { setup: ["pix", "cartao"] } }, "setup")).toEqual(["pix", "cartao"]);
    expect(meiosDaTrilha({ meio_pagamento: { mensalidade: "boleto" } }, "mensalidade")).toEqual(["boleto"]);
    expect(meiosDaTrilha({}, "mensalidade")).toEqual([]);
  });

  it("setup isento não lista meio de entrada", () => {
    expect(meiosDaTrilha(luderia, "setup", { setupIsento: true })).toEqual([]);
  });
});

describe("primeiroVencimento", () => {
  const agora = new Date(2026, 11, 9, 10, 0, 0);

  it("data informada vence a carência e não anda com o relógio", () => {
    const r = primeiroVencimento(luderia, agora);
    expect(r?.fixa).toBe(true);
    expect(r?.data.toLocaleDateString("pt-BR")).toBe("15/01/2027");
    const depois = primeiroVencimento(luderia, new Date(2026, 11, 20));
    expect(depois?.data.toLocaleDateString("pt-BR")).toBe("15/01/2027");
  });

  it("sem data informada, usa a carência a partir de agora", () => {
    const r = primeiroVencimento({ carencia_dias: 30 }, agora);
    expect(r?.fixa).toBe(false);
    expect(r?.carenciaDias).toBe(30);
    expect(r?.data.toLocaleDateString("pt-BR")).toBe("08/01/2027");
  });

  it("sem data e sem carência, não há vencimento a mostrar", () => {
    expect(primeiroVencimento({}, agora)).toBeNull();
    expect(primeiroVencimento({ carencia_dias: 0, condicoes_pagamento: { primeiro_vencimento: "lixo" } }, agora)).toBeNull();
  });
});

describe("condicoesVisiveis", () => {
  const ofertadas = luderia.condicoes_pagamento.ofertadas;

  it("com setup isento, some a forma de entrada (evita '10x de R$ 0,00')", () => {
    expect(condicoesVisiveis(ofertadas, { setupIsento: true }).map((t) => t.id)).toEqual(["pix_recorrente"]);
  });

  it("com setup cobrado, mostra todas", () => {
    expect(condicoesVisiveis(ofertadas, { setupIsento: false }).map((t) => t.id)).toEqual(["cartao_parcelado", "pix_recorrente"]);
  });

  it("forma de entrada já escolhida continua visível mesmo isenta", () => {
    expect(condicoesVisiveis(ofertadas, { setupIsento: true, escolhidaId: "cartao_parcelado" }).map((t) => t.id)).toEqual([
      "cartao_parcelado",
      "pix_recorrente",
    ]);
  });
});

import {
  buildProposalBody,
  emptyProposalEditorValues,
  proposalEditorValuesFromProposal,
} from "@/lib/geracaoDigital/proposalEditorModel";
import { buildContractInitialData } from "@/lib/geracaoDigital/contractFromProposal";

describe("1º vencimento no editor e no contrato", () => {
  it("editor grava a data no jsonb condicoes_pagamento e lê de volta", () => {
    const values = emptyProposalEditorValues({
      prospectName: "Luderia",
      primeiroVencimento: "2027-01-15",
      formas: { marcadas: ["pix_recorrente"], parcelas: {} },
    });
    const { body } = buildProposalBody({
      values,
      base: {},
      catalogo: [],
      pkgId: "",
      pacotesOfertados: [],
      clientId: null,
      isVexoCommercial: false,
      mode: "edit",
    });
    expect(body.condicoes_pagamento.primeiro_vencimento).toBe("2027-01-15");
    expect(body.condicoes_pagamento.ofertadas.map((t: any) => t.id)).toEqual(["pix_recorrente"]);

    const relido = proposalEditorValuesFromProposal({ ...body, itens: [] }, { catalogo: [], segmentsList: [] });
    expect(relido.primeiroVencimento).toBe("2027-01-15");
  });

  it("campo vazio não grava a chave (vale a carência)", () => {
    const { body } = buildProposalBody({
      values: emptyProposalEditorValues({ prospectName: "X" }),
      base: {},
      catalogo: [],
      pkgId: "",
      pacotesOfertados: [],
      clientId: null,
      isVexoCommercial: false,
      mode: "edit",
    });
    expect("primeiro_vencimento" in body.condicoes_pagamento).toBe(false);
  });

  it("contrato usa a data informada no lugar de hoje + carência", () => {
    const dados = buildContractInitialData({ ...luderia, prospect_name: "Luderia", itens: [] });
    expect(dados.data_primeiro_venc).toBe("2027-01-15");
  });
});

import { destaqueMensalidade, baseCobrancaMensal } from "@/lib/geracaoDigital/publicPaymentView";

describe("mensalidade com permuta (Luderia: R$ 3.000 = R$ 1.500 reais + R$ 1.500 permuta)", () => {
  const comVp = { temVp: true, mensalidadeFinal: 3000, dinheiroMensal: 1500, dinheiroPeriodo: 18000, compromissoFinal: 36000 };
  const semVp = { temVp: false, mensalidadeFinal: 3000, dinheiroMensal: 3000, dinheiroPeriodo: 36000, compromissoFinal: 36000 };

  it("destaque é o que ela paga em reais; o total do plano vira contexto", () => {
    expect(destaqueMensalidade(comVp)).toEqual({ valor: 1500, rotulo: "Você paga em reais", totalPlano: 3000 });
  });

  it("sem permuta, nada muda", () => {
    expect(destaqueMensalidade(semVp)).toEqual({ valor: 3000, rotulo: null, totalPlano: null });
  });

  it("condição de pagamento incide sobre o valor em reais, nunca sobre o total com permuta", () => {
    expect(baseCobrancaMensal(comVp, "pix_recorrente")).toBe(1500);
    expect(baseCobrancaMensal(comVp, "cartao_parcelado_periodo")).toBe(18000);
    expect(baseCobrancaMensal(semVp, "cartao_parcelado_periodo")).toBe(36000);
  });
});

import { normalizarPrazoDias } from "@/lib/geracaoDigital/proposalEditorModel";

describe("prazo do 1º pagamento livre (pedido do Caio, 14/12)", () => {
  it("aceita qualquer número de dias, inclusive acima de 30", () => {
    expect(normalizarPrazoDias("32")).toBe("32");
    expect(normalizarPrazoDias("45")).toBe("45");
    expect(normalizarPrazoDias("120")).toBe("120");
  });

  it("vazio, zero ou lixo = pagamento imediato", () => {
    expect(normalizarPrazoDias("")).toBe("");
    expect(normalizarPrazoDias("0")).toBe("");
    expect(normalizarPrazoDias("abc")).toBe("");
    expect(normalizarPrazoDias(null)).toBe("");
  });

  it("prazo de 45 dias grava carencia_dias 45 e o contrato vence 45 dias depois", () => {
    const { body } = buildProposalBody({
      values: emptyProposalEditorValues({ prospectName: "X", carencia: "45" }),
      base: {},
      catalogo: [],
      pkgId: "",
      pacotesOfertados: [],
      clientId: null,
      isVexoCommercial: false,
      mode: "edit",
    });
    expect(body.carencia_dias).toBe(45);
    const esperado = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
    const p = (n: number) => String(n).padStart(2, "0");
    const dados = buildContractInitialData({ prospect_name: "X", itens: [], carencia_dias: 45 });
    expect(dados.data_primeiro_venc).toBe(`${esperado.getFullYear()}-${p(esperado.getMonth() + 1)}-${p(esperado.getDate())}`);
  });

  it("Mestre dos Jogos: data exata 15/01/2027 vai para o contrato", () => {
    const dados = buildContractInitialData({
      prospect_name: "Mestre dos Jogos",
      itens: [],
      carencia_dias: 30,
      condicoes_pagamento: { ofertadas: [], primeiro_vencimento: "2027-01-15" },
    });
    expect(dados.data_primeiro_venc).toBe("2027-01-15");
  });
});
