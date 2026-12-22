import { type Dispatch, type SetStateAction, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Archive, ArrowRightLeft, Bot, CalendarClock, Clock3, FilePlus2, Pause, Play, Plus, RefreshCw, Save, Send, Trash2, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { InfoTip } from "@/components/InfoTip";
import { cn } from "@/lib/utils";
import { useOptionalCrmClient } from "@/hooks/useCrmClient";
import { formatSendWindowNotice } from "@/lib/sendWindow";
import { diasDoPlano, formatBatchTime, planBatchTimes, janelaDaEmpresa } from "@/lib/batchSchedule";
import { resolveDispatchChipIds } from "@/lib/campaignDispatchRequest";
import { RECURRENCE_NO_LIMIT_REASON, type RecurrenceEndType, type RecurrencePattern } from "@/lib/campaignRecurrence";
import { RecurrencePanel, type RecurrencePanelProps } from "./RecurrencePanel";
import type { CampaignDispatchOptions } from "@/hooks/useCampanhas";
import type { CampaignPreDispatchAudit } from "@/lib/leadImports/spreadsheet";
import { isConsultantPermissionError } from "@/hooks/useConsultantSchedules";
import type {
  ConsultantSchedule,
  useCreateConsultantSchedule,
  useDeleteConsultantSchedule,
  useUpdateConsultantSchedule,
} from "@/hooks/useConsultantSchedules";
import { darkSelectContentClass, darkSelectItemClass } from "./styles";
import { LeadIntervalFields } from "./LeadIntervalFields";

/** Partes do formulário. A Jornada mostra cada parte num painel separado. */
export type SchedulingSection = "ritmo" | "lotes" | "resposta" | "bastao" | "agenda" | "momento" | "salvar";

interface SchedulingStepProps {
  /** Sem valor, mostra tudo (formulário antigo). Com valor, mostra só essas partes e sem o cabeçalho do cartão. */
  sections?: SchedulingSection[];
  dispatchOptions: CampaignDispatchOptions;
  setDispatchOptions: Dispatch<SetStateAction<CampaignDispatchOptions>>;
  evolutionInstanceOptions: { 
    id: string; 
    name: string; 
    isDefault?: boolean;
    chipState?: "cold" | "warm" | string;
    dailyLimitOverride?: number | null;
  }[];
  totalLeads?: number;

  batchingEnabled: boolean;
  setBatchingEnabled: Dispatch<SetStateAction<boolean>>;
  batchSize: string;
  setBatchSize: Dispatch<SetStateAction<string>>;
  batchIntervalHours: string;
  setBatchIntervalHours: Dispatch<SetStateAction<string>>;
  /** Máximo de leads por dia no envio em lotes (vazio = sem máximo). Fica salvo na campanha. */
  batchMaxPerDay?: string;
  setBatchMaxPerDay?: Dispatch<SetStateAction<string>>;

  /** Qual cerebro atende quem responder a este disparo. */
  replyAgent: "passos" | "campanha" | "atendimento";
  setReplyAgent: Dispatch<SetStateAction<"passos" | "campanha" | "atendimento">>;
  campaignAgentPrompt: string;
  setCampaignAgentPrompt: Dispatch<SetStateAction<string>>;
  /**
   * Quantos passos estao com o GATILHO "Enviar após resposta do lead".
   * Zero e o caso perigoso: sem passo marcado, a sequencia inteira sai de uma vez
   * e quem responder e atendido no primeiro contato. Foi assim que uma campanha
   * saiu com as duas mensagens juntas — o gatilho do passo ficou em "immediate"
   * enquanto o usuario achava que escolher o agente aqui bastava.
   */
  passosAposResposta: number;

  multiAgendaEnabled: boolean;
  setMultiAgendaEnabled: Dispatch<SetStateAction<boolean>>;
  consultants: ConsultantSchedule[];
  consultantsError?: unknown;
  loadingConsultants?: boolean;
  onRetryConsultants?: () => void;
  updateConsultant: ReturnType<typeof useUpdateConsultantSchedule>;
  deleteConsultant: ReturnType<typeof useDeleteConsultantSchedule>;
  activeClientId: string;
  newConsultantName: string;
  setNewConsultantName: Dispatch<SetStateAction<string>>;
  newConsultantLink: string;
  setNewConsultantLink: Dispatch<SetStateAction<string>>;
  onCreateConsultant: () => void;
  createConsultant: ReturnType<typeof useCreateConsultantSchedule>;

  newTriggerType: "manual" | "scheduled" | "draft";
  setNewTriggerType: Dispatch<SetStateAction<"manual" | "scheduled" | "draft">>;
  newScheduledAt: string;
  setNewScheduledAt: Dispatch<SetStateAction<string>>;

  isRecurring?: boolean;
  setIsRecurring?: Dispatch<SetStateAction<boolean>>;
  recurrencePattern?: RecurrencePattern;
  setRecurrencePattern?: Dispatch<SetStateAction<RecurrencePattern>>;
  recurrenceDayOfMonth?: number;
  setRecurrenceDayOfMonth?: Dispatch<SetStateAction<number>>;
  recurrenceDayOfWeek?: number;
  setRecurrenceDayOfWeek?: Dispatch<SetStateAction<number>>;
  recurrenceTime?: string;
  setRecurrenceTime?: Dispatch<SetStateAction<string>>;
  recurrenceEndType?: RecurrenceEndType | null;
  setRecurrenceEndType?: Dispatch<SetStateAction<RecurrenceEndType | null>>;
  recurrenceEndsOn?: string;
  setRecurrenceEndsOn?: Dispatch<SetStateAction<string>>;
  recurrenceMaxOccurrences?: number;
  setRecurrenceMaxOccurrences?: Dispatch<SetStateAction<number>>;
  recurrenceNoEndConfirmed?: boolean;
  setRecurrenceNoEndConfirmed?: Dispatch<SetStateAction<boolean>>;
  recurrenceOverrunConfirmed?: boolean;
  setRecurrenceOverrunConfirmed?: Dispatch<SetStateAction<boolean>>;
  /** Origem, texto e limite do formulário, para a prévia da recorrência (próximo envio, público de hoje, variações). */
  recurrencePreviewInput?: RecurrencePanelProps["previewInput"];

  onSubmit: () => void;
  onDispatchNow?: () => void;
  onSaveAndDispatchNow?: () => void | Promise<void>;
  alreadyReceivedCount?: number;
  isWithoutSource?: boolean;
  isSubmitting: boolean;
  editingCampaignId: string | null;
  onCancelEdit: () => void;
  /** Zera o formulario inteiro e volta ao estado de campanha nova. */
  onNovaCampanha: () => void;
  preDispatchAudit?: CampaignPreDispatchAudit;
}

export function SchedulingStep({
  sections,
  dispatchOptions,
  setDispatchOptions,
  evolutionInstanceOptions,
  totalLeads = 0,
  onDispatchNow,
  alreadyReceivedCount = 0,
  isWithoutSource = false,
  batchingEnabled,
  setBatchingEnabled,
  batchSize,
  setBatchSize,
  batchIntervalHours,
  setBatchIntervalHours,
  batchMaxPerDay = "",
  setBatchMaxPerDay,
  replyAgent,
  setReplyAgent,
  campaignAgentPrompt,
  setCampaignAgentPrompt,
  passosAposResposta,
  multiAgendaEnabled,
  setMultiAgendaEnabled,
  consultants,
  consultantsError,
  loadingConsultants,
  onRetryConsultants,
  updateConsultant,
  deleteConsultant,
  activeClientId,
  newConsultantName,
  setNewConsultantName,
  newConsultantLink,
  setNewConsultantLink,
  onCreateConsultant,
  createConsultant,
  newTriggerType,
  setNewTriggerType,
  newScheduledAt,
  setNewScheduledAt,
  isRecurring: isRecurringProp,
  setIsRecurring: setIsRecurringProp,
  recurrencePattern: recurrencePatternProp,
  setRecurrencePattern: setRecurrencePatternProp,
  recurrenceDayOfMonth: recurrenceDayOfMonthProp,
  setRecurrenceDayOfMonth: setRecurrenceDayOfMonthProp,
  recurrenceDayOfWeek: recurrenceDayOfWeekProp,
  setRecurrenceDayOfWeek: setRecurrenceDayOfWeekProp,
  recurrenceTime: recurrenceTimeProp,
  setRecurrenceTime: setRecurrenceTimeProp,
  recurrenceEndType: recurrenceEndTypeProp,
  setRecurrenceEndType: setRecurrenceEndTypeProp,
  recurrenceEndsOn: recurrenceEndsOnProp,
  setRecurrenceEndsOn: setRecurrenceEndsOnProp,
  recurrenceMaxOccurrences: recurrenceMaxOccurrencesProp,
  setRecurrenceMaxOccurrences: setRecurrenceMaxOccurrencesProp,
  recurrenceNoEndConfirmed: recurrenceNoEndConfirmedProp,
  setRecurrenceNoEndConfirmed: setRecurrenceNoEndConfirmedProp,
  recurrenceOverrunConfirmed: recurrenceOverrunConfirmedProp,
  setRecurrenceOverrunConfirmed: setRecurrenceOverrunConfirmedProp,
  recurrencePreviewInput = null,
  onSubmit,
  onSaveAndDispatchNow,
  isSubmitting,
  editingCampaignId,
  onCancelEdit,
  onNovaCampanha,
  preDispatchAudit,
}: SchedulingStepProps) {
  const [showConfirmDispatchModal, setShowConfirmDispatchModal] = useState(false);
  const [internalIsRecurring, setInternalIsRecurring] = useState(false);
  const [internalPattern, setInternalPattern] = useState<RecurrencePattern>("monthly");
  const [internalDayOfMonth, setInternalDayOfMonth] = useState(15);
  const [internalDayOfWeek, setInternalDayOfWeek] = useState(2);
  const [internalTime, setInternalTime] = useState("09:00");

  const isRecurring = isRecurringProp ?? internalIsRecurring;
  const setIsRecurring = setIsRecurringProp ?? setInternalIsRecurring;
  const recurrencePattern = recurrencePatternProp ?? internalPattern;
  const setRecurrencePattern = setRecurrencePatternProp ?? setInternalPattern;
  const recurrenceDayOfMonth = recurrenceDayOfMonthProp ?? internalDayOfMonth;
  const setRecurrenceDayOfMonth = setRecurrenceDayOfMonthProp ?? setInternalDayOfMonth;
  const recurrenceDayOfWeek = recurrenceDayOfWeekProp ?? internalDayOfWeek;
  const setRecurrenceDayOfWeek = setRecurrenceDayOfWeekProp ?? setInternalDayOfWeek;
  const recurrenceTime = recurrenceTimeProp ?? internalTime;
  const setRecurrenceTime = setRecurrenceTimeProp ?? setInternalTime;
  const [internalEndType, setInternalEndType] = useState<RecurrenceEndType | null>(null);
  const [internalEndsOn, setInternalEndsOn] = useState("");
  const [internalMaxOccurrences, setInternalMaxOccurrences] = useState(12);
  const [internalNoEndConfirmed, setInternalNoEndConfirmed] = useState(false);
  const recurrenceEndType = recurrenceEndTypeProp !== undefined ? recurrenceEndTypeProp : internalEndType;
  const setRecurrenceEndType = setRecurrenceEndTypeProp ?? setInternalEndType;
  const recurrenceEndsOn = recurrenceEndsOnProp ?? internalEndsOn;
  const setRecurrenceEndsOn = setRecurrenceEndsOnProp ?? setInternalEndsOn;
  const recurrenceMaxOccurrences = recurrenceMaxOccurrencesProp ?? internalMaxOccurrences;
  const setRecurrenceMaxOccurrences = setRecurrenceMaxOccurrencesProp ?? setInternalMaxOccurrences;
  const recurrenceNoEndConfirmed = recurrenceNoEndConfirmedProp ?? internalNoEndConfirmed;
  const setRecurrenceNoEndConfirmed = setRecurrenceNoEndConfirmedProp ?? setInternalNoEndConfirmed;
  const [internalOverrunConfirmed, setInternalOverrunConfirmed] = useState(false);
  const recurrenceOverrunConfirmed = recurrenceOverrunConfirmedProp ?? internalOverrunConfirmed;
  const setRecurrenceOverrunConfirmed = setRecurrenceOverrunConfirmedProp ?? setInternalOverrunConfirmed;

  const [showAuditModal, setShowAuditModal] = useState(false);
  const crmContext = useOptionalCrmClient();
  const client = crmContext?.selectedClient;
  const sendWindow = janelaDaEmpresa(client);
  // Aviso "fora da janela" (22/12/2026): segue como era. Ele recebia a janela no lugar da data e por isso nunca aparece;
  // corrigir faz surgir um texto novo na tela, então ficou para um pedido à parte. A janela acima já é a da empresa.
  const avisoJanelaComoEra = (client?.n8n_settings as { send_window?: any } | undefined)?.send_window;
  const sendWindowNotice = useMemo(() => formatSendWindowNotice(avisoJanelaComoEra), [avisoJanelaComoEra]);

  // Horários dos lotes como vão ser criados (lib/batchSchedule.ts): pula a noite e para no máximo do dia.
  const planoDosLotes = useMemo(() => {
    const tamanho = Number.parseInt(batchSize, 10) || 0;
    const leads = Number(totalLeads) || 0;
    if (!batchingEnabled || tamanho <= 0 || leads <= 0) return null;
    const inicioAgendado = newTriggerType === "scheduled" && newScheduledAt ? new Date(newScheduledAt) : null;
    const horarios = planBatchTimes({
      start: inicioAgendado && !Number.isNaN(inicioAgendado.getTime()) ? inicioAgendado : new Date(),
      count: Math.ceil(leads / tamanho),
      intervalHours: Number.parseFloat(batchIntervalHours) || 1,
      size: tamanho,
      maxPerDay: Number.parseInt(batchMaxPerDay, 10) || null,
      sendWindow,
    });
    return { horarios, dias: diasDoPlano(horarios, sendWindow) };
  }, [batchingEnabled, batchSize, batchIntervalHours, batchMaxPerDay, totalLeads, sendWindow, newTriggerType, newScheduledAt]);

  // Na edição, o botão verde segue o "Momento do disparo": com "Agendado" ele agenda (antes disparava na hora e o
  // "Salvar alterações" não guardava o agendamento).
  const edicaoAgenda = Boolean(editingCampaignId) && newTriggerType === "scheduled";
  const dataAgendadaTexto = useMemo(() => {
    if (!newScheduledAt) return null;
    const d = new Date(newScheduledAt);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }, [newScheduledAt]);

  const validEvolutionInstanceIds = useMemo(() => {
    return new Set(evolutionInstanceOptions.map((i) => i.id));
  }, [evolutionInstanceOptions]);

  const selectedDispatchChipIds = useMemo(
    () => resolveDispatchChipIds(dispatchOptions, evolutionInstanceOptions),
    [dispatchOptions.dispatchChipIds, dispatchOptions.evolutionInstanceId, evolutionInstanceOptions]
  );

  const selectedDispatchChips = useMemo(() => {
    return evolutionInstanceOptions.filter((i) => selectedDispatchChipIds.includes(i.id));
  }, [evolutionInstanceOptions, selectedDispatchChipIds]);

  const toggleDispatchChipId = (id: string) => {
    if (!validEvolutionInstanceIds.has(id)) return;
    setDispatchOptions((curr) => {
      const currentList = resolveDispatchChipIds(curr, evolutionInstanceOptions);
      const exists = currentList.includes(id);
      let nextList = exists ? currentList.filter((item) => item !== id) : [...currentList, id];
      if (nextList.length === 0) {
        nextList = [id];
      }
      return {
        ...curr,
        dispatchChipIds: nextList,
        evolutionInstanceId: nextList.length === 1 ? nextList[0] : (nextList[0] || null),
      };
    });
  };

  const selectedInst = selectedDispatchChips[0] || null;
  const chipState = (selectedInst?.chipState || "").toLowerCase() === "warm" ? "warm" : "cold";
  const chipStateLabel = chipState === "warm" ? "aquecido" : "frio";

  const totalDailyQuota = useMemo(() => {
    if (selectedDispatchChips.length === 0) return 50;
    return selectedDispatchChips.reduce((acc, inst) => {
      const state = (inst.chipState || "").toLowerCase() === "warm" ? "warm" : "cold";
      const q = Number(inst.dailyLimitOverride) > 0 ? Number(inst.dailyLimitOverride) : (state === "warm" ? 500 : 50);
      return acc + q;
    }, 0);
  }, [selectedDispatchChips]);

  const numLeads = Number(totalLeads) || 0;
  const daysNeeded = numLeads && totalDailyQuota ? Math.ceil(numLeads / totalDailyQuota) : 1;
  const isOverDailyQuota = numLeads > totalDailyQuota;

  const eligibleHandoffChips = useMemo(() => {
    return evolutionInstanceOptions.filter((inst) => !selectedDispatchChipIds.includes(inst.id));
  }, [evolutionInstanceOptions, selectedDispatchChipIds]);

  const defaultBridgingText = "Perfeito, {{nome}}! Vou pedir para o nosso especialista te chamar agora no WhatsApp dele para alinhar todos os detalhes.";
  const defaultOpenerText = "Olá {{nome}}! Minha equipe me passou seu contato sobre nosso evento/campanha. Como posso te ajudar?";

  const bridgingText = dispatchOptions.handoffBridgingText ?? defaultBridgingText;
  const openerText = dispatchOptions.handoffOpenerText ?? defaultOpenerText;

  const rawHandoffChipIds = useMemo(() => {
    if (Array.isArray(dispatchOptions.handoffChipIds) && dispatchOptions.handoffChipIds.length > 0) {
      return dispatchOptions.handoffChipIds;
    }
    return dispatchOptions.handoffChipId ? [dispatchOptions.handoffChipId] : [];
  }, [dispatchOptions.handoffChipIds, dispatchOptions.handoffChipId]);

  // selectedHandoffChipIds devolve só ids presentes em evolutionInstanceOptions (SPEC 1)
  const selectedHandoffChipIds = useMemo(() => {
    return rawHandoffChipIds.filter((id) => validEvolutionInstanceIds.has(id));
  }, [rawHandoffChipIds, validEvolutionInstanceIds]);

  const [droppedHandoffChipsCount, setDroppedHandoffChipsCount] = useState<number>(() => {
    if (evolutionInstanceOptions.length === 0) return 0;
    const initialRaw = Array.isArray(dispatchOptions.handoffChipIds) && dispatchOptions.handoffChipIds.length > 0
      ? dispatchOptions.handoffChipIds
      : (dispatchOptions.handoffChipId ? [dispatchOptions.handoffChipId] : []);
    const validIds = new Set(evolutionInstanceOptions.map((i) => i.id));
    return initialRaw.filter((id) => !validIds.has(id)).length;
  });

  // Descartar do estado antes de propagar e antes de ir no payload
  useEffect(() => {
    if (evolutionInstanceOptions.length === 0) return;
    const rawList = Array.isArray(dispatchOptions.handoffChipIds) && dispatchOptions.handoffChipIds.length > 0
      ? dispatchOptions.handoffChipIds
      : (dispatchOptions.handoffChipId ? [dispatchOptions.handoffChipId] : []);
    if (rawList.length === 0) return;

    const validIds = new Set(evolutionInstanceOptions.map((i) => i.id));
    const cleaned = rawList.filter((id) => validIds.has(id));
    const dropped = rawList.length - cleaned.length;
    if (dropped > 0) {
      setDroppedHandoffChipsCount((prev) => Math.max(prev, dropped));
    }
    if (cleaned.length !== rawList.length) {
      setDispatchOptions((curr) => ({
        ...curr,
        handoffChipIds: cleaned,
        handoffChipId: cleaned[0] || null,
      }));
    }
  }, [evolutionInstanceOptions, dispatchOptions.handoffChipIds, dispatchOptions.handoffChipId, setDispatchOptions]);

  const targetHandoffChips = useMemo(() => {
    return evolutionInstanceOptions.filter((i) => selectedHandoffChipIds.includes(i.id));
  }, [evolutionInstanceOptions, selectedHandoffChipIds]);

  const toggleHandoffChipId = (id: string) => {
    if (!validEvolutionInstanceIds.has(id)) return;
    setDispatchOptions((curr) => {
      const currentList = (Array.isArray(curr.handoffChipIds) && curr.handoffChipIds.length > 0
        ? curr.handoffChipIds
        : (curr.handoffChipId ? [curr.handoffChipId] : [])).filter((item) => validEvolutionInstanceIds.has(item));
      const exists = currentList.includes(id);
      const nextList = exists ? currentList.filter((item) => item !== id) : [...currentList, id];
      return {
        ...curr,
        handoffChipIds: nextList,
        handoffChipId: nextList[0] || null,
      };
    });
  };

  const renderHandoffPreview = (text: string) => {
    return (text || "")
      .replace(/\{\{\s*nome\s*\}\}/gi, "Carlos Silva")
      .replace(/\{\{\s*primeiro_nome\s*\}\}/gi, "Carlos")
      .replace(/\{\{\s*telefone\s*\}\}/gi, "11999998888")
      .replace(/\{\{\s*empresa\s*\}\}/gi, "Acme Corp");
  };

  const mostra = (parte: SchedulingSection) => !sections || sections.includes(parte);

  return (
    <Card className={cn("rounded-2xl border-slate-100 dark:border-white/5 shadow-sm", sections && "border-0 shadow-none bg-transparent")}>
      {!sections && (
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-500 text-[10px] text-white">3</span>
          Configurações de Disparo
        </CardTitle>
        <CardDescription>Defina a instância do WhatsApp, revezamento de agendas e data de envio</CardDescription>
      </CardHeader>
      )}
      <CardContent className={cn("space-y-5", sections && "p-0")}>
        {mostra("ritmo") && (<>
        <div className="space-y-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-[10px] uppercase font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Zap className="h-3 w-3 text-indigo-500" />
                Chips de Disparo (Instâncias WhatsApp)
              </label>
              {evolutionInstanceOptions.length === 0 ? (
                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                  Nenhum chip cadastrado
                </span>
              ) : selectedDispatchChipIds.length === 0 ? (
                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold animate-pulse">
                  ⚠️ Selecione ao menos 1 chip
                </span>
              ) : (
                <span data-testid="dispatch-chip-count" className="text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                  {selectedDispatchChipIds.length === 1 ? "1 chip selecionado" : `${selectedDispatchChipIds.length} chips em rodízio (Round-Robin)`}
                </span>
              )}
            </div>

            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
              Selecione 1 ou mais chips de envio. Com múltiplos chips, os envios são distribuídos automaticamente em rodízio (Round-Robin) por lead, respeitando a cota diária de cada chip.
            </p>

            {evolutionInstanceOptions.length === 0 ? (
              <div className="p-3 rounded-xl border border-dashed border-amber-300 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20 text-xs text-amber-800 dark:text-amber-300">
                Nenhum chip ativo encontrado. Conecte instâncias no módulo de WhatsApp para disparar.
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 pt-1">
                {evolutionInstanceOptions.map((inst) => {
                  const isSelected = selectedDispatchChipIds.includes(inst.id);
                  return (
                    <button
                      key={inst.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => toggleDispatchChipId(inst.id)}
                      className={cn(
                        "flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer select-none",
                        isSelected
                          ? "bg-indigo-600 text-white border-indigo-600 dark:bg-indigo-500 dark:border-indigo-500 shadow-xs"
                          : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300/80 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-600 hover:bg-indigo-50/30 dark:hover:bg-indigo-950/20"
                      )}
                    >
                      <span className={cn("flex h-4 w-4 items-center justify-center rounded-full text-[10px]", isSelected ? "bg-white/20 text-white font-bold" : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400")}>
                        {isSelected ? "✓" : "+"}
                      </span>
                      <span>{inst.name}</span>
                      {inst.chipState && (
                        <span className={cn("text-[9px] px-1 py-0.2 rounded font-mono uppercase", isSelected ? "bg-white/20 text-white" : "bg-slate-100 dark:bg-slate-800 text-slate-500")}>
                          {inst.chipState}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <LeadIntervalFields dispatchOptions={dispatchOptions} setDispatchOptions={setDispatchOptions} />
        </div>

        {/* Aviso de cota diária do chip (Anti-Ban) */}
        {isOverDailyQuota && (
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-amber-900 dark:text-amber-100">
                {selectedDispatchChips.length > 1
                  ? `${selectedDispatchChips.length} chips selecionados com cota combinada de ${totalDailyQuota} envios/dia.`
                  : `Este chip é '${chipStateLabel}' e tem ${totalDailyQuota} envios/dia.`}
              </p>
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                Seu lote tem {numLeads.toLocaleString("pt-BR")} destinatários — serão necessários {daysNeeded} {daysNeeded === 1 ? "dia" : "dias"}.
              </p>
            </div>
          </div>
        )}
        </>)}

        {mostra("lotes") && (<>
        {/* Batch sending (Loteamento) config */}
        <div className="rounded-xl border border-slate-100 bg-slate-50/50 p-4 dark:border-white/5 dark:bg-slate-900/10 space-y-3">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <Archive className="h-3.5 w-3.5 text-indigo-500" />
                Enviar em Lotes (Massa)
                <InfoTip text="Suba uma base grande e divida o envio automaticamente em lotes menores espalhados no tempo." />
              </p>
              <p className="text-[10px] text-muted-foreground">Evite bans dividindo os disparos sequencialmente</p>
            </div>
            <Switch
              data-testid="batching-switch"
              checked={batchingEnabled && !isRecurring}
              disabled={isRecurring}
              onCheckedChange={setBatchingEnabled}
            />
          </div>

          {isRecurring && (
            <p data-testid="batching-disabled-reason" className="text-[11px] text-muted-foreground">
              {RECURRENCE_NO_LIMIT_REASON}
            </p>
          )}

          {batchingEnabled && !isRecurring && (
            <div className="grid gap-4 sm:grid-cols-2 pt-2 animate-fadeIn">
              <div className="space-y-2">
                <label className="text-[10px] uppercase font-bold text-slate-500">Tamanho do Lote</label>
                <Input
                  type="number"
                  min="1"
                  placeholder="Ex: 100"
                  value={batchSize}
                  onChange={(e) => setBatchSize(e.target.value)}
                  className="h-10 text-xs rounded-xl"
                />
              </div>

              <div className="space-y-2">
                <label className="text-[10px] uppercase font-bold text-slate-500">Frequência de Envio</label>
                <Select
                  value={batchIntervalHours}
                  onValueChange={setBatchIntervalHours}
                >
                  <SelectTrigger className="h-10 text-xs rounded-xl">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={darkSelectContentClass}>
                    <SelectItem value="0.16667" className={darkSelectItemClass}>A cada 10 minutos</SelectItem>
                    <SelectItem value="0.33333" className={darkSelectItemClass}>A cada 20 minutos</SelectItem>
                    <SelectItem value="0.5" className={darkSelectItemClass}>A cada 30 minutos</SelectItem>
                    <SelectItem value="1" className={darkSelectItemClass}>A cada 1 hora</SelectItem>
                    <SelectItem value="2" className={darkSelectItemClass}>A cada 2 horas</SelectItem>
                    <SelectItem value="3" className={darkSelectItemClass}>A cada 3 horas</SelectItem>
                    <SelectItem value="6" className={darkSelectItemClass}>A cada 6 horas</SelectItem>
                    <SelectItem value="12" className={darkSelectItemClass}>A cada 12 horas</SelectItem>
                    <SelectItem value="24" className={darkSelectItemClass}>A cada 24 horas (diário)</SelectItem>
                  </SelectContent>
                </Select>
                {Number.parseFloat(batchIntervalHours) < 0.5 && (
                  <p className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                    Frequência alta aumenta o risco de bloqueio. Use apenas com chips totalmente aquecidos.
                  </p>
                )}
              </div>

              {setBatchMaxPerDay && (
                <div className="space-y-2">
                  <label htmlFor="batch-max-per-day" className="text-[10px] uppercase font-bold text-slate-500">Máximo por dia (leads)</label>
                  <Input
                    id="batch-max-per-day"
                    data-testid="batch-max-per-day"
                    type="number"
                    min="1"
                    placeholder="Sem máximo"
                    value={batchMaxPerDay}
                    onChange={(e) => setBatchMaxPerDay(e.target.value.replace(/\D/g, ""))}
                    className="h-10 text-xs rounded-xl"
                  />
                </div>
              )}

              {planoDosLotes && planoDosLotes.horarios.length > 0 && (
                <p data-testid="batch-plan-summary" className="sm:col-span-2 text-[11px] text-muted-foreground">
                  {planoDosLotes.horarios.length} lote(s): o primeiro {formatBatchTime(planoDosLotes.horarios[0], sendWindow)}, o último{" "}
                  {formatBatchTime(planoDosLotes.horarios[planoDosLotes.horarios.length - 1], sendWindow)}, em {planoDosLotes.dias} dia(s).
                  Fora do horário de envio, o lote passa para a abertura seguinte.
                </p>
              )}
            </div>
          )}
        </div>
        </>)}

        {mostra("resposta") && (<>
        {/* Quando o lead responder — qual cérebro atende */}
        <div className="rounded-xl border border-slate-100 bg-slate-50/50 p-4 dark:border-white/5 dark:bg-slate-900/10 space-y-3">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              Quando o lead responder
              <InfoTip text="Mesmo número, dois cérebros: o roteiro desta campanha ou o agente de atendimento. Escolhido pelo contexto de quem respondeu." />
            </p>
            <p className="text-[10px] text-muted-foreground">
              Quem responde o lead que reagir a este disparo
            </p>
          </div>

          {/* Quantos passos esperam a resposta. Este controle escolhe QUEM responde;
              quem decide SE o passo 2 espera e o GATILHO do passo, em outra secao.
              Deixar o numero a vista e o que liga os dois na cabeca do usuario. */}
          <p
            className={cn(
              "text-[10px] rounded-lg px-2.5 py-1.5 border",
              passosAposResposta > 0
                ? "text-slate-600 border-slate-200/80 bg-white/60 dark:text-slate-300 dark:border-white/5 dark:bg-black/20"
                : "text-amber-800 border-amber-200 bg-amber-50 dark:text-amber-300 dark:border-amber-900/50 dark:bg-amber-950/20"
            )}
          >
            {passosAposResposta > 0
              ? `${passosAposResposta} ${passosAposResposta === 1 ? "passo aguarda" : "passos aguardam"} a resposta do lead (gatilho "Enviar após resposta").`
              : 'Nenhum passo está com o gatilho "Enviar após resposta do lead".'}
          </p>

          {/* O caso que causou o incidente: agente escolhido, nenhum passo esperando. */}
          {passosAposResposta === 0 && replyAgent !== "passos" && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[10px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-300">
              <p className="font-semibold">O agente só entra depois que o lead responder.</p>
              <p className="mt-0.5">
                Como nenhum passo está marcado como "Enviar após resposta do lead", a sequência inteira sai de
                uma vez e o agente responderá já ao primeiro contato. Se a intenção é aguardar, volte em
                <strong> Mensagens</strong> e mude o GATILHO do passo desejado.
              </p>
            </div>
          )}

          <div className="space-y-2">
            {[
              { valor: "passos" as const, titulo: "Sem IA — o lead recebe só os passos", ajuda: "O lead recebe a sequência configurada e mais nada. Nenhum agente responde." },
              { valor: "campanha" as const, titulo: "Qualificar com o roteiro desta campanha", ajuda: "Qualifica o lead (SPIN, dados e SDR) somando o roteiro e as regras específicas desta oferta." },
              { valor: "atendimento" as const, titulo: "Qualificar com o atendimento padrão", ajuda: "Usa o agente de atendimento padrão (inbound) da empresa." },
            ].map((opcao) => (
              <label
                key={opcao.valor}
                className={cn(
                  "flex gap-2.5 rounded-lg border p-2.5 cursor-pointer transition-colors",
                  replyAgent === opcao.valor
                    ? "border-indigo-300 bg-indigo-50/40 dark:border-indigo-800 dark:bg-indigo-950/20"
                    : "border-slate-200/80 dark:border-white/5"
                )}
              >
                <input
                  type="radio"
                  name="reply-agent"
                  className="mt-0.5"
                  checked={replyAgent === opcao.valor}
                  onChange={() => setReplyAgent(opcao.valor)}
                />
                <span className="space-y-0.5">
                  <span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">{opcao.titulo}</span>
                  <span className="block text-[10px] text-muted-foreground">{opcao.ajuda}</span>
                </span>
              </label>
            ))}
          </div>

          {replyAgent === "campanha" && (
            <div className="space-y-3 p-3.5 rounded-xl border border-indigo-200 bg-indigo-50/50 dark:border-indigo-900/50 dark:bg-indigo-950/30 animate-fadeIn">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
                  <Bot className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  Roteiro & Instruções do Agente da Campanha
                </label>
                <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 bg-indigo-100 dark:bg-indigo-900/50 px-2 py-0.5 rounded-full">
                  Exclusivo deste lote
                </span>
              </div>
              
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  Regras e Contexto da Oferta:
                </label>
                <Textarea
                  value={campaignAgentPrompt}
                  onChange={(e) => setCampaignAgentPrompt(e.target.value)}
                  placeholder="Ex: Oferta: Condição exclusiva com 20% de desconto na primeira parcela.&#10;Objetivo: Responder dúvidas sobre este lote, contornar objeções de preço e direcionar para {{scheduling_link}}.&#10;Regras: Destaque a validade da oferta até sexta-feira."
                  className="min-h-[120px] text-xs bg-white dark:bg-slate-900 rounded-xl"
                />
              </div>

              {!campaignAgentPrompt.trim() && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-[10px] text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300">
                  ⚠️ <strong>Atenção:</strong> Nenhum roteiro específico foi escrito ainda. Caso este campo fique vazio, o lead que responder será atendido pelo agente padrão da empresa (sem silenciar).
                </div>
              )}

              <p className="text-[10px] text-muted-foreground leading-relaxed">
                💡 <em>A identidade da empresa, o método SPIN e as regras de qualificação/SDR continuam ativos. Escreva aqui apenas as informações e regras específicas desta <strong>OFERTA</strong>.</em>
              </p>
            </div>
          )}
        </div>
        </>)}

        {mostra("bastao") && (<>
        {/* Passagem de Bastão (Transbordo de Chip) - Modelo A */}
        <div className="border-emerald-300/90 dark:border-emerald-700/80 bg-gradient-to-br from-emerald-50/70 via-teal-50/30 to-white dark:from-emerald-950/40 dark:via-teal-950/20 dark:to-slate-900/90 p-5 rounded-xl border shadow-xs space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold border bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-900/60 dark:text-emerald-200 dark:border-emerald-700">
                  🤝 Área de Fechamento de Vendas
                </span>
                <p className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1">
                  Passagem de Bastão (Transbordo de Chip)
                  <InfoTip text="Dispare com um chip de prospecção (Chip Batedor) e, após o lead responder e avançar a régua, a conversa é transferida ativamente para um ou mais chips oficiais (Chips Fechadores em Rodízio)." />
                </p>
              </div>
              <p className="text-[10px] text-muted-foreground">
                Transfere automaticamente o lead para chip(s) fechador(es) com rodízio inteligente e mensagem humanizada
              </p>
            </div>
            <Switch
              data-testid="handoff-switch"
              checked={Boolean(dispatchOptions.handoffEnabled)}
              onCheckedChange={(checked) =>
                setDispatchOptions((curr) => {
                  const currentList = Array.isArray(curr.handoffChipIds) && curr.handoffChipIds.length > 0
                    ? curr.handoffChipIds
                    : (curr.handoffChipId ? [curr.handoffChipId] : []);
                  const nextList = checked && currentList.length === 0 && eligibleHandoffChips.length === 1
                    ? [eligibleHandoffChips[0].id]
                    : currentList;
                  return {
                    ...curr,
                    handoffEnabled: checked,
                    handoffChipIds: nextList,
                    handoffChipId: nextList[0] || null,
                    handoffBridgingText: curr.handoffBridgingText ?? defaultBridgingText,
                    handoffOpenerText: curr.handoffOpenerText ?? defaultOpenerText,
                  };
                })
              }
            />
          </div>

          {dispatchOptions.handoffEnabled && (
            <div className="space-y-4 pt-2 animate-fadeIn border-t border-emerald-200/60 dark:border-white/5">
              {/* Seleção de Chips Fechadores (Multi-Select com Round-Robin) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] uppercase font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <ArrowRightLeft className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    Chips Fechadores / Oficiais de Destino
                  </label>
                  {eligibleHandoffChips.length === 0 ? (
                    <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                      Requer ao menos 2 chips cadastrados
                    </span>
                  ) : selectedHandoffChipIds.length === 0 ? (
                    <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold animate-pulse">
                      ⚠️ Selecione ao menos 1 chip abaixo
                    </span>
                  ) : (
                    <span data-testid="handoff-chip-count" className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                      {selectedHandoffChipIds.length} {selectedHandoffChipIds.length === 1 ? "chip selecionado" : "chips em rodízio"}
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
                  Selecione 1 ou mais chips fechadores. Com múltiplos chips, os leads que responderem serão distribuídos em rodízio automático (Round-Robin) entre os consultores.
                </p>

                {droppedHandoffChipsCount > 0 && (
                  <div
                    data-testid="handoff-dropped-chips-warning"
                    className="p-3 rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-700/80 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-bold">
                        {droppedHandoffChipsCount} {droppedHandoffChipsCount === 1 ? "chip excluído foi removido" : "chips excluídos foram removidos"} da seleção deste lote
                      </p>
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        Instâncias apagadas anteriormente não existem mais no sistema e foram descartadas automaticamente para evitar falhas no transbordo.
                      </p>
                    </div>
                  </div>
                )}

                {eligibleHandoffChips.length === 0 ? (
                  <div className="p-3 rounded-xl border border-dashed border-amber-300 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20 text-xs text-amber-800 dark:text-amber-300">
                    Nenhum outro chip ativo encontrado. Conecte instâncias adicionais no módulo de WhatsApp para usar o transbordo.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {eligibleHandoffChips.map((inst) => {
                      const isSelected = selectedHandoffChipIds.includes(inst.id);
                      return (
                        <button
                          key={inst.id}
                          type="button"
                          onClick={() => toggleHandoffChipId(inst.id)}
                          className={cn(
                            "flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer select-none",
                            isSelected
                              ? "bg-emerald-600 text-white border-emerald-600 dark:bg-emerald-500 dark:border-emerald-500 shadow-xs"
                              : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300/80 dark:border-slate-700 hover:border-emerald-400 dark:hover:border-emerald-600 hover:bg-emerald-50/30 dark:hover:bg-emerald-950/20"
                          )}
                        >
                          <span className={cn("flex h-4 w-4 items-center justify-center rounded-full text-[10px]", isSelected ? "bg-white/20 text-white font-bold" : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400")}>
                            {isSelected ? "✓" : "+"}
                          </span>
                          <span>{inst.name}</span>
                          {inst.chipState && (
                            <span className={cn("text-[9px] px-1 py-0.2 rounded font-mono uppercase", isSelected ? "bg-white/20 text-white" : "bg-slate-100 dark:bg-slate-800 text-slate-500")}>
                              {inst.chipState}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {selectedInst && targetHandoffChips.length > 0 && (
                  <div className="p-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/40 dark:bg-emerald-950/20 text-[11px] text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
                    <span className="font-bold">🔄 Fluxo configurado:</span>
                    <span>
                      <strong>{selectedInst.name}</strong> (Disparo) ➔{" "}
                      {targetHandoffChips.length === 1 ? (
                        <strong>{targetHandoffChips[0].name}</strong>
                      ) : (
                        <span>
                          <strong>{targetHandoffChips.map((c) => c.name).join(" • ")}</strong>{" "}
                          <span className="text-[10px] text-emerald-700 dark:text-emerald-300">(Rodízio Round-Robin entre {targetHandoffChips.length} chips)</span>
                        </span>
                      )}
                    </span>
                  </div>
                )}
              </div>

              {/* Mensagem de Aviso do Chip de Disparo */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    1. Mensagem de Transferência (Chip de Disparo)
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="text-[9px] text-muted-foreground mr-1">Inserir:</span>
                    {["{{nome}}", "{{primeiro_nome}}"].map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          setDispatchOptions((curr) => ({
                            ...curr,
                            handoffBridgingText: (curr.handoffBridgingText ?? defaultBridgingText) + ` ${tag}`,
                          }))
                        }
                        className="px-1.5 py-0.5 text-[9px] font-mono bg-slate-200/80 hover:bg-emerald-100 hover:text-emerald-800 dark:bg-slate-800 dark:hover:bg-emerald-950 rounded transition-colors"
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>
                <Textarea
                  value={bridgingText}
                  onChange={(e) =>
                    setDispatchOptions((curr) => ({
                      ...curr,
                      handoffBridgingText: e.target.value,
                    }))
                  }
                  placeholder="Ex: Perfeito, {{nome}}! Vou pedir para o nosso especialista te chamar agora no WhatsApp dele..."
                  className="min-h-[70px] text-xs bg-white dark:bg-slate-900 rounded-xl"
                />
                <p className="text-[10px] text-muted-foreground">
                  Enviada pelo chip inicial após a conclusão das etapas de resposta, preparando o lead para a troca.
                </p>
              </div>

              {/* Mensagem de Abertura do Chip Fechador */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                    2. Mensagem de Abertura (Chip Fechador)
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="text-[9px] text-muted-foreground mr-1">Inserir:</span>
                    {["{{nome}}", "{{primeiro_nome}}"].map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          setDispatchOptions((curr) => ({
                            ...curr,
                            handoffOpenerText: (curr.handoffOpenerText ?? defaultOpenerText) + ` ${tag}`,
                          }))
                        }
                        className="px-1.5 py-0.5 text-[9px] font-mono bg-slate-200/80 hover:bg-emerald-100 hover:text-emerald-800 dark:bg-slate-800 dark:hover:bg-emerald-950 rounded transition-colors"
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>
                <Textarea
                  value={openerText}
                  onChange={(e) =>
                    setDispatchOptions((curr) => ({
                      ...curr,
                      handoffOpenerText: e.target.value,
                    }))
                  }
                  placeholder="Ex: Olá {{nome}}! Minha equipe me passou seu contato sobre nosso evento/campanha..."
                  className="min-h-[70px] text-xs bg-white dark:bg-slate-900 rounded-xl"
                />
                <p className="text-[10px] text-muted-foreground">
                  Enviada pelo novo chip ~4 segundos depois, iniciando o atendimento de forma contextualizada.
                </p>
              </div>

              {/* Prévia Humanizada da Passagem de Bastão */}
              <div className="rounded-xl border border-emerald-200/80 bg-white/80 dark:border-white/5 dark:bg-black/20 p-3 space-y-2">
                <p className="text-[10px] uppercase font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                  👁️ Prévia do Diálogo com Lead Exemplo ("Carlos")
                </p>
                <div className="space-y-2">
                  <div className="p-2.5 rounded-lg bg-slate-100/80 dark:bg-slate-800/60 border border-slate-200/70 dark:border-white/5 text-[11px] text-slate-800 dark:text-slate-200">
                    <span className="font-bold text-[10px] text-slate-500 block mb-0.5">
                      {selectedInst?.name || "Chip de Disparo (Chip A)"}:
                    </span>
                    {renderHandoffPreview(bridgingText)}
                  </div>
                  <div className="flex items-center justify-center gap-1.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 py-0.5">
                    <Clock3 className="h-3 w-3" />
                    <span>Espera humanizada de ~4s e transferência de número</span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/40 text-[11px] text-emerald-950 dark:text-emerald-200">
                    <span className="font-bold text-[10px] text-emerald-700 dark:text-emerald-400 block mb-0.5">
                      {targetHandoffChips.length > 1
                        ? `Chips Fechadores (${targetHandoffChips.map((c) => c.name).join(" / ")} · Round-Robin)`
                        : targetHandoffChips[0]?.name || "Chip Fechador (Chip B)"}:
                    </span>
                    {renderHandoffPreview(openerText)}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        </>)}

        {mostra("agenda") && (<>
        {/* Round-Robin Calendly/Agenda Integration */}
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/20 p-4 dark:border-indigo-950 dark:bg-indigo-950/10 space-y-3">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                Agendamento Integrado (Multi-Agenda)
                <InfoTip text="Distribua leads entre links individuais dos consultores da equipe de vendas usando revezamento justo (Round-Robin)." />
              </p>
              <p className="text-[10px] text-muted-foreground">Substitui {"{{scheduling_link}}"} na mensagem de cada lead enviado</p>
            </div>
            <Switch checked={multiAgendaEnabled} onCheckedChange={setMultiAgendaEnabled} />
          </div>

          {multiAgendaEnabled && (
            <div className="space-y-4 animate-fadeIn">
              {/* List of consultants */}
              <div className="space-y-2">
                <label className="text-[10px] uppercase font-bold text-slate-500">Equipe de Agendas Cadastradas</label>
                {loadingConsultants ? (
                  <p className="text-xs text-muted-foreground italic bg-white/50 dark:bg-black/20 p-3 rounded-xl border border-slate-200/50 dark:border-white/5">Carregando consultores...</p>
                ) : isConsultantPermissionError(consultantsError) ? (
                  <p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 p-3 rounded-xl border border-amber-200/70 dark:border-amber-900/40">
                    Você não tem permissão para ver os consultores. Fale com o administrador da sua empresa.
                  </p>
                ) : consultantsError ? (
                  <div className="flex items-center justify-between gap-2 text-xs text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/30 p-3 rounded-xl border border-red-200/70 dark:border-red-900/40">
                    <span>Não foi possível carregar os consultores. Tente de novo.</span>
                    {onRetryConsultants && (
                      <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => onRetryConsultants()}>
                        Tentar de novo
                      </Button>
                    )}
                  </div>
                ) : consultants.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic bg-white/50 dark:bg-black/20 p-3 rounded-xl border border-slate-200/50 dark:border-white/5">Nenhum consultor cadastrado. Adicione um abaixo.</p>
                ) : (
                  <div className="grid gap-2 max-h-[220px] overflow-y-auto pr-1">
                    {consultants.map((c) => (
                      <div key={c.id} className="flex items-center justify-between bg-white dark:bg-black/35 p-2.5 rounded-xl border border-slate-200/80 dark:border-white/5 text-xs shadow-sm">
                        <div className="min-w-0 flex-1 pr-2">
                          <p className="font-bold text-slate-800 dark:text-slate-200 truncate">{c.name}</p>
                          <p className="text-[10px] text-muted-foreground truncate font-mono">{c.scheduling_link}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <Switch
                            checked={c.active}
                            onCheckedChange={(checked) => {
                              updateConsultant.mutate({ id: c.id, clientId: activeClientId, active: checked });
                            }}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => deleteConsultant.mutate({ id: c.id, clientId: activeClientId })}
                            className="h-8 w-8 p-0 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/20 rounded-lg"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add new consultant form */}
              <div className="border-t border-indigo-100/50 dark:border-white/5 pt-3 space-y-3">
                <p className="text-[10px] uppercase font-bold text-slate-500">Cadastrar Novo Consultor na Base</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    placeholder="Nome do Consultor"
                    value={newConsultantName}
                    onChange={e => setNewConsultantName(e.target.value)}
                    className="h-9 text-xs rounded-xl"
                  />
                  <Input
                    placeholder="Link da Agenda (Ex: https://calendly.com/...)"
                    value={newConsultantLink}
                    onChange={e => setNewConsultantLink(e.target.value)}
                    className="h-9 text-xs font-mono rounded-xl"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={onCreateConsultant}
                  disabled={createConsultant.isPending}
                  className="w-full h-9 text-xs bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold shadow-sm"
                >
                  <Plus className="h-4 w-4 mr-1" /> {createConsultant.isPending ? "Salvando..." : "Salvar na Base"}
                </Button>
              </div>
            </div>
          )}
        </div>
        </>)}

        {mostra("momento") && (<>
        {/* Trigger Types */}
        <div className="space-y-3 border-t border-slate-100 dark:border-white/5 pt-4">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted-foreground">Momento do disparo</p>
          {isRecurring ? (
            <p data-testid="recurrence-replaces-trigger" className="text-xs text-muted-foreground">
              Campanha que repete: os envios saem nas datas da repetição abaixo. Nenhum envio avulso é criado agora.
            </p>
          ) : (
            <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Button
                type="button"
                variant={newTriggerType === "manual" ? "default" : "outline"}
                className={newTriggerType === "manual" ? "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 h-auto py-2" : "h-auto py-2"}
                onClick={() => setNewTriggerType("manual")}
              >
                <Play className="mr-2 h-4 w-4" />
                <div className="text-left">
                  <div className="font-semibold">Disparar Agora</div>
                  <div className="text-[10px] opacity-80">Execução imediata</div>
                </div>
              </Button>
              <Button
                type="button"
                variant={newTriggerType === "scheduled" ? "default" : "outline"}
                className={newTriggerType === "scheduled" ? "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 h-auto py-2" : "h-auto py-2"}
                onClick={() => setNewTriggerType("scheduled")}
              >
                <Clock3 className="mr-2 h-4 w-4" />
                <div className="text-left">
                  <div className="font-semibold">Agendado</div>
                  <div className="text-[10px] opacity-80">Data e hora definida</div>
                </div>
              </Button>
              <Button
                type="button"
                variant={newTriggerType === "draft" ? "default" : "outline"}
                className={newTriggerType === "draft" ? "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 h-auto py-2" : "h-auto py-2"}
                onClick={() => setNewTriggerType("draft")}
              >
                <Pause className="mr-2 h-4 w-4" />
                <div className="text-left">
                  <div className="font-semibold">Rascunho</div>
                  <div className="text-[10px] opacity-80">Salvar em standby</div>
                </div>
              </Button>
            </div>

            {newTriggerType === "scheduled" && (
              <div className="space-y-1.5 animate-fadeIn">
                <label htmlFor="scheduling-datetime-input" className="text-[10px] font-bold text-slate-500 uppercase">Data e Hora do Agendamento</label>
                <Input
                  id="scheduling-datetime-input"
                  aria-label="Data e Hora do Agendamento"
                  type="datetime-local"
                  value={newScheduledAt}
                  onChange={(e) => setNewScheduledAt(e.target.value)}
                  className="h-10 text-xs rounded-xl"
                />
                {sendWindowNotice && (
                  <div className="flex items-center gap-2 text-xs text-amber-800 dark:text-amber-300 bg-amber-500/10 p-2.5 rounded-xl border border-amber-500/30">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>{sendWindowNotice.message}</span>
                  </div>
                )}
              </div>
            )}

            </>
          )}

          {/* Recorrência Automática (Pilar 3: Calendário o Ano Inteiro) */}
          <div className="rounded-xl border border-slate-100 bg-slate-50/50 p-4 dark:border-white/5 dark:bg-slate-900/10 space-y-3">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <RefreshCw className="h-3.5 w-3.5 text-indigo-500" />
                  🔄 Repetir esta campanha periodicamente (Recorrência Automática)
                  <InfoTip text="Cada envio vira um lote na fila, com janela de envio e cota do chip. Se o envio anterior ainda estiver rodando quando o próximo vencer, o próximo é pulado e o motivo fica no histórico da campanha." />
                </p>
                <p className="text-[10px] text-muted-foreground">
                  Ideal para Aviso de Assembleia Mensal ou Ações Semanais
                </p>
              </div>
              <Switch
                data-testid="recurrence-switch"
                checked={isRecurring}
                onCheckedChange={(checked) => {
                  setIsRecurring(checked);
                  if (checked && newTriggerType === "manual") {
                    setNewTriggerType("scheduled");
                  }
                }}
              />
            </div>

            {isRecurring && (
              <RecurrencePanel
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
                previewInput={recurrencePreviewInput}
              />
            )}
          </div>
        </div>
        </>)}

        {mostra("salvar") && (<>
        {/* Aviso de Auditoria Pré-Disparo (não bloqueia o envio) */}
        {preDispatchAudit && preDispatchAudit.heldLeadsCount > 0 && (
          <div className="rounded-xl border border-amber-300/60 bg-amber-500/10 p-3.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                <div>
                  <p className="font-semibold text-foreground">
                    {preDispatchAudit.heldLeadsCount} de {preDispatchAudit.totalLeads} leads serão segurados por não terem {preDispatchAudit.variableAudits.map((v) => v.placeholder).join(", ")} preenchido
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    O disparo seguirá normalmente para os {preDispatchAudit.sendableLeadsCount} leads restantes.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowAuditModal(true)}
                className="h-7 text-xs border-amber-500/40 hover:bg-amber-500/20 text-amber-900 dark:text-amber-100 shrink-0"
              >
                Ver leads afetados
              </Button>
            </div>
          </div>
        )}

        <div className="pt-2">
          {editingCampaignId ? (
            <div className="space-y-2">
              <Button
                type="button"
                onClick={async () => {
                  if (onSaveAndDispatchNow) {
                    await onSaveAndDispatchNow();
                  }
                  setShowConfirmDispatchModal(true);
                }}
                disabled={isSubmitting || isWithoutSource || totalLeads === 0 || (edicaoAgenda && !dataAgendadaTexto)}
                data-testid="btn-edit-primary"
                className="w-full h-11 text-xs font-bold gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow"
              >
                {edicaoAgenda ? <CalendarClock className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
                {edicaoAgenda ? "Salvar e Agendar Disparo" : "Salvar e Disparar Agora"}
              </Button>
              {edicaoAgenda && (
                <p data-testid="edit-schedule-hint" className="text-[11px] text-muted-foreground text-center">
                  {dataAgendadaTexto
                    ? `Os envios começam ${dataAgendadaTexto}. "Salvar Alterações" guarda só o conteúdo, sem agendar.`
                    : "Escolha a data e a hora do agendamento."}
                </p>
              )}
              {isWithoutSource && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400 text-center font-medium">
                  Esta campanha não tem planilha de origem definida. Escolha a origem antes de disparar.
                </p>
              )}
              <Button
                type="button"
                onClick={onSubmit}
                disabled={isSubmitting}
                variant="outline"
                className="w-full h-11 text-xs font-bold gap-2 rounded-xl border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
              >
                <Save className="h-4 w-4" />
                Salvar Alterações de Campanha
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={onCancelEdit}
                className="w-full h-11 text-xs font-bold rounded-xl"
              >
                Cancelar Edição
              </Button>
            </div>
          ) : (
            <Button
              onClick={onSubmit}
              disabled={isSubmitting}
              className="w-full h-11 text-xs font-bold gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow"
            >
              <Zap className="h-4 w-4" />
              {newTriggerType === "manual"
                ? "Salvar e Disparar Lote Agora"
                : (newTriggerType === "scheduled" ? "Salvar e Agendar Disparo" : "Salvar Campanha em Rascunho")
              }
            </Button>
          )}

          {/* Sempre visivel: editando ou nao, o formulario acumula estado (base
              selecionada, agendamento, lotes, agente) e nao havia como zerar. */}
          <Button
            variant="ghost"
            onClick={onNovaCampanha}
            disabled={isSubmitting}
            className="w-full h-10 text-xs font-semibold mt-2 rounded-xl gap-2 text-slate-600 dark:text-slate-300"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            Criar nova campanha (limpa o formulário)
          </Button>
        </div>
        </>)}

        {/* Modal de Confirmação de Disparo Imediato na Edição */}
        <Dialog open={showConfirmDispatchModal} onOpenChange={setShowConfirmDispatchModal}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base font-bold">
                <Send className="h-5 w-5 text-emerald-600" />
                {edicaoAgenda ? "Confirmar Agendamento" : "Confirmar Disparo de Campanha"}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {edicaoAgenda && dataAgendadaTexto
                  ? `Os envios começam ${dataAgendadaTexto}. Revise os números antes de agendar.`
                  : "Revise os números antes de iniciar o disparo deste lote."}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-2 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="rounded-xl border p-3 bg-muted/30">
                  <span className="text-[11px] text-muted-foreground block">Total de Destinatários</span>
                  <span className="text-xl font-extrabold text-foreground">{totalLeads}</span>
                  <span className="text-[10px] text-muted-foreground block">leads na seleção atual</span>
                </div>
                <div className="rounded-xl border p-3 bg-muted/30">
                  <span className="text-[11px] text-muted-foreground block">Já Receberam Envio</span>
                  <span className="text-xl font-extrabold text-amber-600 dark:text-amber-400">{alreadyReceivedCount}</span>
                  <span className="text-[10px] text-muted-foreground block">desta ou outras campanhas</span>
                </div>
                <div className="rounded-xl border p-3 bg-muted/30">
                  <span className="text-[11px] text-muted-foreground block">Novos Envios a Realizar</span>
                  <span className="text-xl font-extrabold text-emerald-600 dark:text-emerald-400">{Math.max(0, totalLeads - alreadyReceivedCount)}</span>
                  <span className="text-[10px] text-muted-foreground block">novos contatos</span>
                </div>
              </div>

              {alreadyReceivedCount > 0 ? (
                <div className="rounded-xl border border-amber-300/60 bg-amber-500/10 p-3 text-[11px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                  <p className="font-semibold">Atenção ao público já impactado:</p>
                  <p className="mt-0.5">
                    {alreadyReceivedCount} lead(s) desta seleção já receberam mensagens anteriormente (nesta campanha ou em campanhas anteriores da mesma base). O sistema de proteção contra duplicidade irá ignorá-los para não enviar novamente.
                  </p>
                  <p className="mt-1 font-semibold text-emerald-700 dark:text-emerald-300">
                    Novos envios previstos: {Math.max(0, totalLeads - alreadyReceivedCount)} lead(s).
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-300/60 bg-emerald-500/10 p-3 text-[11px] text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
                  <p className="font-semibold">Nenhum envio anterior detectado:</p>
                  <p className="mt-0.5">
                    Todos os {totalLeads} leads selecionados receberão a mensagem da campanha.
                  </p>
                </div>
              )}

              <p className="text-[11px] text-muted-foreground">
                {edicaoAgenda
                  ? "Deseja confirmar a criação dos lotes agendados?"
                  : "Deseja confirmar a criação do lote e iniciar os envios agora?"}
              </p>
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowConfirmDispatchModal(false)}
                disabled={isSubmitting}
              >
                Cancelar
              </Button>
              <Button
                size="sm"
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold gap-1.5"
                disabled={isSubmitting}
                onClick={async () => {
                  setShowConfirmDispatchModal(false);
                  if (onDispatchNow) {
                    await onDispatchNow();
                  }
                }}
              >
                {edicaoAgenda ? <CalendarClock className="h-3.5 w-3.5" /> : <Zap className="h-3.5 w-3.5" />}
                {edicaoAgenda ? "Confirmar Agendamento" : "Confirmar e Disparar Agora"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Modal de Auditoria de Variáveis / Leads Segurados */}
        {preDispatchAudit && (
          <Dialog open={showAuditModal} onOpenChange={setShowAuditModal}>
            <DialogContent className="sm:max-w-2xl max-h-[80vh] flex flex-col">
              <DialogHeader>
                <DialogTitle className="text-sm font-bold flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-500" />
                  Leads Segurados por Falta de Variável ({preDispatchAudit.heldLeadsCount})
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Estes leads não receberão as mensagens porque contêm variáveis que não foram preenchidas na base de dados. O restante da base ({preDispatchAudit.sendableLeadsCount} leads) será disparado normalmente.
                </DialogDescription>
              </DialogHeader>

              <div className="flex-1 overflow-y-auto border rounded-xl divide-y text-xs mt-2">
                {preDispatchAudit.heldLeads.map((lead: any, idx: number) => {
                  const name = lead.nome || lead.name || lead.dados?.nome || "Sem nome";
                  const phone = lead.telefone || lead.phone || "—";
                  const missingVars = preDispatchAudit.variableAudits
                    .filter((v) => v.missingLeads.includes(lead))
                    .map((v) => v.placeholder);

                  return (
                    <div key={idx} className="p-3 flex items-center justify-between gap-4 bg-white dark:bg-slate-900">
                      <div>
                        <p className="font-semibold text-foreground">{name}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">{phone}</p>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] uppercase font-bold text-amber-600 dark:text-amber-400 block">
                          Falta preencher
                        </span>
                        <span className="font-mono text-xs text-rose-500 font-semibold">
                          {missingVars.join(", ") || "Variável ausente"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </DialogContent>
          </Dialog>
        )}
      </CardContent>
    </Card>
  );
}
