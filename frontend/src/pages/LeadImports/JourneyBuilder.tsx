import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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

const plural = (n: number, um: string, varios: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? um : varios}`;

const TYPE_LABEL = { text: "Texto", image: "Imagem", link: "Link" } as const;
const TYPE_ICON = { text: MessageSquareText, image: ImagePlus, link: Link2 } as const;

/** Lado a lado (caminho no meio, editor à direita) só em tela larga; abaixo disso o editor abre embaixo do ponto. */
const WIDE_QUERY = "(min-width: 1280px)";
function useWide() {
  const get = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(WIDE_QUERY).matches;
  const [wide, setWide] = useState(get);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(WIDE_QUERY);
    const on = () => setWide(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return wide;
}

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
        "group block w-full rounded-2xl border bg-card px-5 py-4 text-left shadow-sm transition-all",
        "hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        selected ? "border-primary ring-2 ring-primary/25" : "border-border",
        problem && !selected && "border-amber-500/80",
        muted && "border-dashed bg-card/60"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">
          {icon}
          {eyebrow}
        </span>
        {meta}
      </div>
      <p className="mt-1.5 text-base font-bold text-foreground">{title}</p>
      {detail && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{detail}</p>}
      {problem && (
        <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-200">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          {problem}
        </p>
      )}
      {!problem && info && <p className="mt-3 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">{info}</p>}
    </button>
  );
}

function Edge({ label, gate }: { label?: string; gate?: boolean }) {
  return (
    <div className="flex flex-col items-center" aria-hidden={!label}>
      <span className="h-4 w-0.5 bg-primary/35" />
      {label && (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold",
            gate ? "border-primary/50 bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground"
          )}
        >
          {gate && <PauseCircle className="h-3.5 w-3.5" />}
          {label}
        </span>
      )}
      <span className="h-4 w-0.5 bg-primary/35" />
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

/**
 * Criar campanha como um caminho na vertical, no centro da tela. Tocar num ponto abre o editor dele: à direita em
 * tela larga, logo embaixo do ponto no celular e em telas menores.
 */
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
    focus,
  } = props;

  const wide = useWide();
  const [selected, setSelected] = useState<JourneyNode>({ kind: "publico" });
  const panelRef = useRef<HTMLElement>(null);
  const stepCount = useRef(steps.length);

  // Leva o editor até a vista DEPOIS que ele foi desenhado no lugar novo (no celular ele muda de lugar junto com o
  // ponto). Na tela larga ele é fixo (sticky) à direita e só volta ao topo do próprio conteúdo, rolando a página
  // apenas se estiver fora da janela; no celular a tela sempre desce até ele.
  // Conta os toques: tocar de novo no ponto já aberto também traz o editor de volta à vista.
  const [revealTick, setRevealTick] = useState(0);
  const select = useCallback((node: JourneyNode) => {
    setSelected(node);
    setRevealTick((t) => t + 1);
  }, []);
  useEffect(() => {
    if (revealTick === 0) return;
    requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      panel.scrollTo?.({ top: 0 });
      const r = panel.getBoundingClientRect();
      if (!wide || r.top < 0 || r.top > window.innerHeight - 120) panel.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealTick]);

  // Passo novo já abre no editor. Passo apagado devolve a seleção para o anterior.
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
    selected.kind === "passo" ? (selectedStepIndex === 0 ? "Abertura" : `Mensagem ${selectedStepIndex + 1}`) : NODE_TITLE[selected.kind].title;
  const panelHint =
    selected.kind === "passo"
      ? selectedStepIndex === 0
        ? "A primeira mensagem que cada pessoa recebe."
        : "Escolha se ela sai logo depois da anterior ou só quando o lead responder."
      : NODE_TITLE[selected.kind].hint;

  const startLabel = isRecurring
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
  // O que ainda impede a campanha de sair, na ordem do caminho. Cada item leva direto ao ponto.
  const pendencias: { node: JourneyNode; label: string }[] = [
    ...(ritmoProblem ? [{ node: { kind: "ritmo" } as JourneyNode, label: ritmoProblem }] : []),
    ...(publicoProblem ? [{ node: { kind: "publico" } as JourneyNode, label: publicoProblem }] : []),
    ...steps.flatMap((step, index) => {
      const p = step.enabled === false ? null : stepProblem(step);
      return p ? [{ node: { kind: "passo", stepId: step.id } as JourneyNode, label: `${index === 0 ? "Abertura" : `Mensagem ${index + 1}`}: ${p.toLowerCase()}` }] : [];
    }),
  ];

  const editor = (
    <section
      ref={panelRef}
      aria-label={`Editar: ${panelTitle}`}
      data-testid="journey-panel"
      className={cn(
        "min-w-0 scroll-mt-4 space-y-4 rounded-2xl border border-primary/30 bg-card p-4 shadow-sm sm:p-6",
        wide && "sticky top-4 max-h-[calc(100vh-2rem)] overflow-y-auto"
      )}
    >
      <header>
        <h2 className="text-lg font-bold text-foreground">{panelTitle}</h2>
        <p className="text-sm text-muted-foreground">{panelHint}</p>
      </header>
      {renderPanel(selected)}
    </section>
  );

  // Cada ponto do caminho. Fora da tela larga, o editor entra logo depois do ponto escolhido.
  const point = (n: JourneyNode, card: ReactNode) => (
    <div data-node={nodeKey(n)}>
      {card}
      {!wide && isSel(n) ? <div className="mt-3">{editor}</div> : null}
    </div>
  );

  const map = (
    <nav aria-label="Jornada da campanha" className="mx-auto w-full max-w-[560px]">
      {point(
        { kind: "ritmo" },
        <NodeCard
          testId="journey-node-ritmo"
          selected={isSel({ kind: "ritmo" })}
          onSelect={() => select({ kind: "ritmo" })}
          icon={<Gauge className="h-3.5 w-3.5" />}
          eyebrow="Ritmo"
          title={chipNames.length ? chipNames.join(" + ") : "Nenhum chip escolhido"}
          detail={`${dailyQuota} por dia · espera de ${minutos(minWaitSeconds)} a ${minutos(maxWaitSeconds)} min${batchingEnabled ? ` · lotes de ${batchSize}` : ""}${multiAgendaEnabled ? " · agenda de consultores" : ""}`}
          meta={days ? <span className="shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-bold text-primary">~{plural(days, "dia", "dias")}</span> : null}
          problem={ritmoProblem}
        />
      )}

      <div className="my-4 border-t border-dashed border-border" />

      {point(
        { kind: "publico" },
        <NodeCard
          testId="journey-node-publico"
          selected={isSel({ kind: "publico" })}
          onSelect={() => select({ kind: "publico" })}
          icon={<Users className="h-3.5 w-3.5" />}
          eyebrow="Quem recebe"
          title={hasSource && totalLeads > 0 ? plural(totalLeads, "pessoa", "pessoas") : "Escolha a base"}
          detail={[campaignName.trim() || "Campanha sem nome", sourceLabel].filter(Boolean).join(" · ")}
          problem={publicoProblem}
        />
      )}

      {steps.map((step, index) => {
        const Icon = TYPE_ICON[step.type];
        const replyOptions = (step.buttons || []).filter((b) => b.type === "reply");
        const variants = step.textVariants?.length || 0;
        const gate = index > 0 && step.triggerMode === "after_reply";
        const edgeLabel = index === 0 ? "sai primeiro" : gate ? "espera o lead responder" : "logo depois";
        const n: JourneyNode = { kind: "passo", stepId: step.id };
        return (
          <Fragment key={step.id}>
            <Edge label={edgeLabel} gate={gate} />
            {point(
              n,
              <NodeCard
                testId={`journey-node-passo-${index + 1}`}
                selected={isSel(n)}
                onSelect={() => select(n)}
                icon={<Icon className="h-3.5 w-3.5" />}
                eyebrow={`${index === 0 ? "Abertura" : `Mensagem ${index + 1}`} · ${TYPE_LABEL[step.type]}`}
                title={stepSummary(step).split("\n")[0].slice(0, 90) || "Sem texto"}
                detail={stepSummary(step).split("\n").slice(1).join(" ").slice(0, 160) || undefined}
                muted={step.enabled === false}
                meta={
                  <span className="flex shrink-0 gap-1">
                    {variants > 0 && <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">{variants} variações</span>}
                    {step.enabled === false && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">desligada</span>}
                  </span>
                }
                problem={step.enabled === false ? null : stepProblem(step)}
                info={replyOptions.length ? `Opções: ${replyOptions.map((b, i) => `${i + 1} ${b.displayText || "…"}`).join(" · ")}` : null}
              />
            )}
          </Fragment>
        );
      })}

      <div className="flex flex-col items-center">
        <span className="h-4 w-0.5 bg-primary/35" />
        <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="Adicionar mensagem">
          {(["text", "image", "link"] as const).map((type) => {
            const Icon = TYPE_ICON[type];
            return (
              <button
                key={type}
                type="button"
                onClick={() => onAddStep(type)}
                className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-primary/50 bg-card px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/5"
              >
                <Plus className="h-3.5 w-3.5" />
                <Icon className="h-3.5 w-3.5" />
                {TYPE_LABEL[type]}
              </button>
            );
          })}
        </div>
      </div>

      <Edge label="quando o lead responde" />
      {point(
        { kind: "resposta" },
        <NodeCard
          testId="journey-node-resposta"
          selected={isSel({ kind: "resposta" })}
          onSelect={() => select({ kind: "resposta" })}
          icon={<Bot className="h-3.5 w-3.5" />}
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
      )}
      <Edge />
      {point(
        { kind: "bastao" },
        <NodeCard
          testId="journey-node-bastao"
          selected={isSel({ kind: "bastao" })}
          onSelect={() => select({ kind: "bastao" })}
          icon={<Hand className="h-3.5 w-3.5" />}
          eyebrow="Bastão"
          title={handoffEnabled ? `Passa para ${handoffChipNames.join(" ou ") || "o fechador"}` : "Sem passagem para fechador"}
          detail={handoffEnabled ? "O fechador chama o lead com mensagem própria." : "Toque para ligar."}
          muted={!handoffEnabled}
        />
      )}
      <Edge />
      {point(
        { kind: "inicio" },
        <NodeCard
          testId="journey-node-inicio"
          selected={isSel({ kind: "inicio" })}
          onSelect={() => select({ kind: "inicio" })}
          icon={triggerType === "scheduled" ? <CalendarClock className="h-3.5 w-3.5" /> : <Flag className="h-3.5 w-3.5" />}
          eyebrow="Começar"
          title={startLabel}
          detail={days ? `${plural(totalLeads, "mensagem", "mensagens")}, cerca de ${plural(days, "dia", "dias")} no ritmo escolhido.` : undefined}
        />
      )}
    </nav>
  );

  return (
    <div className="space-y-4" data-testid="journey-builder">
      {editingName && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-sm">
          Editando <b>{editingName}</b>. Quem já recebeu não recebe de novo.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3">
        <p className="text-sm font-semibold text-foreground">
          {campaignName.trim() || "Nova campanha"}
          <span className="ml-2 font-normal text-muted-foreground">
            {hasSource && totalLeads > 0 ? plural(totalLeads, "pessoa", "pessoas") : "sem público"}
            {days ? ` · cerca de ${plural(days, "dia", "dias")}` : ""}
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

      <div
        className={cn("rounded-2xl border border-border p-4 sm:p-8", wide && "grid grid-cols-[minmax(0,1fr)_minmax(480px,600px)] items-start gap-8")}
        style={{
          backgroundColor: "hsl(var(--muted) / 0.35)",
          backgroundImage: "radial-gradient(hsl(var(--muted-foreground) / 0.16) 1px, transparent 1px)",
          backgroundSize: "18px 18px",
        }}
      >
        {map}
        {wide && editor}
      </div>
    </div>
  );
}
