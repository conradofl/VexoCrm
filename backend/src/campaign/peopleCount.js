// Contagem única da campanha, por PESSOA (F3 da reforma do disparo, 03/12/2026).
//
// A mesma campanha aparecia com três números na tela ("2538 leads em 90 lotes" na lista, "9758 leads · 369 lotes" no
// cartão, "2579 alvos" na Auditoria). Os dois primeiros somavam target_count dos lotes: a mesma pessoa entra em lote atrás
// de lote, então cada lote a contava de novo (e o cartão somava até os lotes cancelados). Nenhum contava gente.
//
// Aqui uma pessoa é um phone_canon (services/canonicalPhone.js, igual a public.vexo_phone_canon) dentro da campanha. Ela
// RECEBEU se tem envio 'sent' em algum lote da campanha OU andamento em campaign_lead_state (a fila de lead, que não usa
// lote, só deixa o andamento). As duas fontes entram porque cada uma já perdeu gente sozinha: lote movido de campanha,
// andamento apagado por gravação concorrente do JSON (Terço 3, 26/11). FALHOU é quem só teve falha e nunca recebeu.
// RESPONDEU: andamento com lastReplyAt OU mensagem do lead depois do primeiro envio da campanha (a resposta que o
// webhook descartou, como o "Sim." da Rose, não atualiza o andamento mas é resposta).
//
// Lista, cartão e Auditoria leem este mesmo número.

import { SQL_CANONICAL_PHONE_SPELLINGS } from "../services/canonicalPhone.js";

export const SQL_PESSOAS_POR_CAMPANHA = `
  WITH alvo AS (
    SELECT id FROM public.campaigns WHERE client_id = $1 AND id = ANY($2::uuid[])
  ),
  envios AS (
    SELECT d.campaign_id, public.vexo_phone_canon(r.phone) AS p,
           bool_or(r.status = 'sent') AS enviado,
           bool_or(r.status IN ('failed', 'invalid_number')) AS falhou,
           MIN(COALESCE(r.sent_at, r.created_at)) FILTER (WHERE r.status = 'sent') AS primeiro_envio
      FROM public.campaign_dispatch_runs r
      JOIN public.campaign_dispatches d ON d.id = r.dispatch_id
     WHERE d.client_id = $1 AND d.campaign_id IN (SELECT id FROM alvo)
       AND COALESCE(r.phone, '') <> ''
     GROUP BY 1, 2
  ),
  estado AS (
    SELECT campaign_id, phone_canon AS p, status, last_reply_at IS NOT NULL AS respondeu, progress_updated_at
      FROM public.campaign_lead_state
     WHERE client_id = $1 AND campaign_id IN (SELECT id FROM alvo)
  ),
  pessoas AS (
    SELECT COALESCE(e.campaign_id, s.campaign_id) AS campaign_id,
           (COALESCE(e.enviado, false) OR (s.p IS NOT NULL AND COALESCE(s.status, '') <> 'erro')) AS recebeu,
           COALESCE(e.falhou, false) OR COALESCE(s.status, '') = 'erro' AS falhou,
           COALESCE(s.respondeu, false) OR EXISTS (
             SELECT 1 FROM public.lead_messages lm
              WHERE lm.client_id = $1
                AND lm.phone = ANY(${SQL_CANONICAL_PHONE_SPELLINGS("COALESCE(e.p, s.p)")})
                AND lm.direction = 'inbound'
                AND lm.created_at > COALESCE(e.primeiro_envio, s.progress_updated_at)
           ) AS respondeu
      FROM envios e
      FULL JOIN estado s ON s.campaign_id = e.campaign_id AND s.p = e.p
  )
  SELECT campaign_id,
         COUNT(*) FILTER (WHERE recebeu)::int AS receberam,
         COUNT(*) FILTER (WHERE respondeu)::int AS responderam,
         COUNT(*) FILTER (WHERE falhou AND NOT recebeu)::int AS falharam
    FROM pessoas
   GROUP BY campaign_id
`;

/**
 * { [campaignId]: { receberam, responderam, falharam } } para as campanhas pedidas. Campanha sem ninguém vem zerada.
 * Lança se o banco falhar (quem chama decide o fallback).
 */
export async function contarPessoasPorCampanha(pool, { clientId, campaignIds }) {
  const ids = Array.from(new Set((campaignIds || []).filter(Boolean).map(String)));
  const vazio = () => ({ receberam: 0, responderam: 0, falharam: 0 });
  const out = Object.fromEntries(ids.map((id) => [id, vazio()]));
  if (!pool || !clientId || ids.length === 0) return out;
  const { rows } = await pool.query(SQL_PESSOAS_POR_CAMPANHA, [clientId, ids]);
  for (const r of rows) {
    out[String(r.campaign_id)] = { receberam: r.receberam, responderam: r.responderam, falharam: r.falharam };
  }
  return out;
}
