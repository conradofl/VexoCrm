import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { readFileSync } from "fs";
import { calcularCodeHash } from "../scripts/codehash.mjs";
import { randomUUID } from "crypto";
import { gunzipSync } from "zlib";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { runMigrations } from "./migrate.js";
import { parseLeadQualificacaoBoolean } from "./leadQualificacaoBoolean.js";
import {
  normalizeString,
  normalizeLooseText,
  getNormalizedField,
  parseMoneyLikeValue,
} from "./textNormalize.js";
import {
  sendError,
  shouldExposeInternalErrorDetails,
  internalErrorPayloadDetails,
  ensureDb,
  getRequestBearerToken,
  isDuplicateKeyError,
  normalizeBool,
  normalizeIsoDate,
  isValidBase64,
  getHealthPostgresPingBudgetMs,
  postgresHealthPing,
  isMaskedSecretPlaceholder,
} from "./services/httpInfra.js";
import {
  initDatabase,
  shutdownPgPool,
  getDatabaseHostForLogging,
  isLikelyIpv4Host,
  databaseUrl,
  dataSource,
  dbDriverEnv,
  supabaseUrl,
  supabaseServiceRoleKey,
  useDirectPostgres,
  pgDatabasePool,
  supabase,
} from "./services/database.js";
import { initFirebase, getAuth, firebaseConfig, firebaseReady } from "./services/firebase.js";
import {
  canAccessAppView,
  hasAccessPermission,
  hasClientViewAccess,
  hasInternalPageAccess,
} from "./accessGuards.js";
import {
  buildCommercialIntelligencePayload,
  getCommercialIntelligenceDefaultSettings,
} from "./commercial-intelligence.js";
// dispatchCampaignSequence, getCampaignStepPlan, normalizeCampaignAnalyticsMeta,
// validateCampaignAnalyticsMeta ficaram sem consumidor em server.js apos a extracao do
// grupo D (Onda 3, Run E) -- import de ./campaign-outbound.js removido; a logica que os usava
// agora importa diretamente em ./campaign/dispatch.js e ./campaign/settings.js.
import {
  generateCampaignCopySuggestion,
  getGroqCampaignAiStatus,
  rewriteCampaignStep,
  suggestCampaignDelays,
  suggestCampaignSequence,
} from "./campaign-ai.js";
import { resolveRequiredAuthorizedClientId } from "./tenantScope.js";
import {
  canAssignManagedAccess,
  canManageTargetAccess,
  filterVisibleUserRecords,
  hasUserPermission,
} from "./userAccessScope.js";
import { whatsappSessionManager } from "./whatsapp.js";
import { initializeRedisChat, getChatMemory, setSupabaseClient, closeRedisChat } from "./hardcoded-chatbot.js";
import {
  bufferMessage,
  resolveMessageContent,
  processBatch,
  getChatbotModel,
} from "./chatbot-ai-engine.js";

import { routeDeps } from "./http/routeDeps.js";
import { registerAllDomainRoutes } from "./domains/registerAllDomainRoutes.js";
import { configureCorsPolicy, createCorsOptionsDelegate } from "./services/corsPolicy.js";
import { registerEventosRoutes } from "./domains/eventos/routes.js";
import { registerWebhooksRoutes } from "./webhooks/routes.js";
import { startFollowupWorker, pauseFollowupWorker, stopFollowupWorker } from "./followup/worker.js";
import { startRagWorker, pauseRagWorker, stopRagWorker } from "./rag/worker.js";
import { startSlackWorker, pauseSlackWorker, stopSlackWorker } from "./geracaoDigital/slackWorker.js";
import { startAutomationEngine, stopAutomationEngine } from "./followup/automationEngine.js";
import { closeFollowupQueue } from "./followup/queue.js";
import { closeRagQueue } from "./rag/queue.js";
import { closeSlackQueue } from "./geracaoDigital/slackQueue.js";
import { startDueDispatchScheduler, stopDueDispatchScheduler } from "./campaign/dueDispatchScheduler.js";
import { startEtapaAtrasadaScheduler, stopEtapaAtrasadaScheduler } from "./campaign/etapaAtrasadaFila.js";
import { startPrazoRespostaScheduler, stopPrazoRespostaScheduler } from "./campaign/prazoResposta.js";
import { startVigiaEtapaScheduler, stopVigiaEtapaScheduler } from "./campaign/vigiaEtapa.js";
import { stopTrelloSlackScheduler } from "./services/trelloSlackScheduler.js";
import { CAMINHO_WEBHOOK_AUTENTIQUE } from "./domains/geracaoDigitalContracts/webhookRoutes.js";
import { startAssinaturaScheduler, stopAssinaturaScheduler } from "./domains/geracaoDigitalContracts/assinaturaService.js";
import { startGdVigiaScheduler, stopGdVigiaScheduler } from "./services/gdVigiaScheduler.js";
import { startGdBriefingReminderScheduler, stopGdBriefingReminderScheduler } from "./services/gdBriefingReminderService.js";
import { startTrafficCollectorScheduler, stopTrafficCollectorScheduler } from "./traffic/collectorScheduler.js";
import { loadKnownLeadsColumns } from "./services/leadUpsert.js";
// getSegmentationCatalog, normalizeSegmentationCatalog, isFilterShape, normalizeFilters,
// leadMatchesSegmentation, buildDefaultSegmentationConfig, sanitizeSegmentationConfig ficaram
// sem consumidor em server.js apos a extracao do grupo D (Onda 3, Run E) -- import de
// ./segmentation.js removido; ./campaign/dispatch.js importa o que precisa diretamente.
import {
  normalizeTenantKey,
  leadsTableName,
  normalizeHttpUrl,
  getRequestId,
  maskPhoneForLog,
  getClientEnvSuffix,
  parseJsonEnvMap,
  resolveAuthorizedClientId,
} from "./services/tenant.js";
import {
  getZonedDateParts,
  getDateKey,
  getDateLabel,
  humanizeStatus,
  isQualifiedStatus,
  detectTemperature,
  parseLeadReferenceDate,
  buildDashboardPayload,
  computeRescueCandidates,
  leadMatchesCampaignSegmentation,
  isMissingSchemaError,
  optionalQuery,
  queryWithSchemaFallback,
  safePercent,
  average,
  hoursBetween,
  normalizeMetricValue,
  buildMetricDefinition,
  normalizeWonStatus,
  getLeadReferenceDate,
  buildRevenueOpsPayload,
  buildRevenueOpsFallbackPayload,
  parseCommercialIntelligenceFilters,
} from "./services/analytics.js";
import {
  LEADS_OUTLIER_STATUS_CONVERSA,
  LEADS_OUTLIER_TEMPERATURE,
  LEADS_OUTLIER_SPIN_FASE,
  LEADS_OUTLIER_DADOS_KEYS,
  MAX_LEADS_OUTLIER_BATCH,
  sanitizeLeadsOutlierDados,
  sanitizeLeadsOutlierBehaviorMeta,
  parseOptionalFiniteNumber,
  parseOptionalUuid,
  validateLeadsOutlierRecord,
  sanitizePhone,
  buildPhoneLookupVariants,
  normalizePhoneToWhatsAppChatId,
  normalizeWhatsAppChatId,
  getAuthorizedClientWhatsAppChatIds,
  getAuthorizedWhatsAppChatIdsForRequest,
  ensureAuthorizedWhatsAppChat,
  ensureAuthorizedWhatsAppPhone,
  parseCsvLine,
  parseCsvToRows,
  normalizeHeaderKey,
  pickRowValue,
  normalizeImportedLead,
  isImportedLeadEmpty,
  buildImportPreview,
} from "./services/leadImport.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  logCampaignDispatch,
  maskEvolutionInstance,
  getLeadClientEvolutionInstances,
  upsertLeadClientEvolutionInstance,
  provisionLeadClientEvolutionInstance,
  deleteLeadClientEvolutionInstance,
  parseEvolutionWebhookEndpoint,
  getSafeEvolutionEndpointLog,
  buildEvolutionAuthHeaders,
  extractEvolutionConnectionState,
  isEvolutionOpenState,
  checkEvolutionInstanceHealth,
} from "./services/evolution.js";
import {
  maskN8nSettings,
  getN8nOnboardingStatus,
  getLeadClientN8nSettingsStatus,
  getLeadClientN8nSettings,
  getLeadClientN8nSettingsMap,
  buildN8nSettingsPayload,
  upsertLeadClientN8nSettings,
  validateN8nInboundBearer,
} from "./services/n8nSettings.js";
import {
  MANAGED_CLAIM_KEYS,
  CLIENT_VIEW_KEYS,
  DEFAULT_CLIENT_VIEWS,
  INTERNAL_PAGE_KEYS,
  ACCESS_SCOPE_KEYS,
  APPROVAL_LEVEL_KEYS,
  ACCESS_PERMISSION_KEYS,
  ACCESS_PRESET_KEYS,
  ACCESS_PRESET_LABELS,
  FIXED_ADMIN_UIDS,
  FIXED_ADMIN_EMAILS,
  ACCESS_PRESET_DEFAULTS,
  SYSTEM_ACCESS_PROFILES,
  isFixedAdminIdentity,
  getPresetFallbackKey,
  normalizeRole,
  isValidManagedRoleInput,
  isValidManagedPresetInput,
  isValidManagedScopeInput,
  isValidManagedApprovalLevelInput,
  getDefaultPresetForRole,
  normalizeAccessPreset,
  getAccessPresetLabel,
  buildPresetDefaults,
  normalizeStringArray,
  normalizeScopeMode,
  normalizeApprovalLevel,
  normalizePermissions,
  normalizeAllowedViews,
  normalizeInternalPages,
  hasManagedAccessClaims,
  extractManagedAccessClaims,
  buildAccessProfile,
  mergeManagedClaims,
  buildManagedClaims,
  listAllFirebaseUsers,
  mapAdminUserRecord,
  ensureFirebaseUserAccessClaims,
  humanizeAccessProfileKey,
  normalizeAccessProfileRecord,
  buildSystemAccessProfiles,
  isMissingAccessProfilesTable,
  listAccessProfiles,
  findAccessProfileByKey,
  resolveRequestedAccessProfile,
  serializeAccessProfileRecord,
  syncUsersWithAccessProfile,
} from "./access/claims.js";
import {
  requireFirebaseAuth,
  requireInternalAccess,
  requireAdminAccess,
  requireUserManagementAccess,
  requireInternalPageAccess,
  requireAnyInternalPageAccess,
  requireAppViewAccess,
  requireCampaignDispatchAccess,
} from "./access/middlewares.js";
import {
  canManageGlobalNotifications,
  normalizeNotificationScopeValues,
  matchesNotificationClientScope,
  matchesNotificationInternalScope,
  isNotificationVisibleToAccess,
  filterNotificationsForAccess,
  getVisibleNotificationIds,
  ensureSharedRoutePageAccess,
} from "./access/notifications.js";
import {
  resolveEnvDispatchWebhookSettings,
  getSafeDispatchSettingsLog,
  logDirectDispatch,
  logCampaignReplyFlow,
  resolveEnvCampaignQualificationWebhookSettings,
  resolveDispatchWebhookSettings,
  resolveInboundDispatchSettings,
  resolveCampaignDispatchSettings,
} from "./campaign/settings.js";
import {
  getClientName,
  getSegmentationCatalogForClient,
  buildDispatchLeads,
  resolveCampaignPhonesForRow,
  buildCampaignWebhookPayload,
  insertCampaignDispatchLog,
  canCampaignBeDispatched,
  claimCampaignForDispatch,
  markCampaignDispatchFailed,
  executeCampaignDispatch,
  startNextCampaignLeadInQueue,
  extractCampaignProgress,
  mergeCampaignProgress,
  updateLeadImportItemCampaignProgress,
  updateLeadConversationState,
  toComparableCampaignTimestamp,
  normalizeCampaignPendingStepIndex,
  resolveMatchedImportItemForCampaign,
  findCampaignReplyMatches,
  markCampaignLeadWaitingReply,
  buildCampaignAutomationHeaders,
  callCampaignQualificationWebhook,
  continueCampaignLeadFromReply,
  maybeFinalizeCampaignAfterReply,
  hasCampaignLeadReplied,
} from "./campaign/dispatch.js";
import {
  DEFAULT_CAMPAIGN_RUNNER_INTERVAL_MS,
  CAMPAIGN_SCHEDULER_MAX_BATCH,
  getCampaignRunnerIntervalMs,
  shouldStartCampaignScheduler,
  runDueCampaignDispatches,
  tickCampaignScheduler,
  startCampaignScheduler,
  stopCampaignScheduler,
} from "./campaign/scheduler.js";
import { recoverOrphanDispatches } from "./campaign/orphanRecovery.js";
import { iniciarConferenciaDeClaimed } from "./campaign/claimedConference.js";
import { executarDesligamento } from "./services/shutdownCoordinator.js";
import { aguardarEnviosPararem, iniciarDesligamento } from "./services/shutdownSignal.js";
import { startChipDiarySampler } from "./services/chipDiary.js";
import { startAgentRecoverySweeper, stopAgentRecoverySweeper } from "./services/agentInboundRecovery.js";
import { drenarBuffersDoAgente } from "./chatbot-ai-engine.js";
import { drenarPedidosWandinha } from "./domains/goclaw/wandinhaConversa.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "..", ".env") });

// Identidade do build. Preenchida por ARG no Dockerfile (docker build --build-arg
// GIT_COMMIT=... BUILD_TIME=...), nunca por git em runtime: o .dockerignore exclui
// .git do contexto de proposito. "desconhecido" significa que a imagem foi
// construida sem passar os args — nesse caso o deploy nao e rastreavel.
// Identidade do que esta rodando.
//
// O carimbo por SHA falhou de tres jeitos: o Easypanel nao passa build-args; o ARG
// do Dockerfile tinha default "desconhecido", entao a env var SEMPRE existia com
// esse valor e vencia a precedencia; e o build-info.json era gerado antes do commit,
// gravando o commit anterior. build-info.json foi REMOVIDO — dois mecanismos
// meia-boca sao piores que um que funciona.
//
// codeHash e a peca que sempre funciona: hash do conteudo de src/, calculado no
// build (scripts/codehash.mjs --write) e reproduzivel na maquina com o mesmo script.
// Responde a pergunta real — "o que roda e igual ao que esta em main?".
//
// commit/builtAt continuam OPCIONAIS: aparecem so quando o painel passar os
// build-args. Valor vazio ou "desconhecido" e tratado como AUSENTE, e o campo some
// do /health em vez de mentir.
function valorPresente(bruto) {
  const valor = String(bruto ?? "").trim();
  if (!valor || valor.toLowerCase() === "desconhecido" || valor.toLowerCase() === "unknown") {
    return null;
  }
  return valor;
}

function lerCodeHash() {
  try {
    return readFileSync(join(__dirname, "..", "code-hash.txt"), "utf8").trim() || null;
  } catch {
    // Fora do container (dev local) o arquivo nao existe: calcular na hora e
    // barato e mantem o /health util em qualquer ambiente.
    try {
      return calcularCodeHash();
    } catch {
      return null;
    }
  }
}

export const BUILD_INFO = {
  codeHash: lerCodeHash(),
  commit: valorPresente(process.env.GIT_COMMIT) || valorPresente(process.env.SOURCE_COMMIT),
  builtAt: valorPresente(process.env.BUILD_TIME),
  startedAt: new Date().toISOString(),
};

const app = express();
// O webhook do Autentique é validado pelo corpo cru (HMAC): só para ele o corpo original é guardado.
app.use(express.json({
  limit: "15mb",
  verify: (req, _res, buf) => { if (req.originalUrl?.startsWith(CAMINHO_WEBHOOK_AUTENTIQUE)) req.rawBody = Buffer.from(buf); },
}));
const isProduction = process.env.NODE_ENV === "production";
// DEFAULT_CAMPAIGN_RUNNER_INTERVAL_MS e CAMPAIGN_SCHEDULER_MAX_BATCH: movidos para
// ./campaign/scheduler.js (Onda 3, Run E) e reimportados acima.
// DEFAULT_REQUEST_TIMEOUT_MS: movido para ./services/evolution.js (Onda 3, Run D) e reimportado
// por ./campaign/dispatch.js (usado por callCampaignQualificationWebhook).

/** Trim and strip trailing slashes so env typos still match the browser Origin header. */
function normalizeCorsOrigin(value) {
  if (value == null || typeof value !== "string") return "";
  const t = value.trim();
  if (!t) return "";
  return t.replace(/\/+$/u, "");
}

const rawCorsOrigins = (process.env.CORS_ORIGINS || "*")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

const hasWildcard = rawCorsOrigins.includes("*");
// Non-production: allow any browser origin (Vite port is 8080 in frontend/vite.config.ts; list in CORS_ORIGINS still applies in production).
const allowAnyCorsOrigin = !isProduction;

// In production, strip wildcard so only explicit origins are accepted.
let corsOrigins = isProduction ? rawCorsOrigins.filter((o) => o !== "*") : [...rawCorsOrigins];

// Single-origin helper for EasyPanel: set FRONTEND_ORIGIN=https://your-app.vercel.app (merged into allowed list).
const frontendOriginExtra = (process.env.FRONTEND_ORIGIN || "").trim();
if (frontendOriginExtra && !corsOrigins.includes(frontendOriginExtra)) {
  corsOrigins.push(frontendOriginExtra);
}

corsOrigins = [...new Set(corsOrigins.map(normalizeCorsOrigin).filter(Boolean))];

// If production ends up with zero origins (e.g. only "*" was set, or env not injected), every browser call would fail CORS.
// Allow any Origin in that case so the API stays usable; log loudly so operators fix CORS_ORIGINS / FRONTEND_ORIGIN.
const corsAllowAnyOriginBecauseListEmpty = isProduction && corsOrigins.length === 0;

if (isProduction && hasWildcard) {
  console.warn(
    "[security] CORS_ORIGINS contains '*' in production. Wildcard will be ignored; only explicit origins are allowed."
  );
}

if (corsAllowAnyOriginBecauseListEmpty) {
  console.error(
    "[cors] Production with no explicit browser origins after parsing CORS_ORIGINS / FRONTEND_ORIGIN. " +
      "Allowing any Origin until you set real SPA URLs (insecure — fix EasyPanel env)."
  );
}

if (isProduction && corsOrigins.length > 0) {
  console.info("[cors] Allowed browser origins:", corsOrigins.join(", "));
}

// A MESMA lista passa a valer para as respostas de erro (sendError, em
// services/httpInfra.js). Antes so o middleware cors() a enxergava.
configureCorsPolicy({
  allowAny: allowAnyCorsOrigin || corsAllowAnyOriginBecauseListEmpty,
  origens: corsOrigins,
});

// sendError: movido para ./services/httpInfra.js (Onda 3, Run A).

/** When true, INTERNAL_ERROR responses include a short `details` payload (for staging / temporary prod debugging). */
// shouldExposeInternalErrorDetails: movido para ./services/httpInfra.js (Onda 3, Run A).

/** Safe diagnostic object for 500 handlers (no stack traces unless non-production). */
// internalErrorPayloadDetails: movido para ./services/httpInfra.js (Onda 3, Run A).

app.use(
  cors(
    createCorsOptionsDelegate({
      allowAny: allowAnyCorsOrigin || corsAllowAnyOriginBecauseListEmpty,
      corsOrigins,
    })
  )
);
// callback(null, false) em vez de throw: tratado em createCorsOptionsDelegate (services/corsPolicy.js)

// Inicialização do pool Postgres/cliente Supabase legado (movida para
// ./services/database.js). Chamada aqui, na mesma posição relativa do bloco
// original, para preservar a ordem de inicialização (depois de dotenv.config()).
initDatabase({ isProduction });
// _evolutionInstancesSchemaEnsured: virou estado privado de ./services/evolution.js (Onda 3, Run D).
// SIGTERM/SIGINT são tratados por gracefulShutdown (fecha HTTP + pool + exit), definido
// junto ao app.listen — não registrar handlers de sinal aqui para não duplicar.

// Inicialização do Firebase Admin (movida para ./services/firebase.js).
// Chamada aqui, na mesma posição relativa do bloco original.
initFirebase();

// ensureDb: movido para ./services/httpInfra.js (Onda 3, Run A).

// MANAGED_CLAIM_KEYS...SYSTEM_ACCESS_PROFILES, isFixedAdminIdentity, getPresetFallbackKey,
// normalizeRole, isValidManaged*, getDefaultPresetForRole, normalizeAccessPreset,
// getAccessPresetLabel, buildPresetDefaults, normalizeStringArray, normalizeScopeMode,
// normalizeApprovalLevel, normalizePermissions, normalizeAllowedViews, normalizeInternalPages,
// hasManagedAccessClaims, extractManagedAccessClaims, buildAccessProfile foram movidos para
// ./access/claims.js (Onda 3, Run B).
//
// requireFirebaseAuth, requireInternalAccess, requireAdminAccess, requireUserManagementAccess,
// requireInternalPageAccess, requireAnyInternalPageAccess, requireAppViewAccess foram movidos
// para ./access/middlewares.js (Onda 3, Run B).
//
// canManageGlobalNotifications, normalizeNotificationScopeValues, matchesNotificationClientScope,
// matchesNotificationInternalScope, isNotificationVisibleToAccess, filterNotificationsForAccess,
// getVisibleNotificationIds, ensureSharedRoutePageAccess foram movidos para
// ./access/notifications.js (Onda 3, Run B, versões do server — divergem de notificationScope.js).

// normalizeString: ver ./textNormalize.js (Onda 3, Run A).

// normalizeTenantKey, leadsTableName, normalizeHttpUrl, getRequestId, maskPhoneForLog,
// getClientEnvSuffix e parseJsonEnvMap foram movidos para ./services/tenant.js (Onda 3, Run A).

// Grupo D (campaign engine) foi extraido para src/campaign/{settings,dispatch,scheduler}.js
// (Onda 3, Run E) e reimportado no topo deste arquivo:
//   - resolveEnvDispatchWebhookSettings, getSafeDispatchSettingsLog, logDirectDispatch,
//     logCampaignReplyFlow, resolveEnvCampaignQualificationWebhookSettings,
//     resolveDispatchWebhookSettings, resolveCampaignDispatchSettings -> ./campaign/settings.js
//   - getClientName, getSegmentationCatalogForClient, buildDispatchLeads,
//     resolveCampaignPhonesForRow, buildCampaignWebhookPayload, insertCampaignDispatchLog,
//     canCampaignBeDispatched, claimCampaignForDispatch, markCampaignDispatchFailed,
//     executeCampaignDispatch, startNextCampaignLeadInQueue, extractCampaignProgress,
//     mergeCampaignProgress, updateLeadImportItemCampaignProgress, updateLeadConversationState,
//     toComparableCampaignTimestamp, normalizeCampaignPendingStepIndex,
//     resolveMatchedImportItemForCampaign, findCampaignReplyMatches, markCampaignLeadWaitingReply,
//     buildCampaignAutomationHeaders, callCampaignQualificationWebhook,
//     continueCampaignLeadFromReply, maybeFinalizeCampaignAfterReply, hasCampaignLeadReplied
//     -> ./campaign/dispatch.js (dispatch.js fundiu os grupos dispatch+reply do mapa original:
//        ha ciclo real de chamadas entre os dois, ver nota no topo do arquivo)
//   - getCampaignRunnerIntervalMs, shouldStartCampaignScheduler, runDueCampaignDispatches,
//     tickCampaignScheduler, startCampaignScheduler, DEFAULT_CAMPAIGN_RUNNER_INTERVAL_MS,
//     CAMPAIGN_SCHEDULER_MAX_BATCH -> ./campaign/scheduler.js (campaignSchedulerRunning virou
//     estado privado do modulo -- removido do routeDeps bag, zero consumidores confirmados)
//
// resolveAuthorizedClientId (fisicamente no meio deste bloco na revisao 0ae005a) foi movido
// para ./services/tenant.js (Onda 3, Run E) e reimportado no topo deste arquivo.

/** Keep /health fast so Docker HEALTHCHECK does not kill the container when Postgres is slow or unreachable. */
// getHealthPostgresPingBudgetMs: movido para ./services/httpInfra.js (Onda 3, Run A).

// postgresHealthPing: movido para ./services/httpInfra.js (Onda 3, Run A).


Object.assign(routeDeps, {
  ACCESS_PERMISSION_KEYS,
  ACCESS_PRESET_DEFAULTS,
  ACCESS_PRESET_KEYS,
  ACCESS_PRESET_LABELS,
  ACCESS_SCOPE_KEYS,
  APPROVAL_LEVEL_KEYS,
  CAMPAIGN_SCHEDULER_MAX_BATCH,
  CLIENT_VIEW_KEYS,
  DEFAULT_CAMPAIGN_RUNNER_INTERVAL_MS,
  DEFAULT_CLIENT_VIEWS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  FIXED_ADMIN_EMAILS,
  FIXED_ADMIN_UIDS,
  INTERNAL_PAGE_KEYS,
  LEADS_OUTLIER_DADOS_KEYS,
  LEADS_OUTLIER_SPIN_FASE,
  LEADS_OUTLIER_STATUS_CONVERSA,
  LEADS_OUTLIER_TEMPERATURE,
  MANAGED_CLAIM_KEYS,
  MAX_LEADS_OUTLIER_BATCH,
  SYSTEM_ACCESS_PROFILES,
  __dirname,
  allowAnyCorsOrigin,
  average,
  buildAccessProfile,
  buildCampaignAutomationHeaders,
  buildCampaignWebhookPayload,
  buildDashboardPayload,
  buildDispatchLeads,
  buildEvolutionAuthHeaders,
  buildImportPreview,
  buildManagedClaims,
  buildMetricDefinition,
  buildN8nSettingsPayload,
  buildPhoneLookupVariants,
  buildPresetDefaults,
  buildRevenueOpsFallbackPayload,
  buildRevenueOpsPayload,
  buildSystemAccessProfiles,
  callCampaignQualificationWebhook,
  canCampaignBeDispatched,
  canManageGlobalNotifications,
  checkEvolutionInstanceHealth,
  claimCampaignForDispatch,
  computeRescueCandidates,
  continueCampaignLeadFromReply,
  corsAllowAnyOriginBecauseListEmpty,
  corsOrigins,
  dataSource,
  databaseUrl,
  dbDriverEnv,
  detectTemperature,
  ensureAuthorizedWhatsAppChat,
  ensureAuthorizedWhatsAppPhone,
  ensureDb,
  ensureFirebaseUserAccessClaims,
  ensureSharedRoutePageAccess,
  executeCampaignDispatch,
  extractCampaignProgress,
  extractEvolutionConnectionState,
  extractManagedAccessClaims,
  filterNotificationsForAccess,
  findAccessProfileByKey,
  findCampaignReplyMatches,
  firebaseConfig,
  firebaseReady,
  frontendOriginExtra,
  getAccessPresetLabel,
  getAuthorizedClientWhatsAppChatIds,
  getAuthorizedWhatsAppChatIdsForRequest,
  getCampaignRunnerIntervalMs,
  getClientEnvSuffix,
  getClientName,
  getDatabaseHostForLogging,
  getDateKey,
  getDateLabel,
  getDefaultPresetForRole,
  getHealthPostgresPingBudgetMs,
  getLeadClientN8nSettings,
  getLeadClientN8nSettingsMap,
  getLeadClientN8nSettingsStatus,
  getLeadClientEvolutionInstances,
  getLeadReferenceDate,
  getN8nOnboardingStatus,
  getNormalizedField,
  getPresetFallbackKey,
  getRequestBearerToken,
  getRequestId,
  getSafeDispatchSettingsLog,
  getSafeEvolutionEndpointLog,
  getVisibleNotificationIds,
  getZonedDateParts,
  hasCampaignLeadReplied,
  hasManagedAccessClaims,
  hasWildcard,
  hoursBetween,
  humanizeAccessProfileKey,
  humanizeStatus,
  insertCampaignDispatchLog,
  internalErrorPayloadDetails,
  isDuplicateKeyError,
  isEvolutionOpenState,
  isFixedAdminIdentity,
  isImportedLeadEmpty,
  isLikelyIpv4Host,
  isMaskedSecretPlaceholder,
  isMissingAccessProfilesTable,
  isMissingSchemaError,
  isNotificationVisibleToAccess,
  isProduction,
  isQualifiedStatus,
  isValidBase64,
  isValidManagedApprovalLevelInput,
  isValidManagedPresetInput,
  isValidManagedRoleInput,
  isValidManagedScopeInput,
  leadMatchesCampaignSegmentation,
  listAccessProfiles,
  listAllFirebaseUsers,
  logCampaignDispatch,
  logCampaignReplyFlow,
  logDirectDispatch,
  mapAdminUserRecord,
  markCampaignDispatchFailed,
  markCampaignLeadWaitingReply,
  maskN8nSettings,
  maskEvolutionInstance,
  maskPhoneForLog,
  matchesNotificationClientScope,
  matchesNotificationInternalScope,
  maybeFinalizeCampaignAfterReply,
  mergeCampaignProgress,
  mergeManagedClaims,
  normalizeAccessPreset,
  normalizeAccessProfileRecord,
  normalizeAllowedViews,
  normalizeApprovalLevel,
  normalizeBool,
  normalizeCampaignPendingStepIndex,
  normalizeCorsOrigin,
  normalizeHeaderKey,
  normalizeHttpUrl,
  normalizeImportedLead,
  normalizeInternalPages,
  normalizeIsoDate,
  normalizeLooseText,
  normalizeMetricValue,
  normalizeNotificationScopeValues,
  normalizePermissions,
  normalizePhoneToWhatsAppChatId,
  normalizeRole,
  normalizeScopeMode,
  leadsTableName,
  normalizeString,
  normalizeStringArray,
  normalizeTenantKey,
  normalizeWhatsAppChatId,
  normalizeWonStatus,
  optionalQuery,
  parseCommercialIntelligenceFilters,
  parseCsvLine,
  parseCsvToRows,
  parseEvolutionWebhookEndpoint,
  parseJsonEnvMap,
  parseLeadReferenceDate,
  parseMoneyLikeValue,
  parseOptionalFiniteNumber,
  parseOptionalUuid,
  pgDatabasePool,
  pickRowValue,
  postgresHealthPing,
  queryWithSchemaFallback,
  rawCorsOrigins,
  requireAdminAccess,
  requireAnyInternalPageAccess,
  requireAppViewAccess,
  requireCampaignDispatchAccess,
  requireFirebaseAuth,
  requireInternalAccess,
  requireInternalPageAccess,
  requireUserManagementAccess,
  resolveAuthorizedClientId,
  resolveCampaignDispatchSettings,
  resolveCampaignPhonesForRow,
  resolveDispatchWebhookSettings,
  resolveInboundDispatchSettings,
  resolveEnvCampaignQualificationWebhookSettings,
  resolveEnvDispatchWebhookSettings,
  resolveMatchedImportItemForCampaign,
  resolveRequestedAccessProfile,
  runDueCampaignDispatches,
  safePercent,
  sanitizeLeadsOutlierBehaviorMeta,
  sanitizeLeadsOutlierDados,
  sanitizePhone,
  sendError,
  serializeAccessProfileRecord,
  shouldExposeInternalErrorDetails,
  shouldStartCampaignScheduler,
  shutdownPgPool,
  startCampaignScheduler,
  startNextCampaignLeadInQueue,
  supabase,
  supabaseServiceRoleKey,
  supabaseUrl,
  syncUsersWithAccessProfile,
  tickCampaignScheduler,
  toComparableCampaignTimestamp,
  updateLeadConversationState,
  updateLeadImportItemCampaignProgress,
  upsertLeadClientN8nSettings,
  upsertLeadClientEvolutionInstance,
  provisionLeadClientEvolutionInstance,
  deleteLeadClientEvolutionInstance,
  useDirectPostgres,
  validateLeadsOutlierRecord,
  validateN8nInboundBearer,
});
const domainRoutes = registerAllDomainRoutes(app);
registerWebhooksRoutes(app);

app.use((error, req, res, _next) => {
  if (error?.type === "entity.too.large" || error?.status === 413) {
    sendError(res, 413, "PAYLOAD_TOO_LARGE", "Request payload exceeds 15MB limit");
    return;
  }

  if (error?.message?.startsWith("Origin not allowed:")) {
    sendError(res, 403, "CORS_FORBIDDEN_ORIGIN", "Origin not allowed", error.message);
    return;
  }

  console.error("unhandled express error:", req?.method, req?.originalUrl || req?.url, error);
  sendError(res, 500, "INTERNAL_ERROR", "Internal server error", internalErrorPayloadDetails(error));
});

const port = Number.parseInt(process.env.PORT || "3001", 10);

// Config do retry de bind (porta temporariamente ocupada após restart — janela em que
// o processo anterior ainda está liberando :PORT). Ajustável por env.
const LISTEN_RETRY_MAX = Number.parseInt(process.env.LISTEN_RETRY_MAX || "3", 10);
const LISTEN_RETRY_DELAY_MS = Number.parseInt(process.env.LISTEN_RETRY_DELAY_MS || "3000", 10);
// Tempo máximo para o shutdown gracioso antes de forçar a saída (libera a porta).
const SHUTDOWN_FORCE_MS = Number.parseInt(process.env.SHUTDOWN_FORCE_MS || "10000", 10);

let httpServer = null;

function startBackgroundServices() {
  startCampaignScheduler();
  // Agendador dos lotes (tick de 30 s): até 25/11/2026 nascia como efeito colateral do registro das rotas de campanha.
  startDueDispatchScheduler({
    runDueIndependentDispatches: domainRoutes.campaigns.runDueIndependentDispatches,
    pgDatabasePool,
  });
  // Fila da etapa de campanha que chegou atrasada (campaign/etapaAtrasadaFila.js): sai aos poucos, na janela.
  startEtapaAtrasadaScheduler({ pool: pgDatabasePool });
  // Prazo "sem resposta em N dias" da Jornada (campaign/prazoResposta.js): lembrete na janela, pausada segura.
  startPrazoRespostaScheduler({ pool: pgDatabasePool });
  // Vigia da etapa (campaign/vigiaEtapa.js): lead respondeu e a próxima etapa não saiu em 15 min -> aviso no WhatsApp.
  startVigiaEtapaScheduler({ pool: pgDatabasePool });
  // Relatório diário do Trello (09h00 e 18h00) segue desarmado desde 24/11/2026 para economia de tokens:
  // sai só sob demanda, quando pedido à Heloísa.
  // Tião (Vigia de Prazos GD) religado em 30/11/2026 com o "pode" do Conrado: 09h00 e 18h00, dias úteis,
  // só avisa a equipe (Slack + GD_VIGIA_WHATSAPP_NUMBERS) e respeita GD_VIGIA_SCHEDULE_ENABLED.
  // Não gasta IA quando GOCLAW_GATEWAY_TOKEN não está no ambiente (usa o resumo fixo).
  console.log("[daily-reports] Relatório Trello 09h00/18h00 DESARMADO (sob demanda). Tião (Vigia GD) segue GD_VIGIA_SCHEDULE_ENABLED.");
  startGdVigiaScheduler();
  startGdBriefingReminderScheduler();
  startTrafficCollectorScheduler();
  // Confere no Autentique os contratos GD enviados (GD_ASSINATURA_MODO; desligada por padrão).
  startAssinaturaScheduler();
  // Diário do chip (services/chipDiary.js): lê na Evolution a última queda de cada chip e grava em
  // evolution_instance_events. CHIP_DIARY_DISABLED=1 desliga sem deploy de código.
  if (pgDatabasePool && process.env.CHIP_DIARY_DISABLED !== "1") {
    startChipDiarySampler({ pool: pgDatabasePool });
  }
  // Varredura de mensagens de lead sem resposta do agente (restart no meio do buffer ou da IA). No boot e a cada minuto.
  // AGENT_ORPHAN_SWEEP_DISABLED=1 desliga sem deploy de código.
  if (pgDatabasePool && process.env.AGENT_ORPHAN_SWEEP_DISABLED !== "1") {
    startAgentRecoverySweeper({ pool: pgDatabasePool });
  }
  if (supabase) {
    setSupabaseClient(supabase);
  }
  initializeRedisChat().catch((error) => {
    console.error("hardcoded-chatbot redis init error:", error);
  });
  whatsappSessionManager.restorePersistedSession().catch((error) => {
    console.error("whatsapp startup restore error:", error);
  });
  // BullMQ worker do módulo de follow-up e gd-slack
  if (process.env.REDIS_URL || process.env.REDIS_HOST) {
    startFollowupWorker();
    startRagWorker();
    startSlackWorker();
  } else {
    console.warn("[workers] REDIS_URL/REDIS_HOST não configurado — workers não iniciados.");
  }

  // Pré-carrega no boot as colunas reais de public.leads a partir do information_schema
  if (pgDatabasePool) {
    loadKnownLeadsColumns(pgDatabasePool).catch((error) => {
      console.warn("[server] aviso ao pré-carregar colunas de public.leads no boot:", error?.message || error);
    });
  }
}

// (A) Sobe o HTTP com handler de 'error'. EADDRINUSE → retry curto e limitado (cobre a
// janela transitória do restart em que a instância anterior ainda segura a porta);
// se persistir, exit(1) controlado (deixa o orquestrador reiniciar limpo, sem crash
// não tratado). Qualquer outro erro de listen → loga e exit(1).
function listenWithRetry(attempt = 1) {
  const server = app.listen(port, () => {
    httpServer = server;
    console.log(`VexoApi listening on port ${port}`);
    // Carimbo do build. codeHash e a impressao digital de src/ — compare com
    // `npm run codehash --prefix backend` para saber se o deploy pegou o codigo
    // atual. Campo nulo nao e impresso: "desconhecido" no log foi o que escondeu
    // um deploy desatualizado por varias rodadas.
    console.log(
      "[build]",
      JSON.stringify(Object.fromEntries(Object.entries(BUILD_INFO).filter(([, v]) => v !== null)))
    );
    startBackgroundServices();
  });

  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE") {
      if (attempt < LISTEN_RETRY_MAX) {
        console.warn(
          `[server] porta ${port} ocupada (EADDRINUSE) — tentativa ${attempt}/${LISTEN_RETRY_MAX}; novo retry em ${LISTEN_RETRY_DELAY_MS}ms`
        );
        setTimeout(() => listenWithRetry(attempt + 1), LISTEN_RETRY_DELAY_MS);
        return;
      }
      console.error(
        `[server] porta ${port} ainda ocupada após ${LISTEN_RETRY_MAX} tentativas — encerrando para o orquestrador reiniciar.`
      );
      process.exit(1);
    }
    console.error("[server] erro fatal no listen:", err);
    process.exit(1);
  });
}

// (B) Shutdown gracioso ordenado (services/shutdownCoordinator.js, 21/11/2026):
// 0. Flag de desligamento: o motor de campanha não pega lead nem passo novo; o /health responde "desligando"
// 1. Parar de aceitar trabalho novo (schedulers, crons, workers BullMQ pausados)
// 2+3. Em paralelo, até 5 s: o passo em voo do lote termina e é registrado; o agente de IA drena
// 4. Fechar o HTTP (até 1,5 s para requisições em voo)
// 5. Fechar workers BullMQ, filas BullMQ, Redis e, por último, o pool Postgres; sair com código 0
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  const shutdownStart = Date.now();
  console.log(`[server] ${signal} recebido — iniciando shutdown gracioso...`);

  const forceTimer = setTimeout(() => {
    const elapsed = Date.now() - shutdownStart;
    console.error(`[server] shutdown excedeu ${SHUTDOWN_FORCE_MS}ms (${elapsed}ms decorridos) — forçando saída.`);
    process.exit(0);
  }, SHUTDOWN_FORCE_MS);
  forceTimer.unref();

  try {
    // Ordem e prazos em services/shutdownCoordinator.js (21/11/2026): o passo em voo do lote termina e é registrado
    // ANTES de o pool fechar; o /health responde "desligando" enquanto isso.
    const resultado = await executarDesligamento({
      // ── ETAPA 0: flag de desligamento (motor não pega lead nem passo novo; pausas acordam; /health "desligando")
      iniciar: iniciarDesligamento,
      // ── ETAPA 1: parar de aceitar trabalho novo
      pararAgendadores: async () => {
        stopCampaignScheduler();
        stopDueDispatchScheduler();
        stopEtapaAtrasadaScheduler();
        stopPrazoRespostaScheduler();
        stopVigiaEtapaScheduler();
        stopAutomationEngine();
        stopAgentRecoverySweeper();
        await Promise.allSettled([pauseFollowupWorker(), pauseRagWorker(), pauseSlackWorker()]);
        console.log(`[server] [etapa 1] novos trabalhos pausados e schedulers encerrados (${Date.now() - shutdownStart}ms).`);
      },
      // ── ETAPA 2 (em paralelo com a 3): passo em voo do lote termina e é registrado
      aguardarEnvios: (prazoMs) => aguardarEnviosPararem(prazoMs),
      // ── ETAPA 3 (em paralelo com a 2): agente de IA adianta o buffer e espera as respostas em andamento
      // Antes o buffer (3 s) e a chamada da IA morriam com o processo (Container LED, 17/11/2026). O que não couber no
      // prazo a varredura de órfãs pega depois do boot.
      drenarAgente: async (prazoMs) => {
        const [drenagem, wandinha] = await Promise.all([drenarBuffersDoAgente({ timeoutMs: prazoMs }), drenarPedidosWandinha(prazoMs)]);
        if (wandinha.emAndamento > 0) console.log(`[server] [etapa 3] Wandinha: ${wandinha.emAndamento} pedido(s) em andamento, terminou no prazo: ${wandinha.terminou}.`);
        console.log(`[server] [etapa 3] agente: ${drenagem.buffers} buffer(s) adiantado(s), ${drenagem.emAndamento} resposta(s) em andamento, terminou no prazo: ${drenagem.terminou}.`);
        return drenagem.terminou && wandinha.terminou;
      },
      // ── ETAPA 4: fechar o HTTP (o /health respondeu "desligando" até aqui)
      fecharHttp: async (prazoMs) => {
        if (!httpServer) return;
        const t2 = Date.now();
        if (typeof httpServer.closeIdleConnections === "function") httpServer.closeIdleConnections();
        await new Promise((resolve) => {
          let isDone = false;
          const done = () => {
            if (!isDone) {
              isDone = true;
              console.log(`[server] HTTP server fechado (porta liberada) (${Date.now() - t2}ms).`);
              resolve();
            }
          };
          const inFlightTimeout = setTimeout(() => {
            if (!isDone) {
              console.warn(`[server] [etapa 4] prazo de requisições em voo esgotado (${Date.now() - t2}ms) — encerrando sockets restantes.`);
              if (typeof httpServer.closeAllConnections === "function") httpServer.closeAllConnections();
            }
          }, prazoMs);
          inFlightTimeout.unref();
          httpServer.close((err) => {
            clearTimeout(inFlightTimeout);
            if (err) console.error("[server] erro ao fechar HTTP server:", err.message || err);
            done();
          });
        });
      },
      // ── ETAPA 5: workers BullMQ, filas, Redis e, por último, o pool Postgres
      fecharInfra: async () => {
        stopTrelloSlackScheduler();
        stopGdVigiaScheduler();
        stopAssinaturaScheduler();
        stopGdBriefingReminderScheduler();
        stopTrafficCollectorScheduler();
        await Promise.allSettled([stopFollowupWorker(), stopRagWorker(), stopSlackWorker()]);
        await Promise.allSettled([closeFollowupQueue(), closeRagQueue(), closeSlackQueue()]);
        await Promise.allSettled([closeRedisChat()]);
        await shutdownPgPool();
        console.log(`[server] [etapa 5] workers, filas, Redis e pool Postgres encerrados (${Date.now() - shutdownStart}ms).`);
      },
    });

    clearTimeout(forceTimer);
    console.log(`[server] shutdown concluído em ${Date.now() - shutdownStart}ms`, resultado.etapas, { enviosPararam: resultado.enviosPararam });
    process.exit(0);
  } catch (fatalErr) {
    console.error("[server] erro fatal durante shutdown gracioso:", fatalErr?.message || fatalErr);
    clearTimeout(forceTimer);
    process.exit(0);
  }
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

// (C) Nunca mais ficar cego: loga o erro completo de uncaughtException/unhandledRejection.
// Em uncaughtException, o processo está em estado indefinido → loga e sai (1) para reinício
// limpo (em vez do throw silencioso que matava sem rastro).
process.on("unhandledRejection", (reason) => {
  console.error("[server] unhandledRejection:", reason instanceof Error ? reason.stack || reason.message : reason);
});
process.on("uncaughtException", (err) => {
  console.error("[server] uncaughtException:", err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});

// Rodar migrations e recuperação de lotes órfãos antes de subir o servidor
// Os runs 'claimed' que o reinício deixou sem desfecho são conferidos DEPOIS do listen (campaign/claimedConference.js):
// a conferência espera 10 s pelo eco de um envio em voo, e o /health responde desde já. Sem await, de propósito.
let lotesComClaimedParaConferir = [];
runMigrations(pgDatabasePool)
  .then(() => recoverOrphanDispatches(pgDatabasePool))
  .then((recuperacao) => {
    lotesComClaimedParaConferir = Array.isArray(recuperacao?.claimedParaConferir) ? recuperacao.claimedParaConferir : [];
  })
  .catch((err) => {
    console.error("[server] erro na inicialização/recuperação de lotes órfãos:", err?.message || err);
  })
  .finally(() => {
    listenWithRetry();
    if (lotesComClaimedParaConferir.length > 0) {
      iniciarConferenciaDeClaimed(pgDatabasePool, lotesComClaimedParaConferir);
    }
  });
