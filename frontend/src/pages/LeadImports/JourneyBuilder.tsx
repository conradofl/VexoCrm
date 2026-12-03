import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  Flag,
  Gauge,
  Hand,
  ImagePlus,
  Link2,
  MessageSquareText,
  PauseCircle,
  Plus,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { CampaignSequenceStep } from "@/hooks/useCampanhas";
import type { StepActionButton } from "@/lib/leadImports/spreadsheet";
import { nodeKey, stepProblem, stepSummary } from "@/lib/journey";

type SequenceStep = CampaignSequenceStep & { buttons?: StepActionButton[] };

export type { JourneyNode } from "@/lib/journey";
import type { JourneyNode } from "@/lib/journey";

export type ReplyAgent = "passos" | "campanha" | "atendimento";
export type TriggerType = "manual" | "scheduled" | "draft";

export interface JourneyBuilderProps {
  campaignName: string;
  totalLeads: number;
  hasSource: boolean;
  sourceLabel: string;
  steps: SequenceStep[];
  chipNames: string[];
  dailyQuota: number;
  minWaitSeconds: number;
  maxWaitSeconds: number;
  batchingEnabled: boolean;
  batchSize: number;
  multiAgendaEnabled: boolean;
  replyAgent: ReplyAgent;
  handoffEnabled: boolean;
  handoffChipNames: string[];
  triggerType: TriggerType;
  scheduledLabel: string | null;
  isRecurring: boolean;
  editingName: string | null;
  onAddStep: (type: "text" | "image" | "link") => void;
  renderPanel: (node: JourneyNode) => ReactNode;
  preview: ReactNode;
  /** Pede para abrir um ponto (ex.: quem chega pelo "Mandar de novo" cai direto em Começar). Muda o seq para repetir. */
  focus?: { node: JourneyNode; seq: number } | null;
}

const REPLY_LABEL: Record<ReplyAgent, string> = {
  passos: "Ninguém responde automaticamente. A resposta vai para Conversas.",
  campanha: "A IA qualifica com o roteiro desta campanha.",
  atendimento: "A IA de atendimento da empresa responde.",
};

function minutos(segundos: number) {
  const m = segundos / 60;
  return Number.isInteger(m) ? `${m}` : m.toFixed(1).replace(".", ",");
}

const TYPE_LABEL = { text: "Texto", image: "Imagem", link: "Link" } as const;
const TYPE_ICON = { text: MessageSquareText, image: ImagePlus, link: Link2 } as const;

interface NodeCardProps {
  selected: boolean;
  onSelect: () => void;
  icon: ReactNode;
  eyebrow: string;
  title: string;
  detail?: string;
  meta?: ReactNode;
  problem?: string | null;
  info?: string | null;
  muted?: boolean;
  testId?: string;
}

function NodeCard({ selected, onSelect, icon, eyebrow, title, detail, meta, problem, info, muted, testId }: NodeCardProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      data-testid={testId}
      className={cn(
        "group flex w-[200px] shrink-0 snap-start flex-col rounded-xl border bg-card px-3.5 py-3 text-left shadow-xs transition-all",
        "hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        selected ? "border-primary ring-2 ring-primary/20" : "border-border",
        problem && !selected && "border-amber-500/70",
        muted && "border-dashed bg-card/60"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 truncate font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-primary">
          {icon}
          {eyebrow}
        </span>
        {meta}
      </div>
      <p className="mt-1 line-clamp-2 text-sm font-semibold text-foreground">{title}</p>
      {detail && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{detail}</p>}
      {problem && (
        <span className="mt-auto block pt-2">
          <span className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2 py-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
            {problem}
          </span>
        </span>
      )}
      {!problem && info && (
        <span className="mt-2 block rounded-lg bg-muted px-2 py-1.5 text-[11px] text-muted-foreground">
          <span className="line-clamp-2">{info}</span>
        </span>
      )}
    </button>
  );
}

/** Ligação entre dois pontos da faixa: uma seta na horizontal, com o rótulo em cima quando há. */
function Edge({ label, gate }: { label?: string; gate?: boolean }) {
  return (
    <div className="flex w-[84px] shrink-0 flex-col items-center justify-center gap-1 px-1" aria-hidden={!label}>
      {label && (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-center text-[10px] font-semibold leading-tight",
            gate ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground"
          )}
        >
          {gate && <PauseCircle className="h-3 w-3 shrink-0" />}
          {label}
        </span>
      )}
      <span className="relative h-0.5 w-full bg-primary/30">
        <span className="absolute -right-0.5 -top-[3px] h-2 w-2 rotate-45 border-r-2 border-t-2 border-primary/40" />
      </span>
    </div>
  );
}

const NODE_TITLE: Record<Exclude<JourneyNode["kind"], "passo">, { title: string; hint: string }> = {
  publico: { title: "Quem recebe", hint: "Nome da campanha, base de leads e filtros. A limpeza (sem WhatsApp, repetidos) é feita antes de salvar." },
  resposta: { title: "Quando o lead responder", hint: "Quem conversa com o lead depois que ele responde." },
  bastao: { title: "Passar para o fechador", hint: "Quando o lead estiver pronto, outro chip assume a conversa." },
  ritmo: { title: "Ritmo e chips", hint: "Por quais chips sai, a espera entre um envio e outro, lotes e agenda de consultores." },
  inicio: { title: "Quando começar", hint: "Disparar agora, agendar, guardar rascunho ou repetir todo mês." },
};

export function JourneyBuilder(props: JourneyBuilderProps) {
  const {
    campaignName,
    totalLeads,
    hasSource,
    sourceLabel,
    steps,
    chipNames,
    dailyQuota,
    minWaitSeconds,
    maxWaitSeconds,
    batchingEnabled,
    batchSize,
    multiAgendaEnabled,
    replyAgent,
    handoffEnabled,
    handoffChipNames,
    triggerType,
    scheduledLabel,
    isRecurring,
    editingName,
    onAddStep,
    renderPanel,
    preview,
    focus,
  } = props;

  const [selected, setSelected] = useState<JourneyNode>({ kind: "publico" });
  const panelRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const stepCount = useRef(steps.length);

  // A faixa rola na horizontal até o ponto escolhido; o painel fica logo abaixo da faixa e, se estiver fora da
  // janela (celular, ou página rolada), a tela desce até ele.
  const reveal = useCallback((node: JourneyNode) => {
    requestAnimationFrame(() => {
      const card = trackRef.current?.querySelector<HTMLElement>(`[data-node="${nodeKey(node)}"]`);
      card?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
      const panel = panelRef.current;
      if (!panel) return;
      const r = panel.getBoundingClientRect();
      // No celular o painel sempre sobe para o topo (senão o campo que importa fica embaixo da dobra); no computador
      // só rola se o painel estiver fora da janela, para a faixa continuar à vista.
      const celular = window.innerWidth < 1024;
      if (celular || r.top < 0 || r.top > window.innerHeight - 120) panel.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
  }, []);

  const select = useCallback(
    (node: JourneyNode) => {
      setSelected(node);
      reveal(node);
    },
    [reveal]
  );

  // Passo novo já abre no painel. Passo apagado devolve a seleção para o anterior.
  useEffect(() => {
    if (steps.length > stepCount.current && steps.length > 0) {
      select({ kind: "passo", stepId: steps[steps.length - 1].id });
    } else if (selected.kind === "passo" && !steps.some((s) => s.id === selected.stepId)) {
      setSelected(steps.length ? { kind: "passo", stepId: steps[steps.length - 1].id } : { kind: "publico" });
    }
    stepCount.current = steps.length;
  }, [steps, selected, select]);

  useEffect(() => {
    if (focus) select(focus.node);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq]);

  const isSel = (node: JourneyNode) => nodeKey(node) === nodeKey(selected);
  const enabledSteps = steps.filter((s) => s.enabled !== false);
  const waitsReply = enabledSteps.some((s, i) => i > 0 && s.triggerMode === "after_reply");
  const days = dailyQuota > 0 && totalLeads > 0 ? Math.ceil(totalLeads / dailyQuota) : null;

  const selectedStepIndex = selected.kind === "passo" ? steps.findIndex((s) => s.id === selected.stepId) : -1;
  const panelTitle =
    selected.kind === "passo"
      ? `${selectedStepIndex === 0 ? "Abertura" : `Mensagem ${selectedStepIndex + 1}`}`
      : NODE_TITLE[selected.kind].title;
  const panelHint =
    selected.kind === "passo"
      ? selectedStepIndex === 0
        ? "A primeira mensagem que cada pessoa recebe."
        : "Escolha se ela sai logo depois da anterior ou só quando o lead responder."
      : NODE_TITLE[selected.kind].hint;

  const startLabel =
    isRecurring
      ? "Repete automaticamente"
      : triggerType === "scheduled"
        ? scheduledLabel
          ? `Agendada para ${scheduledLabel}`
          : "Agendada (falta a data)"
        : triggerType === "draft"
          ? "Guardar como rascunho"
          : "Disparar agora";

  const publicoProblem = !hasSource || totalLeads === 0 ? "Ninguém selecionado ainda" : !campaignName.trim() ? "Falta o nome da campanha" : null;
  const ritmoProblem = chipNames.length ? null : "Escolha pelo menos 1 chip";
  // O que ainda impede a campanha de sair, na ordem da faixa. Cada item leva direto ao ponto.
  const pendencias: { node: JourneyNode; label: string }[] = [
    ...(publicoProblem ? [{ node: { kind: "publico" } as JourneyNode, label: publicoProblem }] : []),
    ...steps.flatMap((step, index) => {
      const p = step.enabled === false ? null : stepProblem(step);
      return p ? [{ node: { kind: "passo", stepId: step.id } as JourneyNode, label: `${index === 0 ? "Abertura" : `Mensagem ${index + 1}`}: ${p.toLowerCase()}` }] : [];
    }),
    ...(ritmoProblem ? [{ node: { kind: "ritmo" } as JourneyNode, label: ritmoProblem }] : []),
  ];

  return (
    <div className="space-y-4" data-testid="journey-builder">
      {editingName && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-sm">
          Editando <b>{editingName}</b>. Quem já recebeu não recebe de novo.
        </div>
      )}

      <div className="rounded-2xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <p className="text-sm font-semibold text-foreground">
            {campaignName.trim() || "Nova campanha"}
            <span className="ml-2 font-normal text-muted-foreground">
              {hasSource && totalLeads > 0 ? `${totalLeads.toLocaleString("pt-BR")} ${totalLeads === 1 ? "pessoa" : "pessoas"}` : "sem público"}
              {days ? ` · cerca de ${days} ${days === 1 ? "dia" : "dias"}` : ""}
            </span>
          </p>
          {pendencias.length === 0 ? (
            <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">Pronta para sair</span>
          ) : (
            <span className="flex flex-wrap items-center gap-1.5" aria-label="O que falta">
              <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">Falta:</span>
              {pendencias.map((p) => (
                <button
                  key={`${nodeKey(p.node)}-${p.label}`}
                  type="button"
                  onClick={() => select(p.node)}
                  className="rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-200"
                >
                  {p.label}
                </button>
              ))}
            </span>
          )}
        </div>

        <nav
          aria-label="Jornada da campanha"
          className="overflow-x-auto rounded-b-2xl"
          style={{
            backgroundColor: "hsl(var(--muted) / 0.45)",
            backgroundImage: "radial-gradient(hsl(var(--muted-foreground) / 0.18) 1px, transparent 1px)",
            backgroundSize: "16px 16px",
          }}
        >
          <div ref={trackRef} className="flex w-max snap-x items-stretch p-3 lg:w-full lg:flex-wrap lg:gap-y-3">
            <div data-node="ritmo" className="flex">
              <NodeCard
                testId="journey-node-ritmo"
                selected={isSel({ kind: "ritmo" })}
                onSelect={() => select({ kind: "ritmo" })}
                icon={<Gauge className="h-3 w-3" />}
                eyebrow="Ritmo"
                title={chipNames.length ? chipNames.join(" + ") : "Nenhum chip escolhido"}
                detail={`${dailyQuota} por dia · espera de ${minutos(minWaitSeconds)} a ${minutos(maxWaitSeconds)} min${batchingEnabled ? ` · lotes de ${batchSize}` : ""}${multiAgendaEnabled ? " · agenda de consultores" : ""}`}
                meta={days ? <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">~{days} {days === 1 ? "dia" : "dias"}</span> : null}
                problem={ritmoProblem}
              />
            </div>

            <span className="mx-3 w-px shrink-0 self-stretch border-l border-dashed border-border" aria-hidden />

            <div data-node="publico" className="flex">
              <NodeCard
                testId="journey-node-publico"
                selected={isSel({ kind: "publico" })}
                onSelect={() => select({ kind: "publico" })}
                icon={<Users className="h-3 w-3" />}
                eyebrow="Quem recebe"
                title={hasSource && totalLeads > 0 ? `${totalLeads.toLocaleString("pt-BR")} ${totalLeads === 1 ? "pessoa" : "pessoas"}` : "Escolha a base"}
                detail={[campaignName.trim() || "Campanha sem nome", sourceLabel].filter(Boolean).join(" · ")}
                problem={publicoProblem}
              />
            </div>

            {steps.map((step, index) => {
              const Icon = TYPE_ICON[step.type];
              const replyOptions = (step.buttons || []).filter((b) => b.type === "reply");
              const variants = step.textVariants?.length || 0;
              const gate = index > 0 && step.triggerMode === "after_reply";
              const edgeLabel = index === 0 ? "sai primeiro" : gate ? "espera o lead responder" : "logo depois";
              const node: JourneyNode = { kind: "passo", stepId: step.id };
              return (
                <div key={step.id} data-node={nodeKey(node)} className="flex">
                  <Edge label={edgeLabel} gate={gate} />
                  <NodeCard
                    testId={`journey-node-passo-${index + 1}`}
                    selected={isSel(node)}
                    onSelect={() => select(node)}
                    icon={<Icon className="h-3 w-3" />}
                    eyebrow={`${index === 0 ? "Abertura" : `Mensagem ${index + 1}`} · ${TYPE_LABEL[step.type]}`}
                    title={stepSummary(step).split("\n")[0].slice(0, 70) || "Sem texto"}
                    detail={stepSummary(step).split("\n").slice(1).join(" ").slice(0, 120) || undefined}
                    muted={step.enabled === false}
                    meta={
                      <span className="flex shrink-0 gap-1">
                        {variants > 0 && <span className="rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">{variants} variações</span>}
                        {step.enabled === false && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">desligada</span>}
                      </span>
                    }
                    problem={step.enabled === false ? null : stepProblem(step)}
                    info={replyOptions.length ? `Opções: ${replyOptions.map((b, i) => `${i + 1} ${b.displayText || "…"}`).join(" · ")}` : null}
                  />
                </div>
              );
            })}

            <Edge />
            <div className="flex w-[120px] shrink-0 flex-col justify-center gap-1.5" role="group" aria-label="Adicionar mensagem">
              {(["text", "image", "link"] as const).map((type) => {
                const Icon = TYPE_ICON[type];
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => onAddStep(type)}
                    className="inline-flex items-center gap-1 rounded-full border border-dashed border-primary/50 bg-card px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/5"
                  >
                    <Plus className="h-3 w-3" />
                    <Icon className="h-3 w-3" />
                    {TYPE_LABEL[type]}
                  </button>
                );
              })}
            </div>

            <Edge label="quando o lead responde" />
            <div data-node="resposta" className="flex">
              <NodeCard
                testId="journey-node-resposta"
                selected={isSel({ kind: "resposta" })}
                onSelect={() => select({ kind: "resposta" })}
                icon={<Bot className="h-3 w-3" />}
                eyebrow="Resposta"
                title={replyAgent === "passos" ? "Sem IA" : replyAgent === "campanha" ? "IA com roteiro da campanha" : "IA de atendimento"}
                detail={REPLY_LABEL[replyAgent]}
                info={
                  waitsReply
                    ? "Quem responder recebe primeiro as mensagens que esperam resposta."
                    : replyAgent !== "passos"
                      ? "Nenhuma mensagem espera resposta: a IA entra assim que o lead responder."
                      : null
                }
              />
            </div>
            <Edge />
            <div data-node="bastao" className="flex">
              <NodeCard
                testId="journey-node-bastao"
                selected={isSel({ kind: "bastao" })}
                onSelect={() => select({ kind: "bastao" })}
                icon={<Hand className="h-3 w-3" />}
                eyebrow="Bastão"
                title={handoffEnabled ? `Passa para ${handoffChipNames.join(" ou ") || "o fechador"}` : "Sem passagem para fechador"}
                detail={handoffEnabled ? "O fechador chama o lead com mensagem própria." : "Toque para ligar."}
                muted={!handoffEnabled}
              />
            </div>
            <Edge />
            <div data-node="inicio" className="flex">
              <NodeCard
                testId="journey-node-inicio"
                selected={isSel({ kind: "inicio" })}
                onSelect={() => select({ kind: "inicio" })}
                icon={triggerType === "scheduled" ? <CalendarClock className="h-3 w-3" /> : <Flag className="h-3 w-3" />}
                eyebrow="Começar"
                title={startLabel}
                detail={days ? `${totalLeads.toLocaleString("pt-BR")} ${totalLeads === 1 ? "mensagem" : "mensagens"}, cerca de ${days} ${days === 1 ? "dia" : "dias"} no ritmo escolhido.` : undefined}
              />
            </div>
          </div>
        </nav>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section
          ref={panelRef}
          aria-label={`Editar: ${panelTitle}`}
          className="min-w-0 scroll-mt-4 space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-6"
          data-testid="journey-panel"
        >
          <header>
            <h2 className="text-lg font-bold text-foreground">{panelTitle}</h2>
            <p className="text-sm text-muted-foreground">{panelHint}</p>
          </header>
          {renderPanel(selected)}
          {selected.kind === "passo" && <div className="lg:hidden">{preview}</div>}
        </section>

        <aside className="hidden lg:sticky lg:top-4 lg:block" aria-label="Prévia no WhatsApp">
          {preview}
        </aside>
      </div>
    </div>
  );
}
