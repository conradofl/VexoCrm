// Escolhe o chip de um envio pela operação da empresa (20/12/2026, "concordo" do Conrado).
//
// leads_clients.operacao (#426) diz quem opera a empresa:
//   - 'conrado' → sai pelo chip de avisos da operação dele (34 99830-2176, INSTANCIA_AVISOS_CONRADO). Nunca pelo chip
//     da Wandinha, que é da GD, e sem contingência para outro chip (mesma trava do #428/#429).
//   - 'gd'      → continua no chip da GD (enviarMensagemWhatsAppComFallback, Wandinha primeiro).
// Só o chip muda: destinatário e texto ficam como quem chamou mandou. Empresa sem operação conhecida não envia.
import { sendTextMessageViaEvolution } from "./evolution.js";
import { INSTANCIA_AVISOS_CONRADO } from "./defaultInstances.js";

/** Envia pelo chip da operação do Conrado. Lança se o chip configurado for o da Wandinha ou se o envio falhar. */
export async function enviarPeloChipDoConrado({ numero, texto, enviar = sendTextMessageViaEvolution, env = process.env } = {}) {
  if (!String(texto || "").trim()) throw new Error("Mensagem vazia: nada foi enviado.");
  if (!String(numero || "").replace(/\D/g, "")) throw new Error("sem número de destino");
  const instanceName = String(env.AVISOS_CONRADO_INSTANCIA || "").trim() || INSTANCIA_AVISOS_CONRADO;
  if (/wandinha/i.test(instanceName)) throw new Error("envio da operação do Conrado não sai pelo chip da Wandinha");
  const envio = await enviar({
    instanceName,
    number: numero,
    text: texto,
    baseUrl: String(env.EVOLUTION_API_URL || "").trim() || null,
    webhookToken: env.EVOLUTION_API_KEY || null,
  });
  return { envio, instanceName };
}

/** Lê leads_clients.operacao da empresa: 'conrado', 'gd' ou null se não achar. */
export async function lerOperacaoDaEmpresa(pool, clientId) {
  const id = String(clientId || "").trim();
  if (!id || !pool || typeof pool.query !== "function") return null;
  const { rows } = await pool.query("SELECT operacao FROM public.leads_clients WHERE id = $1 LIMIT 1", [id]);
  const operacao = String(rows?.[0]?.operacao || "").trim().toLowerCase();
  return operacao === "conrado" || operacao === "gd" ? operacao : null;
}

/**
 * Envia pelo chip da operação da empresa. Devolve { envio, instanceName, operacao }.
 * Dublês: enviarConrado e enviarGd. enviarGd padrão = enviarMensagemWhatsAppComFallback (import tardio: heloisaEngine é pesado).
 */
export async function enviarPorOperacao({
  pool,
  clientId,
  numero,
  texto,
  enviarConrado = enviarPeloChipDoConrado,
  enviarGd = null,
} = {}) {
  const operacao = await lerOperacaoDaEmpresa(pool, clientId);
  if (operacao === "conrado") {
    const res = await enviarConrado({ numero, texto });
    return { ...res, operacao };
  }
  if (operacao === "gd") {
    const enviar =
      enviarGd || (await import("../domains/goclaw/heloisaEngine.js")).enviarMensagemWhatsAppComFallback;
    const res = await enviar({ numero, texto, tenantId: "geracao-digital", pool });
    return { ...res, operacao };
  }
  throw new Error(`Empresa "${clientId}" sem operação cadastrada (conrado ou gd): nada foi enviado.`);
}
