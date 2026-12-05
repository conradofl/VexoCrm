// Passagem de bastão + distribuição de leads (05/12/2026, pedido do Conrado para a Container Led).
//
// Desenho que ele quer: um chip "de disparo" (descartável, sem dono) só manda a campanha; quem pede para falar com
// alguém vai, pelo bastão, para o chip de um dos operadores, metade para cada um. Assim o chip que conversa nunca é
// o que disparou em massa.
//
// Duas regras, as duas só valem para o bastão:
//   1. Vez exata entre os chips fechadores: vai para o chip que recebeu MENOS bastões nesta campanha (empate: a ordem
//      escolhida na tela). Antes a vez saía da posição do lead na planilha (leadIndex % chips): entre os que respondem
//      a conta podia dar 7 para um e 3 para o outro. Contagem em campaign_lead_state (espelho do andamento), que já
//      guarda handoffCompleted/handoffTargetChipId. Dois bastões no mesmo instante podem cair no mesmo chip; a conta
//      se corrige no próximo.
//   2. Com a distribuição de leads LIGADA na empresa (lead_owner_rotation.enabled): o lead passa a ser do dono do chip
//      que recebeu o bastão. Só toma o lead sem dono ou o que era do dono do chip de disparo (o bastão é a passagem
//      dele); lead de outra pessoa não muda. Chip fechador sem dono não muda nada.

export const SQL_BASTOES_POR_CHIP = `
  SELECT s.progress->>'handoffTargetChipId' AS chip_id, count(*)::int AS bastoes
    FROM public.campaign_lead_state s
   WHERE s.campaign_id = $1::uuid
     AND (s.progress->>'handoffCompleted') = 'true'
     AND s.progress ? 'handoffTargetChipId'
   GROUP BY 1
`;

/**
 * Índice do chip fechador da vez. Com 1 chip, ou sem como contar, devolve `fallbackIndex` (a regra antiga).
 * Pura no que importa: a escolha é a função `menosCarregado`, testável sem banco.
 */
export async function escolherChipDoBastao({ pool, campaignId, chipIds, fallbackIndex = 0 }) {
  const n = Array.isArray(chipIds) ? chipIds.length : 0;
  if (n <= 1 || !pool || !campaignId) return fallbackIndex;
  try {
    const { rows } = await pool.query(SQL_BASTOES_POR_CHIP, [String(campaignId)]);
    const contagem = {};
    for (const r of rows || []) if (r?.chip_id) contagem[String(r.chip_id).toLowerCase()] = Number(r.bastoes) || 0;
    return menosCarregado(chipIds, contagem);
  } catch (err) {
    console.warn("[campaign-handoff] contagem de bastões falhou; usando a vez pela posição do lead:", err?.message || err);
    return fallbackIndex;
  }
}

/** O chip com menos bastões; empate fica com o primeiro na ordem da tela. */
export function menosCarregado(chipIds, contagem = {}) {
  let melhor = 0;
  let menor = Infinity;
  chipIds.forEach((id, i) => {
    const c = contagem[String(id).toLowerCase()] || 0;
    if (c < menor) {
      menor = c;
      melhor = i;
    }
  });
  return melhor;
}

// Um único UPDATE: distribuição ligada, chip fechador com dono, lead sem dono ou do dono do chip de disparo.
// Casamento por telefone (todas as grafias): no disparo por planilha o "lead" do motor é a linha da planilha.
export const SQL_DONO_DO_BASTAO = `
  UPDATE public.leads l
     SET assigned_to = b.owner_uid, assigned_at = now()
    FROM public.lead_client_evolution_instances b, public.lead_owner_rotation r
   WHERE b.id = $2::uuid
     AND b.client_id = l.client_id
     AND NULLIF(btrim(b.owner_uid), '') IS NOT NULL
     AND r.client_id = l.client_id
     AND r.enabled
     AND l.client_id = $1
     AND regexp_replace(COALESCE(l.telefone, l.phone, ''), '\\D', '', 'g') = ANY($3::text[])
     AND (
       l.assigned_to IS NULL
       OR l.assigned_to = (
         SELECT NULLIF(btrim(a.owner_uid), '') FROM public.lead_client_evolution_instances a
          WHERE a.id = $4::uuid AND a.client_id = l.client_id
       )
     )
     AND l.assigned_to IS DISTINCT FROM b.owner_uid
  RETURNING l.id, l.assigned_to
`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Regra 2. Devolve o novo dono, ou null quando nada mudou. Nunca derruba o bastão. */
export async function darLeadAoDonoDoBastao({ pool, clientId, chipBId, chipAId = null, phoneVariants = [] }) {
  if (!pool || !clientId || !chipBId || !UUID_RE.test(String(chipBId))) return null;
  const telefones = [...new Set((phoneVariants || []).map((p) => String(p || "").replace(/\D/g, "")).filter(Boolean))];
  if (telefones.length === 0) return null;
  const chipA = chipAId && UUID_RE.test(String(chipAId)) ? String(chipAId) : null;
  try {
    const { rows } = await pool.query(SQL_DONO_DO_BASTAO, [String(clientId), String(chipBId), telefones, chipA]);
    return rows?.[0]?.assigned_to || null;
  } catch (err) {
    console.warn("[campaign-handoff] não deu o lead ao dono do chip fechador:", err?.message || err);
    return null;
  }
}
