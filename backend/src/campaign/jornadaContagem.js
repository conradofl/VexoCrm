// Contagem ao vivo por ponto da Jornada (fase R5, 03/12/2026; protótipo B: "58 enviados", "38 esperando",
// "Respondeu 1 · Sim · 6", "2 conversando"...).
//
// Duas fontes, as mesmas que o motor grava:
//   - lead_messages de SAÍDA da campanha com meta.stepId (abertura: dispatchEngine; etapas: continueCampaignLeadFromReply):
//     quantas pessoas receberam cada mensagem. Sem índice por campanha: a leitura vai pelo índice (client_id, created_at)
//     a partir da criação da campanha, com cache de 30 s por campanha.
//   - campaign_lead_state (F2 + colunas da R3/R4): quem está esperando, conversando com a IA, com o lembrete marcado, que
//     ramo escolheu e por que acabou.
// Só leitura. Nunca muda nada.

const CACHE_MS = 30_000;
const cache = new Map(); // campaignId -> { em, valor }
const ESPERANDO = ["aguardando_usuario", "aguardando_resposta", "pendente"];

export const SQL_ENVIADOS_POR_PASSO = `
  SELECT m.meta->>'stepId' AS step_id, count(DISTINCT m.phone)::int AS pessoas
    FROM public.lead_messages m
   WHERE m.client_id = $1
     AND m.created_at >= $3::timestamptz
     AND m.campaign_id = $2::uuid
     AND m.direction = 'outbound'
     AND m.meta ? 'stepId'
   GROUP BY 1
`;

export const SQL_ESTADO = `
  SELECT s.status,
         (s.completed_at IS NOT NULL) AS acabou,
         (s.progress->>'conversandoDesde') IS NOT NULL AS conversando,
         (s.wait_until IS NOT NULL) AS com_prazo,
         s.branch_taken,
         s.end_reason,
         count(*)::int AS pessoas
    FROM public.campaign_lead_state s
   WHERE s.campaign_id = $1::uuid
   GROUP BY 1, 2, 3, 4, 5, 6
`;

/** Junta as linhas agrupadas nos números que a tela mostra. Pura (testável sem banco). */
export function resumirEstado(linhas = []) {
  const out = { esperando: 0, conversando: 0, comLembreteMarcado: 0, porRamo: {}, porFim: {}, total: 0 };
  for (const l of linhas) {
    const n = Number(l.pessoas) || 0;
    out.total += n;
    const aberto = !l.acabou && ESPERANDO.includes(l.status);
    if (aberto && l.conversando) out.conversando += n;
    else if (aberto) out.esperando += n;
    if (aberto && l.com_prazo) out.comLembreteMarcado += n;
    if (l.branch_taken) out.porRamo[l.branch_taken] = (out.porRamo[l.branch_taken] || 0) + n;
    if (l.end_reason) out.porFim[l.end_reason] = (out.porFim[l.end_reason] || 0) + n;
  }
  return out;
}

export async function contarJornada({ pool, campaign, now = Date.now(), semCache = false }) {
  if (!pool || !campaign?.id) return null;
  const hit = cache.get(campaign.id);
  if (!semCache && hit && now - hit.em < CACHE_MS) return hit.valor;
  const desde = campaign.created_at ? new Date(campaign.created_at).toISOString() : new Date(0).toISOString();
  const [enviados, estado] = await Promise.all([
    pool.query(SQL_ENVIADOS_POR_PASSO, [campaign.client_id, String(campaign.id), desde]).then((r) => r.rows).catch(() => []),
    pool.query(SQL_ESTADO, [String(campaign.id)]).then((r) => r.rows).catch(() => []),
  ]);
  const porPasso = {};
  for (const r of enviados) if (r.step_id) porPasso[r.step_id] = Number(r.pessoas) || 0;
  const valor = { campaignId: campaign.id, enviadosPorPasso: porPasso, ...resumirEstado(estado), atualizadoEm: new Date(now).toISOString() };
  cache.set(campaign.id, { em: now, valor });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return valor;
}

export function _limparCacheJornadaParaTeste() {
  cache.clear();
}
