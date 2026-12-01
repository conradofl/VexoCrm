// Lembretes: todos os futuros contatos de todas as empresas num lugar só. Cada linha leva direto à pendência
// daquela empresa (a gaveta abre já no bloco de contato).
import { ArrowRight } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { fmtQuando, montarLembretes, type Lembrete } from "./torreFila";
import type { TorreClienteItem } from "./types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientes: TorreClienteItem[];
  onAbrirPendencia: (clientId: string) => void;
}

const GRUPOS = [
  { k: "atrasados", titulo: "Atrasados", cor: "text-red-600 dark:text-red-400", selo: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300" },
  { k: "hoje", titulo: "Hoje", cor: "text-amber-700 dark:text-amber-400", selo: "bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
  { k: "proximos", titulo: "Próximos dias", cor: "text-muted-foreground", selo: "bg-muted text-foreground" },
] as const;

export function TorreLembretes({ open, onOpenChange, clientes, onAbrirPendencia }: Props) {
  const l = montarLembretes(clientes);

  const linha = (item: Lembrete, selo: string) => (
    <li key={item.clientId}>
      <button
        type="button"
        onClick={() => onAbrirPendencia(item.clientId)}
        className="group flex w-full items-center gap-3 rounded-xl border border-border bg-card p-3 text-left transition hover:border-primary"
      >
        <span className={cn("w-24 shrink-0 rounded-lg px-2 py-1.5 text-center text-xs font-bold", selo)}>{fmtQuando(item.quando)}</span>
        <span className="min-w-0 flex-1">
          <b className="block truncate text-sm text-foreground">{item.clientName}</b>
          <span className="block truncate text-xs text-muted-foreground">{item.assunto || "Sem assunto"}</span>
        </span>
        <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden />
      </button>
    </li>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-md" data-testid="torre-lembretes">
        <SheetHeader className="border-b border-border px-5 py-5 text-left">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Lembretes</p>
          <SheetTitle className="text-xl font-extrabold">Próximos contatos</SheetTitle>
          <SheetDescription className="sr-only">Futuros contatos de todas as empresas</SheetDescription>
        </SheetHeader>
        <div className="space-y-5 px-5 py-4">
          {GRUPOS.map((g) => {
            const itens = l[g.k];
            if (!itens.length) return null;
            return (
              <section key={g.k}>
                <h3 className={cn("mb-2 text-xs font-bold uppercase tracking-wider", g.cor)}>
                  {g.titulo} · {itens.length}
                </h3>
                <ul className="space-y-2">{itens.map((i) => linha(i, g.selo))}</ul>
              </section>
            );
          })}
          {l.atrasados.length + l.hoje.length + l.proximos.length === 0 && (
            <p className="text-sm text-muted-foreground">Nenhum contato agendado ainda.</p>
          )}
          {l.semAgendamento.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Sem nada agendado · {l.semAgendamento.length}
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {l.semAgendamento.map((s) => (
                  <button
                    key={s.clientId}
                    type="button"
                    onClick={() => onAbrirPendencia(s.clientId)}
                    className="rounded-lg border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground transition hover:border-primary hover:text-primary"
                  >
                    {s.clientName}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
