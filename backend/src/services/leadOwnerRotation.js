// backend/src/services/leadOwnerRotation.js
//
// Distribuição automática de leads entre os usuários de uma empresa (03/12/2026).
//
// Caso que pediu: uma empresa com 2 operadores, cada um com o seu chip. Os leads novos precisam ser divididos entre
// os dois, e cada operador cuida dos leads do chip dele. Regras:
//
//   1. Envio de campanha por um chip: lead SEM dono passa a ser do dono do chip que enviou (lead_client_evolution_
//      instances.owner_uid). Lead com dono nunca troca de dono aqui.
//   2. Lead NOVO de formulário ou webhook: recebe o próximo usuário da volta (member_uids, cursor por empresa).
//      Importação de planilha NÃO entra no rodízio: o lead importado ganha dono no primeiro envio, pelo chip que
//      mandou (regra 1). Se a planilha já desse dono, metade dos leads do operador A sairia pelo chip do B (o rodízio
//      de chips da campanha não sabe do dono) e a conversa cairia no chip errado.
//   3. Distribuição ligada também fecha a visão do operador (decisão do Conrado, 03/12/2026): ele vê só os leads dele
//      e só as conversas do(s) chip(s) dele. Gestor continua vendo tudo.
//
// Tudo vale só com a distribuição LIGADA na empresa (lead_owner_rotation.enabled). Desligada, nada muda: o operador
// segue vendo os seus mais os sem dono, como antes.
//
// Tabela: migration 20261203180000_lead_owner_rotation.sql.

const MAX_MEMBERS = 50;

/** Configuração vazia: distribuição desligada, ninguém no rodízio. */
export const ROTATION_OFF = Object.freeze({ enabled: false, memberUids: [], cursor: 0, updatedAt: null, updatedBy: null });

/** Lista de uids limpa: texto, sem espaço nas pontas, sem vazio, sem repetido, na ordem dada. */
export function normalizeMemberUids(value) {
  if (!Array.isArray(value)) return [];
  const vistos = new Set();
  const out = [];
  for (const raw of value) {
    const uid = typeof raw === "string" ? raw.trim() : "";
    if (!uid || uid.length > 128 || vistos.has(uid)) continue;
    vistos.add(uid);
    out.push(uid);
    if (out.length >= MAX_MEMBERS) break;
  }
  return out;
}

function rowToConfig(row) {
  if (!row) return { ...ROTATION_OFF };
  return {
    enabled: row.enabled === true,
    memberUids: normalizeMemberUids(row.member_uids),
    cursor: Number(row.cursor) || 0,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    updatedBy: row.updated_by || null,
  };
}

/** Configuração da empresa. Sem linha = desligada. */
export async function getLeadOwnerRotation(pool, clientId) {
  if (!pool || !clientId) return { ...ROTATION_OFF };
  const { rows } = await pool.query(
    `SELECT enabled, member_uids, cursor, updated_at, updated_by FROM public.lead_owner_rotation WHERE client_id = $1`,
    [String(clientId)]
  );
  return rowToConfig(rows[0]);
}

/**
 * A distribuição está ligada nesta empresa? Erro de leitura responde "desligada": nesse caso a tela fica como era
 * antes da distribuição existir (operador vê os seus e os sem dono), que é o comportamento conhecido.
 */
export async function isLeadOwnerRotationEnabled(pool, clientId) {
  try {
    return (await getLeadOwnerRotation(pool, clientId)).enabled;
  } catch (err) {
    console.warn("[lead-owner-rotation] leitura falhou; tratando como desligada:", err?.message || err);
    return false;
  }
}

/**
 * Grava a configuração. Ligar sem ninguém no rodízio é permitido (só a regra 1, do chip, passa a valer).
 * O cursor não volta a zero ao salvar: a volta segue de onde estava.
 */
export async function saveLeadOwnerRotation(pool, clientId, { enabled, memberUids }, actor = null) {
  const members = normalizeMemberUids(memberUids);
  const { rows } = await pool.query(
    `INSERT INTO public.lead_owner_rotation (client_id, enabled, member_uids, updated_at, updated_by)
     VALUES ($1, $2, $3::text[], now(), $4)
     ON CONFLICT (client_id) DO UPDATE
       SET enabled = EXCLUDED.enabled, member_uids = EXCLUDED.member_uids, updated_at = now(), updated_by = EXCLUDED.updated_by
     RETURNING enabled, member_uids, cursor, updated_at, updated_by`,
    [String(clientId), enabled === true, members, actor ? String(actor).slice(0, 200) : null]
  );
  return rowToConfig(rows[0]);
}

/**
 * De quem é a vez do próximo lead novo. Avança a volta numa única instrução (dois leads ao mesmo tempo nunca pegam
 * a mesma vez). Desligada ou sem ninguém no rodízio → null, e nada avança.
 */
export async function nextLeadOwnerByRotation(pool, clientId) {
  if (!pool || !clientId) return null;
  const { rows } = await pool.query(
    `UPDATE public.lead_owner_rotation
        SET cursor = cursor + 1
      WHERE client_id = $1 AND enabled AND cardinality(member_uids) > 0
      RETURNING cursor, member_uids`,
    [String(clientId)]
  );
  const row = rows[0];
  if (!row) return null;
  const members = Array.isArray(row.member_uids) ? row.member_uids : [];
  if (members.length === 0) return null;
  const idx = (((Number(row.cursor) - 1) % members.length) + members.length) % members.length;
  return members[idx] || null;
}

/**
 * Para o `ownerForNewLead` do upsertLeadByPhone: só é chamado quando o lead vai ser CRIADO. Falha no rodízio não
 * derruba a captura do lead: ele nasce sem dono e o erro fica no log.
 */
export function rotationOwnerForNewLead(pool, clientId) {
  return async () => {
    try {
      return await nextLeadOwnerByRotation(pool, clientId);
    } catch (err) {
      console.warn("[lead-owner-rotation] rodízio falhou; lead nasce sem dono:", { clientId, err: err?.message || err });
      return null;
    }
  };
}

// Regra 1. Um único UPDATE: só pega lead SEM dono, só com a distribuição ligada, só se o chip tem dono.
export const ASSIGN_CHIP_OWNER_ON_SEND_SQL = `UPDATE public.leads l
    SET assigned_to = i.owner_uid, assigned_at = now()
   FROM public.lead_client_evolution_instances i, public.lead_owner_rotation r
  WHERE i.id = $3::uuid
    AND i.client_id = l.client_id
    AND NULLIF(btrim(i.owner_uid), '') IS NOT NULL
    AND r.client_id = l.client_id
    AND r.enabled
    AND l.client_id = $1
    AND l.assigned_to IS NULL
    AND (
      ($2::uuid IS NOT NULL AND l.id = $2::uuid)
      OR ($4 <> '' AND regexp_replace(COALESCE(l.telefone, l.phone), '\\D', '', 'g') = $4)
    )
  RETURNING l.id, l.assigned_to`;
// Casamento por id OU telefone, o mesmo de UPDATE_LEAD_LAST_MESSAGE_SQL (dispatchRunChip.js): no disparo por planilha o
// "leadId" do motor é o id da linha de lead_import_items, não o de leads; só o telefone acha o lead.

/** Regra 1: lead sem dono que recebeu envio por um chip passa a ser do dono do chip. Devolve o novo dono ou null. */
export async function assignChipOwnerOnSend(pool, { clientId, leadId = null, phone = "", chipId }) {
  if (!pool || !clientId || !chipId) return null;
  const { rows } = await pool.query(ASSIGN_CHIP_OWNER_ON_SEND_SQL, [String(clientId), leadId || null, String(chipId), phone || ""]);
  return rows[0]?.assigned_to || null;
}

/**
 * Regra 3, em SQL, para a lista de leads: o operador vê os sem dono só enquanto a distribuição está DESLIGADA.
 * `alias` é a tabela de leads da consulta (precisa ter client_id).
 */
export function unassignedVisibleSql(alias) {
  return `(${alias}.assigned_to IS NULL AND NOT EXISTS (SELECT 1 FROM public.lead_owner_rotation lor WHERE lor.client_id = ${alias}.client_id AND lor.enabled))`;
}

/** Regra 3 para as consultas no formato `.or("assigned_to.eq.x,...")` do cliente de compatibilidade. */
export function operatorOrClauses(operatorIdentifiers, { includeUnassigned }) {
  const clauses = (operatorIdentifiers || []).map((id) => `assigned_to.eq.${id}`);
  if (includeUnassigned) clauses.push("assigned_to.is.null");
  return clauses.join(",");
}

/** O usuário é operador interno (o único perfil cuja visão a distribuição fecha)? Mesmo critério de resolveLeadListScope. */
export function isInternalOperatorAccess(authAccess) {
  return authAccess?.role === "internal" && authAccess?.accessPreset === "operador";
}

// Marca que não casa com nenhum chip: operador sem chip, com a distribuição ligada, não vê conversa nenhuma.
export const NO_CHIP_ALIAS = "__sem_chip_do_operador__";

/**
 * Regra 3 para a caixa de conversas: com a distribuição ligada, o operador só vê os chips de que é dono.
 *
 * `requestedAliases` é o filtro de chip que a tela pediu (null = todos). Devolve os aliases a usar no filtro:
 *   - não é operador, ou distribuição desligada → o pedido, sem mudança;
 *   - operador → só os chips dele (dentro do pedido, se houver); nenhum → [NO_CHIP_ALIAS].
 * `resolveAliases(ids)` transforma ids de chip em todos os nomes com que as mensagens gravam o chip.
 */
export async function scopeInboxChipAliases({ pool, clientId, authAccess, authUser, requestedAliases, loadInstances, resolveAliases }) {
  if (!isInternalOperatorAccess(authAccess)) return requestedAliases;
  if (!(await isLeadOwnerRotationEnabled(pool, clientId))) return requestedAliases;

  const ids = new Set([authAccess?.uid, authUser?.uid, authAccess?.email, authUser?.email].filter(Boolean).map(String));
  const instances = (await loadInstances(clientId)) || [];
  const meus = instances.filter((i) => i?.owner_uid && ids.has(String(i.owner_uid).trim()));
  if (meus.length === 0) return [NO_CHIP_ALIAS];

  const aliasesDosMeus = (await resolveAliases(meus.map((i) => i.id).join(","))) || [];
  if (aliasesDosMeus.length === 0) return [NO_CHIP_ALIAS];
  if (!requestedAliases || requestedAliases.length === 0) return aliasesDosMeus;

  const pedido = new Set(requestedAliases.map(String));
  const dentro = aliasesDosMeus.filter((a) => pedido.has(String(a)));
  return dentro.length > 0 ? dentro : [NO_CHIP_ALIAS];
}
