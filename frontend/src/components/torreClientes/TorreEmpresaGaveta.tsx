// Gaveta lateral com o detalhe de UMA empresa. Só abre ao clicar: a fila fica limpa e o detalhe vem sob demanda.
import { useEffect, useRef, useState } from "react";
import { Bot, ChevronDown, ExternalLink, Pencil, Send, Trash2, Wifi, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { CASOS, fmtNum, fmtQuando, nivelDaEmpresa, problemasDaEmpresa, type CasoKey } from "./torreFila";
import type { ColaboradorOption, ContatoPayload, TorreClienteItem, TorreContatoLog, WandinhaPayload } from "./types";
import { CASO_VISUAL, NIVEL_VISUAL } from "./visual";

export type FocoGaveta = "contato" | null;

interface Props {
  cliente: TorreClienteItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  foco: FocoGaveta;
  colaboradores: ColaboradorOption[];
  onAcao: (cliente: TorreClienteItem, caso: CasoKey) => void;
  onEntrarNaEmpresa: (cliente: TorreClienteItem) => void;
  onSalvarContato: (clientId: string, payload: ContatoPayload, contatoId: string | null) => Promise<boolean>;
  onExcluirContato: (clientId: string, contatoId: string) => Promise<void>;
  onSalvarWandinha: (clientId: string, payload: WandinhaPayload) => Promise<boolean>;
  onCobrar: (cliente: TorreClienteItem, destino: "colaborador" | "empresa", payload: WandinhaPayload) => Promise<void>;
}

function paraInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const STATUS_CAMPANHA: Record<string, { rotulo: string; cls: string }> = {
  running: { rotulo: "Ativa", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300" },
  ativa: { rotulo: "Ativa", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300" },
  queued: { rotulo: "Na fila", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300" },
  scheduled: { rotulo: "Agendada", cls: "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300" },
  paused: { rotulo: "Pausada", cls: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300" },
  pausada: { rotulo: "Pausada", cls: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300" },
  failed: { rotulo: "Falhou", cls: "bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300" },
  done: { rotulo: "Concluída", cls: "bg-muted text-muted-foreground" },
  completed: { rotulo: "Concluída", cls: "bg-muted text-muted-foreground" },
};

export function TorreEmpresaGaveta(props: Props) {
  const { cliente, open, onOpenChange, foco, colaboradores } = props;
  const contatoRef = useRef<HTMLDivElement>(null);

  const [formAberto, setFormAberto] = useState(false);
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [historicoAberto, setHistoricoAberto] = useState(false);
  const [wandinhaAberta, setWandinhaAberta] = useState(false);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const [responsavel, setResponsavel] = useState("");
  const [telefone, setTelefone] = useState("");
  const [instrucao, setInstrucao] = useState("");
  const [horario, setHorario] = useState(paraInput(new Date()));
  const [futuro, setFuturo] = useState(paraInput(new Date(Date.now() + 864e5)));
  const [resumo, setResumo] = useState("");
  const [assunto, setAssunto] = useState("");

  const rel = cliente?.relacionamento;

  const preencher = (contato?: TorreContatoLog) => {
    if (!cliente || !rel) return;
    const futuroValido = rel.futuroContatoStatus === "agendado" || rel.futuroContatoStatus === "hoje";
    setResponsavel(contato?.responsavel || rel.responsavel || colaboradores[0]?.nome || "");
    setTelefone(rel.telefoneEmpresa || "");
    setInstrucao(rel.instrucaoWandinha || rel.demandaAtual || "");
    setHorario(paraInput(contato?.horarioContato ? new Date(contato.horarioContato) : new Date()));
    setFuturo(
      paraInput(
        contato?.futuroContato
          ? new Date(contato.futuroContato)
          : futuroValido && rel.futuroContato
            ? new Date(rel.futuroContato)
            : new Date(Date.now() + 864e5)
      )
    );
    setResumo(contato ? contato.resumo || "" : "");
    setAssunto(contato ? contato.proximoAssunto || "" : rel.proximoAssunto || "");
  };

  // Ao abrir (ou trocar de empresa), começa limpo; vindo dos Lembretes ou de "Registrar", já abre o contato.
  useEffect(() => {
    if (!open || !cliente) return;
    preencher();
    setEditandoId(null);
    setHistoricoAberto(false);
    setWandinhaAberta(false);
    setFormAberto(foco === "contato");
    if (foco === "contato") {
      const t = setTimeout(() => contatoRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }), 350);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cliente?.id, foco]);

  if (!cliente || !rel) return null;

  const ps = problemasDaEmpresa(cliente);
  const nivel = nivelDaEmpresa(cliente);
  const nv = NIVEL_VISUAL[nivel];
  const chipsNoAr = cliente.chips.total - Math.max(cliente.chips.disconnected || 0, cliente.chips.restricted || 0);
  const wandinha = (): WandinhaPayload => ({ responsavel, telefoneEmpresa: telefone, instrucaoWandinha: instrucao });

  const salvarContato = async () => {
    setOcupado("contato");
    const ok = await props.onSalvarContato(
      cliente.id,
      {
        ...wandinha(),
        horarioContato: horario ? new Date(horario).toISOString() : new Date().toISOString(),
        futuroContato: futuro ? new Date(futuro).toISOString() : null,
        resumo,
        proximoAssunto: assunto,
      },
      editandoId
    );
    setOcupado(null);
    if (ok) {
      setFormAberto(false);
      setEditandoId(null);
    }
  };

  const contatoTexto =
    rel.futuroContatoStatus === "sem_agendamento" || !rel.futuroContato
      ? "Nada agendado"
      : `${rel.futuroContatoStatus === "atrasado" ? "Venceu " : ""}${fmtQuando(rel.futuroContato)}`;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-[460px]" data-testid="torre-gaveta">
        <SheetHeader className={cn("border-b border-border bg-gradient-to-b to-transparent px-5 py-5 text-left", nv.fundo)}>
          <p className={cn("text-xs font-bold uppercase tracking-wider", nv.texto)}>{nv.rotulo}</p>
          <SheetTitle className="pr-8 text-2xl font-extrabold tracking-tight">{cliente.name}</SheetTitle>
          <SheetDescription className="sr-only">Detalhe e pendências da empresa</SheetDescription>
        </SheetHeader>

        <div className="grid grid-cols-2 gap-2 px-5 pt-4 sm:grid-cols-4">
          {[
            { v: fmtNum(cliente.campanhas.filaRestante), r: "na fila" },
            { v: fmtNum(cliente.disparos.enviadosHoje), r: "enviados hoje" },
            { v: `${String(cliente.disparos.taxaRetornoPct ?? 0).replace(".", ",")}%`, r: "responderam" },
            { v: `${chipsNoAr}/${cliente.chips.total}`, r: "chips no ar", neg: chipsNoAr < cliente.chips.total },
          ].map((n) => (
            <div key={n.r} className="rounded-xl bg-muted/60 p-2.5 text-center">
              <b className={cn("block text-xl font-extrabold", n.neg ? "text-red-600 dark:text-red-400" : "text-foreground")}>{n.v}</b>
              <span className="text-[11px] text-muted-foreground">{n.r}</span>
            </div>
          ))}
        </div>

        <Secao titulo="O que fazer">
          {ps.length === 0 ? (
            <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">Nada pendente nesta empresa.</p>
          ) : (
            <ul className="space-y-2">
              {ps.map((p) => {
                const v = CASO_VISUAL[p.caso];
                return (
                  <li
                    key={p.caso}
                    className={cn(
                      "flex items-center gap-3 rounded-xl border p-3",
                      p.gravidade === 3 ? "border-red-200 bg-red-50/40 dark:border-red-500/30 dark:bg-red-500/5" : "border-border"
                    )}
                  >
                    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", v.fundo, v.texto)}>
                      <v.Icon className="h-[18px] w-[18px]" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <b className="block text-sm text-foreground">{p.frase}</b>
                      {p.detalhe && <span className="block truncate text-xs text-muted-foreground">{p.detalhe}</span>}
                    </span>
                    <Button
                      size="sm"
                      variant={p.gravidade === 3 ? "default" : "outline"}
                      onClick={() => (p.caso === "contato" ? (preencher(), setEditandoId(null), setFormAberto(true)) : props.onAcao(cliente, p.caso))}
                    >
                      {CASOS.find((c) => c.key === p.caso)?.acao}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Secao>

        <Secao titulo="Próximo contato">
          <div
            ref={contatoRef}
            data-testid="torre-gaveta-contato"
            className={cn(
              "scroll-mt-4 rounded-xl border p-3 transition",
              foco === "contato" ? "border-primary ring-2 ring-primary/20" : "border-border"
            )}
          >
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <b
                  className={cn(
                    "block text-sm",
                    rel.futuroContatoStatus === "atrasado" ? "text-red-600 dark:text-red-400" : "text-foreground"
                  )}
                >
                  {contatoTexto}
                </b>
                <span className="block truncate text-xs text-muted-foreground">
                  {rel.proximoAssunto || rel.demandaAtual || (rel.horarioContato ? `Último contato ${fmtQuando(rel.horarioContato)}` : "Nenhum contato registrado")}
                </span>
              </span>
              {!formAberto && (
                <Button size="sm" variant={rel.futuroContatoStatus === "atrasado" || rel.futuroContatoStatus === "hoje" ? "default" : "outline"} onClick={() => (preencher(), setEditandoId(null), setFormAberto(true))}>
                  Registrar contato
                </Button>
              )}
            </div>

            {formAberto && (
              <div className="mt-3 space-y-2.5 border-t border-border pt-3">
                <div className="grid grid-cols-2 gap-2">
                  <Campo rotulo="Falei em">
                    <Input type="datetime-local" value={horario} onChange={(e) => setHorario(e.target.value)} className="h-9 text-xs" />
                  </Campo>
                  <Campo rotulo="Próximo contato">
                    <Input type="datetime-local" value={futuro} onChange={(e) => setFuturo(e.target.value)} className="h-9 text-xs" />
                  </Campo>
                </div>
                <Campo rotulo="Assunto do próximo contato">
                  <Input value={assunto} onChange={(e) => setAssunto(e.target.value)} placeholder="Ex.: validar resultado do lote 2" className="h-9 text-sm" />
                </Campo>
                <Campo rotulo="O que foi combinado">
                  <Input value={resumo} onChange={(e) => setResumo(e.target.value)} placeholder="Resumo da conversa" className="h-9 text-sm" />
                </Campo>
                <Campo rotulo="Responsável">
                  <SelectColaborador valor={responsavel} onChange={setResponsavel} colaboradores={colaboradores} />
                </Campo>
                <div className="flex justify-end gap-2 pt-1">
                  <Button size="sm" variant="ghost" onClick={() => (setFormAberto(false), setEditandoId(null))}>
                    Cancelar
                  </Button>
                  <Button size="sm" disabled={ocupado === "contato"} onClick={salvarContato}>
                    {ocupado === "contato" ? "Salvando..." : editandoId ? "Salvar alteração" : "Salvar contato"}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {rel.historicoContatos.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setHistoricoAberto((v) => !v)}
                className="flex w-full items-center justify-between py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
              >
                Histórico ({rel.historicoContatos.length})
                <ChevronDown className={cn("h-4 w-4 transition", historicoAberto && "rotate-180")} aria-hidden />
              </button>
              {historicoAberto && (
                <ul className="space-y-1.5">
                  {rel.historicoContatos.map((h) => (
                    <li key={h.id} className="flex items-start gap-2 rounded-lg bg-muted/50 p-2.5 text-xs">
                      <span className="min-w-0 flex-1">
                        <b className="text-foreground">{fmtQuando(h.horarioContato)}</b>
                        <span className="text-muted-foreground"> · {h.responsavel}</span>
                        {h.resumo && <span className="mt-0.5 block text-foreground">{h.resumo}</span>}
                      </span>
                      <button
                        type="button"
                        aria-label="Editar contato"
                        className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                        onClick={() => (preencher(h), setEditandoId(h.id), setFormAberto(true), contatoRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }))}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Excluir contato"
                        className="rounded p-1 text-muted-foreground hover:bg-background hover:text-red-600"
                        onClick={() => window.confirm("Excluir este registro de contato?") && props.onExcluirContato(cliente.id, h.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Secao>

        {cliente.campanhas.items.length > 0 && (
          <Secao titulo="Campanhas">
            <ul className="space-y-2">
              {cliente.campanhas.items.slice(0, 5).map((camp) => {
                const st = STATUS_CAMPANHA[camp.status] || { rotulo: "Rascunho", cls: "bg-muted text-muted-foreground" };
                const pct = camp.totalLeads > 0 ? Math.min(100, (camp.sentCount / camp.totalLeads) * 100) : 0;
                return (
                  <li key={camp.id} className="rounded-xl border border-border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <b className="truncate text-sm text-foreground">{camp.name}</b>
                      <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold", camp.isStuck ? "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300" : st.cls)}>
                        {camp.isStuck ? "Parada" : st.rotulo}
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                      <i className={cn("block h-full rounded-full", camp.isStuck ? "bg-orange-500" : "bg-primary")} style={{ width: `${Math.max(pct, 1)}%` }} />
                    </div>
                    <p className="mt-1.5 flex justify-between text-[11px] text-muted-foreground">
                      <span>
                        {fmtNum(camp.sentCount)} de {fmtNum(camp.totalLeads)} enviados
                      </span>
                      <span>{camp.remainingInQueue > 0 ? `${fmtNum(camp.remainingInQueue)} na fila` : camp.failedCount > 0 ? `${fmtNum(camp.failedCount)} falhas` : ""}</span>
                    </p>
                  </li>
                );
              })}
            </ul>
          </Secao>
        )}

        {cliente.chips.items.length > 0 && (
          <Secao titulo="Chips">
            <ul className="space-y-1.5">
              {cliente.chips.items.map((ch) => (
                <li key={ch.id} className="flex items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-sm">
                  {ch.connected ? (
                    <Wifi className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="No ar" />
                  ) : (
                    <WifiOff className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-label="Fora do ar" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-foreground">{ch.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {fmtNum(ch.usedToday)}/{fmtNum(ch.dailyLimit)} hoje
                  </span>
                </li>
              ))}
            </ul>
          </Secao>
        )}

        <Secao titulo="Wandinha">
          <button
            type="button"
            onClick={() => setWandinhaAberta((v) => !v)}
            className="flex w-full items-center gap-2 rounded-xl border border-border p-3 text-left text-sm hover:border-primary"
          >
            <Bot className="h-4 w-4 text-violet-600 dark:text-violet-400" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-foreground">{rel.instrucaoWandinha || "Pedir para a Wandinha cobrar ou avisar"}</span>
            <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition", wandinhaAberta && "rotate-180")} aria-hidden />
          </button>
          {wandinhaAberta && (
            <div className="mt-2 space-y-2.5 rounded-xl border border-border p-3">
              <Campo rotulo="O que ela deve cobrar ou falar">
                <Input value={instrucao} onChange={(e) => setInstrucao(e.target.value)} className="h-9 text-sm" />
              </Campo>
              <div className="grid grid-cols-2 gap-2">
                <Campo rotulo="Quem ela cobra">
                  <SelectColaborador valor={responsavel} onChange={setResponsavel} colaboradores={colaboradores} />
                </Campo>
                <Campo rotulo="WhatsApp da empresa">
                  <Input value={telefone} onChange={(e) => setTelefone(e.target.value)} placeholder="5534999998888" className="h-9 text-sm" />
                </Campo>
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={ocupado === "wandinha"}
                  onClick={async () => (setOcupado("wandinha"), await props.onSalvarWandinha(cliente.id, wandinha()), setOcupado(null))}
                >
                  {ocupado === "wandinha" ? "Salvando..." : "Salvar"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={ocupado === "empresa"}
                  onClick={async () => (setOcupado("empresa"), await props.onCobrar(cliente, "empresa", wandinha()), setOcupado(null))}
                >
                  Avisar a empresa
                </Button>
                <Button
                  size="sm"
                  disabled={ocupado === "colaborador"}
                  onClick={async () => (setOcupado("colaborador"), await props.onCobrar(cliente, "colaborador", wandinha()), setOcupado(null))}
                >
                  <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Cobrar {responsavel || "equipe"}
                </Button>
              </div>
            </div>
          )}
        </Secao>

        <div className="mt-2 border-t border-border px-5 py-4">
          <Button variant="outline" className="w-full" onClick={() => props.onEntrarNaEmpresa(cliente)}>
            Entrar no painel da empresa <ExternalLink className="ml-2 h-4 w-4" aria-hidden />
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Secao({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="px-5 pt-5">
      <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{titulo}</h3>
      {children}
    </section>
  );
}

function Campo({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-semibold text-muted-foreground">{rotulo}</span>
      {children}
    </label>
  );
}

function SelectColaborador({
  valor,
  onChange,
  colaboradores,
}: {
  valor: string;
  onChange: (v: string) => void;
  colaboradores: ColaboradorOption[];
}) {
  return (
    <Select value={valor} onValueChange={onChange}>
      <SelectTrigger className="h-9 text-sm">
        <SelectValue placeholder="Escolha" />
      </SelectTrigger>
      <SelectContent>
        {colaboradores.map((c) => (
          <SelectItem key={c.nome} value={c.nome}>
            {c.nome}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
