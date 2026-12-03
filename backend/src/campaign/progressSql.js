// Gravação ATÔMICA do andamento de UMA campanha dentro do JSON do lead (03/12/2026).
//
// Antes, toda gravação do andamento lia o JSON inteiro do lead (lead_import_items.normalized_data ou leads.dados),
// mudava a chave da campanha e regravava o objeto todo. Duas campanhas mandando para o mesmo lead ao mesmo tempo
// (Terço 1 e Terço 3, Advocacia Almeida, 26/11) gravavam uma por cima da outra: a última apagava a chave da primeira.
// 53 das 58 pessoas que receberam a Terço 3 ficaram sem andamento, e a resposta delas nunca liberaria a próxima etapa.
//
// Aqui o banco mexe só na chave da campanha, na mesma instrução:
//   campaign_progress[campanha] = (atual sem as chaves removidas) || patch
// Chave do patch com valor undefined some (era o efeito do JSON.stringify do objeto inteiro). O gatilho da F2
// (vexo_campaign_lead_state_sync) espelha a mudança em campaign_lead_state na mesma transação.

/** Expressão SQL do novo valor da coluna JSON `col`. Parâmetros: id da campanha (texto), patch (jsonb), chaves a remover (text[]). */
export function sqlPatchCampaignProgress(col, campaignParam, patchParam, removeParam) {
  const prog = `(CASE WHEN jsonb_typeof(${col}->'campaign_progress') = 'object' THEN ${col}->'campaign_progress' ELSE '{}'::jsonb END)`;
  const atual = `(CASE WHEN jsonb_typeof(${prog}->${campaignParam}::text) = 'object' THEN ${prog}->${campaignParam}::text ELSE '{}'::jsonb END)`;
  return `jsonb_set(CASE WHEN jsonb_typeof(${col}) = 'object' THEN ${col} ELSE '{}'::jsonb END, '{campaign_progress}',
    ${prog} || jsonb_build_object(${campaignParam}::text, (${atual} - ${removeParam}::text[]) || ${patchParam}::jsonb), true)`;
}

/** Separa o patch em { patch: chaves com valor, remover: chaves com undefined }. */
export function splitProgressPatch(progressPatch = {}) {
  const patch = {};
  const remover = [];
  for (const [k, v] of Object.entries(progressPatch || {})) {
    if (v === undefined) remover.push(k);
    else patch[k] = v;
  }
  return { patch, remover };
}

// ── leads.dados regravado inteiro por quem NÃO é a campanha (agente de IA, recontato, briefing, rodízio de SDR) ──
//
// O agente lê o lead, espera o modelo responder (segundos) e regrava leads.dados inteiro. Se nesse meio-tempo a
// campanha gravou o andamento do mesmo lead (base CRM: Container LED, BLACK FRIDAY), a regravação apagava esse
// andamento. Estas gravações agora guardam o campaign_progress que está no banco NO INSTANTE da gravação: quem não é a
// campanha nunca muda o andamento da campanha.

/** dados novo, com o campaign_progress atual da linha (ou sem a chave, se a linha não tem). */
export function sqlDadosPreservandoAndamento(atualCol, novoParam) {
  const novo = `(CASE WHEN jsonb_typeof(${novoParam}::jsonb) = 'object' THEN ${novoParam}::jsonb ELSE '{}'::jsonb END - 'campaign_progress')`;
  return `CASE WHEN jsonb_typeof(${atualCol}->'campaign_progress') = 'object'
    THEN jsonb_set(${novo}, '{campaign_progress}', ${atualCol}->'campaign_progress', true)
    ELSE ${novo} END`;
}

/** Regrava leads.dados inteiro preservando o andamento de campanha que está no banco. */
export async function gravarDadosDoLead(pool, { clientId, leadId, dados }) {
  const { rowCount } = await pool.query(
    `UPDATE public.leads SET dados = ${sqlDadosPreservandoAndamento("dados", "$3")} WHERE id::text = $1::text AND client_id = $2`,
    [leadId, clientId, JSON.stringify(dados || {})]
  );
  return rowCount;
}

/** Acrescenta chaves soltas a leads.dados (sem ler antes): dados = dados || patch. O patch nunca leva campaign_progress. */
export async function mesclarDadosDoLead(pool, { clientId, leadId, patch }) {
  const limpo = { ...(patch || {}) };
  delete limpo.campaign_progress;
  const { rowCount } = await pool.query(
    `UPDATE public.leads SET dados = (CASE WHEN jsonb_typeof(dados) = 'object' THEN dados ELSE '{}'::jsonb END) || $3::jsonb
      WHERE id::text = $1::text AND client_id = $2`,
    [leadId, clientId, JSON.stringify(limpo)]
  );
  return rowCount;
}
