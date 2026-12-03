// Distribuição automática de leads por empresa (services/leadOwnerRotation.js).
//
// GET  /api/lead-clients/:tenantId/lead-distribution — quem tem acesso à empresa lê (a tela de chips mostra o estado).
// PUT  /api/lead-clients/:tenantId/lead-distribution — só gestor ou admin, o mesmo nível que troca o dono do chip.
//      body: { enabled: boolean, memberUids: string[] }

import { isManagerOrAdmin } from "../../access/claims.js";
import { getLeadOwnerRotation, normalizeMemberUids, saveLeadOwnerRotation } from "../../services/leadOwnerRotation.js";

function toItem(config) {
  return { enabled: config.enabled, memberUids: config.memberUids, updatedAt: config.updatedAt, updatedBy: config.updatedBy };
}

export function registerLeadDistributionRoutes(app, deps) {
  const { pgDatabasePool, requireFirebaseAuth, resolveAuthorizedClientId, sendError, normalizeTenantKey } = deps;

  const empresa = (req, res) => {
    const pedido = normalizeTenantKey ? normalizeTenantKey(req.params?.tenantId) : String(req.params?.tenantId ?? "").trim();
    if (!pedido) {
      sendError(res, 400, "INVALID_TENANT_ID", "Empresa inválida.");
      return null;
    }
    return resolveAuthorizedClientId(req, res, pedido);
  };
  const semBanco = (res) => {
    if (pgDatabasePool) return false;
    sendError(res, 503, "DATABASE_UNAVAILABLE", "Banco de dados indisponível.");
    return true;
  };

  app.get("/api/lead-clients/:tenantId/lead-distribution", requireFirebaseAuth, async (req, res) => {
    if (semBanco(res)) return;
    const clientId = empresa(req, res);
    if (!clientId) return;
    try {
      res.json({ item: toItem(await getLeadOwnerRotation(pgDatabasePool, clientId)) });
    } catch (error) {
      console.error("[lead-distribution] leitura falhou:", error);
      sendError(res, 500, "LEAD_DISTRIBUTION_QUERY_FAILED", "Não foi possível ler a distribuição de leads.");
    }
  });

  app.put("/api/lead-clients/:tenantId/lead-distribution", requireFirebaseAuth, async (req, res) => {
    if (semBanco(res)) return;
    const clientId = empresa(req, res);
    if (!clientId) return;
    if (!isManagerOrAdmin(req.authAccess)) {
      sendError(res, 403, "FORBIDDEN", "Apenas gestores ou administradores podem mudar a distribuição de leads.");
      return;
    }
    const body = req.body || {};
    if (typeof body.enabled !== "boolean") {
      sendError(res, 400, "INVALID_BODY", "Informe se a distribuição fica ligada (enabled: true ou false).");
      return;
    }
    if (body.memberUids !== undefined && !Array.isArray(body.memberUids)) {
      sendError(res, 400, "INVALID_BODY", "memberUids precisa ser uma lista.");
      return;
    }
    try {
      const atual = await getLeadOwnerRotation(pgDatabasePool, clientId);
      const memberUids = body.memberUids === undefined ? atual.memberUids : normalizeMemberUids(body.memberUids);
      const actor = req.authAccess?.email || req.authAccess?.uid || null;
      const saved = await saveLeadOwnerRotation(pgDatabasePool, clientId, { enabled: body.enabled, memberUids }, actor);
      res.json({ item: toItem(saved) });
    } catch (error) {
      console.error("[lead-distribution] gravação falhou:", error);
      sendError(res, 500, "LEAD_DISTRIBUTION_SAVE_FAILED", "Não foi possível salvar a distribuição de leads.");
    }
  });
}
