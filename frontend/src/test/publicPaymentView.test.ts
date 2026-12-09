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
