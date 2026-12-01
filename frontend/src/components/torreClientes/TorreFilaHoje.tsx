// "Fila de Hoje": 5 contadores (um por caso) e uma linha por empresa, da mais grave para a menos grave,
// com UMA ação. Clicar na linha abre a gaveta da empresa; o botão faz a ação direto.
import { useMemo, useState } from "react";
import { CalendarClock, Check, ChevronRight, Search, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  CASOS,
  fmtNum,
  montarLembretes,
  nivelDaEmpresa,
  ordenarFila,
  problemasDaEmpresa,
  totaisPorCaso,
  type CasoKey,
} from "./torreFila";
import type { TorreClienteItem, TorrePodiumEntry } from "./types";
import { CASO_VISUAL, NIVEL_VISUAL } from "./visual";

interface Props {
  clientes: TorreClienteItem[];
  maisResponderam: TorrePodiumEntry[];
  onAbrirEmpresa: (clientId: string) => void;
  onAcao: (cliente: TorreClienteItem, caso: CasoKey) => void;
  onAbrirLembretes: () => void;
}

export function TorreFilaHoje({ clientes, maisResponderam, onAbrirEmpresa, onAcao, onAbrirLembretes }: Props) {
  const [filtro, setFiltro] = useState<CasoKey | null>(null);
  const [busca, setBusca] = useState("");

  const totais = useMemo(() => totaisPorCaso(clientes), [clientes]);
  const ordenadas = useMemo(() => ordenarFila(clientes), [clientes]);
  const lembretes = useMemo(() => montarLembretes(clientes), [clientes]);
  const niveis = useMemo(() => {
    const n = { urgente: 0, hoje: 0, em_dia: 0 };
    for (const c of clientes) n[nivelDaEmpresa(c)] += 1;
    return n;
  }, [clientes]);

  const termo = busca.trim().toLowerCase();
  const linhas = ordenadas.filter(
    (c) =>
      (!filtro || problemasDaEmpresa(c).some((p) => p.caso === filtro)) &&
      (!termo || c.name.toLowerCase().includes(termo) || c.id.toLowerCase().includes(termo))
  );
  const top = maisResponderam.filter((e) => e.respostasTotal > 0).slice(0, 5);
  const maxTop = Math.max(1, ...top.map((e) => e.respostasTotal));

  return (
    <div className="space-y-5">
      {/* Os 5 casos: número grande, um clique filtra a fila. */}
      <div className="grid grid-cols-5 gap-1.5 sm:gap-3" data-testid="torre-casos">
        {CASOS.map((caso) => {
          const v = CASO_VISUAL[caso.key];
          const t = totais[caso.key];
          const ativo = filtro === caso.key;
          return (
            <button
              key={caso.key}
              type="button"
              aria-pressed={ativo}
              onClick={() => setFiltro(ativo ? null : caso.key)}
              className={cn(
                "rounded-xl border border-border bg-card p-2 text-center transition hover:shadow-md focus:outline-none focus-visible:ring-2 sm:rounded-2xl sm:p-4 sm:text-left",
                v.anel,
                ativo && "ring-2"
              )}
            >
              <span className={cn("mx-auto mb-1.5 flex h-8 w-8 items-center justify-center rounded-lg sm:mx-0 sm:mb-3 sm:h-10 sm:w-10 sm:rounded-xl", v.fundo, v.texto)}>
                <v.Icon className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden />
              </span>
              <span
                className={cn(
                  "block text-xl font-extrabold leading-none tracking-tight sm:text-4xl",
                  t.total ? "text-foreground" : "text-muted-foreground/60"
                )}
              >
                {fmtNum(t.total)}
              </span>
              <span className="mt-1 block text-[10px] font-semibold leading-tight text-foreground sm:mt-1.5 sm:text-sm">{caso.rotulo}</span>
              <span className="hidden text-xs text-muted-foreground sm:block">
                {t.empresas ? `${t.empresas} ${t.empresas > 1 ? "empresas" : "empresa"}` : "nada pendente"}
              </span>
            </button>
          );
        })}
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[1fr_320px]">
        <section className="overflow-hidden rounded-2xl border border-border bg-card" aria-label="Fila de hoje">
          <div className="flex flex-col gap-3 border-b border-border px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-foreground">
                {filtro ? CASOS.find((c) => c.key === filtro)?.rotulo : "O que fazer agora"}
              </h2>
              <div className="mt-1 flex flex-wrap gap-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full bg-red-500" />{niveis.urgente} urgentes</span>
                <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full bg-amber-500" />{niveis.hoje} para hoje</span>
                <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full bg-emerald-500" />{niveis.em_dia} em dia</span>
              </div>
            </div>
            <div className="relative sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar empresa"
                aria-label="Buscar empresa"
                className="h-9 pl-8 text-sm"
              />
            </div>
          </div>

          {linhas.length === 0 && (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">Nenhuma empresa aqui.</p>
          )}

          <ul>
            {linhas.map((c) => {
              const ps = problemasDaEmpresa(c);
              const p = (filtro ? ps.find((x) => x.caso === filtro) : ps[0]) || null;
              const resto = ps.filter((x) => x !== p);
              const nivel = nivelDaEmpresa(c);
              const dias = c.disparos.diasSemDisparo;
              return (
                <li key={c.id} className="border-b border-border last:border-b-0">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => onAbrirEmpresa(c.id)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onAbrirEmpresa(c.id))}
                    className="grid cursor-pointer grid-cols-[4px_40px_1fr_auto] items-center gap-3 py-3 pr-3 transition hover:bg-accent/50 sm:grid-cols-[4px_44px_1fr_auto_auto] sm:gap-4 sm:pr-4"
                    data-testid={`torre-linha-${c.id}`}
                  >
                    <i className={cn("self-stretch rounded-r", p ? NIVEL_VISUAL[nivel].faixa : NIVEL_VISUAL.em_dia.faixa)} />
                    {p ? (
                      <span className={cn("flex h-10 w-10 items-center justify-center rounded-xl sm:h-11 sm:w-11", CASO_VISUAL[p.caso].fundo, CASO_VISUAL[p.caso].texto)}>
                        {(() => {
                          const I = CASO_VISUAL[p.caso].Icon;
                          return <I className="h-5 w-5" aria-hidden />;
                        })()}
                      </span>
                    ) : (
                      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400 sm:h-11 sm:w-11">
                        <Check className="h-5 w-5" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className={cn("truncate text-[15px] font-bold", p ? "text-foreground" : "text-muted-foreground")}>{c.name}</p>
                      <p className="line-clamp-2 text-[13px] text-muted-foreground sm:truncate">
                        {p ? (
                          <>
                            <b className="font-semibold text-foreground">{p.frase}</b>
                            {p.detalhe ? ` · ${p.detalhe}` : ""}
                          </>
                        ) : dias === 0 ? (
                          "disparou hoje · nada urgente"
                        ) : (
                          `${dias ?? "—"}d sem disparo · nada urgente`
                        )}
                      </p>
                    </div>
                    <div className="hidden gap-1.5 sm:flex">
                      {resto.map((r) => {
                        const v = CASO_VISUAL[r.caso];
                        return (
                          <span key={r.caso} title={r.frase} className={cn("flex h-7 w-7 items-center justify-center rounded-lg", v.fundo, v.texto)}>
                            <v.Icon className="h-3.5 w-3.5" aria-hidden />
                            <span className="sr-only">{r.frase}</span>
                          </span>
                        );
                      })}
                    </div>
                    {p ? (
                      <Button
                        size="sm"
                        variant={p.gravidade === 3 ? "default" : "outline"}
                        className="w-24 sm:w-28"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAcao(c, p.caso);
                        }}
                      >
                        {CASOS.find((x) => x.key === p.caso)?.acao}
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" className="w-24 text-muted-foreground sm:w-28">
                        Ver <ChevronRight className="ml-1 h-4 w-4" aria-hidden />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <aside className="flex flex-col gap-4">
          <div className="rounded-2xl border border-border bg-card p-4">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-foreground">
              <CalendarClock className="h-4 w-4 text-sky-600 dark:text-sky-400" aria-hidden /> Lembretes
            </h3>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-red-50 p-2 dark:bg-red-500/10">
                <b className="block text-2xl font-extrabold text-red-600 dark:text-red-400">{lembretes.atrasados.length}</b>
                <span className="text-[11px] text-muted-foreground">atrasados</span>
              </div>
              <div className="rounded-xl bg-amber-50 p-2 dark:bg-amber-500/10">
                <b className="block text-2xl font-extrabold text-amber-700 dark:text-amber-400">{lembretes.hoje.length}</b>
                <span className="text-[11px] text-muted-foreground">hoje</span>
              </div>
              <div className="rounded-xl bg-muted p-2">
                <b className="block text-2xl font-extrabold text-foreground">{lembretes.semAgendamento.length}</b>
                <span className="text-[11px] text-muted-foreground">sem agenda</span>
              </div>
            </div>
            <Button variant="outline" className="mt-3 w-full" onClick={onAbrirLembretes}>
              Ver todos os lembretes
            </Button>
          </div>

          {top.length > 0 && (
            <div className="rounded-2xl border border-border bg-card p-4">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-foreground">
                <Trophy className="h-4 w-4 text-amber-500" aria-hidden /> Quem mais respondeu
              </h3>
              <ol className="space-y-2.5">
                {top.map((e, i) => (
                  <li key={e.clientId}>
                    <button type="button" onClick={() => onAbrirEmpresa(e.clientId)} className="w-full text-left">
                      <span className="flex items-center gap-2 text-sm">
                        <span className="w-4 text-xs text-muted-foreground">{i + 1}</span>
                        <span className="flex-1 truncate text-foreground">{e.clientName}</span>
                        <b className="text-foreground">{fmtNum(e.respostasTotal)}</b>
                      </span>
                      <span className="ml-6 mt-1 block h-1.5 overflow-hidden rounded-full bg-muted">
                        <i className="block h-full rounded-full bg-primary" style={{ width: `${(e.respostasTotal / maxTop) * 100}%` }} />
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
