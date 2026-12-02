// Na suíte, o laço de envio não espera 3 a 8 minutos entre contatos (campaign/leadInterval.js): a espera vira 0.
// Quem mede o intervalo (campaignLeadInterval.test.js) desliga esta troca no próprio teste.
import { setLeadIntervalOverrideForTesting } from "../../campaign/leadInterval.js";

setLeadIntervalOverrideForTesting(() => 0);
