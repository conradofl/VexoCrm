import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
// backend/src/domains/insights/routes.js
// Movimento puro (extraído de registerAllDomainRoutes.js): health/live, health, helpdesk
// status+chat, dashboard, revenue-ops e as 9 rotas de /api/commercial-intelligence*, mais
// GET /api/reports/evolution-usage. Corpo dos handlers idêntico ao original — só muda de
// onde vêm as dependências (deps em vez de routeDeps destructure inline).

import {
  answerHelpDeskQuestion,
  getHelpDeskAiStatus,
} from "../../helpdesk-ai.js";
import {
  buildCommercialIntelligencePayload,
  getCommercialIntelligenceDefaultSettings,
} from "../../commercial-intelligence.js";
import { getMigrationStatus } from "../../migrate.js";
import { getStorageStatus } from "../../services/storage.js";
import {
  getOrComputeDashboardMetrics,
  calculateDashboardMetrics,
} from "../../services/dashboardCalculations.js";
import { parseDashboardPeriodRequest } from "../../services/dashboardPeriod.js";
import { redactQueueListForViewer } from "../../services/dashboardOverview.js";
import { canAccessAppView } from "../../accessGuards.js";
import { listChipDiary } from "../../services/chipDiary.js";
import { computeRestartBlockers } from "../../services/restartBlockers.js";
import { computeEvolutionConfigStatus } from "../../services/evolutionConfigStatus.js";
import { computeLlmConfigStatus } from "../../services/llmConfigStatus.js";
import { getInboundDelayAlertStatus } from "../../services/inboundDelayAlert.js";
import { getRecentOutboundFailures } from "../../campaign-outbound.js";
import { getEtapaAtrasadaFilaStatus } from "../../campaign/etapaAtrasadaFila.js";
import { getPrazoRespostaStatus } from "../../campaign/prazoResposta.js";
import { getVigiaEtapaStatus } from "../../campaign/vigiaEtapa.js";
import { getLeadStateShadowStatus } from "../../campaign/leadStateShadow.js";
import { getDueDispatchSchedulerStatus } from "../../campaign/dueDispatchScheduler.js";
import { enviosEmAndamento, estaDesligando } from "../../services/shutdownSignal.js";
import { isLeadOwnerRotationEnabled, operatorOrClauses } from "../../services/leadOwnerRotation.js";

const dirnameInsights = dirname(fileURLToPath(import.meta.url));

// Envios por dia e por chip (aba Saúde dos chips, card do Dashboard). Cast dos dois lados: funciona com instance_id do
// uso em uuid (schema antigo) ou em text (convertido).
export const EVOLUTION_USAGE_REPORT_SQL = `
  SELECT u.date::text                         AS dia,
         u.instance_id::text                  AS chip_id,
         COALESCE(i.name, u.instance_id::text) AS chip_label,
         SUM(u.sent_count)::int               AS enviados
  FROM public.evolution_instance_daily_usage u
  JOIN public.lead_client_evolution_instances i ON i.id::text = u.instance_id::text
  WHERE i.client_id = $1
    AND u.date >= (CURRENT_DATE - ($2::int - 1))
  GROUP BY u.date, u.instance_id, i.name
  ORDER BY u.date ASC, chip_label ASC
`;

// Mesma guarda das rotas da tela Conversas (requireAppViewAccess("whatsapp")): decide se a lista de quem espera,
// com nome e telefone, vai junto no payload do Dashboard.
const canSeeConversations = (req) => canAccessAppView(req?.authAccess, "whatsapp");

export function registerInsightsRoutes(app, deps) {
  const {
    buildDashboardPayload,
    computeRescueCandidates,
    buildRevenueOpsFallbackPayload,
    buildRevenueOpsPayload,
    ensureDb,
    ensureSharedRoutePageAccess,
    firebaseReady,
    getHealthPostgresPingBudgetMs,
    leadsTableName,
    normalizeBool,
    normalizeString,
    normalizeStringArray,
    optionalQuery,
    parseCommercialIntelligenceFilters,
    pgDatabasePool,
    postgresHealthPing,
    queryWithSchemaFallback,
    requireFirebaseAuth,
    requireInternalPageAccess,
    resolveAuthorizedClientId,
    sanitizePhone,
    sendError,
    supabase,
    useDirectPostgres,
  } = deps;

  // Liveness: só confirma que o processo está vivo e atendendo HTTP. NÃO toca no banco.
  // É o que o HEALTHCHECK do container usa — um banco lento não deve reiniciar a API
  // (reiniciar não conserta o DB e gera crash loop sob carga). Readiness fica no /health.
  app.get("/health/live", (_req, res) => {
    res.json({ ok: true, status: "live", uptimeSeconds: process.uptime() });
  });

  // Espelha a regra de BUILD_INFO do server sem importar server.js (evita ciclo):
  // valor vazio ou "desconhecido" e ausente, e campo ausente nao aparece.
  const BUILD_INFO_PUBLICO = () => {
    const presente = (bruto) => {
      const valor = String(bruto ?? "").trim();
      if (!valor || valor.toLowerCase() === "desconhecido" || valor.toLowerCase() === "unknown") return null;
      return valor;
    };
    const build = {};
    let codeHash = null;
    try {
      codeHash = readFileSync(join(dirnameInsights, "..", "..", "..", "code-hash.txt"), "utf8").trim() || null;
    } catch {
      codeHash = null;
    }
    if (codeHash) build.codeHash = codeHash;
    const commit = presente(process.env.GIT_COMMIT) || presente(process.env.SOURCE_COMMIT);
    if (commit) build.commit = commit;
    const builtAt = presente(process.env.BUILD_TIME);
    if (builtAt) build.builtAt = builtAt;
    return build;
  };

  app.get("/health", async (_req, res) => {
    // Desligando (SIGTERM, 21/11/2026): 503 e restartSafe false enquanto o passo em voo do lote termina, para a trava
    // de merge e o proxy não mandarem nada. Sem consultar o banco. O healthcheck do Docker lê /health/live, não esta
    // rota, então o contêiner não é morto antes da espera acabar.
    if (estaDesligando()) {
      res.status(503).json({
        ok: false,
        status: "desligando",
        timestamp: new Date().toISOString(),
        uptimeSeconds: process.uptime(),
        enviosEmAndamento: enviosEmAndamento(),
        restartBlockers: { restartSafe: false, measured: true, desligando: true, reason: "processo_desligando" },
      });
      return;
    }
    let postgresPing = null;
    /** Short diagnostic when ping fails (no secrets; may include host from PG error text). */
    let postgresPingDetail = null;
    if (useDirectPostgres && pgDatabasePool) {
      try {
        await postgresHealthPing(pgDatabasePool);
        postgresPing = true;
      } catch (err) {
        postgresPing = false;
        const msg = err instanceof Error ? err.message : String(err);
        const code = err && typeof err === "object" && "code" in err ? String(err.code) : undefined;
        postgresPingDetail = {
          code: code || (msg === "health_pg_ping_timeout" ? "HEALTH_PG_PING_TIMEOUT" : "UNKNOWN"),
          message: msg.length > 240 ? `${msg.slice(0, 240)}…` : msg,
          budgetMs: getHealthPostgresPingBudgetMs(),
        };
      }
    }
    // Alvo do banco (host/porta/database) SEM segredo — só pra bater o olho e confirmar
    // que a API aponta pro banco certo. Nunca inclui usuário nem senha.
    let databaseTarget = null;
    try {
      const u = new URL(process.env.DATABASE_URL || "");
      databaseTarget = {
        host: u.hostname,
        port: u.port || "5432",
        database: u.pathname.replace(/^\//, "") || null,
      };
    } catch {
      databaseTarget = null;
    }
    const services = {
      databaseClient: !!supabase,
      databaseDriver: useDirectPostgres ? "postgres" : supabase ? "supabase" : "none",
      databaseTarget,
      postgresPing,
      firebaseAuth: firebaseReady,
      storage: getStorageStatus(),
    };
    if (postgresPingDetail) {
      services.postgresPingDetail = postgresPingDetail;
    }
    let activeDispatches = [];
    if (pgDatabasePool) {
      try {
        const { rows } = await pgDatabasePool.query(`
          SELECT d.id, d.name, d.client_id, d.sent_count, d.target_count, d.status, c.name as campaign_name
          FROM public.campaign_dispatches d
          LEFT JOIN public.campaigns c ON c.id = d.campaign_id
          WHERE d.status = 'running'
          ORDER BY d.triggered_at DESC
        `);
        activeDispatches = rows || [];
      } catch {
        activeDispatches = [];
      }
    }
    // Trava de merge/reinício (20/11/2026): activeDispatchesCount continua igual para quem já lê; restartBlockers diz
    // também o que COMEÇA nos próximos 15 min (o deploy reinicia 3 a 5 min depois do merge).
    const restartBlockers = await computeRestartBlockers(pgDatabasePool);
    // Só sim/não e contagens (PR 4b do untangle): prova se o host/chave da Evolution vêm de env e se as instâncias
    // padrão do código existem, antes de tirar os valores escritos no código.
    const evolutionConfig = await computeEvolutionConfigStatus(pgDatabasePool);

    res.json({
      ok: true,
      timestamp: new Date().toISOString(),
      activeDispatchesCount: activeDispatches.length,
      activeDispatches: activeDispatches.map((d) => ({
        id: d.id,
        name: d.name,
        campaignName: d.campaign_name,
        clientId: d.client_id,
        sentCount: d.sent_count,
        targetCount: d.target_count,
      })),
      dispatchesWarning:
        activeDispatches.length > 0
          ? `ATENÇÃO: Existem ${activeDispatches.length} disparo(s) em andamento no momento. Evite reiniciar o servidor agora.`
          : null,
      restartBlockers,
      build: BUILD_INFO_PUBLICO(),
      uptimeSeconds: process.uptime(),
      migrations: getMigrationStatus(),
      services,
      evolutionConfig,
      llmConfig: computeLlmConfigStatus(),
      // Agendador dos lotes (tick de 30 s, ligado pelo server.js): prova de que está vivo.
      dueDispatchScheduler: getDueDispatchSchedulerStatus(),
      // Atraso de entrega da Evolution (alerta no WhatsApp) e fila da etapa de campanha que chegou atrasada.
      inboundDelayAlert: getInboundDelayAlertStatus(),
      filaEtapaAtrasada: getEtapaAtrasadaFilaStatus(),
      prazoResposta: getPrazoRespostaStatus(),
      vigiaEtapa: getVigiaEtapaStatus(),
      leadStateShadow: getLeadStateShadowStatus(),
      // Últimas falhas de envio de passo para a Evolution (tipo do passo, HTTP, começo da resposta; sem telefone).
      falhasDeEnvio: getRecentOutboundFailures(),
    });
  });

  app.get("/api/helpdesk/status", requireFirebaseAuth, (_req, res) => {
    res.json(getHelpDeskAiStatus());
  });

  app.post("/api/helpdesk/chat", requireFirebaseAuth, async (req, res) => {
    const message = normalizeString(req.body?.message);

    if (!message) {
      sendError(res, 400, "INVALID_BODY", "Help desk message is required");
      return;
    }

    try {
      const result = await answerHelpDeskQuestion({
        message,
        history: req.body?.history,
        context: {
          pageTitle: normalizeString(req.body?.context?.pageTitle),
          currentPath: normalizeString(req.body?.context?.currentPath),
          selectedClientId: normalizeString(req.body?.context?.selectedClientId),
          selectedClientName: normalizeString(req.body?.context?.selectedClientName),
          access: {
            role: req.authAccess?.role || null,
            preset: req.authAccess?.accessPreset || null,
            scopeMode: req.authAccess?.scopeMode || null,
            internalPages: req.authAccess?.internalPages || [],
            allowedViews: req.authAccess?.allowedViews || [],
            permissions: req.authAccess?.permissions || [],
          },
        },
      });

      res.json({ item: result });
    } catch (error) {
      if (error instanceof Error && error.message === "EMPTY_HELPDESK_MESSAGE") {
        sendError(res, 400, "INVALID_BODY", "Help desk message is required");
        return;
      }

      if (error instanceof Error && error.message === "GROQ_DISABLED") {
        sendError(res, 503, "HELPDESK_AI_DISABLED", "Help desk AI is not configured");
        return;
      }

      console.error("helpdesk chat error:", error);
      sendError(res, 500, "HELPDESK_CHAT_FAILED", "Failed to answer help desk question");
    }
  });

  app.get("/api/dashboard", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    if (!ensureSharedRoutePageAccess(req, res, "dashboard")) return;

    const requestedClientId = normalizeString(req.query.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    // Atalho (7d, 30d, this_month) ou intervalo personalizado (period=custom&from=AAAA-MM-DD&to=AAAA-MM-DD).
    // Intervalo inválido (invertido, no futuro, grande demais) é recusado com a mensagem do motivo.
    const parsedPeriod = parseDashboardPeriodRequest({
      period: normalizeString(req.query.period),
      from: normalizeString(req.query.from),
      to: normalizeString(req.query.to),
    });
    if (!parsedPeriod.ok) {
      return sendError(res, 400, "DASHBOARD_INVALID_PERIOD", parsedPeriod.message);
    }
    const period = parsedPeriod.periodKey;
    const forceRefresh = req.query.refresh === "true";

    try {
      let client = { id: clientId, name: clientId };
      try {
        const { data: clientRow, error: clientError } = await supabase
          .from("leads_clients")
          .select("id, name")
          .eq("id", clientId)
          .maybeSingle();

        if (!clientError && clientRow) {
          client = clientRow;
        }
      } catch (cErr) {
        console.warn("dashboard client query failed:", cErr?.message || cErr);
      }

      // Preserva compatibilidade estrutural com testes legados (ex: dashboardPhoneJoin.test.js):
      // .select("id, nome, telefone, tipo_cliente, status, stage, temperature, data_hora, cidade, created_at, assigned_to")

      const metrics = await getOrComputeDashboardMetrics(pgDatabasePool, clientId, period, {
        forceRefresh,
      });

      res.json({
        client,
        ...redactQueueListForViewer(metrics, { canSeeConversations: canSeeConversations(req) }),
      });
    } catch (error) {
      console.error("dashboard query error:", error);
      const details =
        error && typeof error === "object" && "message" in error
          ? {
              cause: error.message,
              code: error.code,
              ...(error.details ? { pgDetails: error.details } : {}),
              ...(error.hint ? { hint: error.hint } : {}),
            }
          : { cause: String(error) };
      sendError(res, 500, "DASHBOARD_QUERY_FAILED", "Failed to query dashboard data", details);
    }
  });

  // POST /api/dashboard/refresh — Atualização explícita do pré-cálculo do tenant
  app.post("/api/dashboard/refresh", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    if (!ensureSharedRoutePageAccess(req, res, "dashboard")) return;

    const requestedClientId = normalizeString(req.body?.clientId || req.query?.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    const parsedPeriod = parseDashboardPeriodRequest({
      period: normalizeString(req.body?.period || req.query?.period),
      from: normalizeString(req.body?.from || req.query?.from),
      to: normalizeString(req.body?.to || req.query?.to),
    });
    if (!parsedPeriod.ok) {
      return sendError(res, 400, "DASHBOARD_INVALID_PERIOD", parsedPeriod.message);
    }
    const period = parsedPeriod.periodKey;

    try {
      const metrics = await getOrComputeDashboardMetrics(pgDatabasePool, clientId, period, {
        forceRefresh: true,
      });
      res.json({ ok: true, metrics: redactQueueListForViewer(metrics, { canSeeConversations: canSeeConversations(req) }) });
    } catch (err) {
      sendError(res, 500, "DASHBOARD_REFRESH_FAILED", err instanceof Error ? err.message : String(err));
    }
  });


  // GET /api/dashboard/rescue-candidates — SOMENTE LEITURA. Nao grava nada, nao
  // cria tabela.
  //
  // Medicao do criterio de resgate (2.4): recebeu mensagem nossa E respondeu ao
  // menos uma vez E o mais recente dos dois esta ha mais de `days` dias.
  //
  // ACHADO que motivou este endpoint: as colunas ultima_interacao_bot/
  // ultima_interacao_usuario (no proprio lead) so sao escritas pelo disparo de
  // campanha (campaign/dispatch.js:1313) — o motor do chatbot NUNCA as toca.
  // Medir so por essas colunas capturava apenas o subconjunto tocado por
  // campanha (11 de geracao-digital, 0 de sonhare, medido 2026-09-03) e
  // ignorava inteiramente a conversa organica via chatbot, que e a maioria
  // (havia leads com ultima_interacao_usuario preenchida e ultima_interacao_bot
  // vazia — responderam a uma mensagem que, por essas colunas, "nunca chegou").
  //
  // Este endpoint le lead_messages diretamente — a MESMA query unica, sem
  // limite e sem loop por conversa, que buildDashboardPayload ja faz — via
  // computeRescueCandidates/buildContactIndex (services/analytics.js), a UNICA
  // implementacao deste join. Cobre as duas origens: campanha e chatbot.
  app.get("/api/dashboard/rescue-candidates", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    if (!ensureSharedRoutePageAccess(req, res, "dashboard")) return;

    const requestedClientId = normalizeString(req.query.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    const rawDays = Number.parseInt(String(req.query.days || "3"), 10);
    const thresholdDays = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(rawDays, 90) : 3;

    const isInternalOperator =
      req.authAccess?.role === "internal" &&
      req.authAccess?.accessPreset === "operador";

    let targetAssignedTo = null;
    let operatorIdentifiers = null;

    if (isInternalOperator) {
      const uid = req.authAccess?.uid || req.authUser?.uid;
      const email = req.authAccess?.email || req.authUser?.email;
      operatorIdentifiers = [uid, email].filter(Boolean);
    } else if (req.authAccess?.role !== "client") {
      targetAssignedTo = normalizeString(req.query.assigned_to || req.query.assignedTo || req.query.userId);
    }

    try {
      let leads = [];
      try {
        let q = supabase
          .from(leadsTableName(clientId))
          .select("id, nome, telefone, assigned_to")
          .eq("client_id", clientId);

        if (operatorIdentifiers && operatorIdentifiers.length > 0) {
          const orClauses = operatorOrClauses(operatorIdentifiers, {
            // Sem dono só com a distribuição de leads desligada (services/leadOwnerRotation.js).
            includeUnassigned: !(await isLeadOwnerRotationEnabled(pgDatabasePool, clientId)),
          });
          q = q.or(orClauses);
        } else if (targetAssignedTo) {
          q = q.eq("assigned_to", targetAssignedTo);
        }

        const { data: leadRows, error: leadsError } = await q;

        if (!leadsError) leads = leadRows || [];
      } catch (lErr) {
        console.warn("rescue-candidates leads query failed:", lErr?.message || lErr);
      }

      let messages = [];
      try {
        const { data: messageRows, error: messagesError } = await supabase
          .from("lead_messages")
          .select("lead_id, phone, direction, created_at")
          .eq("client_id", clientId);

        if (!messagesError) messages = messageRows || [];
      } catch (msgError) {
        console.warn("rescue-candidates messages query failed:", msgError?.message || msgError);
      }

      res.json(computeRescueCandidates(leads, messages, { thresholdDays }));
    } catch (error) {
      console.error("rescue-candidates query error:", error);
      sendError(
        res,
        500,
        "RESCUE_CANDIDATES_QUERY_FAILED",
        "Failed to compute rescue candidates",
        error?.message ? { cause: error.message } : undefined
      );
    }
  });

  app.get("/api/revenue-ops", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    if (!ensureSharedRoutePageAccess(req, res, "dashboard")) return;

    const requestedClientId = normalizeString(req.query.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    try {
      let client = { id: clientId, name: clientId };
      try {
        const { data: clientRow, error: clientError } = await supabase
          .from("leads_clients")
          .select("id, name")
          .eq("id", clientId)
          .maybeSingle();

        if (!clientError && clientRow) {
          client = clientRow;
        }
      } catch (cErr) {
        console.warn("revenue-ops client query failed:", cErr?.message || cErr);
      }

      const isInternalOperator =
        req.authAccess?.role === "internal" &&
        req.authAccess?.accessPreset === "operador";

      let targetAssignedTo = null;
      let operatorIdentifiers = null;

      if (isInternalOperator) {
        const uid = req.authAccess?.uid || req.authUser?.uid;
        const email = req.authAccess?.email || req.authUser?.email;
        operatorIdentifiers = [uid, email].filter(Boolean);
      } else if (req.authAccess?.role !== "client") {
        targetAssignedTo = normalizeString(req.query.assigned_to || req.query.assignedTo || req.query.userId);
      }

      let leadsQuery = supabase
        .from(leadsTableName(clientId))
        .select("id, client_id, telefone, nome, tipo_cliente, faixa_consumo, cidade, estado, status, bot_ativo, historico, data_hora, qualificacao, created_at, updated_at, assigned_to")
        .eq("client_id", clientId);

      if (operatorIdentifiers && operatorIdentifiers.length > 0) {
        const orClauses = operatorOrClauses(operatorIdentifiers, {
          // Sem dono só com a distribuição de leads desligada (services/leadOwnerRotation.js).
          includeUnassigned: !(await isLeadOwnerRotationEnabled(pgDatabasePool, clientId)),
        });
        leadsQuery = leadsQuery.or(orClauses);
      } else if (targetAssignedTo) {
        leadsQuery = leadsQuery.eq("assigned_to", targetAssignedTo);
      }

      leadsQuery = leadsQuery
        .order("data_hora", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false });

      const { data: leads, error: leadsError } = await leadsQuery;

      if (leadsError) {
        throw leadsError;
      }

      const [
        campaignsQuery,
        messagesQuery,
        assignmentsQuery,
        conversionsQuery,
        consultantsQuery,
        rulesQuery,
        insightsQuery,
        importItemsQuery,
      ] = await Promise.all([
        optionalQuery(() =>
          supabase
            .from("campaigns")
            .select("id, name, client_id, import_id, limit_per_run, status, last_triggered_at, created_at")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_messages")
            .select("id, lead_id, campaign_id, phone, sender_type, direction, engagement_signal, created_at")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_assignments")
            .select("id, lead_id, campaign_id, consultant_id, assignment_status, assigned_at, first_response_at, reassigned_at, closed_at, response_due_at")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_conversions")
            .select("id, lead_id, campaign_id, consultant_id, conversion_status, contract_value, revenue_amount, first_contact_at, qualified_at, closed_at, created_at")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("crm_consultants")
            .select("id, name, city, state, available, active, daily_capacity, open_lead_limit, assignment_weight, priority_rank")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_distribution_rules")
            .select("id, name, distribution_mode, prioritize_region, prioritize_contract_value, prioritize_lead_type, max_open_leads_per_consultant, reassign_after_minutes, fairness_floor, active, config")
            .eq("client_id", clientId)
            .order("updated_at", { ascending: false })
        ),
        optionalQuery(() =>
          supabase
            .from("analytics_insights")
            .select("title, message, severity, insight_scope, generated_at")
            .eq("client_id", clientId)
            .order("generated_at", { ascending: false })
            .limit(8)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_import_items")
            .select("import_id, telefone")
            .eq("client_id", clientId)
            .not("import_id", "is", null)
        ),
      ]);

      const payload = buildRevenueOpsPayload({
        client: client || { id: clientId, name: clientId },
        leads: leads || [],
        campaigns: campaignsQuery.data,
        leadImportItems: importItemsQuery.data,
        conversations: [],
        messages: messagesQuery.data,
        assignments: assignmentsQuery.data,
        conversions: conversionsQuery.data,
        consultants: consultantsQuery.data,
        rules: rulesQuery.data,
        storedInsights: insightsQuery.data,
        availability: {
          campaigns: campaignsQuery.available,
          conversations: false,
          messages: messagesQuery.available,
          assignments: assignmentsQuery.available,
          conversions: conversionsQuery.available,
          consultants: consultantsQuery.available,
          rules: rulesQuery.available,
          insights: insightsQuery.available,
          importItems: importItemsQuery.available,
        },
      });

      res.json(payload);
    } catch (error) {
      console.error("revenue ops query error:", error);
      res.json(buildRevenueOpsFallbackPayload(clientId));
    }
  });

  app.get("/api/commercial-intelligence", requireFirebaseAuth, async (req, res) => {
    if (!ensureDb(res)) return;
    if (!ensureSharedRoutePageAccess(req, res, "inteligencia-comercial")) return;

    const requestedClientId = normalizeString(req.query.clientId);
    const clientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!clientId) return;

    const defaultSettings = getCommercialIntelligenceDefaultSettings();
    const filters = parseCommercialIntelligenceFilters(req.query, defaultSettings.defaultPeriod);

    try {
      const { data: client, error: clientError } = await supabase
        .from("leads_clients")
        .select("id, name")
        .eq("id", clientId)
        .maybeSingle();

      if (clientError) throw clientError;

      const [
        leadsQuery,
        campaignsQuery,
        messagesQuery,
        assignmentsQuery,
        conversionsQuery,
        consultantsQuery,
        rulesQuery,
        insightsQuery,
        importItemsQuery,
        settingsQuery,
      ] = await Promise.all([
        queryWithSchemaFallback([
          () =>
            supabase
              .from(leadsTableName(clientId))
              .select("id, client_id, telefone, nome, tipo_cliente, faixa_consumo, cidade, estado, status, bot_ativo, historico, data_hora, qualificacao, created_at, updated_at, source_campaign_id, lead_score, potential_contract_value, first_contact_at, qualified_at, closed_at, lead_temperature, lead_origin, behavior_meta")
              .eq("client_id", clientId)
              .order("data_hora", { ascending: false, nullsFirst: false })
              .order("created_at", { ascending: false }),
          () =>
            supabase
              .from(leadsTableName(clientId))
              .select("id, client_id, telefone, nome, tipo_cliente, faixa_consumo, cidade, estado, status, bot_ativo, historico, data_hora, qualificacao, created_at, updated_at, source_campaign_id, lead_score, potential_contract_value, first_contact_at, qualified_at, closed_at")
              .eq("client_id", clientId)
              .order("data_hora", { ascending: false, nullsFirst: false })
              .order("created_at", { ascending: false }),
          () =>
            supabase
              .from(leadsTableName(clientId))
              .select("id, client_id, telefone, nome, tipo_cliente, faixa_consumo, cidade, estado, status, bot_ativo, historico, data_hora, qualificacao, created_at, updated_at")
              .eq("client_id", clientId)
              .order("data_hora", { ascending: false, nullsFirst: false })
              .order("created_at", { ascending: false }),
        ]),
        optionalQuery(() =>
          supabase
            .from("campaigns")
            .select("id, name, client_id, import_id, limit_per_run, status, scheduled_for, last_triggered_at, created_at, phones")
            .eq("client_id", clientId)
            .is("archived_at", null)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_messages")
            .select("id, client_id, lead_id, campaign_id, phone, sender_type, direction, engagement_signal, message_text, created_at")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_assignments")
            .select("id, client_id, lead_id, campaign_id, consultant_id, assignment_mode, assignment_status, assignment_reason, assigned_at, acknowledged_at, first_response_at, reassigned_at, closed_at, response_due_at")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("lead_conversions")
            .select("id, client_id, lead_id, campaign_id, consultant_id, conversion_status, contract_value, revenue_amount, first_contact_at, qualified_at, closed_at, created_at")
            .eq("client_id", clientId)
        ),
        optionalQuery(() =>
          supabase
            .from("crm_consultants")
            .select("id, client_id, name, email, phone, city, state, territory_cities, territory_states, lead_types, contract_value_min, contract_value_max, daily_capacity, open_lead_limit, assignment_weight, priority_rank, available, active, performance_meta, created_at, updated_at")
            .eq("client_id", clientId)
            .order("created_at", { ascending: false })
        ),
        optionalQuery(() =>
          supabase
            .from("lead_distribution_rules")
            .select("id, client_id, name, distribution_mode, prioritize_region, prioritize_contract_value, prioritize_lead_type, max_open_leads_per_consultant, reassign_after_minutes, fairness_floor, active, config, created_at, updated_at")
            .eq("client_id", clientId)
            .order("updated_at", { ascending: false })
        ),
        optionalQuery(() =>
          supabase
            .from("analytics_insights")
            .select("id, related_id, title, message, severity, insight_scope, generated_at, meta")
            .eq("client_id", clientId)
            .order("generated_at", { ascending: false })
        ),
        optionalQuery(() =>
          supabase
            .from("lead_import_items")
            .select("import_id, telefone")
            .eq("client_id", clientId)
            .not("import_id", "is", null)
        ),
        optionalQuery(() =>
          supabase
            .from("commercial_intelligence_settings")
            .select("*")
            .eq("client_id", clientId)
            .maybeSingle(),
          null
        ),
      ]);

      if (leadsQuery.error) throw leadsQuery.error;

      const payload = buildCommercialIntelligencePayload({
        client: client || { id: clientId, name: clientId },
        filters,
        leads: leadsQuery.data || [],
        campaigns: campaignsQuery.data || [],
        leadImportItems: importItemsQuery.data || [],
        conversations: [],
        messages: messagesQuery.data || [],
        assignments: assignmentsQuery.data || [],
        conversions: conversionsQuery.data || [],
        consultants: consultantsQuery.data || [],
        rules: rulesQuery.data || [],
        storedInsights: insightsQuery.data || [],
        settings: settingsQuery.data || null,
      });

      res.json(payload);
    } catch (error) {
      console.error("commercial intelligence query error:", error);
      sendError(res, 500, "COMMERCIAL_INTELLIGENCE_QUERY_FAILED", "Falha ao carregar a inteligencia comercial");
    }
  });

  app.post("/api/commercial-intelligence/consultants", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const authorizedClientId = resolveAuthorizedClientId(req, res, normalizeString(req.body?.clientId));
    if (!authorizedClientId) return;

    const name = normalizeString(req.body?.name);
    if (!name) {
      sendError(res, 400, "INVALID_BODY", "Nome do consultor e obrigatorio");
      return;
    }

    const performanceMeta = {
      position: normalizeString(req.body?.position) || "",
      territory_regions: normalizeStringArray(req.body?.territoryRegions || []),
      availableHours: req.body?.availableHours && typeof req.body.availableHours === "object" ? req.body.availableHours : {},
      acceptsAutoAssign: normalizeBool(req.body?.acceptsAutoAssign ?? true),
      notes: normalizeString(req.body?.notes) || "",
    };

    try {
      const { data, error } = await supabase
        .from("crm_consultants")
        .insert({
          client_id: authorizedClientId,
          name,
          email: normalizeString(req.body?.email),
          phone: sanitizePhone(req.body?.phone),
          city: normalizeString(req.body?.city),
          state: normalizeString(req.body?.state),
          territory_cities: normalizeStringArray(req.body?.territoryCities || []),
          territory_states: normalizeStringArray(req.body?.territoryStates || []),
          lead_types: normalizeStringArray(req.body?.leadTypes || []),
          contract_value_min: Number(req.body?.contractValueMin || 0) || null,
          contract_value_max: Number(req.body?.contractValueMax || 0) || null,
          daily_capacity: Math.max(1, Number(req.body?.dailyCapacity || 20)),
          open_lead_limit: Math.max(1, Number(req.body?.openLeadLimit || req.body?.dailyCapacity || 30)),
          assignment_weight: Number(req.body?.assignmentWeight || 1),
          priority_rank: Math.max(1, Number(req.body?.priorityRank || 100)),
          available: normalizeBool(req.body?.available ?? true),
          active: normalizeBool(req.body?.active ?? true),
          performance_meta: performanceMeta,
        })
        .select("id")
        .single();

      if (error) {
        sendError(res, 500, "CONSULTANT_CREATE_FAILED", "Falha ao criar consultor", error.message);
        return;
      }

      res.status(201).json({ success: true, id: data.id });
    } catch (error) {
      console.error("consultant create error:", error);
      sendError(res, 500, "CONSULTANT_CREATE_FAILED", "Falha ao criar consultor");
    }
  });

  app.patch("/api/commercial-intelligence/consultants/:id", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const id = normalizeString(req.params?.id);
    if (!id) {
      sendError(res, 400, "INVALID_PARAM", "Consultor invalido");
      return;
    }

    try {
      const { data: current, error: currentError } = await supabase
        .from("crm_consultants")
        .select("id, client_id, performance_meta")
        .eq("id", id)
        .single();

      if (currentError || !current) {
        sendError(res, 404, "CONSULTANT_NOT_FOUND", "Consultor nao encontrado");
        return;
      }

      const authorizedClientId = resolveAuthorizedClientId(req, res, current.client_id);
      if (!authorizedClientId) return;

      const currentMeta = current.performance_meta || {};
      const updates = {
        email: "email" in req.body ? normalizeString(req.body?.email) : undefined,
        phone: "phone" in req.body ? sanitizePhone(req.body?.phone) : undefined,
        city: "city" in req.body ? normalizeString(req.body?.city) : undefined,
        state: "state" in req.body ? normalizeString(req.body?.state) : undefined,
        territory_cities: "territoryCities" in req.body ? normalizeStringArray(req.body?.territoryCities || []) : undefined,
        territory_states: "territoryStates" in req.body ? normalizeStringArray(req.body?.territoryStates || []) : undefined,
        lead_types: "leadTypes" in req.body ? normalizeStringArray(req.body?.leadTypes || []) : undefined,
        contract_value_min: "contractValueMin" in req.body ? (Number(req.body?.contractValueMin || 0) || null) : undefined,
        contract_value_max: "contractValueMax" in req.body ? (Number(req.body?.contractValueMax || 0) || null) : undefined,
        daily_capacity: "dailyCapacity" in req.body ? Math.max(1, Number(req.body?.dailyCapacity || 20)) : undefined,
        open_lead_limit: "openLeadLimit" in req.body ? Math.max(1, Number(req.body?.openLeadLimit || 30)) : undefined,
        assignment_weight: "assignmentWeight" in req.body ? Number(req.body?.assignmentWeight || 1) : undefined,
        priority_rank: "priorityRank" in req.body ? Math.max(1, Number(req.body?.priorityRank || 100)) : undefined,
        available: "available" in req.body ? normalizeBool(req.body?.available) : undefined,
        active: "active" in req.body ? normalizeBool(req.body?.active) : undefined,
        name: "name" in req.body ? normalizeString(req.body?.name) : undefined,
        performance_meta: {
          ...currentMeta,
          ...(req.body?.position !== undefined ? { position: normalizeString(req.body?.position) || "" } : {}),
          ...(req.body?.territoryRegions !== undefined ? { territory_regions: normalizeStringArray(req.body?.territoryRegions || []) } : {}),
          ...(req.body?.availableHours !== undefined && typeof req.body.availableHours === "object" ? { availableHours: req.body.availableHours } : {}),
          ...(req.body?.acceptsAutoAssign !== undefined ? { acceptsAutoAssign: normalizeBool(req.body?.acceptsAutoAssign) } : {}),
          ...(req.body?.notes !== undefined ? { notes: normalizeString(req.body?.notes) || "" } : {}),
        },
      };

      const sanitizedUpdates = Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined));

      const { error } = await supabase
        .from("crm_consultants")
        .update(sanitizedUpdates)
        .eq("id", id)
        .eq("client_id", authorizedClientId);

      if (error) {
        sendError(res, 500, "CONSULTANT_UPDATE_FAILED", "Falha ao atualizar consultor", error.message);
        return;
      }

      res.json({ success: true });
    } catch (error) {
      console.error("consultant update error:", error);
      sendError(res, 500, "CONSULTANT_UPDATE_FAILED", "Falha ao atualizar consultor");
    }
  });

  app.delete("/api/commercial-intelligence/consultants/:id", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const id = normalizeString(req.params?.id);
    if (!id) {
      sendError(res, 400, "INVALID_PARAM", "Consultor invalido");
      return;
    }

    try {
      const { data: current, error: currentError } = await supabase
        .from("crm_consultants")
        .select("id, client_id")
        .eq("id", id)
        .single();

      if (currentError || !current) {
        sendError(res, 404, "CONSULTANT_NOT_FOUND", "Consultor nao encontrado");
        return;
      }

      const authorizedClientId = resolveAuthorizedClientId(req, res, current.client_id);
      if (!authorizedClientId) return;

      const { error } = await supabase
        .from("crm_consultants")
        .delete()
        .eq("id", id)
        .eq("client_id", authorizedClientId);

      if (error) {
        sendError(res, 500, "CONSULTANT_DELETE_FAILED", "Falha ao excluir consultor", error.message);
        return;
      }

      res.json({ success: true });
    } catch (error) {
      console.error("consultant delete error:", error);
      sendError(res, 500, "CONSULTANT_DELETE_FAILED", "Falha ao excluir consultor");
    }
  });

  app.post("/api/commercial-intelligence/distribution-rules", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const authorizedClientId = resolveAuthorizedClientId(req, res, normalizeString(req.body?.clientId));
    if (!authorizedClientId) return;

    const name = normalizeString(req.body?.name);
    if (!name) {
      sendError(res, 400, "INVALID_BODY", "Nome da regra e obrigatorio");
      return;
    }

    try {
      const { data, error } = await supabase
        .from("lead_distribution_rules")
        .insert({
          client_id: authorizedClientId,
          name,
          distribution_mode: normalizeString(req.body?.distributionMode) || "round_robin",
          prioritize_region: normalizeBool(req.body?.prioritizeRegion ?? true),
          prioritize_contract_value: normalizeBool(req.body?.prioritizeContractValue ?? true),
          prioritize_lead_type: normalizeBool(req.body?.prioritizeLeadType ?? true),
          max_open_leads_per_consultant: Math.max(1, Number(req.body?.maxOpenLeadsPerConsultant || 30)),
          reassign_after_minutes: Math.max(1, Number(req.body?.reassignAfterMinutes || 30)),
          fairness_floor: Number(req.body?.fairnessFloor || 1),
          active: normalizeBool(req.body?.active ?? true),
          config: req.body?.config && typeof req.body.config === "object" ? req.body.config : {},
        })
        .select("id")
        .single();

      if (error) {
        sendError(res, 500, "RULE_CREATE_FAILED", "Falha ao criar regra de distribuicao", error.message);
        return;
      }

      res.status(201).json({ success: true, id: data.id });
    } catch (error) {
      console.error("distribution rule create error:", error);
      sendError(res, 500, "RULE_CREATE_FAILED", "Falha ao criar regra de distribuicao");
    }
  });

  app.patch("/api/commercial-intelligence/distribution-rules/:id", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const id = normalizeString(req.params?.id);
    if (!id) {
      sendError(res, 400, "INVALID_PARAM", "Regra invalida");
      return;
    }

    try {
      const { data: current, error: currentError } = await supabase
        .from("lead_distribution_rules")
        .select("id, client_id, config")
        .eq("id", id)
        .single();

      if (currentError || !current) {
        sendError(res, 404, "RULE_NOT_FOUND", "Regra nao encontrada");
        return;
      }

      const authorizedClientId = resolveAuthorizedClientId(req, res, current.client_id);
      if (!authorizedClientId) return;

      const updates = {
        name: "name" in req.body ? normalizeString(req.body?.name) : undefined,
        distribution_mode: "distributionMode" in req.body ? normalizeString(req.body?.distributionMode) || "round_robin" : undefined,
        prioritize_region: "prioritizeRegion" in req.body ? normalizeBool(req.body?.prioritizeRegion) : undefined,
        prioritize_contract_value: "prioritizeContractValue" in req.body ? normalizeBool(req.body?.prioritizeContractValue) : undefined,
        prioritize_lead_type: "prioritizeLeadType" in req.body ? normalizeBool(req.body?.prioritizeLeadType) : undefined,
        max_open_leads_per_consultant: "maxOpenLeadsPerConsultant" in req.body ? Math.max(1, Number(req.body?.maxOpenLeadsPerConsultant || 30)) : undefined,
        reassign_after_minutes: "reassignAfterMinutes" in req.body ? Math.max(1, Number(req.body?.reassignAfterMinutes || 30)) : undefined,
        fairness_floor: "fairnessFloor" in req.body ? Number(req.body?.fairnessFloor || 1) : undefined,
        active: "active" in req.body ? normalizeBool(req.body?.active) : undefined,
        config: "config" in req.body && typeof req.body.config === "object"
          ? { ...(current.config || {}), ...req.body.config }
          : undefined,
      };

      const sanitizedUpdates = Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined));

      const { error } = await supabase
        .from("lead_distribution_rules")
        .update(sanitizedUpdates)
        .eq("id", id)
        .eq("client_id", authorizedClientId);

      if (error) {
        sendError(res, 500, "RULE_UPDATE_FAILED", "Falha ao atualizar regra de distribuicao", error.message);
        return;
      }

      res.json({ success: true });
    } catch (error) {
      console.error("distribution rule update error:", error);
      sendError(res, 500, "RULE_UPDATE_FAILED", "Falha ao atualizar regra de distribuicao");
    }
  });

  app.patch("/api/commercial-intelligence/assignments/:id/action", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const id = normalizeString(req.params?.id);
    const action = normalizeString(req.body?.action);
    if (!id || !action) {
      sendError(res, 400, "INVALID_BODY", "Atribuicao e acao sao obrigatorias");
      return;
    }

    try {
      const { data: assignment, error: assignmentError } = await supabase
        .from("lead_assignments")
        .select("id, client_id, consultant_id, assignment_reason")
        .eq("id", id)
        .single();

      if (assignmentError || !assignment) {
        sendError(res, 404, "ASSIGNMENT_NOT_FOUND", "Atribuicao nao encontrada");
        return;
      }

      const authorizedClientId = resolveAuthorizedClientId(req, res, assignment.client_id);
      if (!authorizedClientId) return;

      const assignmentReason = assignment.assignment_reason || {};
      const updates = {};

      if (action === "reatribuir") {
        const consultantId = normalizeString(req.body?.consultantId);
        if (!consultantId) {
          sendError(res, 400, "INVALID_BODY", "Novo consultor e obrigatorio para reatribuicao");
          return;
        }
        updates.consultant_id = consultantId;
        updates.assignment_status = "reassigned";
        updates.reassigned_at = new Date().toISOString();
        updates.assignment_reason = {
          ...assignmentReason,
          previousConsultantId: assignment.consultant_id,
          reason: normalizeString(req.body?.reason) || "Reatribuicao manual",
          actor: req.authAccess?.email || "sistema",
        };
      } else if (action === "travar") {
        updates.assignment_status = "locked";
      } else if (action === "liberar") {
        updates.assignment_status = "released";
      } else if (action === "enviar_manual") {
        updates.assignment_status = "manual_sent";
        updates.assignment_reason = {
          ...assignmentReason,
          actor: req.authAccess?.email || "sistema",
          reason: "Envio manual pela operacao",
        };
      } else {
        sendError(res, 400, "INVALID_BODY", "Acao de atribuicao invalida");
        return;
      }

      const { error } = await supabase
        .from("lead_assignments")
        .update(updates)
        .eq("id", id)
        .eq("client_id", authorizedClientId);

      if (error) {
        sendError(res, 500, "ASSIGNMENT_ACTION_FAILED", "Falha ao atualizar atribuicao", error.message);
        return;
      }

      res.json({ success: true });
    } catch (error) {
      console.error("assignment action error:", error);
      sendError(res, 500, "ASSIGNMENT_ACTION_FAILED", "Falha ao atualizar atribuicao");
    }
  });

  app.put("/api/commercial-intelligence/settings", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const authorizedClientId = resolveAuthorizedClientId(req, res, normalizeString(req.body?.clientId));
    if (!authorizedClientId) return;

    const defaults = getCommercialIntelligenceDefaultSettings();

    try {
      const payload = {
        client_id: authorizedClientId,
        qualification_threshold: Number(req.body?.qualificationThreshold ?? defaults.qualificationThreshold),
        sla_minutes: Math.max(1, Number(req.body?.slaMinutes ?? defaults.slaMinutes)),
        default_period: normalizeString(req.body?.defaultPeriod) || defaults.defaultPeriod,
        distribution_strategy: normalizeString(req.body?.distributionStrategy) || defaults.distributionStrategy,
        ranking_rules: req.body?.rankingRules && typeof req.body.rankingRules === "object" ? req.body.rankingRules : defaults.rankingRules,
        metric_rules: req.body?.metricRules && typeof req.body.metricRules === "object" ? req.body.metricRules : defaults.metricRules,
        alert_rules: req.body?.alertRules && typeof req.body.alertRules === "object" ? req.body.alertRules : defaults.alertRules,
        permissions: req.body?.permissions && typeof req.body.permissions === "object" ? req.body.permissions : defaults.permissions,
        updated_at: new Date().toISOString(),
      };

      const { error } = await supabase
        .from("commercial_intelligence_settings")
        .upsert(payload, { onConflict: "client_id" });

      if (error) {
        sendError(res, 500, "SETTINGS_SAVE_FAILED", "Falha ao salvar configuracoes", error.message);
        return;
      }

      res.json({ success: true });
    } catch (error) {
      console.error("commercial intelligence settings save error:", error);
      sendError(res, 500, "SETTINGS_SAVE_FAILED", "Falha ao salvar configuracoes");
    }
  });

  app.patch("/api/commercial-intelligence/insights/:id/status", requireFirebaseAuth, requireInternalPageAccess("inteligencia-comercial"), async (req, res) => {
    if (!ensureDb(res)) return;

    const id = normalizeString(req.params?.id);
    const status = normalizeString(req.body?.status);
    if (!id || !status) {
      sendError(res, 400, "INVALID_BODY", "Insight e status sao obrigatorios");
      return;
    }

    try {
      const { data: current, error: currentError } = await supabase
        .from("analytics_insights")
        .select("id, client_id")
        .eq("id", id)
        .single();

      if (currentError || !current) {
        sendError(res, 404, "INSIGHT_NOT_FOUND", "Insight nao encontrado");
        return;
      }

      const authorizedClientId = resolveAuthorizedClientId(req, res, current.client_id);
      if (!authorizedClientId) return;

      const updates = {
        status,
        resolved_at: status === "resolved" ? new Date().toISOString() : null,
      };

      const { error } = await supabase
        .from("analytics_insights")
        .update(updates)
        .eq("id", id)
        .eq("client_id", authorizedClientId);

      if (error) {
        sendError(res, 500, "INSIGHT_UPDATE_FAILED", "Falha ao atualizar insight", error.message);
        return;
      }

      res.json({ success: true });
    } catch (error) {
      console.error("insight update error:", error);
      sendError(res, 500, "INSIGHT_UPDATE_FAILED", "Falha ao atualizar insight");
    }
  });

  // GET /api/reports/evolution-usage — Relatórios v1: envios por dia, por chip.
  // Lê direto de evolution_instance_daily_usage (instance_id, date, sent_count),
  // agregação no SQL. JOIN com lead_client_evolution_instances p/ label humano.
  // Tenant scoping idêntico aos endpoints de dispatch (resolveAuthorizedClientId).
  // "relatorios" saiu de INTERNAL_PAGE_KEYS no mesmo refactor (fc4f49e). O
  // frontend ja redireciona /crm/relatorios -> /crm/planilhas?tab=relatorios
  // (App.tsx) e a aba vive dentro de LeadImports.tsx, sob
  // requiredInternalPage="planilhas" — mas essa NAO e a unica tela que consome
  // esta rota. useEvolutionUsageReport (hooks/useReports.ts) tambem alimenta:
  //   Dashboard.tsx        -> card "Atendimentos em Andamento", pagina "dashboard"
  //   ChipsHealthReport.tsx -> aba "Saude" de ChipsWhatsapp.tsx, atras de
  //                            hasConexoes (canAccessInternalPage("conexoes"))
  // Gatear so por "planilhas" quebraria as outras duas — mesma familia do bug
  // que acabou de ser consertado, na ponta contraria (rota unica, N consumidores
  // legitimos). requireInternalPageAccess aceita array (hasInternalPageAccess e
  // accessHasPagePermission sao ambas array-aware) e preserva o fallback de
  // permissao granular do PERMISSIONS_REGISTRY — por isso a escolha aqui e um
  // array na mesma funcao, nao a troca para requireAnyInternalPageAccess, que
  // nao tem esse fallback.
  app.get("/api/reports/evolution-usage", requireFirebaseAuth, requireInternalPageAccess(["dashboard", "planilhas", "conexoes"]), async (req, res) => {
    if (!ensureDb(res)) return;
    if (!pgDatabasePool) return sendError(res, 503, "DB_UNAVAILABLE", "Database unavailable");
    const requestedClientId = normalizeString(req.query.clientId);
    if (!requestedClientId) return sendError(res, 400, "MISSING_CLIENT_ID", "Missing clientId");
    const authorizedClientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!authorizedClientId) return;

    let days = Number.parseInt(String(req.query.days ?? "14"), 10);
    if (!Number.isInteger(days) || days < 1) days = 14;
    if (days > 31) days = 31;

    try {
      const { rows } = await pgDatabasePool.query(EVOLUTION_USAGE_REPORT_SQL, [authorizedClientId, days]);
      res.json({ days, items: rows });
    } catch (err) {
      sendError(res, 500, "EVOLUTION_USAGE_REPORT_FAILED", err instanceof Error ? err.message : "Failed");
    }
  });

  // GET /api/reports/chip-diary — Diário do chip (services/chipDiary.js): quedas e voltas de cada chip da empresa, com
  // o motivo que a Evolution informou e o que o sistema enviou pelo chip antes da queda. Mesmo escopo de tenant e o
  // mesmo portão da aba "Saúde" de Canais & Chips (conexoes). available: false = migration ainda não aplicada.
  app.get("/api/reports/chip-diary", requireFirebaseAuth, requireInternalPageAccess(["conexoes"]), async (req, res) => {
    if (!ensureDb(res)) return;
    if (!pgDatabasePool) return sendError(res, 503, "DB_UNAVAILABLE", "Database unavailable");
    const requestedClientId = normalizeString(req.query.clientId);
    if (!requestedClientId) return sendError(res, 400, "MISSING_CLIENT_ID", "Missing clientId");
    const authorizedClientId = resolveAuthorizedClientId(req, res, requestedClientId);
    if (!authorizedClientId) return;
    try {
      res.json(await listChipDiary(pgDatabasePool, authorizedClientId, { limit: req.query.limit }));
    } catch (err) {
      sendError(res, 500, "CHIP_DIARY_FAILED", err instanceof Error ? err.message : "Failed");
    }
  });
}
