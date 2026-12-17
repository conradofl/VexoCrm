/**
 * Configuração ÚNICA da assinatura eletrônica do contrato GD (Autentique).
 *
 * GD_ASSINATURA_MODO
 *   desligada (padrão): nada acontece. O fluxo continua o de hoje (GOV.br e subir o PDF assinado).
 *   teste: só contrato de teste ("[TESTE] ..."), em sandbox, sem e-mail e sem custo.
 *   liberados: contrato real, mas só o que tem a aprovação registrada (dados.aprovacao). Para começar um por um.
 *   ligada: qualquer contrato real. O de teste continua em sandbox.
 *   Revisar e assinar é UMA etapa, do Caio (Conrado, 16/12/2026): "Aprovar e assinar" ou "Devolver para correção".
 * GD_ASSINATURA_APROVADORES: e-mail de login do Caio (ou de quem ele autorizar), separados por vírgula. Vazio = só administrador.
 * GD_ASSINATURA_WEBHOOK_SEGREDO: segredo do webhook. Sem ele o webhook recusa tudo; a varredura confirma sozinha.
 * AUTENTIQUE_API_TOKEN: chave da conta da GD.
 */
export function configAssinatura(env = process.env) {
  const modo = String(env.GD_ASSINATURA_MODO || "").trim().toLowerCase();
  return {
    modo: ["teste", "liberados", "ligada"].includes(modo) ? modo : "desligada",
    aprovadores: String(env.GD_ASSINATURA_APROVADORES || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
    segredoWebhook: String(env.GD_ASSINATURA_WEBHOOK_SEGREDO || "").trim(),
  };
}

export function podeAprovarContrato(access, config = configAssinatura()) {
  if (!access) return false;
  const email = String(access.email || "").toLowerCase();
  if (config.aprovadores.length) return config.aprovadores.includes(email);
  return Boolean(access.isFixedAdmin || access.isAdmin || access.isAdminUser || access.role === "superadmin");
}
