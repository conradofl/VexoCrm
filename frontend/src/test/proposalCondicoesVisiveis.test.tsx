// O campo "condições" da proposta ficava escondido: o editor não mostrava, o servidor gravava
// "Contrato de 6 meses. Faturamento recorrente mensal." quando vinha vazio, e o texto ia para a
// página do cliente e para o contrato. Agora o editor mostra e deixa apagar.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import ProposalEditor from "@/components/geracaoDigital/ProposalEditor";
import {
  buildProposalBody,
  emptyProposalEditorValues,
  proposalEditorValuesFromProposal,
} from "../lib/geracaoDigital/proposalEditorModel";

describe("condições gerais da proposta", () => {
  it("o editor mostra o texto gravado e deixa apagar", () => {
    const values = { ...emptyProposalEditorValues(), condicoes: "Faturamento cartao recorrente mensal. Contrato corrigido pelo IGPM" };
    const onChange = vi.fn();
    render(
      <ProposalEditor
        mode="edit"
        values={values as any}
        onChange={onChange}
        segmentsList={[]}
        gdProducts={[]}
        vexoProducts={[]}
        saving={false}
        onSave={() => {}}
      />
    );
    const campo = screen.getByLabelText(/Condições gerais/i) as HTMLTextAreaElement;
    expect(campo.value).toContain("IGPM");
    fireEvent.change(campo, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith({ condicoes: "" });
  });

  it("apagado na edição, o corpo enviado leva texto vazio (o servidor grava vazio)", () => {
    const v = proposalEditorValuesFromProposal({ condicoes: "texto velho" } as any, { catalogo: [], segmentsList: [] });
    expect(v.condicoes).toBe("texto velho");
    const built = buildProposalBody({
      values: { ...v, condicoes: "" },
      base: {},
      catalogo: [],
      pkgId: "",
      pacotesOfertados: [],
      clientId: null,
      isVexoCommercial: false,
      mode: "edit",
    }) as any;
    const body = built.body ?? built;
    expect(body.condicoes).toBe("");
  });
});
