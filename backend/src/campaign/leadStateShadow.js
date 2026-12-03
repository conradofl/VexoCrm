// Leitura dupla do andamento do lead (F3 da reforma do disparo, 03/12/2026).
//
// Até a F2, o andamento do lead numa campanha morava só no JSON (lead_import_items.normalized_data.campaign_progress ou
// leads.dados.campaign_progress) e o webhook o achava por 4 grafias de telefone. A F2 criou campaign_lead_state, espelho
// do JSON por gatilho, com uma linha por (campanha, phone_canon). Antes de o webhook passar a decidir pela tabela, este
// módulo LÊ OS DOIS e compara, a cada resposta de lead que casa com campanha:
//
//   so_na_tabela  a tabela tem andamento da campanha que o casamento pelo JSON não achou (ex.: telefone gravado numa
//                 grafia que buildPhoneLookupVariants não gera);
//   so_no_json    o JSON achou andamento que a tabela não tem (gatilho falhou ou backfill não pegou);
//   status/etapa  os dois acharam, mas com status ou próxima etapa diferentes (ex.: duas linhas do mesmo telefone em
//                 grafias diferentes: o JSON escolhe uma por regra própria, a tabela fica com a mais nova).
//
// NÃO muda nenhuma decisão: só registra. Divergência vai para o log "[lead-state-shadow]" e para o /health
// (leadStateShadow). Nunca lança e nunca atrasa o webhook por mais que uma consulta por índice.
import { pgDatabasePool } from "../services/database.js";
import { toCanonicalPhone } from "../services/canonicalPhone.js";

const MAX_AMOSTRAS = 20;
const estado = {
  comparacoes: 0,
  iguais: 0,
  divergentes: 0,
  erros: 0,
  porTipo: { so_na_tabela: 0, so_no_json: 0, status: 0, etapa: 0 },
  ultimaComparacaoEm: null,
  ultimoErro: null,
  amostras: [],
};

export function getLeadStateShadowStatus() {
  return { ...estado, porTipo: { ...estado.porTipo }, amostras: [...estado.amostras] };
}
export function _resetLeadStateShadowForTesting() {
  Object.assign(estado, {
    comparacoes: 0, iguais: 0, divergentes: 0, erros: 0,
    porTipo: { so_na_tabela: 0, so_no_json: 0, status: 0, etapa: 0 },
    ultimaComparacaoEm: null, ultimoErro: null, amostras: [],
  });
}

const etapaDe = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};
const mascara = (p) => (p && p.length > 4 ? `${"*".repeat(p.length - 4)}${p.slice(-4)}` : p);

/**
 * Compara o andamento que o casamento pelo JSON achou (matches de findCampaignReplyMatches) com o que a tabela tem.
 * Puro: recebe as duas listas, devolve as divergências. Só campanhas com andamento entram (match sem progresso,
 * casado só por telefone/importação, não tem o que comparar).
 */
export function compararAndamento({ matches = [], linhas = [] }) {
  const doJson = new Map();
  for (const m of matches) {
    const p = m?.leadImportItem?.progress;
    if (p && typeof p === "object" && Object.keys(p).length > 0) doJson.set(String(m.id), p);
  }
  const daTabela = new Map(linhas.map((l) => [String(l.campaign_id), l]));
  const divergencias = [];
  for (const [campaignId, l] of daTabela) {
    const p = doJson.get(campaignId);
    if (!p) {
      divergencias.push({ tipo: "so_na_tabela", campaignId, tabela: { status: l.status, etapa: l.next_step_index } });
      continue;
    }
    if ((p.status || null) !== (l.status || null)) {
      divergencias.push({ tipo: "status", campaignId, json: p.status || null, tabela: l.status || null });
    } else if (etapaDe(p.nextStepIndex) !== etapaDe(l.next_step_index)) {
      divergencias.push({ tipo: "etapa", campaignId, json: etapaDe(p.nextStepIndex), tabela: etapaDe(l.next_step_index) });
    }
  }
  for (const [campaignId, p] of doJson) {
    if (!daTabela.has(campaignId)) divergencias.push({ tipo: "so_no_json", campaignId, json: { status: p.status || null, etapa: etapaDe(p.nextStepIndex) } });
  }
  return { comparadas: new Set([...doJson.keys(), ...daTabela.keys()]).size, divergencias };
}

/**
 * Lê a tabela pelo phone_canon e compara com os matches do JSON. Devolve o resultado (para teste); nunca lança.
 * Campanha arquivada fica de fora dos dois lados (findCampaignReplyMatches já não a lê).
 */
export async function compararAndamentoComTabela({ clientId, phone, matches, pool = pgDatabasePool, now = new Date() }) {
  if (!pool || !clientId || !phone) return null;
  const canon = toCanonicalPhone(phone);
  if (!canon) return null;
  try {
    const { rows } = await pool.query(
      `SELECT s.campaign_id, s.status, s.next_step_index, s.source, s.dispatch_id
         FROM public.campaign_lead_state s
         JOIN public.campaigns c ON c.id = s.campaign_id AND c.archived_at IS NULL
        WHERE s.client_id = $1 AND s.phone_canon = $2`,
      [clientId, canon]
    );
    const r = compararAndamento({ matches, linhas: rows });
    if (r.comparadas === 0) return r;
    estado.comparacoes += 1;
    estado.ultimaComparacaoEm = now.toISOString();
    if (r.divergencias.length === 0) {
      estado.iguais += 1;
      return r;
    }
    estado.divergentes += 1;
    for (const d of r.divergencias) estado.porTipo[d.tipo] = (estado.porTipo[d.tipo] || 0) + 1;
    const amostra = { em: now.toISOString(), clientId, phone: mascara(canon), divergencias: r.divergencias };
    estado.amostras = [amostra, ...estado.amostras].slice(0, MAX_AMOSTRAS);
    console.warn("[lead-state-shadow] divergencia", JSON.stringify(amostra));
    return r;
  } catch (err) {
    estado.erros += 1;
    estado.ultimoErro = String(err?.message || err).slice(0, 160);
    return null;
  }
}
