import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CircleSlash,
  Flag,
  Gauge,
  Hand,
  ImagePlus,
  Link2,
  MessageSquareText,
  Mic,
  PauseCircle,
  Plus,
  Timer,
  Users,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { CampaignSequenceStep, JornadaContagem } from "@/hooks/useCampanhas";
import type { StepActionButton } from "@/lib/leadImports/spreadsheet";
import { branchProblem, buildJourneyLayout, nodeKey, stepProblem, stepSummary, type BranchItem } from "@/lib/journey";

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
  onAddStep: (type: "text" | "image" | "link" | "audio") => void;
  renderPanel: (node: JourneyNode) => ReactNode;
  /** Pede para abrir um ponto (ex.: quem chega pelo "Mandar de novo" cai direto em Começar). Muda o seq para repetir. */
  focus?: { node: JourneyNode; seq: number } | null;
  /** Campanha que já existe: quantas pessoas em cada ponto (GET /api/campaigns/:id/jornada, a cada 30 s). */
  live?: JornadaContagem | null;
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

const TYPE_LABEL = { text: "Texto", image: "Imagem", link: "Link", audio: "Áudio" } as const;
const TYPE_ICON = { text: MessageSquareText, image: ImagePlus, link: Link2, audio: Mic } as const;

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
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 whitespace-nowrap font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">
          {icon}
          {eyebrow}
        </span>
        {meta}
      </div>
      <p className="mt-1.5 text-base font-bold text-foreground [overflow-wrap:anywhere]">{title}</p>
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

/** Fim de um caminho: não é editável por si; tocar leva ao ponto que decide aquele fim. */
const END_INFO: Record<"sem_interesse" | "encerra" | "bastao" | "fim", { eyebrow: string; title: string; detail: string }> = {
  sem_interesse: { eyebrow: "Fim", title: "Marca \"sem interesse\"", detail: "Não recebe mais nada desta campanha." },
  encerra: { eyebrow: "Fim", title: "Encerra para esta pessoa", detail: "Não recebe mais nada desta campanha." },
  bastao: { eyebrow: "Bastão", title: "Passa para o fechador", detail: "Outro chip assume a conversa." },
  fim: { eyebrow: "Fim", title: "Fim do caminho", detail: "A conversa segue com quem atende a resposta." },
};

// Colunas dos caminhos no computador (até 3 opções + "outra coisa"). Classes fixas para o Tailwind enxergar.
const BRANCH_GRID: Record<number, string> = { 1: "", 2: "xl:grid-cols-2", 3: "xl:grid-cols-3", 4: "xl:grid-cols-4", 5: "xl:grid-cols-5" };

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
 * Criar campanha como um caminho na vertical, sozinho no centro da tela. Tocar num ponto abre o editor dele numa
 * gaveta lateral (tela cheia no celular), que fecha no X ou no Esc; tocar em outro ponto troca o que a gaveta mostra.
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
    live,
  } = props;
  const conta = (n: number | undefined, um: string, varios: string) => (
    <span className="shrink-0 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-bold tabular-nums text-primary">{plural(n ?? 0, um, varios)}</span>
  );

  const [selected, setSelected] = useState<JourneyNode | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const stepCount = useRef(steps.length);

  // Conta os toques: cada toque num ponto volta a gaveta para o topo do conteúdo, depois que ela foi desenhada.
  const [revealTick, setRevealTick] = useState(0);
  const select = useCallback((node: JourneyNode) => {
    setSelected(node);
    setRevealTick((t) => t + 1);
  }, []);
  useEffect(() => {
    if (revealTick === 0) return;
    requestAnimationFrame(() => panelRef.current?.scrollTo?.({ top: 0 }));
  }, [revealTick]);
  const close = useCallback(() => setSelected(null), []);
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, close]);

  // Passo novo já abre no editor. Passo apagado devolve a seleção para o anterior.
  useEffect(() => {
    if (steps.length > stepCount.current && steps.length > 0) {
      select({ kind: "passo", stepId: steps[steps.length - 1].id });
    } else if (selected?.kind === "passo" && !steps.some((s) => s.id === selected.stepId)) {
      setSelected(steps.length ? { kind: "passo", stepId: steps[steps.length - 1].id } : null);
    }
    stepCount.current = steps.length;
  }, [steps, selected, select]);

  useEffect(() => {
    if (focus) select(focus.node);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq]);

  const isSel = (node: JourneyNode) => selected !== null && nodeKey(node) === nodeKey(selected);
  const enabledSteps = steps.filter((s) => s.enabled !== false);
  const waitsReply = enabledSteps.some((s, i) => i > 0 && s.triggerMode === "after_reply");
  const days = dailyQuota > 0 && totalLeads > 0 ? Math.ceil(totalLeads / dailyQuota) : null;

  const selectedStepIndex = selected?.kind === "passo" ? steps.findIndex((s) => s.id === selected.stepId) : -1;
  const panelTitle = !selected
    ? ""
    : selected.kind === "passo"
      ? selectedStepIndex === 0
        ? "Abertura"
        : `Mensagem ${selectedStepIndex + 1}`
      : NODE_TITLE[selected.kind].title;
  const panelHint = !selected
    ? ""
    : selected.kind === "passo"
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
      const p = step.enabled === false ? null : stepProblem(step) || branchProblem(steps, step);
      return p ? [{ node: { kind: "passo", stepId: step.id } as JourneyNode, label: `${index === 0 ? "Abertura" : `Mensagem ${index + 1}`}: ${p.toLowerCase()}` }] : [];
    }),
  ];

  const drawer = selected && (
    <section
      role="dialog"
      aria-modal="false"
      aria-label={`Editar: ${panelTitle}`}
      data-testid="journey-panel"
      className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-card shadow-2xl sm:w-[min(620px,92vw)]"
    >
      <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-foreground">{panelTitle}</h2>
          <p className="text-sm text-muted-foreground">{panelHint}</p>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label="Fechar"
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-5 w-5" />
        </button>
      </header>
      <div ref={panelRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
        {renderPanel(selected)}
      </div>
    </section>
  );

  // Cada ponto do caminho.
  const point = (n: JourneyNode, card: ReactNode) => <div data-node={nodeKey(n)}>{card}</div>;

  const layout = buildJourneyLayout(steps, { handoffEnabled });
  const askingStep = layout.branched ? steps.find((s) => s.id === layout.askingId) : undefined;
  const askingProblem = askingStep ? branchProblem(steps, askingStep) : null;
  const branchColumns = layout.branched ? Math.min(layout.branches.length + 1, 5) : 1;

  // Uma mensagem no caminho. edgeLabel null: sem rótulo na linha (primeiro passo de um caminho, abaixo do rótulo dele).
  const stepNode = (step: SequenceStep, edgeLabel: string | null, gate: boolean, note: string | null = null) => {
    const index = steps.findIndex((s) => s.id === step.id);
    const Icon = TYPE_ICON[step.type];
    const replyOptions = (step.buttons || []).filter((b) => b.type === "reply");
    const variants = step.textVariants?.length || 0;
    const n: JourneyNode = { kind: "passo", stepId: step.id };
    return (
      <Fragment key={step.id}>
        <Edge label={edgeLabel || undefined} gate={gate} />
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
                {live && step.enabled !== false && conta(live.enviadosPorPasso[step.id], "recebeu", "receberam")}
                {variants > 0 && <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">{variants} variações</span>}
                {step.enabled === false && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">desligada</span>}
              </span>
            }
            problem={step.enabled === false ? null : stepProblem(step)}
            info={note || (replyOptions.length ? `Opções: ${replyOptions.map((b, i) => `${i + 1} ${b.displayText || "…"}`).join(" · ")}` : null)}
          />
        )}
      </Fragment>
    );
  };

  const renderItem = (item: BranchItem) => {
    if (item.kind === "step") {
      const step = steps.find((s) => s.id === item.stepId);
      return step ? stepNode(step, item.edge, item.edge === "espera o lead responder") : null;
    }
    if (item.kind === "ask") {
      const step = steps.find((s) => s.id === item.stepId);
      const options = step?.reply?.options || [];
      return (
        <Fragment key={`ask-${item.stepId}`}>
          <Edge label="espera o lead responder" gate />
          <NodeCard
            selected={false}
            onSelect={() => select({ kind: "passo", stepId: item.stepId })}
            icon={<Timer className="h-3.5 w-3.5" />}
            eyebrow="Espera"
            title="Espera a resposta"
            detail={options.map((o) => `${o.number} ${o.label}`).join(" · ")}
            problem={step ? branchProblem(steps, step) : null}
          />
        </Fragment>
      );
    }
    const info = END_INFO[item.end];
    const toBastao = item.end === "bastao";
    return (
      <Fragment key={`end-${item.end}`}>
        <Edge />
        <NodeCard
          testId={`journey-end-${item.end}`}
          selected={false}
          onSelect={() => (toBastao ? select({ kind: "bastao" }) : layout.branched && select({ kind: "passo", stepId: layout.askingId }))}
          icon={toBastao ? <Hand className="h-3.5 w-3.5" /> : <CircleSlash className="h-3.5 w-3.5" />}
          eyebrow={info.eyebrow}
          title={toBastao && handoffChipNames.length ? `Passa para ${handoffChipNames.join(" ou ")}` : info.title}
          detail={toBastao && !handoffEnabled ? "Ligue o bastão para escolher o fechador." : info.detail}
          muted
        />
      </Fragment>
    );
  };

  const map = (
    <nav aria-label="Jornada da campanha" className="mx-auto w-full max-w-[520px]">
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

      {layout.branched ? (
        <>
          {layout.trunk.map((item) => renderItem(item))}
          <Edge label="espera o lead responder" gate />
          <NodeCard
            testId="journey-node-espera"
            selected={false}
            onSelect={() => select({ kind: "passo", stepId: layout.askingId })}
            icon={<Timer className="h-3.5 w-3.5" />}
            eyebrow="Espera"
            title="Espera a resposta"
            meta={live ? conta(live.esperando, "esperando", "esperando") : null}
            detail={
              askingStep?.reply?.timeout
                ? `Até ${plural(askingStep.reply.timeout.days, "dia", "dias")}. Depois disso, segue pelo caminho "sem resposta".`
                : "A resposta vale por até 7 dias. Cada resposta segue o seu caminho abaixo."
            }
            problem={askingProblem}
          />
        </>
      ) : (
        steps.map((step, index) => {
          const gate = index > 0 && step.triggerMode === "after_reply";
          return stepNode(step, index === 0 ? "sai primeiro" : gate ? "espera o lead responder" : "logo depois", gate);
        })
      )}
    </nav>
  );

  // Depois da pergunta, o mapa abre em colunas: uma por opção e uma para "escreveu outra coisa" (igual ao motor).
  const branchesView = layout.branched && (
    <div className="mx-auto mt-0 w-full max-w-[1180px]" role="group" aria-label="Caminhos por resposta" data-testid="journey-branches">
      <div className="mx-auto h-4 w-0.5 bg-primary/35" />
      {/* Linha que liga as colunas: do centro da primeira ao da última, só quando estão todas lado a lado. */}
      <div className="relative">
        <span
          aria-hidden
          className={cn("absolute top-0 hidden h-0.5 bg-primary/35", !selected && "xl:block")}
          style={{ left: `${50 / branchColumns}%`, right: `${50 / branchColumns}%` }}
        />
      </div>
      <div className={cn("grid gap-x-4 gap-y-8 md:grid-cols-2", !selected && BRANCH_GRID[branchColumns])}>
        {[
          ...layout.branches.filter((b) => b.key !== "sem_resposta"),
          { key: "outra", label: "Escreveu outra coisa", items: [] as BranchItem[] },
          ...layout.branches.filter((b) => b.key === "sem_resposta"),
        ].map((branch) => (
          <div key={branch.key} className="flex min-w-0 flex-col items-stretch" data-testid={`journey-branch-${branch.key}`}>
            <span className="mx-auto h-3 w-0.5 bg-primary/35" />
            <span className="mx-auto rounded-full border border-primary/40 bg-card px-3 py-1 text-center text-xs font-bold text-primary">
              {branch.label}
              {live && (branch.key === "outra" ? ` · ${live.conversando}` : "taken" in branch && branch.taken ? ` · ${live.porRamo[branch.taken] ?? 0}` : "")}
            </span>
            {branch.key === "outra" ? (
              <>
                <Edge />
                <NodeCard
                  testId="journey-node-outra"
                  selected={isSel({ kind: "resposta" })}
                  onSelect={() => select({ kind: "resposta" })}
                  icon={<Bot className="h-3.5 w-3.5" />}
                  eyebrow="IA"
                  meta={live ? conta(live.conversando, "conversando", "conversando") : null}
                  title={replyAgent === "passos" ? "Vai para Conversas" : replyAgent === "campanha" ? "IA responde com o roteiro" : "IA de atendimento responde"}
                  detail={replyAgent === "passos" ? "Ninguém responde automaticamente." : "Se depois ele mandar só o número da opção, volta para o caminho dela."}
                />
              </>
            ) : branch.items.length === 0 ? (
              <>
                <Edge />
                <NodeCard
                  selected={false}
                  onSelect={() => select({ kind: "passo", stepId: layout.askingId })}
                  icon={<AlertTriangle className="h-3.5 w-3.5" />}
                  eyebrow="Caminho"
                  title="Escolha para onde vai"
                  problem="Opção sem caminho"
                />
              </>
            ) : (
              branch.items.map((item) => renderItem(item))
            )}
          </div>
        ))}
      </div>
      {layout.outside.length > 0 && (
        <div className="mx-auto mt-8 w-full max-w-[520px] space-y-3" data-testid="journey-outside">
          <p className="text-center text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Fora do caminho</p>
          {layout.outside.map((id) => {
            const step = steps.find((s) => s.id === id);
            return step ? stepNode(step, null, false, step.enabled === false ? null : "Nenhuma resposta leva a esta mensagem.") : null;
          })}
        </div>
      )}
    </div>
  );

  const tail = (
    <nav aria-label="Fim da jornada" className="mx-auto w-full max-w-[520px]">
      <div className="flex flex-col items-center">
        <span className="h-4 w-0.5 bg-primary/35" />
        <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="Adicionar mensagem">
          {(["text", "image", "link", "audio"] as const).map((type) => {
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

      {layout.branched ? <div className="my-6 border-t border-dashed border-border" /> : <Edge label="quando o lead responde" />}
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
        {live && (
          <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary" title={`Atualizado ${new Date(live.atualizadoEm).toLocaleTimeString("pt-BR")}`}>
            Ao vivo · {plural(live.total, "pessoa no caminho", "pessoas no caminho")}
          </span>
        )}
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
        // Com a gaveta aberta, no computador o caminho anda para a esquerda e continua todo à vista.
        className={cn("rounded-2xl border border-border px-4 py-6 transition-[padding] sm:px-8 sm:py-10", selected && "lg:pr-[640px]")}
        style={{
          backgroundColor: "hsl(var(--muted) / 0.35)",
          backgroundImage: "radial-gradient(hsl(var(--muted-foreground) / 0.16) 1px, transparent 1px)",
          backgroundSize: "18px 18px",
        }}
      >
        {map}
        {branchesView}
        {tail}
      </div>
      {/* Direto no body: algum pai da página tem transform, e aí o "fixed" deixaria de grudar na janela. */}
      {drawer && typeof document !== "undefined" ? createPortal(drawer, document.body) : drawer}
    </div>
  );
}
