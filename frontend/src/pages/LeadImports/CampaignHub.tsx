import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  CalendarClock,
  CheckCircle2,
  Megaphone,
  Copy,
  Download,
  Loader2,
  Pause,
  Pencil,
  Play,
  Repeat2,
  RotateCcw,
  Search,
  Smartphone,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import {
  fetchCampaignsApi,
  useCampaignRecipients,
  useDispatchSummary,
  useRestoreCampaign,
  useTriggerDispatch,
  type Campaign,
  type CampaignRecipientItem,
  type DispatchSummaryCampaign,
} from "@/hooks/useCampanhas";
import { OutsideSendWindowError } from "@/lib/dispatchTrigger";
import { useOutsideSendWindowConfirm } from "@/components/campaigns/OutsideSendWindowDialog";
import { baixarCsvDoServidorComoXlsx, nomeArquivoSeguro } from "@/lib/planilha";
import {
  campaignHeadline,
  mergeCampaignLists,
  personGroup,
  plainReason,
  summarizePeople,
  todayTimeline,
  type PersonGroup,
  type Tone,
  campaignPeopleNumbers,
} from "@/lib/campaignPage";

const TONE_BOX: Record<Tone, string> = {
  ok: "border-emerald-300/70 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100",
  warn: "border-amber-300/80 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100",
  bad: "border-rose-300/80 bg-rose-50 text-rose-950 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-100",
  info: "border-sky-300/70 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-100",
  idle: "border-border bg-muted/50 text-foreground",
};
const TONE_PILL: Record<Tone, string> = {
  ok: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200",
  warn: "bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200",
  bad: "bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-200",
  info: "bg-sky-100 text-sky-800 dark:bg-sky-900/60 dark:text-sky-200",
  idle: "bg-muted text-muted-foreground",
};
const TONE_DOT: Record<Tone, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  bad: "bg-rose-500",
  info: "bg-sky-500",
  idle: "bg-muted-foreground/60",
};

function StatePill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold", TONE_PILL[tone])}>
      <span className={cn("h-1.5 w-1.5 rounded-full", TONE_DOT[tone])} />
      {children}
    </span>
  );
}

type Scope = "active" | "ended" | "trashed";

export interface CampaignHubProps {
  clientId: string | null;
  campaigns: Campaign[];
  evolutionInstanceOptions: { id: string; name: string }[];
  onNewCampaign: () => void;
  onEdit: (c: Campaign) => void;
  onDuplicate: (c: Campaign) => void;
  onDelete: (c: Campaign) => void;
  onStateAction: (c: Campaign, action: "pause" | "resume" | "end") => void | Promise<void>;
  onChipChange: (campaignId: string, chipId: string, chipName: string) => void | Promise<void>;
  /**
   * Monta uma campanha nova com as pessoas escolhidas na tabela. "repetir" copia as mensagens desta campanha;
   * "remarketing" copia só o ritmo e os chips e começa as mensagens do zero. inDays agenda para daqui N dias.
   */
  onCampaignForPeople?: (source: Campaign, people: PeopleForCampaign[], opts: { mode: "repetir" | "remarketing"; inDays?: number }) => void;
}

export type PeopleForCampaign = { leadId: string | null; telefone: string; nome: string };

/**
 * Gerenciar campanhas: uma lista ordenada pelo que precisa de atenção e uma página por campanha. A página começa
 * dizendo o que está acontecendo e por quê (faixa do topo), mostra uma conta só de pessoas e junta todas as ações
 * numa barra.
 */
export function CampaignHub(props: CampaignHubProps) {
  const { clientId } = props;
  const [scope, setScope] = useState<Scope>("active");
  const [openId, setOpenId] = useState<string | null>(null);
  const active = useDispatchSummary(clientId, "active", 1, 500);
  const ended = useDispatchSummary(clientId, "ended", 1, 500);
  const trashed = useDispatchSummary(clientId, "trashed", 1, 500);
  const byScope = { active, ended, trashed };
  const current = byScope[scope];

  const summaryIds = useMemo(
    () => new Set([...(active.data?.campaigns || []), ...(ended.data?.campaigns || []), ...(trashed.data?.campaigns || [])].map((c) => c.campaignId)),
    [active.data, ended.data, trashed.data]
  );
  // Só junta as campanhas sem lote depois que o resumo respondeu (ou falhou): antes disso toda campanha pareceria
  // "sem lote" por um instante.
  const settled = !active.isLoading && !ended.isLoading && !trashed.isLoading;
  const listOf = (sc: Scope) => mergeCampaignLists(sc, byScope[sc].data?.campaigns || [], summaryIds, settled ? props.campaigns : []);
  const all = [...listOf("active"), ...listOf("ended"), ...listOf("trashed")];
  const opened = openId ? all.find((c) => c.campaignId === openId) || null : null;

  useEffect(() => {
    setOpenId(null);
  }, [clientId]);

  if (opened) {
    return <CampaignPage {...props} summary={opened} onBack={() => setOpenId(null)} />;
  }

  const ORDER: Record<Tone, number> = { bad: 0, warn: 1, ok: 2, info: 3, idle: 4 };
  const rows = listOf(scope)
    .map((c) => ({ c, h: campaignHeadline(c) }))
    .sort((a, b) => ORDER[a.h.tone] - ORDER[b.h.tone]);

  return (
    <div className="space-y-4" data-testid="campaign-hub">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-foreground">Campanhas</h2>
          <p className="text-sm text-muted-foreground">O que precisa de você aparece primeiro.</p>
        </div>
        <Button onClick={props.onNewCampaign} className="gap-1.5">
          <Zap className="h-4 w-4" /> Nova campanha
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Situação">
        {(
          [
            ["active", "Ativas", listOf("active").length],
            ["ended", "Encerradas", listOf("ended").length],
            ["trashed", "Lixeira", listOf("trashed").length],
          ] as const
        ).map(([k, label, n]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={scope === k}
            onClick={() => setScope(k)}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-semibold",
              scope === k ? "border-foreground bg-foreground text-background" : "border-border bg-card text-muted-foreground hover:text-foreground"
            )}
          >
            {label}
            {typeof n === "number" ? ` (${n})` : ""}
          </button>
        ))}
      </div>

      {current.isLoading && rows.length === 0 ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Carregando campanhas…
        </div>
      ) : current.isError && rows.length === 0 ? (
        <p className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          Não foi possível carregar as campanhas. {(current.error as Error)?.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          {scope === "active" ? "Nenhuma campanha ativa. Crie uma em Nova campanha." : "Nada aqui."}
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map(({ c, h }) => (
            <li key={c.campaignId}>
              <button
                type="button"
                onClick={() => setOpenId(c.campaignId)}
                aria-label={`Ver detalhes de ${c.campaignName} · ${h.title}`}
                data-testid="campaign-row"
                className="grid w-full gap-x-4 gap-y-1.5 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-primary/40 md:grid-cols-[minmax(0,1.4fr)_auto_minmax(0,2fr)_auto] md:items-center"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-foreground">{c.campaignName}</span>
                  <span className="block truncate text-xs text-muted-foreground">{c.chipName || "Sem chip"}</span>
                </span>
                <span>
                  <StatePill tone={h.tone}>{h.title.split(":")[0]}</StatePill>
                </span>
                <span className="min-w-0 text-xs text-muted-foreground md:line-clamp-2">{h.why}</span>
                <span className="text-xs font-semibold tabular-nums text-muted-foreground md:text-right">
                  {campaignPeopleNumbers(c).enviados.toLocaleString("pt-BR")} receberam · {campaignPeopleNumbers(c).responderam.toLocaleString("pt-BR")} responderam
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const PAGE_SIZES = [10, 50, 100] as const;
type SortKey = "pessoa" | "situacao" | "quando";
const GROUP_ORDER: Record<PersonGroup, number> = { respondeu: 0, enviado: 1, fila: 2, fora: 3 };
const RETRY_DAYS = [1, 3, 7, 10, 15, 30];
const personKey = (p: CampaignRecipientItem) => p.leadId || p.telefone;
const lastEventAt = (p: CampaignRecipientItem) => Date.parse(p.repliedAt || p.sentAt || "") || 0;
const FILTERS: { key: "todos" | PersonGroup; label: string }[] = [
  { key: "todos", label: "Todos" },
  { key: "respondeu", label: "Responderam" },
  { key: "enviado", label: "Enviados sem resposta" },
  { key: "fila", label: "Na fila" },
  { key: "fora", label: "Não vão receber" },
];
const GROUP_PILL: Record<PersonGroup, [string, Tone]> = {
  respondeu: ["Respondeu", "ok"],
  enviado: ["Enviado", "info"],
  fila: ["Na fila", "idle"],
  fora: ["Não vai receber", "bad"],
};

function hhmm(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

function whatHappened(p: CampaignRecipientItem, g: PersonGroup) {
  if (g === "respondeu") return `Respondeu ${hhmm(p.repliedAt)}${p.lastInboundText ? `: "${p.lastInboundText.slice(0, 80)}"` : ""}`;
  if (g === "enviado") return `Recebeu ${hhmm(p.sentAt)} · ainda não respondeu`;
  if (g === "fila") return p.status === "claimed" ? "Enviando agora" : "Ainda vai receber";
  return plainReason(p.failureReason, p.statusLabel);
}

function CampaignPage({
  summary: c,
  onBack,
  campaigns,
  evolutionInstanceOptions,
  onEdit,
  onDuplicate,
  onDelete,
  onStateAction,
  onChipChange,
  onCampaignForPeople,
}: CampaignHubProps & { summary: DispatchSummaryCampaign; onBack: () => void }) {
  const { getIdToken } = useAuth();
  const recipients = useCampaignRecipients(c.campaignId, "all");
  const items = useMemo(() => recipients.data?.recipients || [], [recipients.data]);
  const people = useMemo(() => summarizePeople(items), [items]);
  const headline = campaignHeadline(c);
  const timeline = useMemo(() => todayTimeline(items, headline), [items, headline]);
  const campaign = campaigns.find((x) => x.id === c.campaignId) || null;
  const [filter, setFilter] = useState<"todos" | PersonGroup>("todos");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<number>(10);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [exporting, setExporting] = useState(false);
  const restore = useRestoreCampaign();
  const trigger = useTriggerDispatch(c.campaignId);
  const { askToForce, outsideWindowDialog } = useOutsideSendWindowConfirm();

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return items.filter((p) => {
      if (filter !== "todos" && personGroup(p) !== filter) return false;
      if (!q) return true;
      return (p.nome || "").toLowerCase().includes(q) || (digits.length >= 3 && (p.telefone || "").includes(digits));
    });
  }, [items, filter, search]);
  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const cmp: Record<SortKey, (a: CampaignRecipientItem, b: CampaignRecipientItem) => number> = {
      pessoa: (a, b) => (a.nome || "").localeCompare(b.nome || "", "pt-BR", { sensitivity: "base" }),
      situacao: (a, b) => GROUP_ORDER[personGroup(a)] - GROUP_ORDER[personGroup(b)],
      quando: (a, b) => lastEventAt(a) - lastEventAt(b),
    };
    return [...filtered].sort((a, b) => cmp[sort.key](a, b) * sort.dir);
  }, [filtered, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const pageItems = sorted.slice(page * pageSize, page * pageSize + pageSize);
  useEffect(() => setPage(0), [filter, search, pageSize, sort]);
  useEffect(() => setSelectedKeys(new Set()), [filter, search, c.campaignId]);

  const selectedPeople = useMemo(() => items.filter((p) => selectedKeys.has(personKey(p))), [items, selectedKeys]);
  const selectedInQueue = selectedPeople.filter((p) => personGroup(p) === "fila").length;
  const pageAllSelected = pageItems.length > 0 && pageItems.every((p) => selectedKeys.has(personKey(p)));
  const pageSomeSelected = pageItems.some((p) => selectedKeys.has(personKey(p)));
  const toggle = (keys: string[], on: boolean) =>
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) (on ? next.add(k) : next.delete(k));
      return next;
    });
  const sortBy = (key: SortKey) =>
    setSort((cur) => (cur?.key !== key ? { key, dir: key === "quando" ? -1 : 1 } : cur.dir === 1 ? { key, dir: -1 } : null));

  const [retryOpen, setRetryOpen] = useState(false);
  const montarCampanha = (mode: "repetir" | "remarketing", inDays?: number) => {
    if (!onCampaignForPeople) return;
    const people = selectedPeople
      .filter((p) => (p.telefone || "").replace(/\D/g, "").length >= 8)
      .map((p) => ({ leadId: p.leadId, telefone: p.telefone, nome: p.nome || "" }));
    if (people.length === 0) {
      toast({ title: "Ninguém com telefone na seleção", variant: "destructive" });
      return;
    }
    needCampaign((x) => onCampaignForPeople(x, people, { mode, inDays }))();
  };

  const isTrashed = Boolean(c.archivedAt);
  const isEnded = c.status === "concluida" || c.status === "cancelada";
  // Pausa da máquina (cota do dia, horário de envio) volta sozinha: ali o botão útil é Pausar (a equipe segura de vez),
  // não Retomar, que só bateria de novo no limite.
  const voltaSozinha = c.status === "pausada" && headline.action === null;
  const canPause = !isTrashed && (["enviando", "agendada", "aguardando_disparo"].includes(c.status) || voltaSozinha);
  const canResume = !isTrashed && c.status === "pausada" && !voltaSozinha;
  const nextBatch = c.batches.find((b) => ["scheduled", "draft", "paused", "interrupted"].includes(b.status));

  const needCampaign = (fn: (x: Campaign) => void) => () => {
    if (!campaign) {
      toast({ title: "Campanha ainda carregando", description: "Tente de novo em alguns segundos." });
      return;
    }
    fn(campaign);
  };

  const dispararAgora = () => {
    if (!nextBatch) return;
    const callbacks = {
      onSuccess: () => toast({ title: "Disparo iniciado", description: "O próximo lote começou a sair agora." }),
      onError: (err: unknown) => {
        if (err instanceof OutsideSendWindowError) {
          void askToForce(err.details).then((force) => {
            if (force) trigger.mutate({ dispatchId: nextBatch.id, forceOutsideWindow: true }, callbacks);
            else toast({ title: "Nada foi enviado", description: "A campanha sai sozinha quando o horário de envio abrir." });
          });
          return;
        }
        toast({ title: "Não foi possível disparar", description: err instanceof Error ? err.message : "", variant: "destructive" });
      },
    };
    trigger.mutate(nextBatch.id, callbacks);
  };

  const exportar = async () => {
    try {
      setExporting(true);
      const token = await getIdToken();
      const res = await fetchCampaignsApi(`/api/campaigns/${c.campaignId}/recipients?format=csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Falha ao exportar a planilha.");
      await baixarCsvDoServidorComoXlsx(res, `destinatarios-${nomeArquivoSeguro(c.campaignName)}`, "Destinatários");
      toast({ title: "Planilha baixada" });
    } catch (err) {
      toast({ title: "Erro na exportação", description: err instanceof Error ? err.message : "", variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  const primary =
    headline.action === "retomar" && canResume ? (
      <Button onClick={needCampaign((x) => onStateAction(x, "resume"))} className="gap-1.5">
        <Play className="h-4 w-4" /> Retomar
      </Button>
    ) : headline.action === "disparar_agora" && nextBatch ? (
      <Button onClick={dispararAgora} disabled={trigger.isPending} className="gap-1.5">
        <Zap className="h-4 w-4" /> Disparar agora
      </Button>
    ) : null;

  const numbers: { key: "todos" | PersonGroup; label: string; value: number; sub: string; color: string }[] = [
    { key: "enviado", label: "Enviados", value: people.enviados, sub: `de ${people.total.toLocaleString("pt-BR")} pessoas`, color: "text-primary" },
    {
      key: "respondeu",
      label: "Responderam",
      value: people.responderam,
      sub: people.enviados ? `${Math.round((people.responderam / people.enviados) * 100)}% de quem recebeu` : "ninguém recebeu ainda",
      color: "text-emerald-600 dark:text-emerald-400",
    },
    { key: "fila", label: "Na fila", value: people.naFila, sub: "ainda vão receber", color: "text-foreground" },
    { key: "fora", label: "Não vão receber", value: people.naoVaoReceber, sub: "cada um com motivo", color: "text-rose-600 dark:text-rose-400" },
  ];
  const pct = (n: number) => (people.total ? (n / people.total) * 100 : 0);

  return (
    <div className="space-y-5" data-testid="campaign-page">
      <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2 gap-1.5 text-muted-foreground">
        <ArrowLeft className="h-4 w-4" /> Todas as campanhas
      </Button>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-foreground">{c.campaignName}</h2>
          <p className="text-sm text-muted-foreground">
            {c.chipName ? `Chip ${c.chipName}` : "Sem chip"} · {people.total.toLocaleString("pt-BR")} pessoas
          </p>
        </div>
        <StatePill tone={headline.tone}>{c.statusLabel || headline.title}</StatePill>
      </div>

      <div role="status" data-testid="campaign-headline" className={cn("flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4", TONE_BOX[headline.tone])}>
        <div className="min-w-0 max-w-3xl">
          <p className="text-base font-bold">{headline.title}</p>
          <p className="text-sm opacity-90">{headline.why}</p>
        </div>
        {primary}
      </div>

      {recipients.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Contando as pessoas da campanha…
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            {numbers.map((n) => (
              <button
                key={n.key}
                type="button"
                onClick={() => setFilter(n.key)}
                aria-pressed={filter === n.key}
                className={cn(
                  "rounded-xl border bg-muted/40 p-3 text-left transition-colors hover:border-primary/40",
                  filter === n.key ? "border-primary" : "border-transparent"
                )}
              >
                <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{n.label}</span>
                <span className={cn("mt-0.5 block text-2xl font-extrabold tabular-nums", n.color)}>{n.value.toLocaleString("pt-BR")}</span>
                <span className="block text-xs text-muted-foreground">{n.sub}</span>
              </button>
            ))}
          </div>
          <div className="space-y-1.5">
            <div
              className="flex h-2.5 overflow-hidden rounded-full bg-muted"
              role="img"
              aria-label={`${people.enviados} enviados, ${people.naFila} na fila, ${people.naoVaoReceber} não vão receber`}
            >
              <span className="bg-emerald-500" style={{ width: `${pct(people.responderam)}%` }} />
              <span className="bg-primary" style={{ width: `${pct(people.enviados - people.responderam)}%` }} />
              <span className="bg-rose-500/70" style={{ width: `${pct(people.naoVaoReceber)}%` }} />
            </div>
            <p className="text-xs text-muted-foreground">
              {people.total.toLocaleString("pt-BR")} pessoas = {people.enviados.toLocaleString("pt-BR")} enviados + {people.naFila.toLocaleString("pt-BR")} na fila +{" "}
              {people.naoVaoReceber.toLocaleString("pt-BR")} não vão receber
            </p>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-2 border-y border-border py-3" role="toolbar" aria-label="Ações da campanha">
        {isTrashed ? (
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={restore.isPending}
            onClick={() =>
              restore.mutate(c.campaignId, {
                onSuccess: () => toast({ title: "Campanha restaurada" }),
                onError: (e) => toast({ title: "Erro ao restaurar", description: (e as Error).message, variant: "destructive" }),
              })
            }
          >
            <RotateCcw className="h-4 w-4" /> Restaurar
          </Button>
        ) : (
          <>
            {canPause && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={needCampaign((x) => onStateAction(x, "pause"))}>
                <Pause className="h-4 w-4" /> Pausar
              </Button>
            )}
            {canResume && headline.action !== "retomar" && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={needCampaign((x) => onStateAction(x, "resume"))}>
                <Play className="h-4 w-4" /> Retomar
              </Button>
            )}
            {nextBatch && headline.action !== "disparar_agora" && !isEnded && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={dispararAgora} disabled={trigger.isPending}>
                <Zap className="h-4 w-4" /> Disparar próximo lote agora
              </Button>
            )}
            {!isEnded && evolutionInstanceOptions.length > 0 && (
              <Select
                onValueChange={(chipId) => {
                  const chip = evolutionInstanceOptions.find((o) => o.id === chipId);
                  if (chip) void onChipChange(c.campaignId, chip.id, chip.name);
                }}
              >
                <SelectTrigger className="h-9 w-auto gap-1.5 text-sm" aria-label="Trocar chip">
                  <Smartphone className="h-4 w-4" />
                  <SelectValue placeholder="Trocar chip" />
                </SelectTrigger>
                <SelectContent>
                  {evolutionInstanceOptions.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button variant="outline" size="sm" className="gap-1.5" onClick={needCampaign(onEdit)}>
              <Pencil className="h-4 w-4" /> Editar
            </Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={needCampaign(onDuplicate)}>
              <Copy className="h-4 w-4" /> Duplicar
            </Button>
            {!isEnded && (
              <Button variant="ghost" size="sm" className="gap-1.5 text-rose-600 dark:text-rose-400" onClick={needCampaign((x) => onStateAction(x, "end"))}>
                <Square className="h-4 w-4" /> Encerrar
              </Button>
            )}
            <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" onClick={needCampaign(onDelete)}>
              <Trash2 className="h-4 w-4" /> Mandar para a lixeira
            </Button>
          </>
        )}
        <Button variant="ghost" size="sm" className="ml-auto gap-1.5" onClick={() => void exportar()} disabled={exporting}>
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Exportar planilha
        </Button>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-4" aria-label="Pessoas">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Pessoas</h3>
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar nome ou telefone" className="h-9 pl-8" aria-label="Buscar pessoa" />
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-xs font-semibold",
                  filter === f.key ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:text-foreground"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* No celular as colunas Situação e O que aconteceu viram texto embaixo do nome: a ordem vem daqui. */}
          <label className="flex items-center gap-2 text-xs text-muted-foreground sm:hidden">
            Ordenar
            <select
              aria-label="Ordenar por"
              className="h-8 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground"
              value={sort ? `${sort.key}:${sort.dir}` : ""}
              onChange={(e) => {
                const [key, dir] = e.target.value.split(":");
                setSort(key ? { key: key as SortKey, dir: Number(dir) === -1 ? -1 : 1 } : null);
              }}
            >
              <option value="">Padrão</option>
              <option value="situacao:1">Situação (responderam primeiro)</option>
              <option value="situacao:-1">Situação (não vão receber primeiro)</option>
              <option value="pessoa:1">Nome (A a Z)</option>
              <option value="quando:-1">Mais recente primeiro</option>
            </select>
          </label>

          {filter === "fora" && people.motivos.length > 0 && (
            <ul className="space-y-1.5 rounded-lg bg-muted/50 p-3" aria-label="Motivos">
              {people.motivos.map((m) => (
                <li key={m.texto} className="flex items-start justify-between gap-3 text-sm">
                  <span>{m.texto}</span>
                  <span className="font-bold tabular-nums">{m.quantidade.toLocaleString("pt-BR")}</span>
                </li>
              ))}
            </ul>
          )}

          {onCampaignForPeople && selectedKeys.size > 0 && (
            <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3" role="region" aria-label="Pessoas selecionadas">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold">
                  {selectedKeys.size.toLocaleString("pt-BR")} {selectedKeys.size === 1 ? "pessoa selecionada" : "pessoas selecionadas"}
                </span>
                {selectedKeys.size < filtered.length && (
                  <button type="button" className="text-xs font-semibold text-primary underline-offset-2 hover:underline" onClick={() => toggle(filtered.map(personKey), true)}>
                    Selecionar todas as {filtered.length.toLocaleString("pt-BR")} deste filtro
                  </button>
                )}
                <button type="button" className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => setSelectedKeys(new Set())}>
                  <X className="h-3.5 w-3.5" /> Limpar
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" className="gap-1.5" onClick={() => montarCampanha("repetir")}>
                  <Repeat2 className="h-4 w-4" /> Mandar de novo
                </Button>
                <Popover open={retryOpen} onOpenChange={setRetryOpen}>
                  <PopoverTrigger asChild>
                    <Button size="sm" variant="outline" className="gap-1.5">
                      <CalendarClock className="h-4 w-4" /> Tentar de novo daqui a…
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-64 space-y-2" align="start">
                    <p className="text-xs text-muted-foreground">Monta a mesma mensagem para estas pessoas, agendada às 9h do dia escolhido.</p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {RETRY_DAYS.map((d) => (
                        <Button
                          key={d}
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setRetryOpen(false);
                            montarCampanha("repetir", d);
                          }}
                        >
                          {d} {d === 1 ? "dia" : "dias"}
                        </Button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => montarCampanha("remarketing")}>
                  <Megaphone className="h-4 w-4" /> Nova campanha (remarketing)
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">Abre a campanha nova montada para você conferir e salvar. Nada sai antes disso.</p>
              {selectedInQueue > 0 && !isEnded && (
                <p className="flex flex-wrap items-center gap-x-2 text-xs font-medium text-amber-800 dark:text-amber-200">
                  {selectedInQueue.toLocaleString("pt-BR")} {selectedInQueue === 1 ? "ainda está" : "ainda estão"} na fila desta campanha: se ela continuar, recebem duas vezes. Encerre esta campanha ou
                  <button
                    type="button"
                    className="font-semibold underline underline-offset-2"
                    onClick={() => toggle(selectedPeople.filter((p) => personGroup(p) === "fila").map(personKey), false)}
                  >
                    tire da seleção
                  </button>
                </p>
              )}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  {onCampaignForPeople && (
                    <th className="w-8 py-2 pr-2">
                      <Checkbox
                        aria-label="Selecionar as pessoas desta página"
                        checked={pageAllSelected ? true : pageSomeSelected ? "indeterminate" : false}
                        onCheckedChange={(v) => toggle(pageItems.map(personKey), v === true)}
                      />
                    </th>
                  )}
                  <SortHeader label="Pessoa" k="pessoa" sort={sort} onSort={sortBy} />
                  <SortHeader label="Situação" k="situacao" sort={sort} onSort={sortBy} className="hidden sm:table-cell" />
                  <SortHeader label="O que aconteceu" k="quando" sort={sort} onSort={sortBy} className="hidden sm:table-cell" />
                </tr>
              </thead>
              <tbody>
                {pageItems.map((p, i) => {
                  const g = personGroup(p);
                  const key = personKey(p);
                  return (
                    <tr key={`${key}-${i}`} className={cn("border-b border-border/70 last:border-0 align-top", selectedKeys.has(key) && "bg-primary/5")}>
                      {onCampaignForPeople && (
                        <td className="py-2.5 pr-2">
                          <Checkbox aria-label={`Selecionar ${p.nome || p.telefone}`} checked={selectedKeys.has(key)} onCheckedChange={(v) => toggle([key], v === true)} />
                        </td>
                      )}
                      <td className="py-2.5 pr-3">
                        <span className="block font-semibold">{p.nome || "Sem nome"}</span>
                        <span className="block text-xs tabular-nums text-muted-foreground">{p.telefone}</span>
                        {/* No celular a linha vira um bloco só: situação e o que aconteceu embaixo do nome. */}
                        <span className="mt-1.5 block space-y-1 sm:hidden">
                          <StatePill tone={GROUP_PILL[g][1]}>{GROUP_PILL[g][0]}</StatePill>
                          <span className="block text-muted-foreground">{whatHappened(p, g)}</span>
                        </span>
                      </td>
                      <td className="hidden py-2.5 pr-3 sm:table-cell">
                        <StatePill tone={GROUP_PILL[g][1]}>{GROUP_PILL[g][0]}</StatePill>
                      </td>
                      <td className="hidden py-2.5 text-muted-foreground sm:table-cell">{whatHappened(p, g)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!recipients.isLoading && filtered.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">Ninguém aqui.</p>}
          </div>
          {filtered.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-2">
                {(page * pageSize + 1).toLocaleString("pt-BR")}–{Math.min(sorted.length, (page + 1) * pageSize).toLocaleString("pt-BR")} de {sorted.length.toLocaleString("pt-BR")}
                <span className="flex items-center gap-1" role="group" aria-label="Pessoas por página">
                  <span className="hidden sm:inline">· mostrar</span>
                  {PAGE_SIZES.map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={pageSize === n}
                      onClick={() => setPageSize(n)}
                      className={cn("rounded-md border px-1.5 py-0.5 font-semibold tabular-nums", pageSize === n ? "border-foreground bg-foreground text-background" : "border-border hover:text-foreground")}
                    >
                      {n}
                    </button>
                  ))}
                </span>
              </span>
              <span className="flex gap-1.5">
                <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                  Anterior
                </Button>
                <Button variant="outline" size="sm" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
                  Próxima
                </Button>
              </span>
            </div>
          )}
        </section>

        <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-label="O que aconteceu hoje">
          <h3 className="flex items-center gap-1.5 text-sm font-bold">
            <CheckCircle2 className="h-4 w-4 text-muted-foreground" /> O que aconteceu hoje
          </h3>
          <ol className="space-y-3">
            {timeline.map((e, i) => (
              <li key={i} className="grid grid-cols-[48px_10px_minmax(0,1fr)] gap-2 text-sm">
                <span className="pt-px text-right font-mono text-[11px] text-muted-foreground">{e.at}</span>
                <span className={cn("mt-1.5 h-2 w-2 rounded-full", TONE_DOT[e.tone])} />
                <span>{e.label}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>
      {outsideWindowDialog}
    </div>
  );
}

function SortHeader({
  label,
  k,
  sort,
  onSort,
  className,
}: {
  label: string;
  k: SortKey;
  sort: { key: SortKey; dir: 1 | -1 } | null;
  onSort: (k: SortKey) => void;
  className?: string;
}) {
  const on = sort?.key === k;
  const Icon = !on ? ArrowUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
  return (
    <th className={cn("py-2 pr-3 font-semibold", className)} aria-sort={!on ? "none" : sort.dir === 1 ? "ascending" : "descending"}>
      <button type="button" onClick={() => onSort(k)} className={cn("inline-flex items-center gap-1 uppercase hover:text-foreground", on && "text-foreground")}>
        {label}
        <Icon className="h-3 w-3" />
      </button>
    </th>
  );
}
