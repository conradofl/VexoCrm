import crypto from "crypto";
import { pgDatabasePool } from "../../services/database.js";
import { configAssinatura } from "./assinaturaConfig.js";
import { conferirAssinatura, PROVEDOR } from "./assinaturaService.js";

export const CAMINHO_WEBHOOK_AUTENTIQUE = "/api/gd/contracts/webhook/autentique";

/** HMAC-SHA256 do corpo CRU, em hexadecimal, no cabeçalho x-autentique-signature. */
export function assinaturaDoWebhookConfere(corpoCru, recebida, segredo) {
  if (!segredo || !corpoCru || !/^[0-9a-f]{64}$/i.test(String(recebida || ""))) return false;
  const certa = crypto.createHmac("sha256", segredo).update(corpoCru).digest();
  return crypto.timingSafeEqual(certa, Buffer.from(recebida, "hex"));
}

/** Ids que podem ser do documento: a documentação mostra o recurso em data e também em data.object. */
function idsDoEvento(corpo) {
  const d = corpo?.event?.data || {};
  const o = typeof d.object === "object" && d.object ? d.object : {};
  return [...new Set([d.id, o.id, d.document, d.document_id, o.document, o.document_id, d.document?.id, o.document?.id].filter((v) => typeof v === "string"))];
}

/**
 * O webhook NÃO diz que está assinado: só avisa para o sistema ir perguntar ao Autentique.
 * A rota antiga da ZapSign, que marcava "assinado" sem conferir quem chamou, foi removida.
 */
export function registerContractWebhookRoutes(app, { conferir = conferirAssinatura, getPool = () => pgDatabasePool } = {}) {
  app.post(CAMINHO_WEBHOOK_AUTENTIQUE, async (req, res) => {
    const { segredoWebhook, modo } = configAssinatura();
    if (modo === "desligada" || !segredoWebhook) return res.status(503).json({ error: "desligado" });
    if (!assinaturaDoWebhookConfere(req.rawBody, req.headers["x-autentique-signature"], segredoWebhook)) {
      console.warn("[assinatura] webhook recusado: assinatura não confere");
      return res.status(401).json({ error: "assinatura inválida" });
    }
    res.status(200).json({ ok: true });
    try {
      const ids = idsDoEvento(req.body);
      if (!ids.length) return;
      const { rows } = await getPool().query(
        `SELECT id FROM public.gd_contracts WHERE provider_name = $1 AND provider_id = ANY($2::text[]) AND status <> 'assinado'`,
        [PROVEDOR, ids]
      );
      for (const r of rows) await conferir(r.id);
    } catch (err) {
      console.warn("[assinatura] webhook recebido, conferência falhou (a varredura tenta de novo):", err.message);
    }
  });
}
