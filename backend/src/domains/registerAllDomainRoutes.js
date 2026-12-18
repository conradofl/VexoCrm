import { routeDeps } from "../http/routeDeps.js";
import { registerFollowupRoutes } from "../followup/routes.js";
import { registerFollowupQueueRoutes } from "../followup/queueRoutes.js";
import { registerGeracaoDigitalRoutes } from "./geracaoDigitalRoutes.js";
import { registerContractRoutes } from "./geracaoDigitalContracts/contractRoutes.js";
import { registerContractWebhookRoutes } from "./geracaoDigitalContracts/webhookRoutes.js";
import { registerGdClientesRoutes } from "./gdClientes/routes.js";
import { registerRagRoutes } from "../rag/routes.js";
import { registerAudioLibraryRoutes } from "../audioLibrary/routes.js";
import { registerTrafficRoutes } from "../traffic/routes.js";
import { registerTrafficGoclawRoutes } from "../traffic/goclawRead.js";
import { registerAnalystRoutes } from "../analyst/overview.js";
import { registerDiarioRoutes } from "../diario/diario.js";
import { registerOnboardingRoutes } from "../onboarding/routes.js";
import { registerEventosRoutes } from "./eventos/routes.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { registerVexoSalesRoutes } from "./vexoSales/routes.js";
import { registerLeadsRoutes } from "./leads/routes.js";
import { registerAiExtractRoutes } from "./leads/aiExtractRoutes.js";
import { registerInsightsRoutes } from "./insights/routes.js";
import { registerDashboardPlanRoutes } from "./insights/dashboardPlanRoutes.js";
import { registerIntegrationsRoutes } from "./integrations/routes.js";
import { registerChatbotRoutes } from "./chatbot/routes.js";
import { registerRemindersRoutes } from "./reminders/routes.js";
import { registerCampaignsRoutes } from "./campaigns/routes.js";
import { registerSuperAdminRoutes } from "./superadmin/routes.js";
import { registerAcademyRoutes } from "./academy/routes.js";
import { registerSmartLinksRoutes } from "./smartLinks/routes.js";
import { registerNotificationsRoutes } from "./notifications/routes.js";
import { registerGoclawRoutes } from "./goclaw/routes.js";

/**
 * Registers all HTTP routes (extracted from legacy server.js).
 * routeDeps must be populated in server.js before this runs.
 *
 * Cada domínio é registrado por seu próprio módulo (src/domains/<dominio>/routes.js
 * ou src/followup/*.js) e recebe routeDeps inteiro — cada módulo destructura só o
 * que usa. A ordem relativa de registro abaixo preserva a ordem original do
 * monólito; as delegações externas (followup, journeys, geração digital,
 * onboarding) e o mount de /api/eventos ficam por último, como sempre.
 */
export function registerAllDomainRoutes(app) {
  const {
    pgDatabasePool,
    requireAdminAccess,
    requireFirebaseAuth,
    requireInternalAccess,
    requireInternalPageAccess,
  } = routeDeps;

  registerSuperAdminRoutes(app, routeDeps);
  registerInsightsRoutes(app, routeDeps);
  registerDashboardPlanRoutes(app);
  registerLeadsRoutes(app, routeDeps);
  registerAiExtractRoutes(app, routeDeps);
  registerIntegrationsRoutes(app, routeDeps);
  registerAuthRoutes(app, routeDeps);
  registerVexoSalesRoutes(app, routeDeps);
  registerChatbotRoutes(app, routeDeps);
  registerRemindersRoutes(app, routeDeps);
  // O retorno (motor e agendador dos lotes) volta para o server.js ligar o tick de 30 s explicitamente.
  const campaigns = registerCampaignsRoutes(app, routeDeps);
  registerAcademyRoutes(app, routeDeps);
  registerSmartLinksRoutes(app, routeDeps);
  registerNotificationsRoutes(app, routeDeps);

  // ─── Fila de Follow-up (painel de moderação /api/followup-queue) ───
  registerFollowupQueueRoutes(app, routeDeps);

  // ─── Módulo de Follow-up (BullMQ + campanhas independentes) ───────────────
  registerFollowupRoutes(app, requireFirebaseAuth, requireInternalPageAccess, requireAdminAccess);
  registerGeracaoDigitalRoutes(app, pgDatabasePool, requireFirebaseAuth, requireInternalPageAccess);
  registerContractRoutes(app);
  registerContractWebhookRoutes(app);
  registerGdClientesRoutes(app);

  const requireAuthGoclaw = (req, res, next) => {
    requireFirebaseAuth(req, res, (err) => {
      if (err) return next(err);
      requireInternalAccess(req, res, next);
    });
  };
  registerGoclawRoutes(app, { requireAuth: requireAuthGoclaw });

  // ─── Base de Conhecimento RAG (upload/indexação, fila própria) ────────────
  registerRagRoutes(app);

  // ─── Biblioteca de Áudios (áudios do cliente, reutilizáveis) ──────────────
  registerAudioLibraryRoutes(app);

  // ─── Gestor de Tráfego (Fase 1: leitura, metas e decisão; nada é aplicado) ─
  registerTrafficRoutes(app);
  // Leitura do tráfego para o GoClaw: token próprio por empresa, só GET.
  registerTrafficGoclawRoutes(app);

  // ─── Porta de leitura da Analista geral (robô do dono): token próprio, só GET, só agregados ───
  registerAnalystRoutes(app);

  // ─── Diário de eventos dos agentes (Etapa 1): só grava; token por operação; papel do banco por operação ───
  registerDiarioRoutes(app);

  // ─── Módulo de Onboarding (criação transacional de empresa + campanha + templates) ───
  registerOnboardingRoutes(app, requireFirebaseAuth, requireInternalAccess);

  // ─── Módulo de Eventos ───
  app.use("/api/eventos", registerEventosRoutes(routeDeps));

  return { campaigns };
}
