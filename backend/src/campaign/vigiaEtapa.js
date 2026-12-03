// Vigia da etapa de campanha (02/12/2026, pedido do Conrado: "nunca mais ser o cliente a descobrir").
//
// A etapa 2 parou de sair por causas diferentes em semanas seguidas: atraso da Evolution (15-20/11), cota do chip
// esgotada (Container LED, 30/11), campanha pausada para editar o intervalo (Advocacia Almeida, 02/12). Em todas, quem
// avisou foi o cliente. Este vigia não conserta nada: ele OLHA O RESULTADO, independente da causa:
//
//   lead respondeu uma campanha que esperava a resposta dele (progresso aguardando, próxima etapa existe, abertura há
//   menos de 7 dias, campanha não encerrada) e, VIGIA_ETAPA_MINUTOS depois, nenhuma mensagem saiu para ele (nem do robô,
//   nem da equipe pelo aparelho ou pela tela).
//
// Cada caso vira UM aviso no WhatsApp do Conrado (o mesmo canal do alerta de atraso da Evolution: o Slack não existe
// mais desde 26/11), agrupado por ciclo, com empresa, campanha, lead e há quanto tempo espera. A resposta avisada é
// marcada em lead_messages.meta.vigia_etapa_avisado_em (sem coluna nova), para um deploy não repetir o aviso.
// Mensagem de robô (fatura, menu automático) e reação não contam como resposta. Conversa pausada por gente (atendimento
// humano) não avisa: ali o webhook segura a etapa de propósito. Um aviso por lead e etapa. VIGIA_ETAPA_DESLIGADO=1 desliga sem deploy.
// Nunca lança. /health mostra os números.
import { SQL_CANONICAL_PHONE, SQL_CANONICAL_PHONE_SPELLINGS } from "../services/canonicalPhone.js";
import { enviarAvisoWhatsApp } from "../services/inboundDelayAlert.js";
import { isAutomatedInbound } from "./replyGuard.js";
import { MUTE_SOURCE_MANUAL, resolveAgentPauseExpiryDays, resolveChatMuteState } from "../services/agentMuteGuard.js";
import { getLeadClientN8nSettings } from "../services/n8nSettings.js";

export const VIGIA_INTERVALO_MS = 5 * 60 * 1000;
export const VIGIA_ETAPA_MINUTOS = 15;
export const VIGIA_JANELA_HORAS = 24;
const MAX_LINHAS_NO_AVISO = 10;

const ESPERANDO = ["aguardando_usuario", "aguardando_resposta", "pendente"];

// Respostas de lead (a mais recente por telefone) entre VIGIA_JANELA_HORAS atrás e VIGIA_ETAPA_MINUTOS atrás, ainda não
// avisadas, cruzadas com o progresso de campanha do mesmo telefone (planilha ou base CRM).
export const SQL_VIGIA = `
  WITH resp AS (
    SELECT DISTINCT ON (client_id, canon) id, client_id, phone, created_at, message_text, raw_type, canon, na_fila
      FROM (
        SELECT id, client_id, phone, created_at, message_text, meta->>'rawType' AS raw_type,
               meta->>'etapa_atrasada' = 'pendente' AS na_fila, meta ? 'vigia_etapa_avisado_em' AS avisada,
               ${SQL_CANONICAL_PHONE("phone")} AS canon
          FROM public.lead_messages
         WHERE direction = 'inbound'
           AND COALESCE(is_group, false) = false
           AND phone NOT LIKE '%@%'
           AND created_at > now() - make_interval(hours => $2::int)
           AND created_at < now() - make_interval(mins => $1::int)
           -- Reação (emoji numa mensagem) e eventos de edição/protocolo não são resposta (Container LED, 03/12).
           AND COALESCE(meta->>'rawType', '') NOT IN ('reactionMessage', 'protocolMessage', 'editedMessage')
      ) x
     WHERE NOT avisada
     ORDER BY client_id, canon, created_at DESC
  ),
  progresso AS (
    SELECT r.id AS msg_id, p.key AS camp_id, p.value AS prog
      FROM resp r
      JOIN public.lead_import_items i ON i.client_id = r.client_id AND i.telefone = ANY(${SQL_CANONICAL_PHONE_SPELLINGS("r.canon")})
      CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(i.normalized_data->'campaign_progress') = 'object'
                                         THEN i.normalized_data->'campaign_progress' ELSE '{}'::jsonb END) p
    UNION ALL
    SELECT r.id, p.key, p.value
      FROM resp r
      JOIN public.leads l ON l.client_id = r.client_id AND l.telefone = ANY(${SQL_CANONICAL_PHONE_SPELLINGS("r.canon")})
      CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(l.dados->'campaign_progress') = 'object'
                                         THEN l.dados->'campaign_progress' ELSE '{}'::jsonb END) p
  )
  SELECT DISTINCT ON (r.id)
         r.id AS msg_id, r.client_id, r.phone, r.created_at AS respondeu_em, r.message_text, r.raw_type, r.na_fila,
         c.id AS campaign_id, c.name AS campanha, c.status AS campanha_status, lc.name AS empresa,
         g.prog->>'leadName' AS lead_nome, (g.prog->>'nextStepIndex')::int + 1 AS etapa
    FROM resp r
    JOIN progresso g ON g.msg_id = r.id
    JOIN public.campaigns c ON c.id::text = g.camp_id
    LEFT JOIN public.leads_clients lc ON lc.id = r.client_id
   WHERE g.prog->>'status' = ANY($3::text[])
     AND g.prog->>'completedAt' IS NULL
     -- Ramos por resposta (Jornada R3): lead em "outra coisa" está com a IA ou com a equipe; nenhuma etapa é devida.
     AND g.prog->>'conversandoDesde' IS NULL
     AND (g.prog->>'nextStepIndex') ~ '^[0-9]+$'
     AND (g.prog->>'nextStepIndex')::int < COALESCE(NULLIF(g.prog->>'totalSteps', '')::int, 999)
     AND (g.prog->>'updatedAt')::timestamptz < r.created_at
     AND (g.prog->>'updatedAt')::timestamptz > r.created_at - make_interval(days => 7)
     AND c.archived_at IS NULL
     AND COALESCE(c.status, '') NOT IN ('cancelled', 'cancelada', 'archived', 'arquivada')
     AND NOT EXISTS (
       SELECT 1 FROM public.lead_messages o
        WHERE o.client_id = r.client_id AND o.phone = ANY(${SQL_CANONICAL_PHONE_SPELLINGS("r.canon")})
          AND o.direction = 'outbound' AND o.created_at > r.created_at
     )
     -- Um aviso por lead e etapa: se alguma resposta dele depois deste andamento já foi avisada, as seguintes ("obrigado",
     -- "show de bola") não avisam de novo. Container LED 03/12: 4 avisos do mesmo lead em 40 min.
     AND NOT EXISTS (
       SELECT 1 FROM public.lead_messages a
        WHERE a.client_id = r.client_id AND a.phone = ANY(${SQL_CANONICAL_PHONE_SPELLINGS("r.canon")})
          AND a.direction = 'inbound' AND a.meta ? 'vigia_etapa_avisado_em'
          AND a.created_at > (g.prog->>'updatedAt')::timestamptz
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.lead_optouts x
        WHERE x.client_id = r.client_id AND x.phone = ANY(${SQL_CANONICAL_PHONE_SPELLINGS("r.canon")})
     )
   ORDER BY r.id, (g.prog->>'updatedAt')::timestamptz DESC
`;

const estado = { ligado: false, ciclos: 0, casosAvisados: 0, avisosEnviados: 0, ultimoCicloEm: null, ultimoAvisoEm: null, ultimoErro: null, casosNoUltimoCiclo: null };
export function getVigiaEtapaStatus() {
  return { ...estado };
}
export function _resetVigiaEtapaForTesting() {
  Object.assign(estado, { ligado: false, ciclos: 0, casosAvisados: 0, avisosEnviados: 0, ultimoCicloEm: null, ultimoAvisoEm: null, ultimoErro: null, casosNoUltimoCiclo: null });
}

const fmtTel = (t) => {
  const d = String(t || "").replace(/\D/g, "");
  return d.length >= 12 ? `(${d.slice(2, 4)}) ${d.slice(4, -4)}-${d.slice(-4)}` : d;
};

/** Texto do aviso (puro, testado). casos: linhas do SQL_VIGIA com minutosParado. */
export function montarAviso(casos) {
  const linhas = casos.slice(0, MAX_LINHAS_NO_AVISO).map((c) => {
    const quem = c.lead_nome && !/^\d+$/.test(c.lead_nome) ? `${c.lead_nome} ${fmtTel(c.phone)}` : fmtTel(c.phone);
    const fila = c.na_fila ? " (na fila: cota do chip ou atraso)" : "";
    const pausada = c.campanha_status === "paused" ? " [campanha pausada]" : "";
    return `• ${c.empresa || c.client_id} · ${c.campanha}${pausada}: ${quem} respondeu "${String(c.message_text || "").slice(0, 40)}" há ${c.minutosParado} min e a etapa ${c.etapa} não saiu${fila}.`;
  });
  const resto = casos.length > MAX_LINHAS_NO_AVISO ? `\n…e mais ${casos.length - MAX_LINHAS_NO_AVISO}.` : "";
  return `⚠️ Vexo: lead respondeu campanha e a próxima etapa não saiu.\n${linhas.join("\n")}${resto}\nVer em Conversas e no log "[campaign-routing]".`;
}

/** Um ciclo. Devolve os casos avisados. */
/**
 * Conversa pausada por gente, com a MESMA regra do webhook (domains/chatbot/routes.js conversaPausadaPorGente): pausa de
 * origem manual e ainda no prazo. Falha ao conferir: trata como não pausada (avisa; melhor um aviso a mais que um a menos).
 */
export async function conversaPausadaPorGente({ pool, clientId, phone }) {
  try {
    const settings = await getLeadClientN8nSettings(clientId).catch(() => null);
    const estado = await resolveChatMuteState(pool, { clientId, phone, expiryDays: resolveAgentPauseExpiryDays(settings) });
    return estado?.source === MUTE_SOURCE_MANUAL && estado.expired !== true;
  } catch {
    return false;
  }
}

export async function runVigiaEtapaTick({ pool, now = new Date(), enviar = enviarAvisoWhatsApp, env = process.env, pausada = conversaPausadaPorGente } = {}) {
  if (!pool) return { casos: [], motivo: "sem_banco" };
  if (env.VIGIA_ETAPA_DESLIGADO === "1") return { casos: [], motivo: "desligado" };
  const minutos = Number(env.VIGIA_ETAPA_MINUTOS) > 0 ? Number(env.VIGIA_ETAPA_MINUTOS) : VIGIA_ETAPA_MINUTOS;
  const { rows } = await pool.query(SQL_VIGIA, [minutos, VIGIA_JANELA_HORAS, ESPERANDO]);
  const candidatos = rows.filter((r) => !isAutomatedInbound({ rawType: r.raw_type, text: r.message_text }));
  // Conversa com gente (atendente respondeu pela tela ou pelo aparelho e a conversa ficou pausada): o webhook segura a
  // etapa DE PROPÓSITO (status skipped_human_pause). Não é falha: não avisa. Mesma regra do webhook.
  const casos = [];
  for (const r of candidatos) {
    if (await pausada({ pool, clientId: r.client_id, phone: r.phone })) continue;
    casos.push({ ...r, minutosParado: Math.max(0, Math.round((now.getTime() - new Date(r.respondeu_em).getTime()) / 60000)) });
  }
  estado.casosNoUltimoCiclo = casos.length;
  if (casos.length === 0) return { casos };
  try {
    await enviar({ texto: montarAviso(casos) });
    estado.avisosEnviados += 1;
    estado.ultimoAvisoEm = now.toISOString();
    estado.ultimoErro = null;
  } catch (err) {
    // Aviso não saiu: não marca, tenta no próximo ciclo. O erro fica no /health.
    estado.ultimoErro = String(err?.message || err).slice(0, 160);
    console.error("[vigia-etapa] aviso não saiu:", estado.ultimoErro, { casos: casos.length });
    return { casos, avisado: false };
  }
  await pool.query(
    `UPDATE public.lead_messages SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('vigia_etapa_avisado_em', now())
      WHERE id = ANY($1::uuid[])`,
    [casos.map((c) => c.msg_id)]
  );
  estado.casosAvisados += casos.length;
  console.warn("[vigia-etapa] etapa não saiu", casos.map((c) => ({ clientId: c.client_id, campaignId: c.campaign_id, minutos: c.minutosParado })));
  return { casos, avisado: true };
}

let _timer = null;
export function startVigiaEtapaScheduler({ pool, intervalMs = VIGIA_INTERVALO_MS } = {}) {
  if (_timer || !pool) return;
  estado.ligado = true;
  _timer = setInterval(async () => {
    estado.ciclos += 1;
    estado.ultimoCicloEm = new Date().toISOString();
    try {
      await runVigiaEtapaTick({ pool });
    } catch (err) {
      estado.ultimoErro = String(err?.message || err).slice(0, 160);
      console.error("[vigia-etapa] ciclo falhou:", estado.ultimoErro);
    }
  }, intervalMs);
  if (_timer?.unref) _timer.unref();
}

export function stopVigiaEtapaScheduler() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  estado.ligado = false;
}
