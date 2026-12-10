// Passo "Base de Leads" da campanha: público por tag sem exportar e reimportar a base (Tinge Brasil, 10/12/2026).
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { TagAudiencePicker } from "@/pages/LeadImports/TagAudiencePicker";

const TAGS = [
  { tag: "agenda-whatsapp", count: 2263 },
  { tag: "Clientes CL", count: 557 },
  { tag: 'LEADS - "clientes" - TINGE BRASIL', count: 685 },
  { tag: "Clientes atendidos (conversas)", count: 56 },
];

describe("TagAudiencePicker", () => {
  it("acha a tag de clientes pela busca e entrega as tags marcadas, inclusive a que tem aspas", async () => {
    const onUse = vi.fn().mockResolvedValue(undefined);
    render(<TagAudiencePicker tags={TAGS} onUse={onUse} />);

    const usar = screen.getByTestId("use-tag-audience") as HTMLButtonElement;
    expect(usar.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Buscar tags"), { target: { value: "CLIENTES" } });
    const lista = screen.getByRole("group", { name: "Lista de tags disponíveis" });
    expect(within(lista).queryByText("agenda-whatsapp")).toBeNull();
    fireEvent.click(within(lista).getByText("Clientes CL"));
    fireEvent.click(within(lista).getByText('LEADS - "clientes" - TINGE BRASIL'));

    expect(usar.disabled).toBe(false);
    expect(usar.textContent).toContain("1.242");
    fireEvent.click(usar);
    await waitFor(() => expect(onUse).toHaveBeenCalledWith(["Clientes CL", 'LEADS - "clientes" - TINGE BRASIL']));
  });

  it("sem tags na empresa, diz isso em vez de mostrar lista vazia", () => {
    render(<TagAudiencePicker tags={[]} onUse={vi.fn()} />);
    expect(screen.getByText("Nenhuma tag nos leads desta empresa.")).toBeTruthy();
  });
});
