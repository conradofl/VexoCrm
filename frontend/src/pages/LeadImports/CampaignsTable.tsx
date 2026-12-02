import { useState, useMemo } from "react";
import { Copy, Pencil, Trash2, ChevronDown, History, Smartphone, Pause, Play, Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/EmptyState";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/leadImports/spreadsheet";
import { describeCampaignLeads } from "@/lib/leadImports/dispatchVolume";
import { campaignStateActions, effectiveCampaignStatus } from "@/lib/leadImports/campaignState";
import { getStableColor } from "@/lib/stableColor";
import { CAMPAIGN_STATUS_LABELS, type Campaign, type CampaignDispatch } from "@/hooks/useCampanhas";
import { formatRecurrenceBadge, recurrenceStatusText, getCampaignNextRunLabel } from "@/lib/campaignRecurrence";
import { ListFilterBar } from "@/components/ListFilterBar";
import { useListFilter } from "@/hooks/useListFilter";
import { CAMPAIGNS_FILTER } from "@/lib/leadImportsListFilters";
import { useViewMode } from "@/hooks/useViewMode";
import { ViewModeToggle } from "@/components/ViewModeToggle";
import { RecordView, type RecordCardState, type RecordField } from "@/components/records/RecordView";
import { DispatchKpiCards } from "./DispatchKpiCards";
import { RecurrenceHistoryDialog } from "./RecurrenceHistoryDialog";
import { LastUpdatedIndicator } from "@/components/LastUpdatedIndicator";
import { useToast } from "@/hooks/use-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";


/** Os campos do cartão fechado — e, na lista, as colunas. O cartão e a linha mostram exatamente estes. */
export function buildCampaignFields(dispatches?: CampaignDispatch[]): RecordField<Campaign>[] {
  return [
    { key: "name", label: "Campanha", render: (c) => c.name },
    {
      key: "state",
      label: "Estado",
      render: (c) => {
        const status = effectiveCampaignStatus(c, dispatches);
        return CAMPAIGN_STATUS_LABELS[status] ?? status ?? "Rascunho";
      },
    },
    { key: "mode", label: "Modo", render: (c) => (c.mode === "agente" ? "Agente IA" : "Disparo Direto") },
    { key: "leads", label: "Leads", render: (c) => describeCampaignLeads(c.id, dispatches) },
    { key: "date", label: "Criada em", render: (c) => formatDateTime(c.created_at) },
    { key: "next_dispatch", label: "Próximo disparo", render: (c) => getCampaignNextRunLabel(c, dispatches) },
  ];
}

export const CAMPAIGN_FIELDS: RecordField<Campaign>[] = buildCampaignFields();

export interface EvolutionInstanceOption {
  id: string;
  name: string;
  isDefault?: boolean;
}

interface CampaignsTableProps {
  clientId: string | null;
  campaigns: Campaign[];
  loadingCampaigns: boolean;
  dispatches?: CampaignDispatch[];
  dataUpdatedAt?: number;
  onRefresh?: () => void;
  isFetching?: boolean;
  evolutionInstanceOptions?: EvolutionInstanceOption[];
  onChipChange?: (campaignId: string, chipId: string, chipName: string) => Promise<void> | void;
  onEditCampaign: (campaign: Campaign) => void;
  onDuplicateCampaign: (campaign: Campaign) => void;
  onDeleteCampaign: (campaign: Campaign) => void;
  /** Pausar: para as aberturas (lotes e campanha pausados); quem já recebeu a abertura e responder ainda recebe a etapa seguinte. */
  onPauseCampaign?: (campaign: Campaign) => Promise<void> | void;
  onResumeCampaign?: (campaign: Campaign) => Promise<void> | void;
  /** Encerrar: cancela o que falta e marca a campanha como cancelada. */
  onEndCampaign?: (campaign: Campaign) => Promise<void> | void;
}

const NO_DISPATCHES: CampaignDispatch[] = [];

export function CampaignsTable({
  clientId,
  campaigns,
  loadingCampaigns,
  dispatches: dispatchesProp,
  dataUpdatedAt,
  onRefresh,
  isFetching,
  evolutionInstanceOptions = [],
  onChipChange,
  onEditCampaign,
  onDuplicateCampaign,
  onDeleteCampaign,
  onPauseCampaign,
  onResumeCampaign,
  onEndCampaign,
}: CampaignsTableProps) {
  const { toast } = useToast();
  const [optimisticChips, setOptimisticChips] = useState<Record<string, string>>({});

  const handleSelectChip = async (c: Campaign, instance: EvolutionInstanceOption) => {
    setOptimisticChips((prev) => ({ ...prev, [c.id]: instance.name }));
    try {
      if (onChipChange) {
        await onChipChange(c.id, instance.id, instance.name);
      }
      toast({
        title: "Chip atualizado",
        description: `Chip da campanha atualizado para ${instance.name} com sucesso!`,
      });
    } catch (err) {
      setOptimisticChips((prev) => {
        const next = { ...prev };
        delete next[c.id];
        return next;
      });
      toast({
        title: "Erro ao trocar chip",
        description: err instanceof Error ? err.message : "Não foi possível alterar o chip.",
        variant: "destructive",
      });
    }
  };
  const view = useViewMode("campanhas");
  const [historyCampaign, setHistoryCampaign] = useState<Campaign | null>(null);
  const { filtered: filteredCampaigns, controls: filterControls } = useListFilter(campaigns, CAMPAIGNS_FILTER);
  // Os lotes vêm SÓ pela prop (LeadImports já os tem). Buscar aqui dentro com useAllDispatches puxava useAuth para
  // a tabela e quebrava quem a renderiza sem o provedor de autenticação (listFilterTabs).
  const effectiveDispatches = dispatchesProp ?? NO_DISPATCHES;
  const fields = useMemo(() => buildCampaignFields(effectiveDispatches), [effectiveDispatches]);
  const campaignField = (key: string) => fields.find((f) => f.key === key)!;

  const renderChipSelector = (
    c: Campaign,
    variant: "inline" | "action" | "compact" | "table-row" = "inline"
  ) => {
    if (!evolutionInstanceOptions || evolutionInstanceOptions.length === 0) return null;

    const currentChip = optimisticChips[c.id] || c.chip_name;

    const triggerBtn =
      variant === "action" ? (
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 rounded-xl text-xs"
          data-testid={`campaign-change-chip-action-${c.id}`}
          title="Alterar Chip WhatsApp da campanha"
          onClick={(e) => e.stopPropagation()}
        >
          <Smartphone className="h-3.5 w-3.5 text-muted-foreground" />
          <span>Alterar Chip</span>
          <ChevronDown className="h-2.5 w-2.5 opacity-50" />
        </Button>
      ) : variant === "inline" ? (
        <Button
          size="sm"
          variant="ghost"
          className="h-6 gap-1 px-2 text-[11px] font-medium rounded-lg text-primary hover:bg-primary/10 border border-primary/20"
          data-testid={`campaign-change-chip-inline-${c.id}`}
          title="Alterar Chip WhatsApp"
          onClick={(e) => e.stopPropagation()}
        >
          <Smartphone className="h-3 w-3 text-primary" />
          <span>Alterar Chip</span>
          <ChevronDown className="h-2.5 w-2.5 opacity-60" />
        </Button>
      ) : variant === "table-row" ? (
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1 px-2 text-xs font-semibold rounded-lg border-slate-300 dark:border-white/10 hover:border-primary text-foreground"
          data-testid={`campaign-change-chip-table-${c.id}`}
          title="Alterar Chip"
          onClick={(e) => e.stopPropagation()}
        >
          <Smartphone className="h-3 w-3 text-muted-foreground" />
          <span className="hidden sm:inline">Alterar Chip</span>
          <ChevronDown className="h-2.5 w-2.5 opacity-50" />
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="h-6 gap-1 px-2 text-[10px] font-semibold rounded-lg border-slate-300 dark:border-white/10 hover:border-primary text-foreground ml-auto sm:ml-0"
          data-testid={`campaign-change-chip-card-${c.id}`}
          title="Alterar Chip"
          onClick={(e) => e.stopPropagation()}
        >
          <Smartphone className="h-3 w-3 text-muted-foreground" />
          <span>Alterar Chip</span>
          <ChevronDown className="h-2.5 w-2.5 opacity-50" />
        </Button>
      );

    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {triggerBtn}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuLabel className="text-xs font-semibold">Selecione o Chip / WhatsApp</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {evolutionInstanceOptions.map((inst) => {
            const isSelected = currentChip === inst.name;
            return (
              <DropdownMenuItem
                key={inst.id}
                data-testid={`campaign-chip-option-${inst.id}`}
                onClick={() => handleSelectChip(c, inst)}
                className="flex items-center justify-between text-xs cursor-pointer"
              >
                <span className={cn("truncate", isSelected && "font-bold text-primary")}>
                  {inst.name}
                </span>
                {inst.isDefault && (
                  <span className="text-[10px] text-muted-foreground ml-1">(Padrão)</span>
                )}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const renderDetails = (c: Campaign) => (
    <>
      <div className="space-y-1 text-xs text-muted-foreground bg-muted/20 p-2.5 rounded-xl border border-border/40">
        <p>
          <span className="font-semibold text-foreground">Empresa:</span>{" "}
          {c.client_name ?? "Empresa padrão"}
        </p>
        <p>
          <span className="font-semibold text-foreground">Base:</span>{" "}
          {c.import_id ? "Base importada" : "Geral"}
        </p>
        <div data-testid={`campaign-last-chip-${c.id}`} className="flex items-center justify-between gap-2 flex-wrap">
          <p className="truncate">
            <span className="font-semibold text-foreground">Último chip:</span>{" "}
            {optimisticChips[c.id] || c.chip_name || "Nenhum lote enviado ainda"}
          </p>
          {renderChipSelector(c, "inline")}
        </div>
        {c.is_recurring && (
          <p data-testid={`campaign-recurrence-detail-${c.id}`}>
            <span className="font-semibold text-foreground">Repetição:</span>{" "}
            {formatRecurrenceBadge(c)}
            {recurrenceStatusText(c) && (
              <span className="ml-1 text-indigo-600 dark:text-indigo-400 font-medium">— {recurrenceStatusText(c)}</span>
            )}
          </p>
        )}
      </div>

      {/* Ações da campanha */}
      <div className="flex items-center justify-end gap-1.5 pt-1 flex-wrap">
        {renderChipSelector(c, "action")}
        {c.is_recurring && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1 rounded-xl text-xs"
            data-testid={`campaign-recurrence-history-${c.id}`}
            title="Envios feitos e pulados desta repetição, com o motivo"
            onClick={() => setHistoryCampaign(c)}
          >
            <History className="h-3.5 w-3.5" />
            <span>Envios</span>
          </Button>
        )}
        {(() => {
          const acoes = campaignStateActions(effectiveCampaignStatus(c, effectiveDispatches));
          return (
            <>
              {onPauseCampaign && acoes.pause && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 rounded-xl text-xs"
                  data-testid={`campaign-pause-${c.id}`}
                  title="Pausar: para de mandar a abertura para gente nova. Quem já recebeu e responder ainda recebe a próxima etapa. Para parar tudo, use Encerrar."
                  onClick={() => void onPauseCampaign(c)}
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>Pausar</span>
                </Button>
              )}
              {onResumeCampaign && acoes.resume && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 rounded-xl text-xs"
                  data-testid={`campaign-resume-${c.id}`}
                  title="Retomar: os lotes pausados voltam para a fila"
                  onClick={() => void onResumeCampaign(c)}
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Retomar</span>
                </Button>
              )}
              {onEndCampaign && acoes.end && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 rounded-xl text-xs text-amber-600 border-amber-200/40 hover:bg-amber-50 dark:hover:bg-amber-950/20"
                  data-testid={`campaign-end-${c.id}`}
                  title="Encerrar: cancela o que falta e para a campanha de vez. O histórico fica."
                  onClick={() => void onEndCampaign(c)}
                >
                  <Ban className="h-3.5 w-3.5" />
                  <span>Encerrar</span>
                </Button>
              )}
            </>
          );
        })()}
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 rounded-xl text-xs"
          title="Editar"
          onClick={() => onEditCampaign(c)}
        >
          <Pencil className="h-3.5 w-3.5" />
          <span>Editar</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 rounded-xl text-xs"
          title="Duplicar: cria uma cópia no formulário. A campanha original não muda."
          onClick={() => onDuplicateCampaign(c)}
        >
          <Copy className="h-3.5 w-3.5" />
          <span>Duplicar</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 rounded-xl text-xs text-rose-500 border-rose-200/40 hover:bg-rose-50 dark:hover:bg-rose-950/20"
          title="Excluir"
          onClick={() => void onDeleteCampaign(c)}
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Excluir</span>
        </Button>
      </div>

    </>
  );

  const renderCard = (c: Campaign, { expanded: isExpanded, toggle }: RecordCardState) => {
    const color = getStableColor(c.id);

    const toggleExpand = () => {
      toggle();
    };

    const handleHeaderClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const interactive = target?.closest("button, a, input, select, textarea, [role='button']");
      if (interactive && interactive !== e.currentTarget) {
        return;
      }
      toggleExpand();
    };

    const handleHeaderKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        const target = e.target as HTMLElement | null;
        if (target && target.tagName === "BUTTON") return;
        if (target && target !== e.currentTarget && target.closest("button, a, input, select, textarea, [role='button']")) return;
        e.preventDefault();
        toggleExpand();
      }
    };

    return (
      <div
        data-testid={`campaign-card-${c.id}`}
        className={cn(
          "relative flex flex-col rounded-2xl border border-border/80 bg-card p-4 shadow-sm hover:shadow-md transition-all duration-200",
          "border-l-[5px]",
          color.borderLeft
        )}
      >
        {/* 
          Cartão fechado mostra exatamente quatro campos:
          1. Nome (linha 1 com ponto de cor e seta)
          2. Estado (linha 2)
          3. Quantos leads (linha 3)
          4. Data (linha 3)
        */}
        <div
          data-testid={`campaign-card-header-${c.id}`}
          role="button"
          tabIndex={0}
          aria-expanded={isExpanded}
          aria-label={`Alternar detalhes de ${c.name}`}
          className="flex flex-col gap-2.5 cursor-pointer select-none rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          onClick={handleHeaderClick}
          onKeyDown={handleHeaderKeyDown}
        >
          {/* Linha 1: ponto de cor, nome da campanha ocupando todo o espaço disponível, e seta encostada à direita */}
          <div
            data-testid={`campaign-line-1-${c.id}`}
            className="flex items-center justify-between gap-2 min-w-0"
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span
                className={cn("h-2.5 w-2.5 rounded-full shrink-0", color.dot)}
                title={`Cor: ${color.name}`}
                aria-hidden="true"
              />
              <p
                data-field="name"
                data-testid={`campaign-name-${c.id}`}
                className="truncate font-display font-semibold text-foreground text-sm min-w-0 flex-1"
                title={c.name}
              >
                {campaignField("name").render(c)}
              </p>
            </div>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-slate-100 dark:hover:bg-white/5 shrink-0 ml-auto"
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand();
              }}
              aria-expanded={isExpanded}
              aria-label={
                isExpanded
                  ? `Recolher detalhes de ${c.name}`
                  : `Ver detalhes de ${c.name}`
              }
              title={isExpanded ? "Recolher detalhes" : "Ver detalhes"}
            >
              <ChevronDown
                className={cn(
                  "h-4 w-4 transition-transform duration-200",
                  isExpanded && "rotate-180 text-foreground"
                )}
              />
            </Button>
          </div>

          {/* Linha 2: estado da campanha (badge de status e modo) */}
          <div
            data-testid={`campaign-line-2-${c.id}`}
            className="flex items-center gap-1.5 flex-wrap min-w-0"
          >
            <Badge
              data-field="state"
              data-testid={`campaign-status-${c.id}`}
              variant="outline"
              className={cn(
                "text-[10px] font-bold uppercase",
                effectiveCampaignStatus(c, effectiveDispatches) === "active"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : effectiveCampaignStatus(c, effectiveDispatches) === "paused"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  : "border-slate-300/80 bg-slate-100/50 text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300"
              )}
            >
              {campaignField("state").render(c)}
            </Badge>
            <span
              data-field="mode"
              data-testid={`campaign-mode-${c.id}`}
              className={cn(
                "inline-block rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold uppercase",
                c.mode === "agente"
                  ? "border-sky-500/40 bg-sky-500/10 text-sky-500 dark:text-sky-300"
                  : "border-border/60 text-muted-foreground"
              )}
            >
              {campaignField("mode").render(c)}
            </span>
            {c.is_recurring && (
              <Badge
                data-field="recurrence"
                data-testid={`campaign-recurrence-${c.id}`}
                variant="outline"
                className="border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold"
              >
                🔄 {formatRecurrenceBadge(c)}
              </Badge>
            )}
            {renderChipSelector(c, "compact")}
          </div>

          {/* Linha 3: quantos leads à esquerda e data / próximo disparo à direita */}
          <div
            data-testid={`campaign-line-3-${c.id}`}
            className="flex items-center justify-between gap-2 text-xs pt-1 border-t border-border/40 min-w-0"
          >
            <span
              data-field="leads"
              data-testid={`campaign-leads-${c.id}`}
              className="font-medium text-foreground truncate"
            >
              {campaignField("leads").render(c)}
            </span>
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground shrink-0">
              <span
                data-field="date"
                data-testid={`campaign-date-${c.id}`}
              >
                {campaignField("date").render(c)}
              </span>
              <span className="text-border">|</span>
              <span
                data-field="next_dispatch"
                data-testid={`campaign-next-dispatch-${c.id}`}
                className="font-medium text-foreground"
                title="Próximo disparo"
              >
                {campaignField("next_dispatch").render(c)}
              </span>
            </div>
          </div>

          {recurrenceStatusText(c) && (
            <div
              data-testid={`campaign-next-run-${c.id}`}
              className={cn(
                "text-[11px] font-medium pt-1",
                c.is_recurring && !c.recurrence_end_type
                  ? "text-amber-700 dark:text-amber-300"
                  : "text-indigo-600 dark:text-indigo-400"
              )}
            >
              {recurrenceStatusText(c)}
            </div>
          )}
        </div>

        {/* O resto abre aqui dentro quando o cartão é expandido */}
        {isExpanded && (
          <div
            data-testid={`campaign-details-${c.id}`}
            className="mt-3.5 pt-3.5 border-t border-border/80 space-y-3 animate-in fade-in duration-150"
          >
            {renderDetails(c)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <DispatchKpiCards clientId={clientId} />

      <Card className="border-border bg-card shadow-lg text-card-foreground rounded-2xl">
        <CardHeader className="pb-3 flex flex-row items-center justify-between gap-4">
          <div>
            <CardTitle className="text-base font-bold">Campanhas Configuradas</CardTitle>
            <CardDescription>Clique para ver detalhes, editar as mensagens ou excluir as réguas</CardDescription>
          </div>
          {dataUpdatedAt != null && (
            <LastUpdatedIndicator
              timestamp={dataUpdatedAt}
              onRefresh={onRefresh}
              isFetching={isFetching}
            />
          )}
        </CardHeader>

        <CardContent className="p-4 sm:p-6 pt-0 space-y-4">
          <ListFilterBar
            controls={filterControls}
            searchPlaceholder="Buscar por campanha ou último chip..."
            testId="campaigns-filter"
            trailing={<ViewModeToggle view={view} />}
          />
          {loadingCampaigns ? (
            <div className="p-6 text-center text-xs text-muted-foreground animate-pulse">
              Carregando dados das campanhas...
            </div>
          ) : filteredCampaigns.length === 0 ? (
            <div className="p-8">
              <EmptyState
                title="Nenhuma campanha encontrada"
                description={
                  filterControls.isFiltered
                    ? "Nenhuma campanha corresponde à busca ou aos filtros. Use \"Limpar filtros\" para ver todas."
                    : "Use o Novo Disparo para registrar a primeira campanha por planilha."
                }
              />
            </div>
          ) : (
            /* Grade responsiva: 3 colunas em tela larga, 2 em média, 1 no celular */
            <RecordView
              mode={view.mode}
              items={filteredCampaigns}
              getId={(c) => c.id}
              fields={fields}
              stripeClass={(id) => getStableColor(id).stripe}
              testIdPrefix="campaign"
              labelOf={(c) => c.name}
              cardsClassName="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
              renderCard={renderCard}
              renderExpanded={renderDetails}
              renderRowActions={(c) => renderChipSelector(c, "table-row")}
            />
          )}
        </CardContent>
      </Card>
      {historyCampaign && (
        <RecurrenceHistoryDialog
          campaignId={historyCampaign.id}
          campaignName={historyCampaign.name}
          open
          onOpenChange={(open) => { if (!open) setHistoryCampaign(null); }}
        />
      )}
    </div>
  );
}
