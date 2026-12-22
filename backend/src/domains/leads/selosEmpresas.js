// Selos do seletor de empresas do topo: por empresa, quantos chips estão fora do ar e quantas pessoas
// responderam e esperam retorno. Mesmas regras da Torre de Clientes (torreClientesService.js), mas só
// essas duas contas, só nas empresas que a sessão pode ver, e com cache curto para o seletor não pesar.
//
// GET /api/lead-clients/selos -> { items: [{ clientId, chipsDesconectados, esperando }] }

import { selosCache as cache, limparCacheSelos } from "../../services/selosCache.js";

export { limparCacheSelos };

// O cache só poupa o banco entre trocas de tela: toda mudança de chip limpa ele (services/selosCache.js).
export const SELOS_CACHE_MS = 60_000;

/**
 * Conta os selos das empresas pedidas. Empresa sem chip ou sem lead volta com 0 (nunca some da lista).
 * Toda consulta filtra por client_id: nada de leitura cruzada entre empresas.
 */
export async function contarSelosEmpresas(pool, clientIds, { now = Date.now(), cacheMs = SELOS_CACHE_MS } = {}) {
  const ids = [...new Set((clientIds || []).map((id) => String(id || "").trim()).filter(Boolean))].sort();
  if (!ids.length || !pool || typeof pool.query !== "function") return [];

  const chave = ids.join(",");
  const guardado = cache.get(chave);
  if (guardado && now - guardado.em < cacheMs) return guardado.items;

  const [chipsRes, esperandoRes] = await Promise.all([
    // Mesmo critério da Torre: chip ativo com estado diferente de "open"/"unknown" está fora do ar.
    pool
      .query(
        `SELECT client_id,
                COUNT(*) FILTER (
                  WHERE connection_state IS NOT NULL
                    AND connection_state NOT IN ('open', 'unknown')
                )::int AS desconectados
           FROM public.lead_client_evolution_instances
          WHERE active = true
            AND client_id = ANY($1::text[])
          GROUP BY client_id`,
        [ids]
      )
      .catch(() => ({ rows: [] })),
    // Mesmo critério da Torre: lead de campanha cuja última mensagem (14 dias) é dele, há mais de 2h.
    pool
      .query(
        `WITH sent_phones AS (
           SELECT DISTINCT d.client_id, r.phone
             FROM public.campaign_dispatch_runs r
             JOIN public.campaign_dispatches d ON d.id = r.dispatch_id
            WHERE r.status = 'sent'
              AND r.phone IS NOT NULL AND r.phone <> ''
              AND d.client_id = ANY($1::text[])
         ),
         last_msgs AS (
           SELECT DISTINCT ON (lm.client_id, lm.phone)
                  lm.client_id, lm.phone, lm.direction,
                  COALESCE(lm.message_timestamp, lm.created_at) AS ts
             FROM public.lead_messages lm
            WHERE lm.client_id = ANY($1::text[])
              AND COALESCE(lm.message_timestamp, lm.created_at) >= NOW() - INTERVAL '14 days'
            ORDER BY lm.client_id, lm.phone, COALESCE(lm.message_timestamp, lm.created_at) DESC
         )
         SELECT sp.client_id, COUNT(*)::int AS esperando
           FROM sent_phones sp
           JOIN last_msgs lm ON lm.client_id = sp.client_id AND lm.phone = sp.phone
          WHERE lm.direction = 'inbound'
            AND lm.ts < NOW() - INTERVAL '2 hours'
          GROUP BY sp.client_id`,
        [ids]
      )
      .catch(() => ({ rows: [] })),
  ]);

  const chips = new Map((chipsRes.rows || []).map((r) => [String(r.client_id), Number(r.desconectados) || 0]));
  const esperando = new Map((esperandoRes.rows || []).map((r) => [String(r.client_id), Number(r.esperando) || 0]));
  const items = ids.map((clientId) => ({
    clientId,
    chipsDesconectados: chips.get(clientId) || 0,
    esperando: esperando.get(clientId) || 0,
  }));

  cache.set(chave, { em: now, items });
  return items;
}

/** Empresas que a sessão pode ver: mesma regra do GET /api/lead-clients. */
async function empresasDaSessao(pool, authAccess) {
  const scopeMode = authAccess?.scopeMode || (authAccess?.role === "client" ? "assigned_clients" : "all_clients");
  if (authAccess?.role === "client" || scopeMode === "assigned_clients" || scopeMode === "no_client_access") {
    return scopeMode === "no_client_access" ? [] : authAccess?.clientIds || [];
  }
  const { rows } = await pool.query(`SELECT id FROM public.leads_clients ORDER BY id`).catch(() => ({ rows: [] }));
  return (rows || []).map((r) => r.id);
}

/** Registrar ANTES de /api/lead-clients/:tenantId, senão "selos" vira nome de empresa. */
export function registerSelosEmpresasRoute(app, { pgDatabasePool, requireFirebaseAuth, sendError }) {
  app.get("/api/lead-clients/selos", requireFirebaseAuth, async (req, res) => {
    if (req.authAccess?.role === "pending") {
      sendError(res, 403, "PENDING_APPROVAL", "Your account is waiting for approval");
      return;
    }
    try {
      const ids = await empresasDaSessao(pgDatabasePool, req.authAccess);
      const items = await contarSelosEmpresas(pgDatabasePool, ids);
      res.json({ items });
    } catch (error) {
      console.error("[lead-clients/selos] erro:", error);
      sendError(res, 500, "SELOS_EMPRESAS_FAILED", "Falha ao contar os selos das empresas");
    }
  });
}
