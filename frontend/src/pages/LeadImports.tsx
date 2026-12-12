import { planBatchTimes } from "@/lib/batchSchedule";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useLocalStorage } from "../hooks/useLocalStorage";
import type { RecurrenceEndType, RecurrencePattern } from "@/lib/campaignRecurrence";
import {
  Building2,
  ChevronLeft,
  Database,
  ChevronRight,
  FileSpreadsheet,
  History,
  Loader2,
  Megaphone,
  Trash2,
  Eye,
  Zap,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/contexts/AuthContext";
import { fetchApi, readApiErrorMessage } from "@/lib/api";
import { fetchCampaignAudience, fetchLeadIds, type LeadRequest } from "@/lib/leads/leadListApi";
import { MassDeleteDialog } from "@/components/leads/MassDeleteDialog";
import { canMassDeleteLeads } from "@/lib/leadMassDelete";
import { useOptionalCrmClient } from "@/hooks/useCrmClient";
import {
  ALL_IMPORTS_VALUE,
  CRM_BASE_VALUE,
  useCreateLeadImport,
  useLeadImports,
  useLeadImportItems,
  useLeadCustomFields,
  type LeadImportItem,
  type LeadImportPreviewItem,
} from "@/hooks/useLeadImports";
import {
  saveCampaignWithSelfHeal,
  useCampanhas,
  useCampaignAiStatus,
  useCreateCampaign,
  useDeleteCampaign,
  useCampaignDispatchBulkAction,
  useGenerateCampaignTemplateVariants,
  useUpdateCampaign,
  useCampaignDispatches,
  useCreateDispatch,
  useDeleteDispatch,
  useTriggerDispatch,
  useUpdateDispatch,
  useAllDispatches,
  useCampaignRecipients,
  useJornadaContagem,
  type Campaign,
  type CampaignDispatch,
  type CampaignStatus,
  type CampaignDispatchOptions,
  type CampaignImageAsset,
  type CampaignSequenceStep,
  type CampaignAudienceCriteria,
  type MagicCampaignResult,
} from "@/hooks/useCampanhas";
import { DispatchRecipientsDialog } from "./LeadImports/DispatchRecipientsDialog";
import { DuplicateDispatchWarningDialog } from "./LeadImports/DuplicateDispatchWarningDialog";
import { SavedSheetsCards } from "./LeadImports/SavedSheetsCards";
import {
  useConsultantSchedules,
  useCreateConsultantSchedule,
  useUpdateConsultantSchedule,
  useDeleteConsultantSchedule,
} from "@/hooks/useConsultantSchedules";
import { PageShell } from "@/components/PageShell";
import { ErrorMessage } from "@/components/ErrorMessage";
import { UpsellCard } from "@/components/UpsellCard";
import { hasFeatureUnlocked } from "@/lib/planTier";
import { cn } from "@/lib/utils";
import { useCampaignPrompts, useSaveCampaignPrompt } from "@/hooks/useCampaignPrompts";
import { toast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { API_BASE_URL } from "@/lib/api";
import { pendingDispatchesForUpdate, planAfterCampaignSave, resolveEffectiveTrigger } from "@/lib/campaignSaveActions";
import { PendingDispatchesUpdateDialog } from "@/components/campaigns/PendingDispatchesUpdateDialog";
import { useOutsideSendWindowConfirm } from "@/components/campaigns/OutsideSendWindowDialog";
import { useRepeatContactsGuard, type RepeatCheckOutcome } from "@/components/campaigns/RepeatContactsDialog";
import { triggerDispatchWithWindowConfirm, type DispatchTriggerOutcome } from "@/lib/dispatchTrigger";
import {
  campaignLocalDateTimeToUtcIso,
  campaignUtcIsoToLocalDateTime,
  createCampaignStep,
  makeCampaignStepId,
  detectSpreadsheetColumns,
  getLeadField,
  normalizeCampaignSequence,
  parseSpreadsheetFile,
  proposeColumnMappings,
  validateColumnMappings,
  findMatchingRememberedMapping,
  applyColumnMappingsToRow,
  auditMessageVariablesAgainstLeads,
  extractCustomFieldsFromRows,
  getCommonCustomFields,
  getMissingFieldCount,
  evaluateLeadFilterRule,
  type CustomFieldDefinition,
  type ColumnMappingItem,
  type FilterRule,
  type StepActionButton,
} from "@/lib/leadImports/spreadsheet";
import { isScheduledDateInPast } from "@/lib/campaignScheduleValidation";
import { buildDispatchRequestBody, resolveDispatchChipIds, withResolvedDispatchChips } from "@/lib/campaignDispatchRequest";

import { LeadSourceStep, type PhoneAuditStats } from "./LeadImports/LeadSourceStep";
import { classifyPhoneAudit } from "@/lib/leadImports/phoneAudit";
import { ImportBatchError, ImportFileMismatchError, type ImportProgress } from "@/lib/leadImports/batchedImport";
import { describeImportProgress, isImportIncomplete } from "@/lib/leadImports/importStatus";
import { ImportProgressBanner } from "./LeadImports/ImportProgressBanner";
import { MessageSequenceStep } from "./LeadImports/MessageSequenceStep";
import { SchedulingStep } from "./LeadImports/SchedulingStep";
import { DispatchVolumeNotice } from "./LeadImports/DispatchVolumeNotice";
import { parseDispatchCap } from "@/lib/leadImports/dispatchVolume";
import { JourneyBuilder, type JourneyNode } from "./LeadImports/JourneyBuilder";
import { dropHiddenReply, makeOptionId, remapBranchTargets, setOptionRoute, setReplyTimeout, syncStepReply, type BranchRoute } from "@/lib/journey";
import { CampaignHub } from "./LeadImports/CampaignHub";
import { DispatchCampaignTracker } from "./LeadImports/DispatchCampaignTracker";
import { LeadImportAuditReport } from "./LeadImports/LeadImportAuditReport";
import { ImportViewerDialog } from "./LeadImports/ImportViewerDialog";
import { DispatchPromptDialog } from "./LeadImports/DispatchPromptDialog";
import { MagicCreatorModal } from "@/components/campaigns/MagicCreatorModal";
import { VexCampaignButton, VexCriador } from "@/components/campaigns/vex/VexCriador";
import { conversar as conversarComVex, criarRascunhosVex, lerTagsVex, registrarEventoVex } from "@/components/campaigns/vex/vexApi";
import { MOSTRAR_CRIAR_COM_IA } from "@/lib/featureFlags";
import { LEAD_INTERVAL_DEFAULT_MAX_SECONDS, LEAD_INTERVAL_DEFAULT_MIN_SECONDS, validateLeadInterval, withLeadIntervalDefaults } from "@/lib/leadInterval";
import { baixarCsvDoServidorComoXlsx, nomeArquivoSeguro } from "@/lib/planilha";

type SheetTab = "campanha" | "enviadas" | "agendamentos" | "relatorios";
type CampaignTemplateStrategy = "single" | "ai_variations";

export interface BancoAudienceInfo {
  description: string;
  count: number;
  /** Quantos do público pediram para sair e serão pulados no envio (aviso; o total não muda). */
  optedOut?: number | null;
}

export function resolveEffectiveAudienceSource(params: {
  selectedFile: File | null;
  bancoAudience: BancoAudienceInfo | null;
  selectedImportId: string;
  selectedImportIds: string[];
  parsedRows: Record<string, unknown>[];
  importedRows: Record<string, unknown>[];
}): {
  sourceType: "file" | "banco" | "imported";
  rows: Record<string, unknown>[];
  activeImportIdParam: string | null;
} {
  if (params.selectedFile) {
    return { sourceType: "file", rows: params.parsedRows, activeImportIdParam: null };
  }
  if (params.bancoAudience) {
    return { sourceType: "banco", rows: params.parsedRows, activeImportIdParam: null };
  }
  let activeParam: string | null = null;
  if (params.selectedImportIds.length > 0) activeParam = params.selectedImportIds.join(",");
  else if (params.selectedImportId) activeParam = params.selectedImportId;

  return { sourceType: "imported", rows: params.importedRows, activeImportIdParam: activeParam };
}

export function validateCampaignSubmission(params: {
  activeClientId?: string | null;
  campaignName?: string;
  hasFile: boolean;
  hasBancoAudience: boolean;
  selectedImportIds: string[];
  selectedImportId: string;
  enabledStepsCount: number;
  filteredRowsCount: number;
}): { isValid: boolean; errorMessage?: string } {
  if (!params.activeClientId) {
    return { isValid: false, errorMessage: "Selecione uma empresa no seletor." };
  }
  if (!params.campaignName || !params.campaignName.trim()) {
    return { isValid: false, errorMessage: "Defina um nome de identificação para o envio." };
  }
  if (!params.hasFile && !params.hasBancoAudience && params.selectedImportIds.length === 0 && (!params.selectedImportId || params.selectedImportId === "all")) {
    return { isValid: false, errorMessage: "Por favor, carregue uma planilha ou selecione uma base ativa (ou CRM)." };
  }
  if (params.enabledStepsCount === 0) {
    return { isValid: false, errorMessage: "Adicione pelo menos um passo ativo na timeline de envio." };
  }
  if (params.filteredRowsCount === 0) {
    return { isValid: false, errorMessage: "Não é possível disparar uma campanha sem nenhum lead selecionado." };
  }
  return { isValid: true };
}

interface LeadImportsProps {
  fixedClientId?: string;
  fixedClientName?: string;
  title?: string;
  subtitle?: string;
  headerRight?: ReactNode;
}

const CAMPAIGN_LIMIT_MAX = 500;

// Cotas default por estado do chip — mesmos valores do backend
// (EVOLUTION_CHIP_DAILY_QUOTA_DEFAULTS em domains/campaigns/routes.js).
const COLD_CHIP_DAILY_QUOTA = 50;
const WARM_CHIP_DAILY_QUOTA = 500;
// Quantas vezes a MESMA mensagem pode se repetir num chip por dia. Serve so
// para SUGERIR o numero de variacoes — nao valida e nao trava nada.
const REPETICOES_MAX = 20;
const MIN_TEMPLATE_VARIANTS = 12;
const MAX_TEMPLATE_VARIANTS = 30;

const defaultDispatchOptions: CampaignDispatchOptions = {
  leadDelaySeconds: 2,
  stopOnStepFailure: true,
  aiAssisted: false,
  evolutionInstanceId: null,
  templateStrategy: "single",
  templateVariantCount: 0,
  waitForReply: false,
  replyTimeoutSeconds: 60,
  // Intervalo sorteado entre um contato e o próximo (padrão 3 a 8 min; o motor lê estes dois campos).
  minWaitSeconds: LEAD_INTERVAL_DEFAULT_MIN_SECONDS,
  maxWaitSeconds: LEAD_INTERVAL_DEFAULT_MAX_SECONDS,
  dailyQuotaPerChip: 200,
  maxRepetitionsPerTemplate: 5,
  handoffEnabled: false,
  handoffChipId: null,
  handoffChipIds: [],
  handoffBridgingText: "Perfeito, {{nome}}! Vou pedir para o nosso especialista te chamar agora no WhatsApp dele para alinhar todos os detalhes.",
  handoffOpenerText: "Olá {{nome}}! Minha equipe me passou seu contato sobre nosso evento/campanha. Como posso te ajudar?",
};

const darkFieldClass =
  "border-slate-200/90 bg-white text-slate-900 shadow-[0_10px_24px_rgba(15,23,42,0.08)] transition-all placeholder:text-slate-400 focus-visible:border-primary/35 focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:ring-offset-0 dark:border-white/12 dark:bg-black/45 dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_10px_30px_rgba(0,0,0,0.18)] dark:placeholder:text-white/30 dark:focus-visible:bg-black/60 dark:focus-visible:ring-1 dark:focus-visible:ring-primary/20";

export function normalizeSheetTab(rawTab: string | null | undefined): SheetTab {
  if (!rawTab) return "campanha";
  const t = rawTab.toLowerCase().trim();
  if (["relatorios", "relatorio", "auditoria"].includes(t)) return "relatorios";
  if (["campanha", "novo-disparo", "disparo"].includes(t)) return "campanha";
  if (["enviadas", "campanhas", "historico"].includes(t)) return "enviadas";
  if (["agendamentos", "fila", "fila-de-envios"].includes(t)) return "agendamentos";
  if (["planilhas", "salvas", "planilhas-salvas"].includes(t)) return "campanha";
  return "campanha";
}


// Mesmo shape do catálogo da empresa e do matcher do backend: só regras completas viram filtro de disparo.
function buildSegmentationFromRules(rules: FilterRule[]) {
  return {
    filters: rules
      .filter((rule) => rule.column && String(rule.value ?? "").trim() !== "")
      .map((rule) => ({
        field: rule.column,
        operator: rule.operator,
        value: rule.value,
        includeMissing: !!rule.includeMissing,
      })),
  };
}

// "2027-06-30T02:59:59Z" → "2027-06-29"/"2027-06-30" conforme o fuso do navegador (o campo <input type="date">).
function isoToLocalDateInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function LeadImports({
  fixedClientId,
  fixedClientName,
  title = "Envios por Planilha",
  subtitle = "Importe contatos, configure mensagens em massa e acompanhe a fila",
  headerRight,
}: LeadImportsProps) {
  const { clientId, getIdToken, isAdminUser, canAccessInternalPage, approvalLevel } = useAuth();
  // Mesma regra do servidor (isManagerOrAdmin) para excluir leads em massa.
  const canMassDelete = canMassDeleteLeads({ isAdminUser, approvalLevel, canAccessUsersPage: canAccessInternalPage("usuarios") });
  const [isMassDeleteOpen, setIsMassDeleteOpen] = useState(false);
  // Editou campanha com lotes não disparados: "atualizar ou manter" (padrão atualizar).
  const [pendingDispatchUpdate, setPendingDispatchUpdate] = useState<{ dispatchIds: string[]; steps: unknown[] } | null>(null);
  const [isUpdatingPendingDispatches, setIsUpdatingPendingDispatches] = useState(false);
  const { askToForce: askToForceOutsideWindow, outsideWindowDialog } = useOutsideSendWindowConfirm();
  // Lead que já recebeu outra campanha: pergunta logo depois de criar, antes do lote 1 sair (26/11/2026).
  const { ensureDecision: ensureRepeatDecision, repeatContactsDialog } = useRepeatContactsGuard();
  const crmClient = useOptionalCrmClient();
  const selectedClientId = crmClient?.selectedClientId;
  const activeClientId = fixedClientId || selectedClientId || "";
  const isInternalUser = useAuth().isInternalUser;
  const queryClient = useQueryClient();

  const isCampanhasUnlocked = hasFeatureUnlocked(crmClient?.selectedClient, "disparador_campanhas");

  const [searchParams, setSearchParams] = useSearchParams();

  const [storedTab, setStoredTab] = useLocalStorage<string>(
    `vexo_activeTab_${activeClientId}`,
    normalizeSheetTab(searchParams.get("tab"))
  );
  const activeTab: SheetTab = normalizeSheetTab(storedTab);
  const setActiveTab = (tab: SheetTab) => setStoredTab(tab);

  useEffect(() => {
    const urlTab = searchParams.get("tab");
    if (urlTab) {
      const matched = normalizeSheetTab(urlTab);
      setActiveTab(matched);
    }
  }, [searchParams]);

  // Lead spreadsheet upload states
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [bancoAudience, setBancoAudience] = useState<BancoAudienceInfo | null>(null);
  // Ponto da Jornada que deve abrir quando o formulário é montado por fora (ex.: "Mandar de novo" na página da campanha).
  const [focoDaJornada, setFocoDaJornada] = useState<{ node: JourneyNode; seq: number } | null>(null);
  const [bancoAudienceCriteria, setBancoAudienceCriteria] = useState<CampaignAudienceCriteria | null>(null);
  const [legacyAudienceWarning, setLegacyAudienceWarning] = useState<string | null>(null);
  const [defaultDdd, setDefaultDdd] = useState<string>("34");
  const [parsedRows, setParsedRows] = useState<Record<string, unknown>[]>([]);
  const [rawUploadedRows, setRawUploadedRows] = useState<Record<string, unknown>[]>([]);
  const [uploadedColumns, setUploadedColumns] = useState<string[]>([]);
  const [columnMappings, setColumnMappings] = useState<ColumnMappingItem[]>([]);
  const [showNumbersModal, setShowNumbersModal] = useState(false);
  const [isImportingFile, setIsImportingFile] = useState(false);
  const [filterRules, setFilterRules] = useState<FilterRule[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [selectedImportId, setSelectedImportId] = useState<string>(ALL_IMPORTS_VALUE);
  // Selecao de VARIAS planilhas. Quando tem item aqui, manda no disparo;
  // selectedImportId cobre so os dois modos especiais (todas / CRM).
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewDispatchId, setPreviewDispatchId] = useState<string | null>(null);
  const [viewingImport, setViewingImport] = useState<LeadImportItem | null>(null);
  const [promptDispatchId, setPromptDispatchId] = useState<string | null>(null);

  // Hooks queries
  const { data: allImports = [], refetch: refetchImports } = useLeadImports(activeClientId);
  // Planilha INCOMPLETA (importação em lotes interrompida) nunca entra nos seletores de campanha, na auditoria nem na
  // lembrança de mapeamento: só aparece em "Planilhas salvas" no Banco de Dados, com o que entrou e o botão de retomar.
  const imports = useMemo(() => allImports.filter((imp) => !isImportIncomplete(imp)), [allImports]);
  const { data: knownCustomFields = [] } = useLeadCustomFields(activeClientId);

  const leadRequest: LeadRequest = useMemo(() => async (path, init = {}) => {
    const token = await getIdToken();
    return fetchApi(path, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${token}`,
      },
    });
  }, [getIdToken]);

  // Parâmetro de importação ativo resolvido pela função única de verdade
  const activeImportIdParam = useMemo(() => {
    return resolveEffectiveAudienceSource({
      selectedFile,
      bancoAudience,
      selectedImportId,
      selectedImportIds,
      parsedRows: [],
      importedRows: [],
    }).activeImportIdParam;
  }, [selectedFile, bancoAudience, selectedImportIds, selectedImportId]);

  const { data: importedItemsData, isLoading: isLoadingImportedItems } = useLeadImportItems(
    activeClientId,
    activeImportIdParam || undefined,
    undefined,
    {
      status: "imported",
      enabled: !selectedFile && !bancoAudience && !!activeImportIdParam && activeTab === "campanha",
    }
  );

  const rawImportedRows = useMemo(() => {
    if (!importedItemsData?.items) return [];
    return importedItemsData.items.map((item) => {
      const importRecord = imports.find((imp) => imp.id === item.import_id);
      const sourceName =
        item.import_id === CRM_BASE_VALUE ? "Leads do CRM" : (importRecord?.source_name || "Planilha");
      return {
        ...(item.raw_data ?? {}),
        ...(item.normalized_data ?? {}),
        id: item.id,
        import_id: item.import_id,
        __importName: sourceName,
        nome:
          item.normalized_data?.nome ||
          (item.raw_data as any)?.nome ||
          (item.raw_data as any)?.Nome ||
          (item.raw_data as any)?.name ||
          "Sem nome",
        telefone:
          item.telefone ||
          (item.raw_data as any)?.telefone ||
          (item.raw_data as any)?.Telefone ||
          "",
        dispatched: Boolean((item as any).dispatched),
      };
    });
  }, [importedItemsData, imports]);

  const audienceSource = useMemo(() => {
    return resolveEffectiveAudienceSource({
      selectedFile,
      bancoAudience,
      selectedImportId,
      selectedImportIds,
      parsedRows,
      importedRows: rawImportedRows,
    });
  }, [selectedFile, bancoAudience, selectedImportId, selectedImportIds, parsedRows, rawImportedRows]);

  const sourceRows = audienceSource.rows;
  const isMultiSpreadsheet = selectedImportIds.length > 1 || selectedImportId === ALL_IMPORTS_VALUE;

  const basesCustomFields = useMemo(() => {
    if (sourceRows.length === 0) {
      return {
        commonFields: [] as CustomFieldDefinition[],
        excludedFields: [] as Array<{ key: string; label: string; missingInBaseNames: string[]; count: number }>,
        isMultiBase: false,
      };
    }
    if (!isMultiSpreadsheet) {
      const fields = extractCustomFieldsFromRows(sourceRows);
      return {
        commonFields: fields,
        excludedFields: [],
        isMultiBase: false,
      };
    }
    // Multi-planilha: agrupa por import_id ou __importName
    const basesMap = new Map<string, { baseId: string; baseName: string; rows: Record<string, unknown>[] }>();
    for (const r of sourceRows) {
      const bId = String(r.import_id || r.__importName || "default");
      const imp = imports.find((i) => i.id === bId);
      const bName = imp?.source_name || (r.__importName as string) || bId;
      if (!basesMap.has(bId)) {
        basesMap.set(bId, { baseId: bId, baseName: bName, rows: [] });
      }
      basesMap.get(bId)!.rows.push(r);
    }
    const basesList = Array.from(basesMap.values()).map((b) => ({
      baseId: b.baseId,
      baseName: b.baseName,
      fields: extractCustomFieldsFromRows(b.rows),
    }));
    const result = getCommonCustomFields(basesList);
    return {
      commonFields: result.commonFields,
      excludedFields: result.excludedFields,
      isMultiBase: true,
    };
  }, [sourceRows, isMultiSpreadsheet, imports]);

  const spreadsheetColumns = useMemo(() => {
    if (basesCustomFields.commonFields.length > 0) {
      return basesCustomFields.commonFields.map((f) => f.key);
    }
    if (sourceRows.length === 0) return [];
    const keys = new Set<string>();
    const reserved = new Set([
      "id",
      "import_id",
      "client_id",
      "created_at",
      "__importName",
      "dispatched",
      "imported",
      "row_number",
      "skip_reason",
      "raw_data",
      "normalized_data",
    ]);
    for (const row of sourceRows) {
      for (const k of Object.keys(row)) {
        if (!reserved.has(k) && !k.startsWith("__")) keys.add(k);
      }
    }
    return Array.from(keys);
  }, [basesCustomFields.commonFields, sourceRows]);

  const missingColumnWarnings = useMemo(() => {
    if (filterRules.length === 0 || sourceRows.length === 0) return [];
    const warnings: Array<{
      column: string;
      missingSpreadsheetNames: string[];
      count: number;
      includeMissing: boolean;
    }> = [];

    const uniqueImports = Array.from(
      new Set(sourceRows.map((r) => String(r.import_id || r.__importName || "default")))
    );

    for (const rule of filterRules) {
      if (!rule.column) continue;
      const missingImportNames = new Set<string>();
      let missingLeadsCount = 0;

      for (const importId of uniqueImports) {
        const rowsOfImport = sourceRows.filter(
          (r) => String(r.import_id || r.__importName || "default") === importId
        );
        const hasColumnInImport = rowsOfImport.some(
          (r) =>
            rule.column in r &&
            r[rule.column] !== undefined &&
            r[rule.column] !== null &&
            String(r[rule.column]).trim() !== ""
        );

        if (!hasColumnInImport) {
          const importName = String(rowsOfImport[0]?.__importName || "Planilha");
          missingImportNames.add(importName);
          missingLeadsCount += rowsOfImport.length;
        }
      }

      if (missingImportNames.size > 0 && missingLeadsCount > 0) {
        warnings.push({
          column: rule.column,
          missingSpreadsheetNames: Array.from(missingImportNames),
          count: missingLeadsCount,
          includeMissing: !!rule.includeMissing,
        });
      }
    }

    return warnings;
  }, [filterRules, sourceRows]);

  const handleToggleIncludeMissing = (column: string) => {
    setFilterRules((current) =>
      current.map((rule) =>
        rule.column === column ? { ...rule, includeMissing: !rule.includeMissing } : rule
      )
    );
  };

  const filteredRows = useMemo(() => {
    if (filterRules.length === 0) return sourceRows;
    return sourceRows.filter((row) => {
      return filterRules.every((rule) => {
        const fieldDef = basesCustomFields.commonFields.find((f) => f.key === rule.column);
        return evaluateLeadFilterRule(row, rule, fieldDef);
      });
    });
  }, [sourceRows, filterRules, basesCustomFields.commonFields]);

  const getMissingCountForField = (fieldKey: string) => {
    return getMissingFieldCount(sourceRows, fieldKey);
  };
  const previewRows = useMemo(() => filteredRows.slice(0, 15), [filteredRows]);

  const phoneAuditStats: PhoneAuditStats = useMemo(() => {
    if (filteredRows.length === 0) {
      return {
        total: 0,
        valid: 0,
        intactCount: 0,
        completedCount: 0,
        incompleteCount: 0,
        completedList: [],
        incompleteList: [],
      };
    }

    let intactCount = 0;
    let completedCount = 0;
    let incompleteCount = 0;
    const completedList: Array<{ original: string; result: string }> = [];
    const incompleteList: Array<{ original: string; reason: string }> = [];

    const cleanDdd = defaultDdd ? defaultDdd.replace(/\D/g, "").slice(0, 2) : null;

    filteredRows.forEach((row) => {
      const rawPhone =
        getLeadField(row, ["telefone", "celular", "phone", "number", "whatsapp"]) ||
        String(row.telefone || "");
      const result = classifyPhoneAudit(rawPhone, cleanDdd);

      if (result.kind === "intact") {
        intactCount++;
      } else if (result.kind === "completed") {
        completedCount++;
        if (completedList.length < 500) {
          completedList.push({ original: result.original, result: result.sanitized as string });
        }
      } else {
        incompleteCount++;
        if (incompleteList.length < 500) {
          incompleteList.push({ original: result.original || "(vazio)", reason: result.reason as string });
        }
      }
    });

    return {
      total: filteredRows.length,
      valid: intactCount + completedCount,
      intactCount,
      completedCount,
      incompleteCount,
      completedList,
      incompleteList,
    };
  }, [filteredRows, defaultDdd]);

  const parsedLeadsStats = useMemo(() => {
    return {
      total: phoneAuditStats.total,
      valid: phoneAuditStats.valid,
      invalid: phoneAuditStats.incompleteCount,
    };
  }, [phoneAuditStats]);

  // Campaign builder states
  const [editingCampaignId, setEditingCampaignId] = useLocalStorage<string | null>(`vexo_campaignId_${activeClientId}`, null);
  const [campaignName, setCampaignName] = useLocalStorage(`vexo_campaignName_${activeClientId}`, "");
  const [campaignLimitPerRun, setCampaignLimitPerRun] = useLocalStorage(`vexo_campaignLimit_${activeClientId}`, "50");
  // SPEC 17: limite OPCIONAL de envio ("só os primeiros N"). Vazio = público inteiro. Estado comum, de propósito: não é
  // lembrado entre campanhas (um limite esquecido de outra campanha é o mesmo defeito do "50" invisível).
  const [dispatchCapText, setDispatchCapText] = useState("");
  const [campaignSequence, setCampaignSequence] = useLocalStorage<Array<CampaignSequenceStep & { buttons?: StepActionButton[] }>>(`vexo_campaignSequence_${activeClientId}`, [
    createCampaignStep("text", 1),
  ]);
  const [campaignTemplateStrategy, setCampaignTemplateStrategy] = useLocalStorage<CampaignTemplateStrategy>(`vexo_campaignStrategy_${activeClientId}`, "single");
  const [dispatchOptions, setDispatchOptions] = useLocalStorage<CampaignDispatchOptions>(`vexo_campaignDispatchOpts_${activeClientId}`, defaultDispatchOptions);
  // Rascunho guardado no navegador antes de 02/12 traz 15 s / 45 s: abre já no padrão de 3 a 8 min.
  useEffect(() => {
    setDispatchOptions((curr) => withLeadIntervalDefaults(curr));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClientId]);

  const preDispatchAudit = useMemo(() => {
    const messages = campaignSequence
      .filter((s) => s.enabled !== false)
      .map((s) => s.text || "");
    return auditMessageVariablesAgainstLeads(messages, filteredRows);
  }, [campaignSequence, filteredRows]);

  // Scheduling & parameters states
  const [multiAgendaEnabled, setMultiAgendaEnabled] = useLocalStorage(`vexo_multiAgenda_${activeClientId}`, false);
  const [newConsultantName, setNewConsultantName] = useLocalStorage(`vexo_consultantName_${activeClientId}`, "");
  const [newConsultantLink, setNewConsultantLink] = useLocalStorage(`vexo_consultantLink_${activeClientId}`, "");
  const [savedTriggerType, setSavedTriggerType] = useLocalStorage<"manual" | "scheduled" | "draft">(`vexo_triggerType_${activeClientId}`, "manual");
  const [savedScheduledAt, setSavedScheduledAt] = useLocalStorage(`vexo_scheduledAt_${activeClientId}`, "");
  const [editTriggerType, setEditTriggerType] = useState<"manual" | "scheduled" | "draft">("manual");
  const [editScheduledAt, setEditScheduledAt] = useState<string>("");

  const newTriggerType = editingCampaignId ? editTriggerType : savedTriggerType;
  const setNewTriggerType = useCallback((val: "manual" | "scheduled" | "draft" | ((prev: "manual" | "scheduled" | "draft") => "manual" | "scheduled" | "draft")) => {
    if (editingCampaignId) {
      setEditTriggerType(val);
    } else {
      setSavedTriggerType(val);
    }
  }, [editingCampaignId, setSavedTriggerType]);

  const newScheduledAt = editingCampaignId ? editScheduledAt : savedScheduledAt;
  const setNewScheduledAt = useCallback((val: string | ((prev: string) => string)) => {
    if (editingCampaignId) {
      setEditScheduledAt(val);
    } else {
      setSavedScheduledAt(val);
    }
  }, [editingCampaignId, setSavedScheduledAt]);
  const [isRecurring, setIsRecurring] = useLocalStorage(`vexo_isRecurring_${activeClientId}`, false);
  const [recurrencePattern, setRecurrencePattern] = useLocalStorage<RecurrencePattern>(`vexo_recurrencePattern_${activeClientId}`, "monthly");
  const [recurrenceDayOfMonth, setRecurrenceDayOfMonth] = useLocalStorage<number>(`vexo_recurrenceDayOfMonth_${activeClientId}`, 15);
  const [recurrenceDayOfWeek, setRecurrenceDayOfWeek] = useLocalStorage<number>(`vexo_recurrenceDayOfWeek_${activeClientId}`, 2);
  const [recurrenceTime, setRecurrenceTime] = useLocalStorage<string>(`vexo_recurrenceTime_${activeClientId}`, "09:00");
  // Fim declarado: sem padrão de propósito — o dono escolhe (e "sem fim" exige a confirmação dele).
  const [recurrenceEndType, setRecurrenceEndType] = useState<RecurrenceEndType | null>(null);
  const [recurrenceEndsOn, setRecurrenceEndsOn] = useState("");
  const [recurrenceMaxOccurrences, setRecurrenceMaxOccurrences] = useState(12);
  const [recurrenceNoEndConfirmed, setRecurrenceNoEndConfirmed] = useState(false);
  const [recurrenceOverrunConfirmed, setRecurrenceOverrunConfirmed] = useState(false);
  const [batchingEnabled, setBatchingEnabled] = useLocalStorage(`vexo_batching_${activeClientId}`, false);
  const [batchSize, setBatchSize] = useLocalStorage(`vexo_batchSize_${activeClientId}`, "100");
  const [batchIntervalHours, setBatchIntervalHours] = useLocalStorage(`vexo_batchInterval_${activeClientId}`, "1");
  // Máximo de leads por dia no envio em lotes (vazio = sem máximo). Salvo na campanha em dispatchOptions.batching.
  const [batchMaxPerDay, setBatchMaxPerDay] = useLocalStorage(`vexo_batchMaxPerDay_${activeClientId}`, "");
  // Qual cerebro atende quem responder. Default "atendimento" = comportamento de
  // hoje (waitForReply false, mode disparo): campanha existente nao muda.
  const [replyAgent, setReplyAgent] = useLocalStorage<"passos" | "campanha" | "atendimento">(`vexo_replyAgent_${activeClientId}`, "atendimento");
  const [campaignAgentPrompt, setCampaignAgentPrompt] = useLocalStorage(`vexo_replyAgentPrompt_${activeClientId}`, "");

  const [duplicateWarningState, setDuplicateWarningState] = useState<{
    open: boolean;
    campaignName: string;
    pendingBatches: CampaignDispatch[];
    pendingRecipientsCount: number;
    isProcessing?: boolean;
  } | null>(null);

  const [isMagicCreatorOpen, setIsMagicCreatorOpen] = useState(false);
  // "Criar campanha com o Vex" (06/12/2026): conversa livre; o Vex propõe, a tela cria os rascunhos, a pessoa dispara.
  const [isVexOpen, setIsVexOpen] = useState(false);
  const [vexTags, setVexTags] = useState<{ nome: string; leads: number }[]>([]);
  // Tags do Banco para o passo "Base de Leads" (público por tag sem exportar e reimportar; Tinge Brasil, 10/12/2026).
  const [audienceTags, setAudienceTags] = useState<{ tag: string; count: number }[]>([]);
  const [isLoadingAudienceTags, setIsLoadingAudienceTags] = useState(false);
  // O público do Banco foi escolhido AGORA (tag na Base de Leads) com os leads já carregados: ao salvar ele vira planilha.
  // Público gravado numa campanha antiga sem planilha continua "sem origem" (regra CAMPAIGN_WITHOUT_SOURCE).
  const [publicoEscolhidoAgora, setPublicoEscolhidoAgora] = useState(false);
  useEffect(() => {
    if (!bancoAudience) setPublicoEscolhidoAgora(false);
  }, [bancoAudience]);
  // getIdToken por ref: em alguns contextos (e nos testes) ele muda a cada render, e como dependência o efeito virava laço.
  const getIdTokenRef = useRef(getIdToken);
  getIdTokenRef.current = getIdToken;
  useEffect(() => {
    if (!activeClientId) {
      setAudienceTags([]);
      return;
    }
    let vivo = true;
    setIsLoadingAudienceTags(true);
    lerTagsVex(() => getIdTokenRef.current(), activeClientId)
      .then((lista) => {
        if (vivo) setAudienceTags(lista.map((t) => ({ tag: t.nome, count: t.leads })));
      })
      .catch(() => {
        if (vivo) setAudienceTags([]);
      })
      .finally(() => {
        if (vivo) setIsLoadingAudienceTags(false);
      });
    return () => {
      vivo = false;
    };
  }, [activeClientId]);
  const vexCriadasRef = useRef<Map<string, Campaign>>(new Map());

  const handleApplyMagicCampaign = useCallback((result: MagicCampaignResult) => {
    if (result.campaignName) {
      setCampaignName(result.campaignName);
    }

    if (Array.isArray(result.steps) && result.steps.length > 0) {
      const mappedSteps = result.steps.map((s, idx) =>
        createCampaignStep(
          s.type === "image" ? "image" : s.type === "link" ? "link" : "text",
          idx + 1,
          {
            id: makeCampaignStepId(),
            text: s.text || "",
            linkUrl: s.linkUrl || (s.type === "link" ? "{{scheduling_link}}" : ""),
            triggerMode: s.triggerMode || (idx === 0 ? "immediate" : "after_reply"),
            enabled: true,
            buttons: s.buttons ? [...s.buttons] : [],
          }
        )
      );
      setCampaignSequence(mappedSteps);
    }

    if (result.agentPrompt) {
      setCampaignAgentPrompt(result.agentPrompt);
      setReplyAgent("campanha");
    }

    setIsMagicCreatorOpen(false);
    toast({
      title: "Campanha gerada e aplicada com sucesso!",
    });
  }, [setCampaignName, setCampaignSequence, setCampaignAgentPrompt, setReplyAgent]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sequenceImageInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedImageStepId, setSelectedImageStepId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittingStatus, setSubmittingStatus] = useState<string | null>(null);

  // Hooks queries
  const {
    data: campaigns = [],
    isLoading: loadingCampaigns,
    dataUpdatedAt: campaignsUpdatedAt,
    isFetching: fetchingCampaigns,
    refetch: refetchCampaigns,
  } = useCampanhas(activeClientId || undefined);
  const { data: dispatches = [], isLoading: loadingDispatches, refetch: refetchDispatches } = useAllDispatches(activeClientId || null);
  const {
    data: consultants = [],
    error: consultantsError,
    isLoading: loadingConsultants,
    refetch: refetchConsultants,
  } = useConsultantSchedules(activeClientId);
  const createConsultant = useCreateConsultantSchedule();
  const updateConsultant = useUpdateConsultantSchedule();
  const deleteConsultant = useDeleteConsultantSchedule();

  // ── Limpeza de estado e seleções ao trocar de empresa (tenant) ───────────
  useEffect(() => {
    setSelectedImportId(ALL_IMPORTS_VALUE);
    setSelectedImportIds([]);
    setSelectedFile(null);
    setParsedRows([]);
    setFilterRules([]);
    setParseError(null);
    setPreviewDispatchId(null);
    setPreviewOpen(false);
    setViewingImport(null);
    setPromptDispatchId(null);
    setSelectedImageStepId(null);
  }, [activeClientId]);

  // Se o editingCampaignId pertencer a outro tenant ou não existir na lista, reseta
  useEffect(() => {
    if (editingCampaignId && campaigns.length > 0 && !campaigns.some((c) => c.id === editingCampaignId)) {
      setEditingCampaignId(null);
    }
  }, [campaigns, editingCampaignId, setEditingCampaignId]);

  // Se selectedImportId apontar para uma planilha que não existe na lista do tenant, reseta para ALL_IMPORTS_VALUE
  useEffect(() => {
    if (
      selectedImportId !== ALL_IMPORTS_VALUE &&
      selectedImportId !== CRM_BASE_VALUE &&
      imports.length > 0 &&
      !imports.some((imp) => imp.id === selectedImportId)
    ) {
      setSelectedImportId(ALL_IMPORTS_VALUE);
    }
  }, [imports, selectedImportId]);

  // Limpa IDs de planilhas selecionadas que não pertencem ao tenant ativo
  useEffect(() => {
    if (selectedImportIds.length > 0 && imports.length > 0) {
      const validIds = selectedImportIds.filter((id) => imports.some((imp) => imp.id === id));
      if (validIds.length !== selectedImportIds.length) {
        setSelectedImportIds(validIds);
      }
    }
  }, [imports, selectedImportIds]);

  const { data: pendingData, refetch: refetchPending } = useLeadImportItems(
    activeClientId,
    selectedImportId === ALL_IMPORTS_VALUE ? undefined : selectedImportId,
    "pending"
  );

  // Mutations
  const createLeadImport = useCreateLeadImport();
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const createCampaign = useCreateCampaign();
  const updateCampaign = useUpdateCampaign();
  const deleteCampaign = useDeleteCampaign();
  const campaignStateAction = useCampaignDispatchBulkAction();
  const generateTemplateVariants = useGenerateCampaignTemplateVariants();
  const saveCampaignPrompt = useSaveCampaignPrompt();
  // Usado ao duplicar: a copia leva o TEXTO do roteiro, nao o id, para nascer com
  // roteiro proprio em vez de compartilhar a linha da origem.
  const { data: campaignPrompts = [] } = useCampaignPrompts(activeClientId || null);
  const campaignPromptsById = useMemo(
    () => Object.fromEntries(campaignPrompts.map((p) => [p.id, p.content])),
    [campaignPrompts]
  );
  const createDispatch = useCreateDispatch(""); // campaign-specific instances are created dynamically
  const deleteDispatch = useDeleteDispatch("");
  const triggerDispatch = useTriggerDispatch("");
  const updateDispatch = useUpdateDispatch("");

  // Resolving tenant options
  const selectedClient = crmClient?.selectedClient || null;
  const selectedLeadClient = selectedClient || crmClient?.clients.find((c) => c.id === activeClientId) || null;
  const evolutionInstanceOptions = useMemo(
    () =>
      (selectedLeadClient?.n8n_settings?.evolution_instances || [])
        .filter((inst) => inst.active && inst.dispatch_webhook_url)
        .map((inst) => ({
          id: inst.id,
          name: inst.name || "Evolution",
          isDefault: inst.is_default,
          chipState: inst.chip_state,
          dailyLimitOverride: inst.daily_limit_override,
        })),
    [selectedLeadClient]
  );

  // Precedencia identica a resolveEvolutionInstanceDailyLimit no backend
  // (domains/campaigns/routes.js). Se divergir, a tela mente sobre a cota.
  const campaignDailyQuota = useMemo(() => {
    const limitOf = (inst: (typeof evolutionInstanceOptions)[number]) =>
      inst.dailyLimitOverride && inst.dailyLimitOverride > 0
        ? inst.dailyLimitOverride
        : inst.chipState === "warm"
          ? WARM_CHIP_DAILY_QUOTA
          : COLD_CHIP_DAILY_QUOTA;

    const selectedId = resolveDispatchChipIds(dispatchOptions, evolutionInstanceOptions)[0];
    const selected = evolutionInstanceOptions.find((inst) => inst.id === selectedId);
    if (selected) return limitOf(selected);
    return COLD_CHIP_DAILY_QUOTA;
  }, [evolutionInstanceOptions, dispatchOptions.dispatchChipIds, dispatchOptions.evolutionInstanceId]);

  // Resumo para os pontos da Jornada. Mesmas fontes do formulário: nada é calculado de outro jeito aqui.
  const chipsDoFormulario = useMemo(() => {
    const ids = resolveDispatchChipIds(dispatchOptions, evolutionInstanceOptions);
    return ids
      .map((id) => evolutionInstanceOptions.find((inst) => inst.id === id))
      .filter((inst): inst is (typeof evolutionInstanceOptions)[number] => Boolean(inst));
  }, [dispatchOptions, evolutionInstanceOptions]);
  const cotaDiariaDosChips = useMemo(
    () =>
      chipsDoFormulario.reduce(
        (soma, inst) =>
          soma +
          (inst.dailyLimitOverride && inst.dailyLimitOverride > 0
            ? inst.dailyLimitOverride
            : inst.chipState === "warm"
              ? WARM_CHIP_DAILY_QUOTA
              : COLD_CHIP_DAILY_QUOTA),
        0
      ),
    [chipsDoFormulario]
  );
  const fechadoresDoFormulario = useMemo(() => {
    const ids = Array.isArray(dispatchOptions.handoffChipIds) && dispatchOptions.handoffChipIds.length
      ? dispatchOptions.handoffChipIds
      : dispatchOptions.handoffChipId
        ? [dispatchOptions.handoffChipId]
        : [];
    return ids.map((id) => evolutionInstanceOptions.find((inst) => inst.id === id)?.name).filter((n): n is string => Boolean(n));
  }, [dispatchOptions.handoffChipIds, dispatchOptions.handoffChipId, evolutionInstanceOptions]);

  const suggestedVariantCount = useMemo(
    () =>
      Math.min(
        MAX_TEMPLATE_VARIANTS,
        Math.max(MIN_TEMPLATE_VARIANTS, Math.ceil(campaignDailyQuota / REPETICOES_MAX))
      ),
    [campaignDailyQuota]
  );

  // null = seguir o sugerido. Assim mudar de chip reflete na tela ate o usuario
  // digitar um valor proprio.
  const [variantCountOverride, setVariantCountOverride] = useState<number | null>(null);
  const variantCount = variantCountOverride ?? suggestedVariantCount;

  // Variaveis que o disparo sabe substituir: nome/telefone sempre
  // (campaign-outbound.js), colunas da planilha, e scheduling_link so com
  // multi-agenda ligada (injetado em domains/campaigns/routes.js).
  const availableVariables = useMemo(() => {
    const names = new Set<string>(["nome", "telefone"]);
    spreadsheetColumns.forEach((column) => {
      const normalized = column.trim().toLowerCase();
      if (normalized) names.add(normalized);
    });
    if (multiAgendaEnabled) names.add("scheduling_link");
    return Array.from(names);
  }, [spreadsheetColumns, multiAgendaEnabled]);

  const resolvedClientName = fixedClientName || selectedClient?.name || activeClientId;

  // Initialize/refresh settings
  useEffect(() => {
    if (editingCampaignId) {
      return;
    }
    // Chips de outra empresa nao podem virar padrao na chave da empresa ativa.
    if (selectedLeadClient?.id !== activeClientId) {
      return;
    }
    const defaultInstanceId =
      evolutionInstanceOptions.find((inst) => inst.isDefault)?.id ||
      evolutionInstanceOptions[0]?.id ||
      null;

    setDispatchOptions((current) => ({
      ...current,
      evolutionInstanceId: current.evolutionInstanceId ?? defaultInstanceId,
    }));
  }, [evolutionInstanceOptions, editingCampaignId]);

  // Carregar público-alvo vindo do Banco de Dados Inteligente
  useEffect(() => {
    try {
      const raw = localStorage.getItem("vexo_pending_campaign_audience");
      if (raw) {
        const data = JSON.parse(raw);
        if (data.criteria) {
          if (data.campaignName) {
            setCampaignName(data.campaignName);
          }
          setSelectedImportId("");
          setSelectedImportIds([]);
          setSelectedFile(null);
          setActiveTab("campanha");

          const stages = Array.isArray(data.criteria.stages)
            ? data.criteria.stages
            : (data.criteria.stage && data.criteria.stage !== "all" ? [data.criteria.stage] : []);
          const tags = Array.isArray(data.criteria.tags)
            ? data.criteria.tags
            : (data.criteria.tag ? [data.criteria.tag] : []);
          const rules = Array.isArray(data.criteria.rules) ? data.criteria.rules : [];

          setBancoAudienceCriteria({
            ...data.criteria,
            clientId: activeClientId,
            stages,
            tags,
            rules,
            importId: data.criteria.importId ?? null,
            importScope: data.criteria.importScope ?? "all",
            description: data.description || null,
            totalCount: typeof data.totalCount === "number" ? data.totalCount : null,
            savedAt: new Date().toISOString(),
            ...(Array.isArray(data.excludedLeadIds) && data.excludedLeadIds.length > 0 ? { excludedLeadIds: data.excludedLeadIds } : {}),
          });

          fetchCampaignAudience(leadRequest, {
            clientId: activeClientId,
            stages,
            tags,
            rules,
            importId: data.criteria.importId ?? null,
            importScope: data.criteria.importScope ?? "all",
          })
            .then((res) => {
              if (res.importNotFound) {
                toast({
                  variant: "destructive",
                  title: "Planilha não encontrada",
                  description: "A planilha associada a este critério não existe mais ou foi removida.",
                });
              }
              if (res.scopeUnavailable) {
                toast({
                  variant: "destructive",
                  title: "Recorte indisponível",
                  description: res.reason || "O recorte solicitado não está disponível para esta planilha.",
                });
              }
              if (res.truncated) {
                toast({
                  title: "Público limitado ao teto",
                  description: `O público foi cortado no teto máximo de ${res.total.toLocaleString("pt-BR")} leads.`,
                });
              }

              const excluded = new Set(Array.isArray(data.excludedLeadIds) ? data.excludedLeadIds : []);
              const contacts = (res.items || [])
                .filter((c) => !excluded.has(c.id))
                .map((c) => ({
                  id: c.id,
                  telefone: c.phone || c.telefone || "",
                  nome: c.nome || "",
                }));
              setParsedRows(contacts);

              const actualCount = contacts.length;
              const recordedCount = typeof data.totalCount === "number" ? data.totalCount : null;

              let desc = data.description || `Público vindo do Banco de Dados (${actualCount} leads)`;
              if (recordedCount !== null && recordedCount !== actualCount) {
                desc = `${desc} — carregados ${actualCount} leads (o público mudou desde a montagem)`;
                toast({
                  title: "Público atualizado",
                  description: `O público foi atualizado: carregados ${actualCount} leads (haviam sido estimados ${recordedCount}).`,
                });
              }

              setBancoAudience({
                description: desc,
                count: actualCount,
                optedOut: res.optedOut ?? null,
              });

              setBancoAudienceCriteria({
                clientId: activeClientId,
                stages,
                tags,
                rules,
                importId: data.criteria.importId ?? null,
                importScope: data.criteria.importScope ?? "all",
                description: desc,
                totalCount: actualCount,
                savedAt: new Date().toISOString(),
                ...(Array.isArray(data.excludedLeadIds) && data.excludedLeadIds.length > 0 ? { excludedLeadIds: data.excludedLeadIds } : {}),
              });

              toast({
                title: "Público-Alvo Carregado! 🎯",
                description: desc,
              });
            })
            .catch((err) => {
              console.error("[LeadImports] Erro ao carregar contatos do público:", err);
              toast({
                variant: "destructive",
                title: "Erro ao carregar público da campanha",
                description: err?.message || "Falha ao conectar com o banco de dados.",
              });
            });
        } else if (Array.isArray(data.rows) && data.rows.length > 0) {
          setParsedRows(data.rows);
          if (Array.isArray(data.filterRules)) {
            setFilterRules(data.filterRules);
          }
          if (data.campaignName) {
            setCampaignName(data.campaignName);
          }
          const desc =
            data.sourceDescription ||
            `${data.rows.length} contatos vindos do Banco de Dados, filtrados por tag`;
          setBancoAudience({
            description: desc,
            count: data.rows.length,
          });
          setSelectedImportId("");
          setSelectedImportIds([]);
          setSelectedFile(null);
          setActiveTab("campanha");
          toast({
            title: "Público-Alvo Carregado! 🎯",
            description: desc,
          });
        }
        localStorage.removeItem("vexo_pending_campaign_audience");
      }
    } catch (e) {
      console.warn("Failed to load pending campaign audience:", e);
    }
  }, [leadRequest, activeClientId]);

  // Handle excel/csv parsed rows
  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] || null;
    if (file && file.name.endsWith(".numbers")) {
      setShowNumbersModal(true);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    setBancoAudience(null);
    setBancoAudienceCriteria(null);
    setLegacyAudienceWarning(null);
    setSelectedFile(file);
    setParseError(null);
    setParsedRows([]);
    setRawUploadedRows([]);
    setUploadedColumns([]);
    setColumnMappings([]);
    setFilterRules([]);

    if (!file) return;
    try {
      const rows = await parseSpreadsheetFile(file);
      const cols = rows.length > 0 ? Object.keys(rows[0]) : [];
      const remembered = findMatchingRememberedMapping(cols, imports);
      const initialMappings = proposeColumnMappings({
        columns: cols,
        sampleRows: rows,
        rememberedMapping: remembered,
        knownCustomFields,
      });

      setRawUploadedRows(rows);
      setUploadedColumns(cols);
      setColumnMappings(initialMappings);

      const mappedRows = rows.map((row) => {
        const mapped = applyColumnMappingsToRow(row, initialMappings, defaultDdd || null);
        return {
          ...row,
          telefone: mapped.telefone,
          nome: mapped.nome,
          dados: mapped.dados,
        };
      });

      setParsedRows(mappedRows);
      setCampaignName(file.name.replace(/\.[^/.]+$/, ""));
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "Falha ao analisar a planilha.");
    }
  }

  function handleColumnMappingsChange(newMappings: ColumnMappingItem[]) {
    setColumnMappings(newMappings);
    if (rawUploadedRows.length > 0) {
      const updatedMappedRows = rawUploadedRows.map((row) => {
        const mapped = applyColumnMappingsToRow(row, newMappings, defaultDdd || null);
        return {
          ...row,
          telefone: mapped.telefone,
          nome: mapped.nome,
          dados: mapped.dados,
        };
      });
      setParsedRows(updatedMappedRows);
    }
  }

  /** Texto do erro de importação: se a planilha ficou incompleta, diz quanto entrou e onde retomar. */
  function explainImportError(err: unknown): string {
    if (err instanceof ImportFileMismatchError) return err.message;
    if (err instanceof ImportBatchError && err.importId) {
      const entered = err.receivedOffset ?? 0;
      return `${err.message} A planilha ficou INCOMPLETA: entraram ${entered.toLocaleString("pt-BR")} de ${err.totalRows.toLocaleString("pt-BR")} linhas. Abra "Banco de Dados" → "Planilhas salvas" e use "Retomar" com o mesmo arquivo — o envio continua de onde parou, sem duplicar.`;
    }
    return err instanceof Error ? err.message : "Erro desconhecido.";
  }

  // Handle sequence step modifications
  function updateCampaignStep(stepId: string, patch: Partial<CampaignSequenceStep & { buttons?: StepActionButton[] }>) {
    setCampaignSequence((current) =>
      current.map((step) => {
        if (step.id !== stepId) return step;
        const next = { ...step, ...patch };
        // Botões mudaram (texto, ordem, apagado): o número e o texto das opções com caminho acompanham (Jornada).
        return patch.buttons ? syncStepReply(next) : next;
      })
    );
  }

  // Ramos por resposta (Jornada): para onde a opção leva. Destino que ainda sai "logo depois" passa a esperar a
  // resposta, que é a única forma que o motor aceita para começo de caminho.
  function handleSetOptionRoute(stepId: string, btnIndex: number, route: BranchRoute) {
    setCampaignSequence((current) =>
      current.map((step) => {
        if (step.id === stepId) return setOptionRoute(step, btnIndex, route);
        if (route && "goTo" in route && step.id === route.goTo && step.triggerMode !== "after_reply") {
          return { ...step, triggerMode: "after_reply" as const };
        }
        return step;
      })
    );
  }

  function handleCreateBranchStep(stepId: string, btnIndex: number) {
    setCampaignSequence((current) => {
      const nova = createCampaignStep("text", current.length + 1, { triggerMode: "after_reply" });
      return [...current.map((step) => (step.id === stepId ? setOptionRoute(step, btnIndex, { goTo: nova.id }) : step)), nova];
    });
  }

  // "Sem resposta em N dias" (Jornada R4). goTo "__nova__" cria a mensagem do lembrete no fim, esperando a resposta.
  function handleSetReplyTimeout(stepId: string, timeout: { days: number; route: BranchRoute } | null) {
    setCampaignSequence((current) => {
      if (timeout?.route && "goTo" in timeout.route && timeout.route.goTo === "__nova__") {
        const nova = createCampaignStep("text", current.length + 1, { triggerMode: "after_reply" });
        return [
          ...current.map((step) =>
            step.id === stepId ? setReplyTimeout(step, { days: timeout.days, route: { goTo: nova.id } }) : step
          ),
          { ...nova, then: "close" as const },
        ];
      }
      return current.map((step) => {
        if (step.id === stepId) return setReplyTimeout(step, timeout);
        if (timeout?.route && "goTo" in timeout.route && step.id === timeout.route.goTo && step.triggerMode !== "after_reply") {
          return { ...step, triggerMode: "after_reply" as const };
        }
        return step;
      });
    });
  }

  // Modelo pronto: "1. Sim" leva a uma mensagem nova (já aberta para escrever), "2. Não" encerra para a pessoa.
  function handleApplyYesNo(stepId: string) {
    setCampaignSequence((current) => {
      const nova = createCampaignStep("text", current.length + 1, { triggerMode: "after_reply" });
      return [
        ...current.map((step) => {
          if (step.id !== stepId) return step;
          let next = {
            ...step,
            buttons: [
              { displayText: "Sim", replyText: "Sim", type: "reply" as const, id: makeOptionId() },
              { displayText: "Não", replyText: "Não", type: "reply" as const, id: makeOptionId() },
            ],
          };
          next = setOptionRoute(next, 0, { goTo: nova.id });
          return setOptionRoute(next, 1, { end: "close" });
        }),
        nova,
      ];
    });
  }

  function addCampaignStep(type: "text" | "image" | "link" | "audio") {
    setCampaignSequence((current) => [
      ...current,
      createCampaignStep(type, current.length + 1),
    ]);
  }

  function removeCampaignStep(stepId: string) {
    setCampaignSequence((current) => {
      const filtered = current.filter((step) => step.id !== stepId);
      return filtered.length > 0
        ? filtered.map((step, idx) => ({ ...step, order: idx + 1 }))
        : [createCampaignStep("text", 1)];
    });
  }

  function moveCampaignStep(stepId: string, direction: -1 | 1) {
    setCampaignSequence((current) => {
      const index = current.findIndex((step) => step.id === stepId);
      const targetIndex = index + direction;
      if (index < 0 || targetIndex < 0 || targetIndex >= current.length) return current;

      const next = [...current];
      const [step] = next.splice(index, 1);
      next.splice(targetIndex, 0, step);
      return next.map((s, idx) => ({ ...s, order: idx + 1 }));
    });
  }

  // Handle trigger sequence image change
  async function handleSequenceImageChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] || null;
    const stepId = selectedImageStepId;
    if (!file || !stepId) return;

    if (!file.type.startsWith("image/")) {
      toast({ title: "Arquivo inválido", description: "Por favor, envie uma imagem.", variant: "destructive" });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast({ title: "Imagem muito grande", description: "O tamanho máximo é de 2MB.", variant: "destructive" });
      return;
    }

    try {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result as string;
        updateCampaignStep(stepId, {
          image: {
            name: file.name,
            type: file.type,
            size: file.size,
            dataUrl,
          },
        });
      };
      reader.readAsDataURL(file);
    } catch {
      toast({ title: "Erro", description: "Falha ao carregar a imagem.", variant: "destructive" });
    } finally {
      event.target.value = "";
      setSelectedImageStepId(null);
    }
  }

  // Generate AI Variations inline for a step
  const handleGenerateStepVariants = async (stepId: string, baseText: string) => {
    if (!activeClientId || !baseText.trim()) {
      toast({ title: "Campo de texto vazio", description: "Digite a mensagem base antes de gerar variações.", variant: "destructive" });
      return;
    }
    try {
      updateCampaignStep(stepId, { textVariants: [] });
      toast({ title: "Gerando variações...", description: "A IA está processando variações humanizadas." });
      const result = await generateTemplateVariants.mutateAsync({
        baseText: baseText.trim(),
        count: variantCount,
        availableVariables,
      });
      const variants = Array.isArray(result.variants) ? result.variants : [];
      updateCampaignStep(stepId, { textVariants: variants });
      if (variants.length === 0) {
        toast({
          title: "Nenhuma variação gerada",
          description: "A IA não devolveu variações. Tente de novo ou ajuste a mensagem base.",
          variant: "destructive",
        });
        return;
      }
      // Antes o texto dizia "3 variações" fixo, independente do que voltava —
      // por isso 8 pedidas apareciam como 3 na tela.
      const pedidas = result.requested ?? variants.length;
      // Descarte visível: o backend joga fora variação que perde o pedido da
      // mensagem (virou manchete, sumiu um número, deixou de perguntar). Sem
      // isto o usuário só via o resultado e não sabia que metade caiu fora.
      const descartadas = result.discardedCount ?? 0;
      const motivos = Array.from(new Set((result.discarded ?? []).map((d) => d.motivo.split(" (")[0])));
      toast({
        title: descartadas > 0 ? "Variações geradas (com descarte)" : "Sucesso!",
        description: [
          variants.length < pedidas
            ? `${variants.length} de ${pedidas} variações geradas.`
            : `${variants.length} variações humanizadas foram geradas.`,
          descartadas > 0
            ? `${descartadas} descartada(s) por não preservar a mensagem: ${motivos.slice(0, 3).join("; ")}.`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      });
    } catch (err) {
      toast({
        title: "Erro ao gerar variações",
        description: err instanceof Error ? err.message : "Erro desconhecido.",
        variant: "destructive",
      });
    }
  };

  const handleCreateConsultant = () => {
    if (!newConsultantName.trim() || !newConsultantLink.trim()) {
      toast({ title: "Campos vazios", description: "Preencha o nome e o link de agendamento.", variant: "destructive" });
      return;
    }
    if (!newConsultantLink.trim().startsWith("http")) {
      toast({ title: "Link invalido", description: "O link de agendamento deve comecar com http:// ou https://.", variant: "destructive" });
      return;
    }
    createConsultant.mutate(
      {
        clientId: activeClientId,
        name: newConsultantName.trim(),
        scheduling_link: newConsultantLink.trim(),
      },
      {
        onSuccess: () => {
          setNewConsultantName("");
          setNewConsultantLink("");
          toast({ title: "Consultor adicionado com sucesso." });
        },
      }
    );
  };

  // Manage Action buttons inside step cards
  function handleAddStepButton(stepId: string) {
    const step = campaignSequence.find((s) => s.id === stepId);
    if (!step) return;
    const currentButtons = step.buttons || [];
    if (currentButtons.length >= 3) {
      toast({ title: "Limite atingido", description: "O limite máximo é de 3 opções de resposta por mensagem." });
      return;
    }
    const updated = [...currentButtons, { displayText: "", replyText: "", type: "reply" as const, id: makeOptionId() }];
    updateCampaignStep(stepId, { buttons: updated });
  }

  function handleRemoveStepButton(stepId: string, btnIndex: number) {
    const step = campaignSequence.find((s) => s.id === stepId);
    if (!step) return;
    const currentButtons = step.buttons || [];
    const updated = currentButtons.filter((_, idx) => idx !== btnIndex);
    updateCampaignStep(stepId, { buttons: updated });
  }

  function handleUpdateStepButton(stepId: string, btnIndex: number, patch: Partial<StepActionButton>) {
    const step = campaignSequence.find((s) => s.id === stepId);
    if (!step) return;
    const currentButtons = step.buttons || [];
    const updated = currentButtons.map((btn, idx) => (idx === btnIndex ? { ...btn, ...patch } : btn));
    updateCampaignStep(stepId, { buttons: updated });
  }

  // Consolidated linear creation submit trigger
  // Editar uma campanha deixava o formulario preenchido sem como limpar: so restava
  // cancelar a edicao (que zerava nome e passos, mas nao o resto) ou sobrescrever a
  // campanha aberta sem perceber. Este handler zera TUDO e volta ao estado de campanha
  // nova — inclusive base selecionada, agendamento, lotes e agente de resposta.
  function formularioTemAlteracao() {
    if (campaignName.trim()) return true;
    if (campaignAgentPrompt.trim()) return true;
    if (selectedFile) return true;
    if (selectedImportIds.length > 0) return true;
    const passosComConteudo = campaignSequence.filter(
      (step) => (step.text || "").trim() || step.image || (step.buttons || []).length > 0
    );
    return passosComConteudo.length > 0;
  }

  function handleNovaCampanha() {
    if (
      formularioTemAlteracao() &&
      !window.confirm(
        editingCampaignId
          ? "Você está editando uma campanha. Começar uma nova descarta as alterações não salvas. Continuar?"
          : "Há conteúdo preenchido neste formulário. Começar uma nova campanha descarta o que não foi salvo. Continuar?"
      )
    ) {
      return;
    }

    setEditingCampaignId(null);
    setCampaignName("");
    setCampaignSequence([createCampaignStep("text", 1)]);
    setCampaignTemplateStrategy("single");
    setCampaignLimitPerRun("50");
    setDispatchCapText("");
    setDispatchOptions(defaultDispatchOptions);
    setReplyAgent("atendimento");
    setCampaignAgentPrompt("");
    setNewTriggerType("manual");
    setNewScheduledAt("");
    setIsRecurring(false);
    setRecurrencePattern("monthly");
    setRecurrenceDayOfMonth(15);
    setRecurrenceDayOfWeek(2);
    setRecurrenceTime("09:00");
    setRecurrenceEndType(null);
    setRecurrenceEndsOn("");
    setRecurrenceMaxOccurrences(12);
    setRecurrenceNoEndConfirmed(false);
    setRecurrenceOverrunConfirmed(false);
    setBatchingEnabled(false);
    setBatchSize("100");
    setBatchIntervalHours("1");
    setMultiAgendaEnabled(false);
    setSelectedImportIds([]);
    setSelectedImportId(ALL_IMPORTS_VALUE);
    setSelectedFile(null);
    setBancoAudience(null);
    setBancoAudienceCriteria(null);
    setLegacyAudienceWarning(null);
    setParsedRows([]);
    setFilterRules([]);
    setParseError(null);
    setSelectedImageStepId(null);

    toast({ title: "Formulário limpo", description: "Pronto para uma nova campanha." });
  }

  const isWithoutSource = useMemo(() => {
    if (selectedFile) return false;
    if (bancoAudience) {
      // Público do Banco escolhido agora (tag na Base de Leads ou vindo do Banco de Dados) com os leads carregados: ao salvar
      // ele vira planilha (createLeadImport) e a campanha passa a apontar para ela. Não é "sem origem". Antes a edição de uma
      // campanha salva ficava "Ninguém selecionado" e com Salvar travado depois de usar a tag (Tinge, 11/12/2026).
      if (publicoEscolhidoAgora && bancoAudienceCriteria && filteredRows.length > 0) return false;
      // Regra CAMPAIGN_WITHOUT_SOURCE: público do Banco sem planilha/importação associada
      const hasImportId = Boolean(selectedImportId && selectedImportId !== ALL_IMPORTS_VALUE && selectedImportId !== "all" && selectedImportId !== "");
      const hasImportIds = selectedImportIds.length > 0;
      const hasCriteriaImport = Boolean(bancoAudienceCriteria?.importId);
      return !hasImportId && !hasImportIds && !hasCriteriaImport;
    }
    if (selectedImportIds.length > 0) return false;
    if (selectedImportId && selectedImportId !== ALL_IMPORTS_VALUE && selectedImportId !== "all" && selectedImportId !== "") return false;
    if (selectedImportId === ALL_IMPORTS_VALUE) return false;
    return true;
  }, [selectedFile, bancoAudience, bancoAudienceCriteria, selectedImportIds, selectedImportId, filteredRows.length, publicoEscolhidoAgora]);

  const { data: campaignRecipientsData } = useCampaignRecipients(editingCampaignId);
  // Editando campanha que já existe: quantas pessoas em cada ponto da Jornada, ao vivo (R5).
  const { data: jornadaAoVivo } = useJornadaContagem(editingCampaignId);

  const alreadyReceivedCount = useMemo(() => {
    const rows = selectedFile ? previewRows : filteredRows;
    if (editingCampaignId && campaignRecipientsData?.recipients && campaignRecipientsData.recipients.length > 0) {
      const sentPhones = new Set<string>();
      const sentLeadIds = new Set<string>();
      for (const r of campaignRecipientsData.recipients) {
        if (r.status === "sent" || r.status === "claimed") {
          const digits = String(r.telefone || "").replace(/\D/g, "");
          if (digits) {
            sentPhones.add(digits);
            if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
              sentPhones.add(digits.slice(2));
            } else if (digits.length === 10 || digits.length === 11) {
              sentPhones.add(`55${digits}`);
            }
          }
          if (r.leadId) sentLeadIds.add(String(r.leadId));
        }
      }
      if (sentPhones.size > 0 || sentLeadIds.size > 0) {
        let matchCount = 0;
        for (const row of rows) {
          const d = String(row.telefone || "").replace(/\D/g, "");
          const ddi = d.startsWith("55") ? d : `55${d}`;
          const nonDdi = d.startsWith("55") ? d.slice(2) : d;
          const id = String(row.id || "");
          if (
            (d && (sentPhones.has(d) || sentPhones.has(ddi) || sentPhones.has(nonDdi))) ||
            (id && sentLeadIds.has(id))
          ) {
            matchCount++;
          }
        }
        return matchCount;
      }
      return campaignRecipientsData?.counts?.sent ?? 0;
    }

    if (rows && rows.length > 0) {
      const count = rows.filter((r: any) => Boolean(r.dispatched)).length;
      if (count > 0) return count;
    }

    if (importedItemsData?.items?.length && rows?.length) {
      const sentPhones = new Set<string>();
      for (const it of importedItemsData.items) {
        if ((it as any).dispatched && it.telefone) {
          const digits = String(it.telefone).replace(/\D/g, "");
          if (digits) {
            sentPhones.add(digits);
            if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
              sentPhones.add(digits.slice(2));
            } else if (digits.length === 10 || digits.length === 11) {
              sentPhones.add(`55${digits}`);
            }
          }
        }
      }
      if (sentPhones.size > 0) {
        let matches = 0;
        for (const row of rows) {
          const d = String(row.telefone || "").replace(/\D/g, "");
          const ddi = d.startsWith("55") ? d : `55${d}`;
          const nonDdi = d.startsWith("55") ? d.slice(2) : d;
          if (d && (sentPhones.has(d) || sentPhones.has(ddi) || sentPhones.has(nonDdi))) matches++;
        }
        if (matches > 0) return matches;
      }
    }

    return editingCampaignId ? (campaignRecipientsData?.counts?.sent ?? 0) : 0;
  }, [editingCampaignId, campaignRecipientsData, selectedFile, previewRows, filteredRows, importedItemsData]);

  async function handleCreateAndDispatch({ deliberateDispatch = false }: { deliberateDispatch?: boolean } = {}) {
    if (resolveEffectiveTrigger(newTriggerType, deliberateDispatch) === "scheduled") {
      if (!newScheduledAt) {
        toast({
          title: "Data e hora obrigatórias",
          description: "Informe a data e o horário para o agendamento do disparo.",
          variant: "destructive",
        });
        return;
      }
      const scheduledIso = campaignLocalDateTimeToUtcIso(newScheduledAt);
      if (!scheduledIso || isScheduledDateInPast(scheduledIso, { graceMs: 0 })) {
        toast({
          title: "Data de agendamento já passou",
          description: "A data e a hora do disparo agendado já passaram. Escolha uma data e horário futuros.",
          variant: "destructive",
        });
        return;
      }
    }

    const enabledSteps = campaignSequence.filter((s) => s.enabled);
    const validation = validateCampaignSubmission({
      activeClientId,
      campaignName,
      hasFile: !!selectedFile,
      hasBancoAudience: !!bancoAudience,
      selectedImportIds,
      selectedImportId,
      enabledStepsCount: enabledSteps.length,
      filteredRowsCount: filteredRows.length,
    });
    if (!validation.isValid) {
      toast({
        title: "Atenção",
        description: validation.errorMessage || "Verifique os dados da campanha.",
        variant: "destructive",
      });
      return;
    }

    // ⚡ ITEM 1: Checa se a campanha alvo já tem lotes pendentes ("scheduled", "running", "paused")
    const targetCampaign = editingCampaignId
      ? campaigns.find((c) => c.id === editingCampaignId)
      : campaigns.find((c) => c.name?.trim().toLowerCase() === campaignName.trim().toLowerCase());
    const targetCampaignId = targetCampaign?.id;

    const pendingBatches = targetCampaignId
      ? dispatches.filter(
          (d) =>
            d.campaign_id === targetCampaignId &&
            (d.status === "scheduled" || d.status === "running" || d.status === "paused")
        )
      : [];

    if (pendingBatches.length > 0) {
      const pendingRecipients = pendingBatches.reduce((acc, d) => acc + (d.target_count ?? 0), 0);
      setDuplicateWarningState({
        open: true,
        campaignName: targetCampaign?.name || campaignName.trim(),
        pendingBatches,
        pendingRecipientsCount: pendingRecipients,
        isProcessing: false,
      });
      return;
    }

    await executeCreateAndDispatch({ deliberateDispatch });
  }

  async function handleCancelPreviousAndCreate() {
    if (!duplicateWarningState) return;
    setDuplicateWarningState((prev) => (prev ? { ...prev, isProcessing: true } : null));

    try {
      const token = await getIdToken();
      // TRAVA: apenas lotes que não estejam "running" são cancelados
      const batchesToCancel = duplicateWarningState.pendingBatches.filter((b) => b.status !== "running");

      for (const batch of batchesToCancel) {
        await fetch(`${API_BASE_URL}/api/campaigns/dispatches/${batch.id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
      }

      setDuplicateWarningState(null);
      await executeCreateAndDispatch();
    } catch (err) {
      toast({
        title: "Erro ao cancelar lotes anteriores",
        description: err instanceof Error ? err.message : "Não foi possível cancelar as filas antigas.",
        variant: "destructive",
      });
      setDuplicateWarningState(null);
    }
  }

  async function handleCreateAnyway() {
    setDuplicateWarningState(null);
    await executeCreateAndDispatch();
  }

  // F5: editar campanha com lotes em aberto não precisa cancelar e recriar. Salvar (sem disparo deliberado) só grava a
  // campanha; o servidor passa intervalo, horário e chip aos lotes que não acabaram, e o texto novo já sai pelos passos.
  async function handleSaveOnly() {
    setDuplicateWarningState(null);
    await executeCreateAndDispatch({ deliberateDispatch: false });
  }

  // Prévia da recorrência com o MESMO critério do salvamento: origem, filtros, texto e limite por envio.
  const recurrencePreviewInput = useMemo(() => {
    if (!isRecurring || !activeClientId) return null;
    const pendingSpreadsheet = Boolean(selectedFile || bancoAudience);
    return {
      clientId: activeClientId,
      importId: pendingSpreadsheet || selectedImportId === ALL_IMPORTS_VALUE ? null : selectedImportId,
      importIds: pendingSpreadsheet ? [] : selectedImportIds,
      pendingRows: pendingSpreadsheet ? filteredRows.length : null,
      // recorrente não tem limite por envio: o público é inteiro
      limitPerRun: null,
      analyticsMeta: { segmentation: buildSegmentationFromRules(filterRules), sequence: campaignSequence.map(dropHiddenReply) },
    };
  }, [
    isRecurring, activeClientId, selectedFile, bancoAudience,
    selectedImportId, selectedImportIds, filteredRows.length, filterRules, campaignSequence,
  ]);

  function resetFormAfterSave() {
    setSelectedFile(null);
    setBancoAudience(null);
    setBancoAudienceCriteria(null);
    setLegacyAudienceWarning(null);
    setParsedRows([]);
    setFilterRules([]);
    setBatchingEnabled(false);
    setBatchSize("100");
    setBatchIntervalHours("1");
    setDispatchCapText("");
    setCampaignName("");
    setEditingCampaignId(null);
    setEditTriggerType("manual");
    setEditScheduledAt("");
    setCampaignSequence([createCampaignStep("text", 1)]);
    setNewConsultantName("");
    setNewConsultantLink("");
    setMultiAgendaEnabled(false);
    setNewScheduledAt("");
    setNewTriggerType("manual");
    setIsRecurring(false);
    setRecurrencePattern("monthly");
    setRecurrenceDayOfMonth(15);
    setRecurrenceDayOfWeek(2);
    setRecurrenceTime("09:00");
    setRecurrenceEndType(null);
    setRecurrenceEndsOn("");
    setRecurrenceMaxOccurrences(12);
    setRecurrenceNoEndConfirmed(false);
    setRecurrenceOverrunConfirmed(false);
  }

  async function executeCreateAndDispatch({ deliberateDispatch = false }: { deliberateDispatch?: boolean } = {}) {
    const gatilho = resolveEffectiveTrigger(newTriggerType, deliberateDispatch);
    if (gatilho === "scheduled") {
      if (!newScheduledAt) {
        toast({
          title: "Data e hora obrigatórias",
          description: "Informe a data e o horário para o agendamento do disparo.",
          variant: "destructive",
        });
        return;
      }
      const scheduledIso = campaignLocalDateTimeToUtcIso(newScheduledAt);
      if (!scheduledIso || isScheduledDateInPast(scheduledIso, { graceMs: 0 })) {
        toast({
          title: "Data de agendamento já passou",
          description: "A data e a hora do disparo agendado já passaram. Escolha uma data e horário futuros.",
          variant: "destructive",
        });
        return;
      }
    }

    const erroIntervalo = validateLeadInterval(dispatchOptions);
    if (erroIntervalo) {
      toast({ title: "Intervalo entre envios inválido", description: erroIntervalo, variant: "destructive" });
      return;
    }

    if (filteredRows.length === 0) {
      toast({
        title: "Nenhum lead selecionado",
        description: "Não é possível disparar uma campanha sem nenhum lead selecionado.",
        variant: "destructive",
      });
      return;
    }

    setIsSubmitting(true);
    setSubmittingStatus("Preparando importação de leads...");

    try {
      let finalImportId = selectedImportId;
      let finalRowsCount = 0;

      // 1. If upload a new file, run lead import first
      if (selectedFile && filteredRows.length > 0) {
        setSubmittingStatus("Processando planilha e aplicando round-robin...");
        const activeLinks = multiAgendaEnabled
          ? consultants.filter(c => c.active).map(c => c.scheduling_link)
          : [];

        // Apply Round-Robin directly on rows
        const finalRows = activeLinks.length > 0
          ? filteredRows.map((row, idx) => ({
              ...row,
              scheduling_link: activeLinks[idx % activeLinks.length],
            }))
          : filteredRows;

        finalRowsCount = finalRows.length;

        const importRes = await createLeadImport.mutateAsync({
          clientId: activeClientId,
          sourceName: selectedFile.name,
          sourceType: selectedFile.name.split(".").pop()?.toLowerCase() || "spreadsheet",
          rows: finalRows,
          onProgress: (p) => setSubmittingStatus(describeImportProgress(p)),
        });
        finalImportId = importRes.item.id;
      } else if (bancoAudience && filteredRows.length > 0) {
        setSubmittingStatus("Registrando público do Banco de Dados...");
        finalRowsCount = filteredRows.length;
        const importRes = await createLeadImport.mutateAsync({
          clientId: activeClientId,
          sourceName: bancoAudience.description || `Banco de Dados (${filteredRows.length} leads)`,
          sourceType: "banco",
          rows: filteredRows,
          onProgress: (p) => setSubmittingStatus(describeImportProgress(p)),
        });
        finalImportId = importRes.item.id;
      }

      setSubmittingStatus("Configurando campanha e timeline...");
      const limitPerRun = Number.parseInt(campaignLimitPerRun, 10) || 50;

      // Make sure template strategy matches variants state
      const hasVariants = campaignSequence.some(s => s.textVariants && s.textVariants.length > 0);
      const templateStrategy: "single" | "ai_variations" = hasVariants ? "ai_variations" : "single";

      const limitForCampaign = batchingEnabled ? (Number.parseInt(batchSize, 10) || 100) : limitPerRun;

      // Quem responde o lead que reagir a este disparo. O backend escolhe o
      // cerebro pelo ROTEIRO existir (campaign_prompt_id), nao pelo mode — entao
      // campanha sem roteiro continua caindo no agente de atendimento, que e o
      // comportamento de hoje.
      let campaignMode: "disparo" | "agente" = "disparo";
      let campaignPromptId: string | null = null;
      if (replyAgent === "campanha" && campaignAgentPrompt.trim()) {
        setSubmittingStatus("Salvando o roteiro da campanha...");
        const promptSalvo = await saveCampaignPrompt.mutateAsync({
          clientId: activeClientId,
          name: `Roteiro — ${campaignName.trim()}`,
          content: campaignAgentPrompt.trim(),
        });
        campaignMode = "agente";
        campaignPromptId = promptSalvo.id;
      }

      const campaignPayload = {
        name: campaignName.trim(),
        clientId: activeClientId,
        importId: finalImportId === ALL_IMPORTS_VALUE ? null : finalImportId,
        importIds: (selectedFile || bancoAudience) ? [] : selectedImportIds,
        // "Todas as planilhas" escolhido de propósito vai escrito: importId NULL sozinho não distingue intenção de
        // origem perdida. Campo à parte para o backend antigo ignorar sem quebrar.
        ...(!selectedFile && !bancoAudience && finalImportId === ALL_IMPORTS_VALUE && selectedImportIds.length === 0
          ? { importSource: "__all__" as const }
          : {}),
        limitPerRun: limitForCampaign,
        mode: campaignMode,
        campaignPromptId,
        startsAt: null,
        endsAt: null,
        isRecurring,
        recurrencePattern: isRecurring ? recurrencePattern : null,
        recurrenceDayOfMonth: isRecurring && recurrencePattern === "monthly" ? recurrenceDayOfMonth : null,
        recurrenceDayOfWeek: isRecurring && (recurrencePattern === "weekly" || recurrencePattern === "biweekly") ? recurrenceDayOfWeek : null,
        recurrenceTime: isRecurring ? recurrenceTime : null,
        ...(isRecurring
          ? {
              recurrenceEndType,
              recurrenceEndsOn: recurrenceEndType === "until_date" ? recurrenceEndsOn || null : null,
              recurrenceMaxOccurrences: recurrenceEndType === "count" ? recurrenceMaxOccurrences : null,
              recurrenceNoEndConfirmed: recurrenceEndType === "never" ? recurrenceNoEndConfirmed : false,
              recurrenceOverrunConfirmed,
            }
          : {}),
        analyticsMeta: {
          audienceCriteria: (bancoAudience && bancoAudienceCriteria)
            ? {
                ...bancoAudienceCriteria,
                description: bancoAudience.description || bancoAudienceCriteria.description || null,
                totalCount: typeof bancoAudience.count === "number" ? bancoAudience.count : (bancoAudienceCriteria.totalCount ?? null),
                savedAt: bancoAudienceCriteria.savedAt || new Date().toISOString(),
              }
            : null,
          // Segmentação unificada: as regras dinâmicas (coluna/operador/valor) viram o
          // filtro de disparo. Mesmo shape do catálogo da empresa e do matcher do backend.
          segmentation: buildSegmentationFromRules(filterRules),
          message: campaignSequence.find(s => s.type === "text")?.text || "",
          image: campaignSequence.find(s => s.type === "image")?.image,
          sequence: campaignSequence.map(dropHiddenReply),
          dispatchOptions: {
            ...withResolvedDispatchChips(dispatchOptions, evolutionInstanceOptions),
            handoffChipIds: (Array.isArray(dispatchOptions.handoffChipIds) ? dispatchOptions.handoffChipIds : (dispatchOptions.handoffChipId ? [dispatchOptions.handoffChipId] : []))
              .filter((id) => evolutionInstanceOptions.some((inst) => inst.id === id)),
            handoffChipId: (Array.isArray(dispatchOptions.handoffChipIds) ? dispatchOptions.handoffChipIds : (dispatchOptions.handoffChipId ? [dispatchOptions.handoffChipId] : []))
              .filter((id) => evolutionInstanceOptions.some((inst) => inst.id === id))[0] || null,
            replyAgent,
            // "Só enviar os passos" silencia o chatbot: e o waitForReply que faz
            // o roteamento parar em skipped_disparo_only. Nas outras duas opcoes
            // o lead segue para um agente.
            waitForReply: replyAgent === "passos" ? true : dispatchOptions.waitForReply,
            aiAssisted: hasVariants,
            // Ritmo do envio em lotes salvo na campanha: quem abrir a campanha depois (ou o rascunho do agente) já vê
            // tamanho, frequência e máximo por dia, sem depender do que ficou no navegador.
            batching: batchingEnabled && !isRecurring
              ? {
                  enabled: true,
                  size: Number.parseInt(batchSize, 10) || 100,
                  intervalHours: Number.parseFloat(batchIntervalHours) || 1,
                  maxPerDay: Number.parseInt(batchMaxPerDay, 10) || null,
                }
              : { enabled: false },
            templateStrategy,
            templateVariantCount: hasVariants ? (campaignSequence.find(s => s.type === "text")?.textVariants?.length || 0) : 0,
          },
        },
      };

      const savedCampaign = await saveCampaignWithSelfHeal({
        editingCampaignId,
        payload: campaignPayload,
        updateCampaign: updateCampaign.mutateAsync,
        createCampaign: createCampaign.mutateAsync,
        onOrphanRecovered: () => {
          setEditingCampaignId(null);
          toast({
            title: "A campanha anterior nao existe mais",
            description: "Criando uma nova campanha com os dados atuais.",
          });
        },
      });
      const campaignId = savedCampaign.id;
      let repetidos: RepeatCheckOutcome | null = null;

      // A edição removeu proteção anti-ban: o salvar respeita, mas nunca em silêncio.
      const protecaoRemovida = savedCampaign.dispatchProtectionWarnings || [];
      if (protecaoRemovida.length > 0) {
        toast({
          title: "Atenção: proteção contra bloqueio removida",
          description: `Esta edição removeu: ${protecaoRemovida.map((w) => w.label).join(", ")}. Confira antes do próximo envio.`,
          variant: "destructive",
        });
      }

      // Campanha que repete: os lotes nascem das ocorrências, no agendador. Nada de envio avulso aqui — ele somaria
      // um disparo extra ao primeiro envio da repetição.
      if (isRecurring) {
        toast({
          title: "Campanha recorrente salva",
          description: savedCampaign.next_run_label
            ? `Próximo envio: ${savedCampaign.next_run_label}.`
            : "A repetição foi salva.",
        });
        if (savedCampaign.recurrenceLoad?.message) {
          toast({
            title: savedCampaign.recurrenceLoad.overrun ? "Atenção: envios vão ser pulados" : "Duração de cada envio",
            description: savedCampaign.recurrenceLoad.message,
          });
        }
        for (const aviso of savedCampaign.recurrenceWarnings || []) {
          toast({ title: "Atenção: sem variações do texto", description: aviso });
        }
        resetFormAfterSave();
        await Promise.allSettled([refetchCampaigns(), refetchDispatches(), refetchImports(), refetchPending()]);
        setActiveTab("agendamentos");
        return;
      }

      // Salvar não dispara (ver lib/campaignSaveActions.ts): edição nunca cria lote; rascunho novo também não.
      const isEdit = Boolean(editingCampaignId) && savedCampaign.id === editingCampaignId;
      const effectiveTrigger = gatilho;
      const plano = planAfterCampaignSave({ isEdit, isRecurring: false, trigger: effectiveTrigger, deliberateDispatch });
      if (!plano.createDispatch) {
        if (isEdit) {
          // Lotes ainda não disparados guardam a versão anterior das mensagens: o dono decide atualizar ou manter.
          let pendentes: CampaignDispatch[] = [];
          try {
            const tokenLotes = await getIdToken();
            const resLotes = await fetch(`${API_BASE_URL}/api/campaigns/${campaignId}/dispatches`, {
              headers: { Authorization: `Bearer ${tokenLotes}` },
            });
            if (resLotes.ok) {
              const dados = await resLotes.json();
              pendentes = pendingDispatchesForUpdate((dados?.dispatches || []) as CampaignDispatch[]);
            }
          } catch (err) {
            console.warn("[LeadImports] não foi possível listar os lotes pendentes da campanha:", err);
          }
          if (pendentes.length > 0) {
            setPendingDispatchUpdate({ dispatchIds: pendentes.map((d) => d.id), steps: campaignSequence });
          }
          toast({
            title: "Campanha atualizada",
            description: "Salvar não dispara: nenhum envio novo foi criado.",
          });
        } else {
          toast({
            title: "Campanha salva como rascunho",
            description: "Nenhum envio foi criado. Para enviar, escolha Disparar Agora ou Agendado.",
          });
        }
        resetFormAfterSave();
        await Promise.allSettled([refetchCampaigns(), refetchDispatches(), refetchImports(), refetchPending()]);
        setActiveTab("agendamentos");
        return;
      }

      setSubmittingStatus("Registrando lote na fila de envios...");

      // 2. Register Dispatch Batch Execution
      const token = await getIdToken();
      const scheduledIso = gatilho === "scheduled" && newScheduledAt ? campaignLocalDateTimeToUtcIso(newScheduledAt) : null;

      let totalLeads = 0;
      if (selectedFile || bancoAudience) {
        totalLeads = finalRowsCount;
      } else {
        totalLeads = filteredRows.length;
      }

      if (batchingEnabled && totalLeads > 0) {
        const size = Number.parseInt(batchSize, 10) || 100;
        const interval = Number.parseFloat(batchIntervalHours) || 1;
        const numBatches = Math.ceil(totalLeads / size);
        let firstBatchTrigger: DispatchTriggerOutcome | null = null;

        let baseDate = gatilho === "scheduled" && scheduledIso ? new Date(scheduledIso) : new Date();
        // Horário de cada lote: pula a noite e o fim de semana fora da janela e respeita o máximo por dia
        // (lib/batchSchedule.ts). Antes era início + i × intervalo, e os lotes da noite se amontoavam na abertura.
        const sendWindowDaEmpresa = (selectedLeadClient?.n8n_settings as { send_window?: unknown } | undefined)?.send_window;
        const horariosDosLotes = planBatchTimes({
          start: baseDate,
          count: numBatches,
          intervalHours: interval,
          size,
          maxPerDay: Number.parseInt(batchMaxPerDay, 10) || null,
          sendWindow: sendWindowDaEmpresa,
        });
        // "Disparar agora" fora do horário: o lote 1 vira agendado para a abertura, em vez de ser recusado.
        const primeiroAgora = horariosDosLotes[0] && horariosDosLotes[0].getTime() - Date.now() <= 60_000;

        for (let i = 0; i < numBatches; i++) {
          const offset = i * size;
          const batchDate = horariosDosLotes[i] || new Date(baseDate.getTime() + i * interval * 60 * 60 * 1000);
          const batchScheduledIso = batchDate.toISOString();
          let batchTriggerType = "scheduled";
          if (gatilho === "manual" && i === 0 && primeiroAgora) batchTriggerType = "manual";
          if (gatilho === "draft") batchTriggerType = "draft";

          const dispatchRes = await fetch(`${API_BASE_URL}/api/campaigns/${campaignId}/dispatches`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(
              buildDispatchRequestBody({
                name: `${campaignName.trim()} — Lote ${i + 1}/${numBatches}`,
                steps: campaignSequence,
                triggerType: batchTriggerType,
                scheduledAt: batchTriggerType === "scheduled" ? batchScheduledIso : null,
                dispatchOptions,
                chips: evolutionInstanceOptions,
                limitPerRun: size,
                offset,
              })
            ),
          });
          if (!dispatchRes.ok) throw new Error(await readApiErrorMessage(dispatchRes, `Erro ao registrar lote ${i + 1} de disparo`));
          const dispatchData = await dispatchRes.json();
          const dispatchId = dispatchData.dispatch.id;

          // Se for manual e for o primeiro lote, dispara imediatamente (depois de perguntar sobre quem já recebeu outra campanha)
          if (i === 0 && batchTriggerType === "manual") {
            setSubmittingStatus("Conferindo quem já recebeu outra campanha...");
            repetidos = await ensureRepeatDecision(campaignId);
            if (repetidos !== "cancelado") {
              setSubmittingStatus(`Disparando lote 1/${numBatches}...`);
              firstBatchTrigger = await triggerDispatchWithWindowConfirm(token, dispatchId, askToForceOutsideWindow);
            }
          }
        }
        // Agendada (sem lote imediato): pergunta agora; a escolha vale quando os lotes saírem no horário.
        if (repetidos === null && gatilho !== "draft") repetidos = await ensureRepeatDecision(campaignId);
        const hasConnectedChips = evolutionInstanceOptions.length > 0 || Boolean(selectedLeadClient?.n8n_settings?.dispatch_webhook_url);
        if (repetidos === "cancelado") {
          toast({
            title: `${numBatches} lotes criados, nada disparado`,
            description: "Você escolheu não disparar. Os lotes que tiverem quem já recebeu outra campanha param e esperam sua escolha na Fila de Envios.",
          });
        } else if (firstBatchTrigger?.kind === "declined") {
          toast({
            title: `${numBatches} lotes criados`,
            description: `O lote 1 não foi disparado: fora da janela de envio (${firstBatchTrigger.details.start}–${firstBatchTrigger.details.end}). A janela abre ${firstBatchTrigger.details.nextOpeningLocal}; dispare pela fila quando quiser.`,
          });
        } else if (firstBatchTrigger?.kind === "failed") {
          toast({
            title: `${numBatches} lotes criados, mas o lote 1 não disparou`,
            description: firstBatchTrigger.message,
            variant: "destructive",
          });
        } else {
          toast({
            title: "Sucesso!",
            description: hasConnectedChips
              ? `${numBatches} lotes criados e enfileirados com sucesso.`
              : `${numBatches} lotes criados, mas não vão disparar até conectar um chip.`,
          });
        }
      } else {
        const effectiveTriggerType = gatilho;
        const dispatchRes = await fetch(`${API_BASE_URL}/api/campaigns/${campaignId}/dispatches`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(
            buildDispatchRequestBody({
              name: `${campaignName.trim()} — Lote Principal`,
              // SPEC 17: sem limite digitado, o lote cobre o público inteiro (não manda limitPerRun).
              limitPerRun: parseDispatchCap(dispatchCapText),
              steps: campaignSequence,
              triggerType: effectiveTriggerType,
              scheduledAt: effectiveTriggerType === "scheduled" ? scheduledIso : null,
              dispatchOptions,
              chips: evolutionInstanceOptions,
            })
          ),
        });
        if (!dispatchRes.ok) throw new Error(await readApiErrorMessage(dispatchRes, "Erro ao registrar lote de disparo"));
        const dispatchData = await dispatchRes.json();
        const dispatchId = dispatchData.dispatch.id;

        const hasConnectedChips = evolutionInstanceOptions.length > 0 || Boolean(selectedLeadClient?.n8n_settings?.dispatch_webhook_url);

        // 3. Trigger immediate execution if manual
        if (effectiveTriggerType !== "draft") {
          setSubmittingStatus("Conferindo quem já recebeu outra campanha...");
          repetidos = await ensureRepeatDecision(campaignId);
        }
        if (effectiveTriggerType === "manual" && repetidos === "cancelado") {
          toast({
            title: "Campanha salva, nada disparado",
            description: "Você escolheu não disparar. O lote fica na Fila de Envios; dispare de lá quando quiser.",
          });
        } else if (effectiveTriggerType === "manual") {
          setSubmittingStatus("Disparando lote de envios...");
          const trigger = await triggerDispatchWithWindowConfirm(token, dispatchId, askToForceOutsideWindow);
          if (trigger.kind === "declined") {
            toast({
              title: "Campanha salva, lote não disparado",
              description: `Fora da janela de envio (${trigger.details.start}–${trigger.details.end}). Nada foi enviado. A janela abre ${trigger.details.nextOpeningLocal}; dispare pela fila quando quiser.`,
            });
          } else if (trigger.kind === "failed") {
            toast({ title: "Campanha salva, mas o lote não disparou", description: trigger.message, variant: "destructive" });
          } else {
            toast({ title: "Sucesso!", description: "O lote de disparos foi iniciado com sucesso." });
          }
        } else if (effectiveTriggerType === "draft") {
          toast({
            title: "Campanha salva!",
            description: hasConnectedChips
              ? "Campanha salva como rascunho (Stand by)."
              : "Campanha salva, mas não vai disparar até conectar um chip.",
          });
        } else {
          toast({
            title: "Sucesso!",
            description: hasConnectedChips
              ? "Lote de disparos agendado com sucesso."
              : "Campanha agendada, mas não vai disparar até conectar um chip.",
          });
        }
      }

      // Reset form and view queue
      resetFormAfterSave();
      await Promise.allSettled([refetchCampaigns(), refetchDispatches(), refetchImports(), refetchPending()]);
      setActiveTab("agendamentos");
    } catch (err) {
      toast({
        title: "Erro na operação",
        description: err instanceof ImportBatchError || err instanceof ImportFileMismatchError ? explainImportError(err) : err instanceof Error ? err.message : "Erro desconhecido ao processar lote.",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
      setSubmittingStatus(null);
    }
  }

  // Actions for existing dispatches (executions)
  const handleTriggerDispatchBatch = async (dispId: string) => {
    try {
      const token = await getIdToken();
      const trigger = await triggerDispatchWithWindowConfirm(token, dispId, askToForceOutsideWindow);
      if (trigger.kind === "failed") throw new Error(trigger.message || "Erro ao iniciar lote.");
      if (trigger.kind === "declined") {
        toast({
          title: "Lote não disparado",
          description: `Fora da janela de envio (${trigger.details.start}–${trigger.details.end}). Nada foi enviado e o lote continua como estava. A janela abre ${trigger.details.nextOpeningLocal}.`,
        });
        return;
      }
      toast({ title: "Lote iniciado", description: "Processamento de envios em andamento." });
      refetchDispatches();
    } catch (err) {
      toast({ title: "Erro", description: err instanceof Error ? err.message : "Não foi possível iniciar.", variant: "destructive" });
    }
  };

  const handlePauseDispatchBatch = async (dispId: string) => {
    try {
      const token = await getIdToken();
      const res = await fetch(`${API_BASE_URL}/api/campaigns/dispatches/${dispId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "paused" }),
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Erro ao pausar lote"));
      toast({ title: "Lote pausado" });
      refetchDispatches();
    } catch (err) {
      toast({ title: "Erro", description: err instanceof Error ? err.message : "Não foi possível pausar.", variant: "destructive" });
    }
  };

  const handleQuickChipChange = async (campaignId: string, chipId: string, chipName: string) => {
    try {
      const token = await getIdToken();
      const res = await fetch(`${API_BASE_URL}/api/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          evolutionInstanceId: chipId,
          dispatchChipIds: [chipId],
          analyticsMeta: {
            dispatchOptions: {
              evolutionInstanceId: chipId,
              dispatchChipIds: [chipId],
            },
          },
        }),
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Erro ao atualizar chip da campanha"));
      await refetchCampaigns();
    } catch (err) {
      toast({
        title: "Erro ao trocar chip",
        description: err instanceof Error ? err.message : "Não foi possível atualizar o chip.",
        variant: "destructive",
      });
      throw err;
    }
  };

  const handleDeleteMultipleDispatches = async (dispIds: string[]) => {
    if (dispIds.length === 0) return;
    try {
      const token = await getIdToken();
      let successCount = 0;
      for (const id of dispIds) {
        const res = await fetch(`${API_BASE_URL}/api/campaigns/dispatches/${id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) successCount++;
      }
      toast({
        title: "Lotes removidos",
        description: `${successCount} ${successCount === 1 ? "lote removido" : "lotes removidos"} com sucesso.`,
      });
      refetchDispatches();
    } catch (err) {
      toast({
        title: "Erro",
        description: err instanceof Error ? err.message : "Não foi possível remover.",
        variant: "destructive",
      });
    }
  };

  const handleDeleteDispatchBatch = async (dispId: string) => {
    // Quantos leads ficam sem receber. Excluir um lote pausado com milhares de
    // leads pendentes e irreversivel, e o numero e a unica coisa que deixa o
    // tamanho da decisao visivel antes do clique.
    const lote = dispatches.find((d) => d.id === dispId);
    const enviados = lote?.sent_count ?? 0;
    const alvo = lote?.target_count ?? null;
    const pendentes = alvo != null ? Math.max(0, alvo - enviados - (lote?.failed_count ?? 0)) : null;

    const enviadosAviso = enviados > 0 ? `\n\nℹ️ ${enviados} destinatários já receberam mensagem deste lote. O histórico permanecerá preservado no Inbox.` : "";

    const aviso =
      pendentes != null && pendentes > 0
        ? `Excluir o lote "${lote?.name || dispId}" permanentemente?\n\n${pendentes} ${pendentes === 1 ? "lead ficará" : "leads ficarão"} sem receber.${enviadosAviso}\n\nEsta ação não pode ser desfeita.`
        : `Excluir o lote "${lote?.name || dispId}" permanentemente do histórico?${enviadosAviso}\n\nEsta ação não pode ser desfeita.`;

    if (!confirm(aviso)) return;
    try {
      const token = await getIdToken();
      const res = await fetch(`${API_BASE_URL}/api/campaigns/dispatches/${dispId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Erro ao excluir lote"));
      toast({ title: "Lote removido" });
      refetchDispatches();
    } catch (err) {
      toast({ title: "Erro", description: err instanceof Error ? err.message : "Não foi possível remover.", variant: "destructive" });
    }
  };

  const handleDownloadFailedCsv = async (disp: CampaignDispatch) => {
    try {
      const token = await getIdToken();
      const res = await fetch(`${API_BASE_URL}/api/campaigns/dispatches/${disp.id}/failed?format=csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Falha ao gerar a planilha"));
      await baixarCsvDoServidorComoXlsx(res, `falhas-${nomeArquivoSeguro(disp.name)}-${disp.id}`, "Falhas");
    } catch (err) {
      toast({ title: "Erro de download", description: err instanceof Error ? err.message : "Não foi possível obter o CSV de falhas.", variant: "destructive" });
    }
  };

  // Público por tag escolhido no passo "Base de Leads": mesmo formato do público que vem do Banco de Dados.
  const usarPublicoPorTag = async (tags: string[]) => {
    if (!activeClientId || tags.length === 0) return;
    try {
      const res = await fetchCampaignAudience(leadRequest, { clientId: activeClientId, stages: [], tags, rules: [] });
      if (res.truncated) {
        toast({
          title: "Público limitado ao teto",
          description: `O público foi cortado no teto máximo de ${res.total.toLocaleString("pt-BR")} leads.`,
        });
      }
      const contacts = (res.items || []).map((c) => ({ id: c.id, telefone: c.phone || c.telefone || "", nome: c.nome || "" }));
      const desc = `Tag ${tags.map((t) => `"${t}"`).join(" ou ")} (${contacts.length.toLocaleString("pt-BR")} leads)`;
      setLegacyAudienceWarning(null);
      setFilterRules([]);
      setParsedRows(contacts);
      setBancoAudience({ description: desc, count: contacts.length, optedOut: res.optedOut ?? null });
      setPublicoEscolhidoAgora(true);
      setBancoAudienceCriteria({
        clientId: activeClientId,
        stages: [],
        tags,
        rules: [],
        importId: null,
        importScope: "all",
        description: desc,
        totalCount: contacts.length,
        savedAt: new Date().toISOString(),
      });
      toast({ title: "Público-Alvo Carregado! 🎯", description: desc });
    } catch (err: any) {
      console.error("[LeadImports] Erro ao carregar público por tag:", err);
      toast({
        variant: "destructive",
        title: "Erro ao carregar público da tag",
        description: err?.message || "Falha ao conectar com o banco de dados.",
      });
    }
  };

  const abrirVex = () => {
    if (!activeClientId) return;
    vexCriadasRef.current = new Map();
    setIsVexOpen(true);
    registrarEventoVex(getIdToken, activeClientId, "aberto");
    void lerTagsVex(getIdToken, activeClientId).then(setVexTags).catch(() => setVexTags([]));
  };

  const handleEditCampaign = (c: Campaign) => {
    setPublicoEscolhidoAgora(false);
    if (!c || !c.id) {
      toast({
        title: "Erro ao carregar",
        description: "Não foi possível carregar os dados desta campanha.",
        variant: "destructive",
      });
      return;
    }

    const meta = c.analytics_meta || {};
    const seq = normalizeCampaignSequence(c.analytics_meta);
    const limitPerRun = c.limit_per_run || 50;

    setEditingCampaignId(c.id);
    setCampaignName(c.name || "");
    setCampaignLimitPerRun(String(limitPerRun));
    setCampaignSequence(seq.length > 0 ? seq : [createCampaignStep("text", 1)]);
    setSelectedImportId(c.import_id || ALL_IMPORTS_VALUE);
    setSelectedImportIds(Array.isArray(meta.importIds) ? meta.importIds : (c.import_id ? [c.import_id] : []));

    const crit = meta.audienceCriteria;
    if (crit && typeof crit === "object") {
      setLegacyAudienceWarning(null);
      const stages = Array.isArray(crit.stages) ? crit.stages : [];
      const tags = Array.isArray(crit.tags) ? crit.tags : [];
      const rules = Array.isArray(crit.rules) ? crit.rules : [];
      const recordedCount = typeof crit.totalCount === "number" ? crit.totalCount : null;

      // Estado imediato enquanto busca os leads reais
      setBancoAudienceCriteria(crit);
      setBancoAudience({
        description: crit.description || `Público gravado (${recordedCount ?? "?"} leads)`,
        count: recordedCount ?? 0,
      });

      fetchCampaignAudience(leadRequest, {
        clientId: activeClientId,
        stages,
        tags,
        rules,
        importId: crit.importId ?? null,
        importScope: (crit.importScope as any) ?? "all",
      })
        .then((res) => {
          if (res.importNotFound) {
            toast({
              variant: "destructive",
              title: "Planilha não encontrada",
              description: "A planilha associada a este critério não existe mais ou foi removida.",
            });
          }
          if (res.scopeUnavailable) {
            toast({
              variant: "destructive",
              title: "Recorte indisponível",
              description: res.reason || "O recorte solicitado não está disponível para esta planilha.",
            });
          }
          if (res.truncated) {
            toast({
              title: "Público limitado ao teto",
              description: `O público foi cortado no teto máximo de ${res.total.toLocaleString("pt-BR")} leads.`,
            });
          }

          const excluded = new Set(Array.isArray(crit.excludedLeadIds) ? crit.excludedLeadIds : []);
          const contacts = (res.items || [])
            .filter((c) => !excluded.has(c.id))
            .map((c) => ({
              id: c.id,
              telefone: c.phone || c.telefone || "",
              nome: c.nome || "",
            }));
          setParsedRows(contacts);

          const actualCount = contacts.length;
          let desc = crit.description || `Público vindo do Banco de Dados (${actualCount} leads)`;

          if (recordedCount !== null && recordedCount !== actualCount) {
            desc = `${desc} — carregados ${actualCount} leads (o público mudou desde a montagem: eram ${recordedCount})`;
            toast({
              title: "Público mudou desde a montagem",
              description: `O público mudou desde a montagem: agora são ${actualCount} leads (eram ${recordedCount}).`,
            });
          }

          setBancoAudience({
            description: desc,
            count: actualCount,
            optedOut: res.optedOut ?? null,
          });

          setBancoAudienceCriteria({
            ...crit,
            clientId: activeClientId,
            stages,
            tags,
            rules,
            description: desc,
            totalCount: actualCount,
          });
        })
        .catch((err) => {
          console.error("[LeadImports] Erro ao recarregar público da campanha na edição:", err);
          toast({
            variant: "destructive",
            title: "Erro ao recarregar público",
            description: err?.message || "Não foi possível carregar os leads deste público.",
          });
        });
    } else {
      setBancoAudience(null);
      setBancoAudienceCriteria(null);
      setParsedRows([]);
      setLegacyAudienceWarning("Esta campanha foi criada antes do registro de público e o público precisa ser remontado.");
    }

    // Restaura Loteamento / Batches
    // SPEC 17: loteamento só se a campanha JÁ tem mais de um lote. Antes bastava c.limit_per_run existir, e ele sempre
    // existe (o "50" padrão): toda edição abria como "lotes de 50" e o Disparar agora criava "Lote 1/1" limitado a 50.
    const campaignLotes = dispatches.filter((d) => d.campaign_id === c.id && d.status !== "cancelled");
    // Ritmo salvo na campanha (dispatchOptions.batching) vale mais que o palpite pelos lotes existentes.
    const ritmoSalvo = (meta.dispatchOptions as any)?.batching as
      | { enabled?: boolean; size?: number; intervalHours?: number; maxPerDay?: number | null }
      | undefined;
    const hasBatchConfig = ritmoSalvo?.enabled === true || (ritmoSalvo?.enabled !== false && campaignLotes.length > 1);
    setBatchingEnabled(hasBatchConfig);
    setBatchSize(String(ritmoSalvo?.size || c.limit_per_run || (meta.dispatchOptions as any)?.batchSize || 100));
    setBatchIntervalHours(String(ritmoSalvo?.intervalHours || (meta.dispatchOptions as any)?.batchIntervalHours || (meta as any).batchIntervalHours || "1"));
    setBatchMaxPerDay(ritmoSalvo?.maxPerDay ? String(ritmoSalvo.maxPerDay) : "");

    // Restaura Estratégia de Variações
    const hasVariants = seq.some(s => s.textVariants && s.textVariants.length > 0);
    const templateStrategy = meta.dispatchOptions?.templateStrategy || (hasVariants ? "ai_variations" : "single");
    setCampaignTemplateStrategy(templateStrategy === "ai_variations" ? "ai_variations" : "single");
    setVariantCountOverride(meta.dispatchOptions?.templateVariantCount || null);

    // Restaura Multi-Agenda se houver
    const hasSchedulingLink = seq.some(s => {
      const texts = [s.text, ...(Array.isArray(s.textVariants) ? s.textVariants : [])].filter(Boolean);
      return texts.some(t => /\{\{\s*scheduling_link\s*\}\}/i.test(t));
    });
    setMultiAgendaEnabled(Boolean((meta.dispatchOptions as any)?.multiAgendaEnabled || hasSchedulingLink));

    // Restaura Opções de Disparo (incluindo instance do WhatsApp)
    const savedDispatchOptions = (meta.dispatchOptions as any) || {};
    setDispatchOptions(withLeadIntervalDefaults({
      ...defaultDispatchOptions,
      ...savedDispatchOptions,
      evolutionInstanceId: savedDispatchOptions.evolutionInstanceId ?? (c as any).evolution_instance_id ?? null,
    }));

    // Restaura Cérebro que atende
    if (meta.dispatchOptions?.replyAgent) {
      setReplyAgent(meta.dispatchOptions.replyAgent);
      if (meta.dispatchOptions.replyAgent === "campanha") {
        setCampaignAgentPrompt(c.campaign_prompt_id ? (campaignPromptsById[c.campaign_prompt_id] || "") : "");
      } else {
        setCampaignAgentPrompt("");
      }
    } else if (c.campaign_prompt_id && campaignPromptsById[c.campaign_prompt_id]) {
      setReplyAgent("campanha");
      setCampaignAgentPrompt(campaignPromptsById[c.campaign_prompt_id]);
    } else if (c.mode === "agente") {
      setReplyAgent("campanha");
      setCampaignAgentPrompt(c.campaign_prompt_id ? (campaignPromptsById[c.campaign_prompt_id] || "") : "");
    } else {
      setReplyAgent("atendimento");
      setCampaignAgentPrompt("");
    }

    // Restaura Recorrência se houver
    setIsRecurring(Boolean(c.is_recurring));
    setRecurrencePattern((c.recurrence_pattern as any) || "monthly");
    setRecurrenceDayOfMonth(c.recurrence_day_of_month || 15);
    setRecurrenceDayOfWeek(c.recurrence_day_of_week ?? 2);
    setRecurrenceTime(c.recurrence_time || "09:00");
    setRecurrenceEndType(c.recurrence_end_type ?? null);
    setRecurrenceEndsOn(c.recurrence_ends_at ? isoToLocalDateInput(c.recurrence_ends_at) : "");
    setRecurrenceMaxOccurrences(c.recurrence_max_occurrences || 12);
    setRecurrenceNoEndConfirmed(Boolean(c.recurrence_no_end_confirmed_at));

    // Restaura Agendamento e Disparos
    const applyDispatches = (cDispatches: CampaignDispatch[]) => {
      const pending = cDispatches.filter(d => d.status === "scheduled" || d.status === "draft");
      const scheduledList = pending
        .filter(d => d.status === "scheduled" && d.scheduled_at)
        .sort((a, b) => new Date(a.scheduled_at!).getTime() - new Date(b.scheduled_at!).getTime());

      if (scheduledList.length > 0) {
        setEditTriggerType("scheduled");
        setEditScheduledAt(campaignUtcIsoToLocalDateTime(scheduledList[0].scheduled_at));
      } else if (pending.some(d => d.status === "draft") || c.status === "draft") {
        setEditTriggerType("draft");
        setEditScheduledAt("");
      } else {
        setEditTriggerType("manual");
        setEditScheduledAt("");
      }
    };

    const currentDispatches = dispatches.filter(d => d.campaign_id === c.id);
    if (currentDispatches.length > 0) {
      applyDispatches(currentDispatches);
    } else if (c.scheduled_for && c.status === "scheduled") {
      setEditTriggerType("scheduled");
      setEditScheduledAt(campaignUtcIsoToLocalDateTime(c.scheduled_for));
    } else if (c.status === "draft") {
      setEditTriggerType("draft");
      setEditScheduledAt("");
    } else {
      setEditTriggerType("manual");
      setEditScheduledAt("");
    }

    getIdToken().then(token => {
      fetch(`${API_BASE_URL}/api/campaigns/${c.id}/dispatches`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (Array.isArray(data?.dispatches) && data.dispatches.length > 0) {
            applyDispatches(data.dispatches);
          }
        })
        .catch(err => {
          console.warn("[handleEditCampaign] Erro ao buscar disparos da campanha:", err);
        });
    }).catch(() => {});

    setActiveTab("campanha");
    toast({ title: "Carregado para edição", description: `Edite a campanha "${c.name}" no formulário de Novo Disparo.` });
  };

  // Duplicar: carrega a campanha no formulario como NOVA (editingCampaignId nulo),
  // com "(cópia)" no nome. Existe para o dono nao ter de editar campanha em
  // andamento por falta de alternativa barata — copia, ajusta, dispara a copia, e a
  // original segue intacta. A copia nasce sem disparo: so vira campanha de verdade
  // quando ele salvar.
  const handleDuplicateCampaign = (c: Campaign) => {
    if (
      formularioTemAlteracao() &&
      !window.confirm(
        "O formulário será substituído pelos dados desta campanha, e o que está preenchido nele agora será descartado.\n\n" +
          "A campanha original NÃO é alterada — você vai editar uma cópia nova.\n\nContinuar?"
      )
    ) {
      return;
    }
    carregarCopiaDaCampanha(c);
    toast({
      title: "Campanha duplicada",
      description: "Ajuste o que precisar e salve. A campanha original não foi alterada.",
    });
  };

  /**
   * Página da campanha → campanha nova só com as pessoas escolhidas. Usa o mesmo caminho do Banco de Dados (lista de
   * pessoas vira a base ao salvar). Nada é salvo aqui: o formulário abre montado para a pessoa conferir.
   */
  const handleCampaignForPeople = (
    c: Campaign,
    people: { leadId: string | null; telefone: string; nome: string }[],
    opts: { mode: "repetir" | "remarketing"; inDays?: number }
  ) => {
    if (
      formularioTemAlteracao() &&
      !window.confirm("Há conteúdo preenchido no formulário de nova campanha. Ele será substituído. Continuar?")
    ) {
      return;
    }
    carregarCopiaDaCampanha(c);
    const n = people.length;
    const rotulo = `${n.toLocaleString("pt-BR")} ${n === 1 ? "pessoa" : "pessoas"} da campanha "${c.name}"`;
    setSelectedFile(null);
    setSelectedImportId("");
    setSelectedImportIds([]);
    setFilterRules([]);
    setBancoAudienceCriteria(null);
    setParsedRows(people.map((p) => ({ ...(p.leadId ? { id: p.leadId } : {}), telefone: p.telefone, nome: p.nome })));
    setBancoAudience({ description: rotulo, count: n });

    let primeiroPasso: string | null = null;
    if (opts.mode === "remarketing") {
      const passo = createCampaignStep("text", 1);
      primeiroPasso = passo.id;
      setCampaignSequence([passo]);
      setCampaignTemplateStrategy("single");
      setCampaignName(`Remarketing · ${c.name}`);
    } else {
      setCampaignName(opts.inDays ? `${c.name} · nova tentativa em ${opts.inDays} ${opts.inDays === 1 ? "dia" : "dias"}` : `${c.name} · de novo`);
    }
    // Formulário de campanha NOVA: grava direto no gatilho salvo (o setNewTriggerType olha o modo de edição de antes).
    if (opts.inDays) {
      const quando = new Date();
      quando.setDate(quando.getDate() + opts.inDays);
      const pad = (x: number) => String(x).padStart(2, "0");
      setSavedTriggerType("scheduled");
      setSavedScheduledAt(`${quando.getFullYear()}-${pad(quando.getMonth() + 1)}-${pad(quando.getDate())}T09:00`);
    } else {
      setSavedTriggerType("manual");
      setSavedScheduledAt("");
    }
    setActiveTab("campanha");
    setFocoDaJornada((f) => ({
      node: primeiroPasso ? { kind: "passo", stepId: primeiroPasso } : { kind: "inicio" },
      seq: (f?.seq ?? 0) + 1,
    }));
    toast({
      title: opts.mode === "remarketing" ? "Remarketing montado" : opts.inDays ? `Nova tentativa em ${opts.inDays} ${opts.inDays === 1 ? "dia" : "dias"}` : "Campanha montada",
      description:
        opts.mode === "remarketing"
          ? `${rotulo}. Escreva a mensagem nova e salve.`
          : `${rotulo}, com as mesmas mensagens. Confira e salve.`,
    });
  };

  // Carrega no formulário uma cópia da campanha (mensagens, chips, ritmo, quem responde), sem agendamento.
  const carregarCopiaDaCampanha = (c: Campaign) => {
    const meta = c.analytics_meta || {};
    const seq = normalizeCampaignSequence(c.analytics_meta);

    // Passos ganham ids novos: reaproveitar os da origem faria as duas campanhas
    // compartilharem identidade de passo, e um id de passo repetido atrapalha o
    // rastreio de envio (campaign_dispatch_runs guarda stepId).
    const idsNovos = new Map<string, string>();
    const passosCopiados = remapBranchTargets(
      (seq.length > 0 ? seq : [createCampaignStep("text", 1)]).map((step, idx) => {
        const id = `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`;
        idsNovos.set(step.id, id);
        return { ...step, id, order: idx + 1 };
      }),
      idsNovos
    );

    setBancoAudience(null);
    setBancoAudienceCriteria(null);
    setLegacyAudienceWarning(null);
    setEditingCampaignId(null);
    setEditTriggerType("manual");
    setEditScheduledAt("");
    setCampaignName(`${c.name || "Campanha"} (cópia)`);
    setCampaignLimitPerRun(String(c.limit_per_run || 50));
    setCampaignSequence(passosCopiados);
    setCampaignTemplateStrategy(
      meta.dispatchOptions?.templateStrategy === "ai_variations" ? "ai_variations" : "single"
    );
    setSelectedImportId(c.import_id || ALL_IMPORTS_VALUE);
    setSelectedImportIds(Array.isArray(meta.importIds) ? meta.importIds : (c.import_id ? [c.import_id] : []));
    setDispatchOptions(withLeadIntervalDefaults(meta.dispatchOptions || defaultDispatchOptions));
    // Roteiro do agente: a copia leva o TEXTO, nao o id. Salvar cria um
    // campaign_prompt proprio, entao editar o roteiro da copia nao mexe no original.
    if (meta.dispatchOptions?.replyAgent) {
      setReplyAgent(meta.dispatchOptions.replyAgent);
      if (meta.dispatchOptions.replyAgent === "campanha") {
        setCampaignAgentPrompt(c.campaign_prompt_id ? (campaignPromptsById[c.campaign_prompt_id] || "") : "");
      } else {
        setCampaignAgentPrompt("");
      }
    } else if (c.campaign_prompt_id && campaignPromptsById[c.campaign_prompt_id]) {
      setReplyAgent("campanha");
      setCampaignAgentPrompt(campaignPromptsById[c.campaign_prompt_id]);
    } else {
      setReplyAgent(c.mode === "agente" ? "campanha" : "atendimento");
      setCampaignAgentPrompt("");
    }
    // Agendamento nao e copiado de proposito: data antiga dispararia na hora.
    setNewTriggerType("manual");
    setNewScheduledAt("");
    setIsRecurring(false);
    setRecurrencePattern("monthly");
    setRecurrenceDayOfMonth(15);
    setRecurrenceDayOfWeek(2);
    setRecurrenceTime("09:00");
    setRecurrenceEndType(null);
    setRecurrenceEndsOn("");
    setRecurrenceMaxOccurrences(12);
    setRecurrenceNoEndConfirmed(false);
    setRecurrenceOverrunConfirmed(false);
    setActiveTab("campanha");
  };


  const handleDeleteCampaign = async (c: Campaign) => {
    // A rota sem ?permanent=true arquiva (lixeira) e cancela os lotes que faltam; dá para restaurar. O texto dizia
    // "permanentemente", o que não é verdade e assustava.
    if (!confirm(`Mandar a campanha "${c.name}" para a lixeira? Os envios que faltam são cancelados. Dá para restaurar depois, na aba Lixeira.`)) return;
    try {
      await deleteCampaign.mutateAsync(c.id);
      toast({ title: "Campanha na lixeira." });
      refetchCampaigns();
    } catch (err) {
      toast({ title: "Erro", description: err instanceof Error ? err.message : "Erro ao excluir.", variant: "destructive" });
    }
  };

  // Pausar / retomar / encerrar pela lista de campanhas (antes só dava para excluir). Mesma rota da Fila de Envios.
  const runCampaignStateAction = async (c: Campaign, action: "pause" | "resume" | "end") => {
    if (action === "end" && !confirm(`Encerrar a campanha "${c.name}"? Nada mais sai dela, nem a etapa depois da resposta. O histórico fica.`)) return;
    try {
      await campaignStateAction.mutateAsync({ campaignId: c.id, action });
      const titulo = action === "pause" ? "Campanha pausada." : action === "resume" ? "Campanha retomada." : "Campanha encerrada.";
      toast({ title: titulo });
      refetchCampaigns();
    } catch (err) {
      toast({ title: "Erro", description: err instanceof Error ? err.message : "Não foi possível mudar a campanha.", variant: "destructive" });
    }
  };

  if (!isCampanhasUnlocked) {
    return (
      <PageShell
        title={title}
        subtitle={subtitle}
        headerRight={headerRight}
        spacing="space-y-6"
        showGlobalClientSelector={!fixedClientId}
      >
        <div className="max-w-2xl mx-auto py-8">
          <UpsellCard
            title="Disparador & Campanhas em Massa"
            subtitle="Módulo Não Contratado no Plano Modular"
            description="Crie campanhas de disparo em massa com intervalos humanizados, variações antiban com IA e rotação automática de chips WhatsApp."
            moduleName="Disparador & Campanhas"
            benefits={[
              "Importação de planilhas Excel e CSV",
              "Disparo inteligente em massa com cadência segura",
              "Variações automáticas anti-bloqueio",
              "Relatórios de entrega e respostas em tempo real",
            ]}
          />
        </div>
      </PageShell>
    );
  }

  const totalLeadsDoFormulario = selectedFile ? previewRows.length : filteredRows.length;
  const origemDoFormulario = selectedFile
    ? selectedFile.name
    : bancoAudience
      ? "Público do Banco de Dados"
      : selectedImportIds.length > 1
        ? `${selectedImportIds.length} planilhas`
        : selectedImportId === ALL_IMPORTS_VALUE
          ? "Todas as planilhas importadas"
          : imports.find((imp) => imp.id === (selectedImportIds[0] || selectedImportId))?.source_name || "";

  return (
    <PageShell
      title={title}
      subtitle={subtitle}
      titleExtra={
        <div className="flex flex-wrap items-center gap-2">
          {activeClientId && <VexCampaignButton onClick={abrirVex} />}
          {MOSTRAR_CRIAR_COM_IA && (
            <button
              type="button"
              onClick={() => setIsMagicCreatorOpen(true)}
              className="bg-gradient-to-r from-violet-600 via-indigo-600 to-purple-600 hover:from-violet-500 hover:to-indigo-500 text-white shadow-md shadow-indigo-500/20 font-medium px-3.5 py-1.5 rounded-lg flex items-center gap-2 text-xs transition-all active:scale-95"
            >
              ✨ Criar com IA
            </button>
          )}
        </div>
      }
      headerRight={headerRight}
      spacing="space-y-6"
      showGlobalClientSelector={!fixedClientId}
    >
      {/* Dynamic Overlay Loader */}
      {isSubmitting && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 backdrop-blur-md">
          <Loader2 className="h-10 w-10 animate-spin text-primary mb-4" />
          <h3 className="text-lg font-bold text-white">Processando Operação</h3>
          <p className="text-sm text-slate-400 mt-1">{submittingStatus}</p>
        </div>
      )}

      {/* Tabs Navigation */}
      <div className="w-full flex justify-start rounded-xl border border-border bg-muted/30 p-1 dark:bg-muted/10">
        <button
          onClick={() => setActiveTab("campanha")}
          className={cn(
            "rounded-lg px-4 py-2 text-xs font-semibold flex items-center gap-1.5 transition-all",
            activeTab === "campanha" ? "bg-white text-slate-900 shadow dark:bg-slate-700 dark:text-white" : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          )}
        >
          <Megaphone className="h-3.5 w-3.5" />
          Novo Disparo
        </button>
        <button
          onClick={() => setActiveTab("enviadas")}
          className={cn(
            "rounded-lg px-4 py-2 text-xs font-semibold flex items-center gap-1.5 transition-all",
            activeTab === "enviadas" ? "bg-white text-slate-900 shadow dark:bg-slate-700 dark:text-white" : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          )}
        >
          <History className="h-3.5 w-3.5" />
          Campanhas
        </button>
        <button
          onClick={() => setActiveTab("agendamentos")}
          className={cn(
            "rounded-lg px-4 py-2 text-xs font-semibold flex items-center gap-1.5 transition-all",
            activeTab === "agendamentos" ? "bg-white text-slate-900 shadow dark:bg-slate-700 dark:text-white" : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          )}
        >
          <Zap className="h-3.5 w-3.5" />
          Lotes (avançado)
        </button>
        <button
          onClick={() => setActiveTab("relatorios")}
          className={cn(
            "rounded-lg px-4 py-2 text-xs font-semibold flex items-center gap-1.5 transition-all",
            activeTab === "relatorios" ? "bg-white text-slate-900 shadow dark:bg-slate-700 dark:text-white" : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          )}
        >
          <FileSpreadsheet className="h-3.5 w-3.5" />
          Relatório & Auditoria
        </button>
      </div>

      {/* 🚀 TAB 1: NOVO DISPARO — Jornada: o caminho da campanha à esquerda, o ponto escolhido à direita. */}
      {activeTab === "campanha" && (
        <JourneyBuilder
          campaignName={campaignName}
          totalLeads={totalLeadsDoFormulario}
          hasSource={(editingCampaignId ? !isWithoutSource : true) && (Boolean(selectedFile) || Boolean(bancoAudience) || sourceRows.length > 0)}
          focus={focoDaJornada}
          live={editingCampaignId ? jornadaAoVivo ?? null : null}
          sourceLabel={origemDoFormulario}
          steps={campaignSequence}
          chipNames={chipsDoFormulario.map((c) => c.name)}
          dailyQuota={cotaDiariaDosChips}
          minWaitSeconds={dispatchOptions.minWaitSeconds ?? LEAD_INTERVAL_DEFAULT_MIN_SECONDS}
          maxWaitSeconds={dispatchOptions.maxWaitSeconds ?? LEAD_INTERVAL_DEFAULT_MAX_SECONDS}
          batchingEnabled={batchingEnabled}
          batchSize={Number(batchSize) || 0}
          multiAgendaEnabled={multiAgendaEnabled}
          replyAgent={replyAgent}
          handoffEnabled={Boolean(dispatchOptions.handoffEnabled)}
          handoffChipNames={fechadoresDoFormulario}
          triggerType={newTriggerType}
          scheduledLabel={newScheduledAt ? newScheduledAt.replace("T", " às ").replace(/^(\d{4})-(\d{2})-(\d{2})/, "$3/$2") : null}
          isRecurring={isRecurring}
          editingName={editingCampaignId ? campaignName || "campanha" : null}
          onAddStep={addCampaignStep}
          renderPanel={(node) => {
            switch (node.kind) {
              case "publico":
                return (
                  <div className="space-y-4">
                    <ImportProgressBanner progress={importProgress} fileName={selectedFile?.name ?? null} />
                    <LeadSourceStep
                      campaignName={campaignName}
                      setCampaignName={setCampaignName}
                      fileInputRef={fileInputRef}
                      selectedFile={selectedFile}
                      isImportingFile={isImportingFile}
                      onFileChange={handleFileChange}
                      showNumbersModal={showNumbersModal}
                      onCloseNumbersModal={() => setShowNumbersModal(false)}
                      defaultDdd={defaultDdd}
                      onDefaultDddChange={setDefaultDdd}
                      phoneAuditStats={phoneAuditStats}
                      setSelectedFile={setSelectedFile}
                      setParsedRows={setParsedRows}
                      selectedImportId={selectedImportId}
                      selectedImportIds={selectedImportIds}
                      setSelectedImportIds={setSelectedImportIds}
                      setSelectedImportId={setSelectedImportId}
                      imports={imports}
                      filterRules={filterRules}
                      setFilterRules={setFilterRules}
                      spreadsheetColumns={spreadsheetColumns}
                      parsedRows={parsedRows}
                      parsedLeadsStats={parsedLeadsStats}
                      previewOpen={previewOpen}
                      setPreviewOpen={setPreviewOpen}
                      previewRows={previewRows}
                      hasSourceRows={sourceRows.length > 0}
                      isLoadingSourceRows={isLoadingImportedItems}
                      isMultiSpreadsheet={isMultiSpreadsheet}
                      missingColumnWarnings={missingColumnWarnings}
                      onToggleIncludeMissing={handleToggleIncludeMissing}
                      bancoAudience={bancoAudience}
                      legacyAudienceWarning={legacyAudienceWarning}
                      onDiscardBancoAudience={() => {
                        setBancoAudience(null);
                        setBancoAudienceCriteria(null);
                        setLegacyAudienceWarning(null);
                        setParsedRows([]);
                        setFilterRules([]);
                      }}
                      uploadedColumns={uploadedColumns}
                      rawUploadedRows={rawUploadedRows}
                      columnMappings={columnMappings}
                      setColumnMappings={handleColumnMappingsChange}
                      knownCustomFields={knownCustomFields}
                      availableCustomFields={basesCustomFields.commonFields}
                      excludedCustomFields={basesCustomFields.excludedFields}
                      isMultiBaseCustomFields={basesCustomFields.isMultiBase}
                      getMissingCountForField={getMissingCountForField}
                      audienceTags={audienceTags}
                      isLoadingAudienceTags={isLoadingAudienceTags}
                      onUseTagAudience={usarPublicoPorTag}
                    />
                  </div>
                );
              case "passo":
                return (
                  <MessageSequenceStep
                    onlyStepId={node.stepId}
                  sequenceImageInputRef={sequenceImageInputRef}
                  onSequenceImageChange={handleSequenceImageChange}
                  campaignSequence={campaignSequence}
                  updateCampaignStep={updateCampaignStep}
                  moveCampaignStep={moveCampaignStep}
                  removeCampaignStep={removeCampaignStep}
                  addCampaignStep={addCampaignStep}
                  onSelectImageStep={setSelectedImageStepId}
                  isGeneratingVariants={generateTemplateVariants.isPending}
                  onGenerateVariants={handleGenerateStepVariants}
                  variantCount={variantCount}
                  onVariantCountChange={setVariantCountOverride}
                  suggestedVariantCount={suggestedVariantCount}
                  dailyQuota={campaignDailyQuota}
                  minVariantCount={2}
                  maxVariantCount={MAX_TEMPLATE_VARIANTS}
                  onAddStepButton={handleAddStepButton}
                  onRemoveStepButton={handleRemoveStepButton}
                  onUpdateStepButton={handleUpdateStepButton}
                  onSetOptionRoute={handleSetOptionRoute}
                  onCreateBranchStep={handleCreateBranchStep}
                  onApplyYesNo={handleApplyYesNo}
                  onSetReplyTimeout={handleSetReplyTimeout}
                  />
                );
              case "ritmo":
                return (
                  <div className="space-y-4">
                    <DispatchVolumeNotice
                      totalLeads={selectedFile ? previewRows.length : filteredRows.length}
                      batchingEnabled={batchingEnabled}
                      batchSize={batchSize}
                      capText={dispatchCapText}
                      onCapChange={setDispatchCapText}
                    />
                    <SchedulingStep
                      sections={["ritmo", "lotes", "agenda"]}
                    dispatchOptions={dispatchOptions}
                    setDispatchOptions={setDispatchOptions}
                    evolutionInstanceOptions={evolutionInstanceOptions}
                    totalLeads={selectedFile ? previewRows.length : filteredRows.length}
                    batchingEnabled={batchingEnabled}
                    setBatchingEnabled={setBatchingEnabled}
                    batchSize={batchSize}
                    setBatchSize={setBatchSize}
                    batchIntervalHours={batchIntervalHours}
                    setBatchIntervalHours={setBatchIntervalHours}
                    batchMaxPerDay={batchMaxPerDay}
                    setBatchMaxPerDay={setBatchMaxPerDay}
                    replyAgent={replyAgent}
                    setReplyAgent={setReplyAgent}
                    campaignAgentPrompt={campaignAgentPrompt}
                    setCampaignAgentPrompt={setCampaignAgentPrompt}
                    passosAposResposta={
                    campaignSequence.filter((s) => s.enabled !== false && s.triggerMode === "after_reply").length
                    }
                    multiAgendaEnabled={multiAgendaEnabled}
                    setMultiAgendaEnabled={setMultiAgendaEnabled}
                    consultants={consultants}
                    consultantsError={consultantsError}
                    loadingConsultants={loadingConsultants}
                    onRetryConsultants={refetchConsultants}
                    updateConsultant={updateConsultant}
                    deleteConsultant={deleteConsultant}
                    activeClientId={activeClientId}
                    newConsultantName={newConsultantName}
                    setNewConsultantName={setNewConsultantName}
                    newConsultantLink={newConsultantLink}
                    setNewConsultantLink={setNewConsultantLink}
                    onCreateConsultant={handleCreateConsultant}
                    createConsultant={createConsultant}
                    newTriggerType={newTriggerType}
                    setNewTriggerType={setNewTriggerType}
                    newScheduledAt={newScheduledAt}
                    setNewScheduledAt={setNewScheduledAt}
                    isRecurring={isRecurring}
                    setIsRecurring={setIsRecurring}
                    recurrencePattern={recurrencePattern}
                    setRecurrencePattern={setRecurrencePattern}
                    recurrenceDayOfMonth={recurrenceDayOfMonth}
                    setRecurrenceDayOfMonth={setRecurrenceDayOfMonth}
                    recurrenceDayOfWeek={recurrenceDayOfWeek}
                    setRecurrenceDayOfWeek={setRecurrenceDayOfWeek}
                    recurrenceTime={recurrenceTime}
                    setRecurrenceTime={setRecurrenceTime}
                    recurrenceEndType={recurrenceEndType}
                    setRecurrenceEndType={setRecurrenceEndType}
                    recurrenceEndsOn={recurrenceEndsOn}
                    setRecurrenceEndsOn={setRecurrenceEndsOn}
                    recurrenceMaxOccurrences={recurrenceMaxOccurrences}
                    setRecurrenceMaxOccurrences={setRecurrenceMaxOccurrences}
                    recurrenceNoEndConfirmed={recurrenceNoEndConfirmed}
                    setRecurrenceNoEndConfirmed={setRecurrenceNoEndConfirmed}
                    recurrenceOverrunConfirmed={recurrenceOverrunConfirmed}
                    setRecurrenceOverrunConfirmed={setRecurrenceOverrunConfirmed}
                    recurrencePreviewInput={recurrencePreviewInput}
                    onSubmit={() => void handleCreateAndDispatch({ deliberateDispatch: false })}
                    onDispatchNow={() => void handleCreateAndDispatch({ deliberateDispatch: true })}
                    onSaveAndDispatchNow={async () => {
                    // Atualiza contadores ou refetch de destinatários se necessário antes da confirmação
                    }}
                    isWithoutSource={isWithoutSource}
                    alreadyReceivedCount={alreadyReceivedCount}
                    isSubmitting={isSubmitting}
                    editingCampaignId={editingCampaignId}
                    onCancelEdit={() => {
                    setEditingCampaignId(null);
                    setCampaignName("");
                    setCampaignSequence([createCampaignStep("text", 1)]);
                    }}
                    onNovaCampanha={handleNovaCampanha}
                    preDispatchAudit={preDispatchAudit}
                    />
                  </div>
                );
              case "resposta":
                return (
                  <SchedulingStep
                    sections={["resposta"]}
                  dispatchOptions={dispatchOptions}
                  setDispatchOptions={setDispatchOptions}
                  evolutionInstanceOptions={evolutionInstanceOptions}
                  totalLeads={selectedFile ? previewRows.length : filteredRows.length}
                  batchingEnabled={batchingEnabled}
                  setBatchingEnabled={setBatchingEnabled}
                  batchSize={batchSize}
                  setBatchSize={setBatchSize}
                  batchIntervalHours={batchIntervalHours}
                  setBatchIntervalHours={setBatchIntervalHours}
                  batchMaxPerDay={batchMaxPerDay}
                  setBatchMaxPerDay={setBatchMaxPerDay}
                  replyAgent={replyAgent}
                  setReplyAgent={setReplyAgent}
                  campaignAgentPrompt={campaignAgentPrompt}
                  setCampaignAgentPrompt={setCampaignAgentPrompt}
                  passosAposResposta={
                  campaignSequence.filter((s) => s.enabled !== false && s.triggerMode === "after_reply").length
                  }
                  multiAgendaEnabled={multiAgendaEnabled}
                  setMultiAgendaEnabled={setMultiAgendaEnabled}
                  consultants={consultants}
                  consultantsError={consultantsError}
                  loadingConsultants={loadingConsultants}
                  onRetryConsultants={refetchConsultants}
                  updateConsultant={updateConsultant}
                  deleteConsultant={deleteConsultant}
                  activeClientId={activeClientId}
                  newConsultantName={newConsultantName}
                  setNewConsultantName={setNewConsultantName}
                  newConsultantLink={newConsultantLink}
                  setNewConsultantLink={setNewConsultantLink}
                  onCreateConsultant={handleCreateConsultant}
                  createConsultant={createConsultant}
                  newTriggerType={newTriggerType}
                  setNewTriggerType={setNewTriggerType}
                  newScheduledAt={newScheduledAt}
                  setNewScheduledAt={setNewScheduledAt}
                  isRecurring={isRecurring}
                  setIsRecurring={setIsRecurring}
                  recurrencePattern={recurrencePattern}
                  setRecurrencePattern={setRecurrencePattern}
                  recurrenceDayOfMonth={recurrenceDayOfMonth}
                  setRecurrenceDayOfMonth={setRecurrenceDayOfMonth}
                  recurrenceDayOfWeek={recurrenceDayOfWeek}
                  setRecurrenceDayOfWeek={setRecurrenceDayOfWeek}
                  recurrenceTime={recurrenceTime}
                  setRecurrenceTime={setRecurrenceTime}
                  recurrenceEndType={recurrenceEndType}
                  setRecurrenceEndType={setRecurrenceEndType}
                  recurrenceEndsOn={recurrenceEndsOn}
                  setRecurrenceEndsOn={setRecurrenceEndsOn}
                  recurrenceMaxOccurrences={recurrenceMaxOccurrences}
                  setRecurrenceMaxOccurrences={setRecurrenceMaxOccurrences}
                  recurrenceNoEndConfirmed={recurrenceNoEndConfirmed}
                  setRecurrenceNoEndConfirmed={setRecurrenceNoEndConfirmed}
                  recurrenceOverrunConfirmed={recurrenceOverrunConfirmed}
                  setRecurrenceOverrunConfirmed={setRecurrenceOverrunConfirmed}
                  recurrencePreviewInput={recurrencePreviewInput}
                  onSubmit={() => void handleCreateAndDispatch({ deliberateDispatch: false })}
                  onDispatchNow={() => void handleCreateAndDispatch({ deliberateDispatch: true })}
                  onSaveAndDispatchNow={async () => {
                  // Atualiza contadores ou refetch de destinatários se necessário antes da confirmação
                  }}
                  isWithoutSource={isWithoutSource}
                  alreadyReceivedCount={alreadyReceivedCount}
                  isSubmitting={isSubmitting}
                  editingCampaignId={editingCampaignId}
                  onCancelEdit={() => {
                  setEditingCampaignId(null);
                  setCampaignName("");
                  setCampaignSequence([createCampaignStep("text", 1)]);
                  }}
                  onNovaCampanha={handleNovaCampanha}
                  preDispatchAudit={preDispatchAudit}
                  />
                );
              case "bastao":
                return (
                  <SchedulingStep
                    sections={["bastao"]}
                  dispatchOptions={dispatchOptions}
                  setDispatchOptions={setDispatchOptions}
                  evolutionInstanceOptions={evolutionInstanceOptions}
                  totalLeads={selectedFile ? previewRows.length : filteredRows.length}
                  batchingEnabled={batchingEnabled}
                  setBatchingEnabled={setBatchingEnabled}
                  batchSize={batchSize}
                  setBatchSize={setBatchSize}
                  batchIntervalHours={batchIntervalHours}
                  setBatchIntervalHours={setBatchIntervalHours}
                  batchMaxPerDay={batchMaxPerDay}
                  setBatchMaxPerDay={setBatchMaxPerDay}
                  replyAgent={replyAgent}
                  setReplyAgent={setReplyAgent}
                  campaignAgentPrompt={campaignAgentPrompt}
                  setCampaignAgentPrompt={setCampaignAgentPrompt}
                  passosAposResposta={
                  campaignSequence.filter((s) => s.enabled !== false && s.triggerMode === "after_reply").length
                  }
                  multiAgendaEnabled={multiAgendaEnabled}
                  setMultiAgendaEnabled={setMultiAgendaEnabled}
                  consultants={consultants}
                  consultantsError={consultantsError}
                  loadingConsultants={loadingConsultants}
                  onRetryConsultants={refetchConsultants}
                  updateConsultant={updateConsultant}
                  deleteConsultant={deleteConsultant}
                  activeClientId={activeClientId}
                  newConsultantName={newConsultantName}
                  setNewConsultantName={setNewConsultantName}
                  newConsultantLink={newConsultantLink}
                  setNewConsultantLink={setNewConsultantLink}
                  onCreateConsultant={handleCreateConsultant}
                  createConsultant={createConsultant}
                  newTriggerType={newTriggerType}
                  setNewTriggerType={setNewTriggerType}
                  newScheduledAt={newScheduledAt}
                  setNewScheduledAt={setNewScheduledAt}
                  isRecurring={isRecurring}
                  setIsRecurring={setIsRecurring}
                  recurrencePattern={recurrencePattern}
                  setRecurrencePattern={setRecurrencePattern}
                  recurrenceDayOfMonth={recurrenceDayOfMonth}
                  setRecurrenceDayOfMonth={setRecurrenceDayOfMonth}
                  recurrenceDayOfWeek={recurrenceDayOfWeek}
                  setRecurrenceDayOfWeek={setRecurrenceDayOfWeek}
                  recurrenceTime={recurrenceTime}
                  setRecurrenceTime={setRecurrenceTime}
                  recurrenceEndType={recurrenceEndType}
                  setRecurrenceEndType={setRecurrenceEndType}
                  recurrenceEndsOn={recurrenceEndsOn}
                  setRecurrenceEndsOn={setRecurrenceEndsOn}
                  recurrenceMaxOccurrences={recurrenceMaxOccurrences}
                  setRecurrenceMaxOccurrences={setRecurrenceMaxOccurrences}
                  recurrenceNoEndConfirmed={recurrenceNoEndConfirmed}
                  setRecurrenceNoEndConfirmed={setRecurrenceNoEndConfirmed}
                  recurrenceOverrunConfirmed={recurrenceOverrunConfirmed}
                  setRecurrenceOverrunConfirmed={setRecurrenceOverrunConfirmed}
                  recurrencePreviewInput={recurrencePreviewInput}
                  onSubmit={() => void handleCreateAndDispatch({ deliberateDispatch: false })}
                  onDispatchNow={() => void handleCreateAndDispatch({ deliberateDispatch: true })}
                  onSaveAndDispatchNow={async () => {
                  // Atualiza contadores ou refetch de destinatários se necessário antes da confirmação
                  }}
                  isWithoutSource={isWithoutSource}
                  alreadyReceivedCount={alreadyReceivedCount}
                  isSubmitting={isSubmitting}
                  editingCampaignId={editingCampaignId}
                  onCancelEdit={() => {
                  setEditingCampaignId(null);
                  setCampaignName("");
                  setCampaignSequence([createCampaignStep("text", 1)]);
                  }}
                  onNovaCampanha={handleNovaCampanha}
                  preDispatchAudit={preDispatchAudit}
                  />
                );
              case "inicio":
                return (
                  <SchedulingStep
                    sections={["momento", "salvar"]}
                  dispatchOptions={dispatchOptions}
                  setDispatchOptions={setDispatchOptions}
                  evolutionInstanceOptions={evolutionInstanceOptions}
                  totalLeads={selectedFile ? previewRows.length : filteredRows.length}
                  batchingEnabled={batchingEnabled}
                  setBatchingEnabled={setBatchingEnabled}
                  batchSize={batchSize}
                  setBatchSize={setBatchSize}
                  batchIntervalHours={batchIntervalHours}
                  setBatchIntervalHours={setBatchIntervalHours}
                  batchMaxPerDay={batchMaxPerDay}
                  setBatchMaxPerDay={setBatchMaxPerDay}
                  replyAgent={replyAgent}
                  setReplyAgent={setReplyAgent}
                  campaignAgentPrompt={campaignAgentPrompt}
                  setCampaignAgentPrompt={setCampaignAgentPrompt}
                  passosAposResposta={
                  campaignSequence.filter((s) => s.enabled !== false && s.triggerMode === "after_reply").length
                  }
                  multiAgendaEnabled={multiAgendaEnabled}
                  setMultiAgendaEnabled={setMultiAgendaEnabled}
                  consultants={consultants}
                  consultantsError={consultantsError}
                  loadingConsultants={loadingConsultants}
                  onRetryConsultants={refetchConsultants}
                  updateConsultant={updateConsultant}
                  deleteConsultant={deleteConsultant}
                  activeClientId={activeClientId}
                  newConsultantName={newConsultantName}
                  setNewConsultantName={setNewConsultantName}
                  newConsultantLink={newConsultantLink}
                  setNewConsultantLink={setNewConsultantLink}
                  onCreateConsultant={handleCreateConsultant}
                  createConsultant={createConsultant}
                  newTriggerType={newTriggerType}
                  setNewTriggerType={setNewTriggerType}
                  newScheduledAt={newScheduledAt}
                  setNewScheduledAt={setNewScheduledAt}
                  isRecurring={isRecurring}
                  setIsRecurring={setIsRecurring}
                  recurrencePattern={recurrencePattern}
                  setRecurrencePattern={setRecurrencePattern}
                  recurrenceDayOfMonth={recurrenceDayOfMonth}
                  setRecurrenceDayOfMonth={setRecurrenceDayOfMonth}
                  recurrenceDayOfWeek={recurrenceDayOfWeek}
                  setRecurrenceDayOfWeek={setRecurrenceDayOfWeek}
                  recurrenceTime={recurrenceTime}
                  setRecurrenceTime={setRecurrenceTime}
                  recurrenceEndType={recurrenceEndType}
                  setRecurrenceEndType={setRecurrenceEndType}
                  recurrenceEndsOn={recurrenceEndsOn}
                  setRecurrenceEndsOn={setRecurrenceEndsOn}
                  recurrenceMaxOccurrences={recurrenceMaxOccurrences}
                  setRecurrenceMaxOccurrences={setRecurrenceMaxOccurrences}
                  recurrenceNoEndConfirmed={recurrenceNoEndConfirmed}
                  setRecurrenceNoEndConfirmed={setRecurrenceNoEndConfirmed}
                  recurrenceOverrunConfirmed={recurrenceOverrunConfirmed}
                  setRecurrenceOverrunConfirmed={setRecurrenceOverrunConfirmed}
                  recurrencePreviewInput={recurrencePreviewInput}
                  onSubmit={() => void handleCreateAndDispatch({ deliberateDispatch: false })}
                  onDispatchNow={() => void handleCreateAndDispatch({ deliberateDispatch: true })}
                  onSaveAndDispatchNow={async () => {
                  // Atualiza contadores ou refetch de destinatários se necessário antes da confirmação
                  }}
                  isWithoutSource={isWithoutSource}
                  alreadyReceivedCount={alreadyReceivedCount}
                  isSubmitting={isSubmitting}
                  editingCampaignId={editingCampaignId}
                  onCancelEdit={() => {
                  setEditingCampaignId(null);
                  setCampaignName("");
                  setCampaignSequence([createCampaignStep("text", 1)]);
                  }}
                  onNovaCampanha={handleNovaCampanha}
                  preDispatchAudit={preDispatchAudit}
                  />
                );
            }
          }}
        />
      )}

      {/* 📋 TAB 2: CAMPANHAS — lista pelo que precisa de atenção e uma página por campanha (conta única de pessoas). */}
      {activeTab === "enviadas" && (
        <CampaignHub
          clientId={activeClientId || null}
          campaigns={campaigns}
          evolutionInstanceOptions={evolutionInstanceOptions}
          onNewCampaign={() => {
            handleNovaCampanha();
            setActiveTab("campanha");
          }}
          onEdit={handleEditCampaign}
          onDuplicate={handleDuplicateCampaign}
          onCampaignForPeople={handleCampaignForPeople}
          onDelete={handleDeleteCampaign}
          onStateAction={runCampaignStateAction}
          onChipChange={handleQuickChipChange}
        />
      )}

      {/* ⚡ TAB 3: ACOMPANHAR DISPAROS (uma linha por campanha, lote vira quadrado) */}
      {activeTab === "agendamentos" && (
        <DispatchCampaignTracker
          clientId={activeClientId || null}
          onOpenDispatch={(dispId) => setPreviewDispatchId(dispId)}
          onCriarCampanhaComFila={(phones) => {
            setActiveTab("campanha");
            toast({
              title: "Lista de pendentes pronta",
              description: `${phones.length} contatos prontos para nova campanha.`,
            });
          }}
        />
      )}


      <DispatchPromptDialog
        dispatchId={promptDispatchId}
        onOpenChange={(open) => !open && setPromptDispatchId(null)}
      />

      <ImportViewerDialog
        open={!!viewingImport}
        onOpenChange={(open) => !open && setViewingImport(null)}
        clientId={activeClientId}
        importRecord={viewingImport}
      />

      {activeTab === "relatorios" && (
        <LeadImportAuditReport
          activeClientId={activeClientId}
          imports={imports}
          campaigns={campaigns}
          onSelectImportForFollowup={(newImportId) => {
            setSelectedImportId(newImportId);
            setSelectedFile(null);
            setParsedRows([]);
            setFilterRules([]);
            setActiveTab("campanha");
          }}
        />
      )}

      {/* Modal Detalhado de Destinatários do Lote */}
      <DispatchRecipientsDialog
        dispatchId={previewDispatchId}
        onClose={() => setPreviewDispatchId(null)}
        onDeleted={() => {
          refetchDispatches();
          queryClient.invalidateQueries({ queryKey: ["dispatch-summary"] });
        }}
      />

      {/* Modal de Aviso de Disparos em Aberto / Duplicados */}
      {duplicateWarningState && (
        <DuplicateDispatchWarningDialog
          open={duplicateWarningState.open}
          onOpenChange={(open) => {
            if (!open) setDuplicateWarningState(null);
          }}
          campaignName={duplicateWarningState.campaignName}
          pendingDispatchesCount={duplicateWarningState.pendingBatches.length}
          pendingRecipientsCount={duplicateWarningState.pendingRecipientsCount}
          onCancelPreviousAndCreate={handleCancelPreviousAndCreate}
          onCreateAnyway={handleCreateAnyway}
          onSaveOnly={editingCampaignId ? handleSaveOnly : undefined}
          isProcessing={duplicateWarningState.isProcessing}
        />
      )}

      {outsideWindowDialog}
      {repeatContactsDialog}

      <PendingDispatchesUpdateDialog
        open={Boolean(pendingDispatchUpdate)}
        count={pendingDispatchUpdate?.dispatchIds.length ?? 0}
        isUpdating={isUpdatingPendingDispatches}
        onKeep={() => {
          setPendingDispatchUpdate(null);
          toast({ title: "Lotes mantidos", description: "Os lotes pendentes seguem com a versão anterior das mensagens." });
        }}
        onUpdate={async () => {
          if (!pendingDispatchUpdate) return;
          setIsUpdatingPendingDispatches(true);
          let atualizados = 0;
          try {
            const token = await getIdToken();
            for (const id of pendingDispatchUpdate.dispatchIds) {
              const res = await fetch(`${API_BASE_URL}/api/campaigns/dispatches/${id}`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ steps: pendingDispatchUpdate.steps }),
              });
              if (res.ok) atualizados += 1;
            }
          } finally {
            setIsUpdatingPendingDispatches(false);
            setPendingDispatchUpdate(null);
          }
          const total = pendingDispatchUpdate.dispatchIds.length;
          toast({
            title: atualizados === total ? "Lotes atualizados" : "Atualização parcial",
            description: `${atualizados} de ${total} lote(s) pendente(s) agora saem com esta versão.`,
            ...(atualizados === total ? {} : { variant: "destructive" as const }),
          });
          void refetchDispatches();
        }}
      />

      {isVexOpen && activeClientId && (
        <VexCriador
          open={isVexOpen}
          onOpenChange={(aberto) => {
            if (!aberto && vexCriadasRef.current.size === 0) registrarEventoVex(getIdToken, activeClientId, "desistiu");
            setIsVexOpen(aberto);
          }}
          tags={vexTags}
          chips={evolutionInstanceOptions.map((c) => ({ id: c.id, name: c.name }))}
          planilhas={imports.map((imp) => ({ id: imp.id, nome: imp.source_name, leads: Number(imp.imported_rows) || 0 }))}
          onConversar={(mensagens, anexos) => conversarComVex({ getIdToken, clientId: activeClientId, mensagens, anexos })}
          onCriar={async ({ campanhas, anexos, publico, porCampanha }) => {
            const criadas = await criarRascunhosVex({
              getIdToken,
              clientId: activeClientId,
              campanhas,
              anexos,
              publico,
              porCampanha,
              planilhas: imports.map((imp) => ({ id: imp.id, nome: imp.source_name, leads: Number(imp.imported_rows) || 0 })),
              createCampaign: createCampaign.mutateAsync,
            });
            for (const c of criadas) {
              vexCriadasRef.current.set(c.campaign.id, c.campaign);
              registrarEventoVex(getIdToken, activeClientId, "rascunho_criado", c.campaign.id);
            }
            void refetchImports();
            void refetchCampaigns();
            return criadas.map((c) => ({ id: c.campaign.id, nome: c.nome, pessoas: c.pessoas }));
          }}
          onAbrirNaJornada={(id) => {
            const criada = vexCriadasRef.current.get(id);
            setIsVexOpen(false);
            if (criada) handleEditCampaign(criada);
          }}
        />
      )}

      {isMagicCreatorOpen && (
        <MagicCreatorModal
          open={isMagicCreatorOpen}
          onOpenChange={setIsMagicCreatorOpen}
          onApply={handleApplyMagicCampaign}
          clientId={activeClientId}
        />
      )}
    </PageShell>
  );
}
