// Prazo "sem resposta em N dias" da Jornada (fase R4, 03/12/2026; protótipo B: "Sem resposta em 3 dias -> lembrete").
//
// A pergunta com opções pode ter reply.timeout ({ days: 1..6, goTo | end }). Quando sai um trecho com essa pergunta,
// o motor arma campaign_lead_state.wait_until (dispatch.js armarPrazoDaResposta); qualquer resposta do lead apaga o
// prazo. Este ciclo, a cada 5 min, pega os prazos vencidos e manda o lead pelo caminho "sem resposta" usando o MESMO
// avanço da resposta (continueCampaignLeadFromReply com trigger "timeout": chip do lote, cota do chip, janela, trava de
// etapa já enviada, opt-out), sem gravar que o lead respondeu.
//
// Regras (decididas com o Conrado em 03/12):
//   - campanha pausada SEGURA o lembrete: ao retomar, ele sai no próximo horário de envio;
//   - campanha encerrada/arquivada ou lead que pediu para sair: o prazo é apagado sem envio;
//   - fora da janela de envio da empresa, cota do chip cheia ou avanço em andamento: tenta no próximo ciclo;
//   - nunca manda duas vezes: o ciclo só segue se conseguir "pegar" o prazo (troca atômica do wait_until por um prazo de
//     30 min); o envio reprograma o prazo (próxima pergunta) ou apaga; o que não andou devolve ou apaga.
//   - no máximo PRAZO_MAX_ENVIOS_POR_CICLO por ciclo e 1 por empresa; PRAZO_RESPOSTA_DESLIGADO=1 desliga sem deploy.
import { isPhoneOptedOut } from "../services/optOut.js";
import { getLeadClientN8nSettings as getSettingsReal } from "../services/n8nSettings.js";
import { isWithinSendWindow, resolveSendWindowConfig } from "../services/sendWindow.js";
import { continueCampaignLeadFromReply as continueReal, findCampaignReplyMatches as findMatchesReal } from "./dispatch.js";
import { isCampaignEnded } from "./replyGuard.js";

export const PRAZO_INTERVALO_MS = 5 * 60 * 1000;
export const PRAZO_MAX_ENVIOS_POR_CICLO = 5;
const MAX_ANALISES_POR_CICLO = 40;
const PEGA_MINUTOS = 30;
const ADIAMENTOS = new Set(["chip_quota_exhausted", "concurrent_reply_in_progress", "opt_out_check_failed", "OUTSIDE_SEND_WINDOW", "SEND_SETTINGS_UNREADABLE"]);
const ESPERANDO = ["aguardando_usuario", "aguardando_resposta", "pendente"];

export const SQL_PRAZOS_VENCIDOS = `
  SELECT s.campaign_id, s.client_id, s.phone_canon, s.wait_until, s.status,
         c.status AS campanha_status, c.archived_at
    FROM public.campaign_lead_state s
    JOIN public.campaigns c ON c.id = s.campaign_id
   WHERE s.wait_until IS NOT NULL
     AND s.wait_until <= $1::timestamptz
   ORDER BY s.wait_until
   LIMIT ${MAX_ANALISES_POR_CICLO}
`;

const estado = { ligado: false, ciclos: 0, enviados: 0, apagados: 0, adiados: 0, vencidosNoUltimoCiclo: null, ultimoCicloEm: null, ultimoResultado: null, ultimoErro: null };
export function getPrazoRespostaStatus() {
  return { ...estado };
}

async function apagar(pool, l, quando = null) {
  await pool.query(
    `UPDATE public.campaign_lead_state SET wait_until = NULL
      WHERE campaign_id = $1 AND phone_canon = $2 AND ($3::timestamptz IS NULL OR wait_until = $3::timestamptz)`,
    [l.campaign_id, l.phone_canon, quando]
  );
}

/** Troca atômica: só um ciclo (ou processo) pega este prazo. Devolve o novo wait_until (o "prazo de pega") ou null. */
async function pegar(pool, l, now) {
  const { rows } = await pool.query(
    `UPDATE public.campaign_lead_state
        SET wait_until = $4::timestamptz + make_interval(mins => ${PEGA_MINUTOS})
      WHERE campaign_id = $1 AND phone_canon = $2 AND wait_until = $3::timestamptz
      RETURNING wait_until`,
    [l.campaign_id, l.phone_canon, l.wait_until, now.toISOString()]
  );
  return rows[0]?.wait_until || null;
}

/** Um ciclo: apaga os prazos que não valem mais e manda até PRAZO_MAX_ENVIOS_POR_CICLO lembretes, 1 por empresa. */
export async function runPrazoRespostaTick({
  pool,
  now = new Date(),
  continueReply = continueReal,
  findCampaignReplyMatches = findMatchesReal,
  optedOut = isPhoneOptedOut,
  getSettings = getSettingsReal,
  env = process.env,
} = {}) {
  if (!pool) return { envios: 0, motivo: "sem_banco" };
  if (env.PRAZO_RESPOSTA_DESLIGADO === "1") return { envios: 0, motivo: "desligado" };
  const linhas = (await pool.query(SQL_PRAZOS_VENCIDOS, [now.toISOString()])).rows;
  estado.vencidosNoUltimoCiclo = linhas.length;
  const empresasComEnvio = new Set();
  const acoes = [];
  let envios = 0;
  for (const l of linhas) {
    if (envios >= PRAZO_MAX_ENVIOS_POR_CICLO) break;
    if (empresasComEnvio.has(l.client_id)) continue;
    const semEnvio = async (motivo) => {
      await apagar(pool, l, l.wait_until);
      estado.apagados += 1;
      acoes.push({ clientId: l.client_id, campaignId: l.campaign_id, acao: motivo });
    };
    if (l.archived_at || isCampaignEnded(l.campanha_status)) { await semEnvio("campanha_encerrada"); continue; }
    if (l.status && !ESPERANDO.includes(l.status)) { await semEnvio("lead_nao_espera"); continue; }
    if (l.campanha_status === "paused") { estado.adiados += 1; continue; } // pausada segura o lembrete
    if (await optedOut(pool, { clientId: l.client_id, phone: l.phone_canon })) { await semEnvio("opt_out"); continue; }
    let settings = null;
    try {
      settings = await getSettings(l.client_id);
    } catch {
      continue; // configuração ilegível: na dúvida, não envia
    }
    if (!isWithinSendWindow(now, resolveSendWindowConfig(settings || {}))) continue;

    const ctx = await findCampaignReplyMatches({ clientId: l.client_id, phone: l.phone_canon });
    const campanha = (ctx?.matches || []).find((m) => String(m.id) === String(l.campaign_id) && m.leadImportItem?.progress);
    if (!campanha) { await semEnvio("sem_andamento"); continue; }

    const pego = await pegar(pool, l, now);
    if (!pego) continue; // outro ciclo pegou, ou o lead respondeu agora
    empresasComEnvio.add(l.client_id);
    let r;
    try {
      r = await continueReply({
        clientId: l.client_id,
        phone: l.phone_canon,
        repliedAt: now.toISOString(),
        campaignMatch: campanha,
        replyPayload: { trigger: "timeout" },
      });
    } catch (err) {
      // Falha no meio: o prazo de pega vence em 30 min e o ciclo tenta de novo (a trava de etapa já enviada impede
      // mandar duas vezes o mesmo passo).
      estado.ultimoErro = String(err?.message || err).slice(0, 200);
      acoes.push({ clientId: l.client_id, campaignId: l.campaign_id, acao: "erro" });
      continue;
    }
    const motivo = r?.reason || null;
    if (r?.continued) {
      // O envio reprogramou (próxima pergunta com prazo) ou apagou o prazo. Se nada mexeu, apaga o de pega.
      await apagar(pool, l, pego);
      estado.enviados += 1;
      envios += 1;
      acoes.push({ clientId: l.client_id, campaignId: l.campaign_id, acao: "enviado" });
      continue;
    }
    if (r?.held || ADIAMENTOS.has(motivo)) {
      estado.adiados += 1; // o prazo de pega vence em 30 min e tenta de novo
      acoes.push({ clientId: l.client_id, campaignId: l.campaign_id, acao: "adiado", motivo });
      continue;
    }
    await apagar(pool, l, pego);
    estado.apagados += 1;
    acoes.push({ clientId: l.client_id, campaignId: l.campaign_id, acao: r?.finalized ? "encerrado" : "sem_envio", motivo });
  }
  if (acoes.length) estado.ultimoResultado = acoes.at(-1);
  return { envios, acoes, vencidos: linhas.length };
}

let _timer = null;
export function startPrazoRespostaScheduler({ pool, intervalMs = PRAZO_INTERVALO_MS } = {}) {
  if (_timer || !pool) return;
  estado.ligado = true;
  _timer = setInterval(async () => {
    estado.ciclos += 1;
    estado.ultimoCicloEm = new Date().toISOString();
    try {
      const r = await runPrazoRespostaTick({ pool });
      if (r.acoes?.length) console.log("[prazo-resposta] ciclo", { envios: r.envios, vencidos: r.vencidos, acoes: r.acoes });
    } catch (err) {
      estado.ultimoErro = String(err?.message || err).slice(0, 200);
      console.error("[prazo-resposta] ciclo falhou:", err?.message || err);
    }
  }, intervalMs);
  if (_timer?.unref) _timer.unref();
}

export function stopPrazoRespostaScheduler() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  estado.ligado = false;
}
