/**
 * Cliente que já aprovou o briefing e espera o Caio liberar a produção.
 *
 * Ordem do Conrado (16/12/2026): aprovar o briefing não libera produção. Pagamento e ficha ainda não têm etapa
 * no sistema, então a liberação é manual: o Caio confere e muda a etapa do cliente na tela.
 * Enquanto isso a etapa continua BRIEFING_APROVACAO_CLIENTE, mas ninguém pode ler isso como "falta o cliente".
 */
export const ROTULO_AGUARDANDO_LIBERACAO = "Briefing aprovado, aguardando liberação do Caio";
export const ROTULO_PORTAL_BRIEFING_APROVADO = "Briefing aprovado";

export function aguardandoLiberacao(cliente) {
  return (
    cliente?.estado_atual === "BRIEFING_APROVACAO_CLIENTE" &&
    cliente?.briefing_aprovacao_cliente_status === "APROVADO"
  );
}
