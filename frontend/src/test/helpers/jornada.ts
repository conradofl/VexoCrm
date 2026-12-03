// A aba Novo Disparo virou a Jornada (02/12/2026): o formulário não aparece mais inteiro de uma vez. Cada parte abre
// no painel do ponto clicado. Os testes que mexem num campo abrem antes o ponto em que ele mora.
import { fireEvent, screen, within } from "@testing-library/react";

export type PontoDaJornada = "publico" | "ritmo" | "resposta" | "bastao" | "inicio" | `passo-${number}`;

export function abrirPontoDaJornada(ponto: PontoDaJornada) {
  fireEvent.click(screen.getByTestId(`journey-node-${ponto}`));
  return within(screen.getByTestId("journey-panel"));
}

/** Só o painel aberto (o ponto do mapa também é um botão e pode repetir o nome do chip). */
export function painelDaJornada() {
  return within(screen.getByTestId("journey-panel"));
}

/**
 * Desde 03/12/2026 a Jornada abre só com o caminho (o editor é uma gaveta que abre no toque). Espera o ponto aparecer
 * (ex.: depois de "Editar", que troca de aba) e abre a gaveta dele.
 */
export async function abrirPontoQuandoAparecer(ponto: PontoDaJornada) {
  fireEvent.click(await screen.findByTestId(`journey-node-${ponto}`));
  return within(screen.getByTestId("journey-panel"));
}
