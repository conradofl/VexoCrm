// Seletor de empresas do topo do Vexo: busca, Recentes, grupos por operação (Vexo direto, GD parceria,
// Encerradas recolhido) e selos de chip desconectado e pessoas esperando. Cmd+K (Ctrl+K) abre de qualquer tela.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Building2, ChevronDown, ChevronRight, Check, Clock, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  gravarRecentes,
  lerRecentes,
  montarGrupos,
  nomeDaEmpresa,
  registrarRecente,
  textoSelos,
  type EmpresaDoSeletor,
  type SeloEmpresa,
} from "./regrasSeletor";

interface Props {
  empresas: EmpresaDoSeletor[];
  selecionadaId: string;
  onSelecionar: (id: string) => void;
  selos?: Record<string, SeloEmpresa>;
  carregando?: boolean;
  desabilitado?: boolean;
}

function Selos({ selo, compacto = false }: { selo?: SeloEmpresa; compacto?: boolean }) {
  if (!selo) return null;
  const textos = textoSelos(selo);
  if (!textos.length) return null;
  return (
    <span className="flex shrink-0 items-center gap-1" title={textos.join(" · ")}>
      {selo.chipsDesconectados > 0 && (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full bg-red-50 font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-300",
            compacto ? "px-1.5 text-[10px]" : "px-2 py-0.5 text-[11px]"
          )}
        >
          <i className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden />
          {selo.chipsDesconectados}
          <span className="sr-only">{textos[0]}</span>
        </span>
      )}
      {selo.esperando > 0 && (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full bg-orange-50 font-semibold text-orange-700 dark:bg-orange-500/15 dark:text-orange-300",
            compacto ? "px-1.5 text-[10px]" : "px-2 py-0.5 text-[11px]"
          )}
        >
          <i className="h-1.5 w-1.5 rounded-full bg-orange-500" aria-hidden />
          {selo.esperando}
          <span className="sr-only">{textos[textos.length - 1]}</span>
        </span>
      )}
    </span>
  );
}

export function SeletorEmpresas({ empresas, selecionadaId, onSelecionar, selos = {}, carregando = false, desabilitado = false }: Props) {
  const [aberto, setAberto] = useState(false);
  const [busca, setBusca] = useState("");
  const [recentes, setRecentes] = useState<string[]>(() => (typeof window === "undefined" ? [] : lerRecentes()));
  const [encerradasAbertas, setEncerradasAbertas] = useState(false);
  const [ativo, setAtivo] = useState(0);
  const listaRef = useRef<HTMLDivElement>(null);

  // Cmd+K / Ctrl+K abre o seletor de qualquer tela.
  useEffect(() => {
    if (desabilitado) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setAberto((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [desabilitado]);

  useEffect(() => {
    if (!aberto) {
      setBusca("");
      setAtivo(0);
    }
  }, [aberto]);

  const grupos = useMemo(() => montarGrupos(empresas, { busca, recentes }), [empresas, busca, recentes]);
  const buscando = busca.trim().length > 0;

  // Ordem de navegação pelo teclado: o que está visível, na ordem da tela.
  const navegaveis = useMemo(() => {
    const out: Array<{ grupo: string; empresa: EmpresaDoSeletor }> = [];
    for (const g of grupos) {
      if (g.key === "encerradas" && !encerradasAbertas && !buscando) continue;
      for (const e of g.empresas) out.push({ grupo: g.key, empresa: e });
    }
    return out;
  }, [grupos, encerradasAbertas, buscando]);

  useEffect(() => setAtivo(0), [busca]);

  const escolher = useCallback(
    (id: string) => {
      const proximos = registrarRecente(recentes, id);
      setRecentes(proximos);
      gravarRecentes(proximos);
      onSelecionar(id);
      setAberto(false);
    },
    [onSelecionar, recentes]
  );

  const onTeclaBusca = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((i) => Math.min(i + 1, Math.max(navegaveis.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      const alvo = navegaveis[ativo];
      if (alvo) {
        e.preventDefault();
        escolher(alvo.empresa.id);
      }
    }
  };

  useEffect(() => {
    const el = listaRef.current?.querySelector<HTMLElement>('[data-ativo="true"]');
    el?.scrollIntoView?.({ block: "nearest" });
  }, [ativo]);

  const selecionada = empresas.find((e) => e.id === selecionadaId);
  const total = empresas.length;
  let indice = -1;

  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={desabilitado}
          data-testid="seletor-empresas"
          aria-label="Trocar de empresa"
          className="flex h-9 min-w-[180px] max-w-[300px] items-center gap-2 rounded-lg border border-slate-200 bg-white/85 px-2.5 text-left text-sm shadow-[0_10px_20px_rgba(15,23,42,0.06)] transition hover:bg-white disabled:opacity-60 dark:border-white/10 dark:bg-white/[0.04] dark:hover:bg-white/[0.07] sm:min-w-[240px]"
        >
          <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {(selecionada && nomeDaEmpresa(selecionada)) || (carregando ? "Carregando empresas" : "Selecionar empresa")}
          </span>
          <Selos selo={selos[selecionadaId]} compacto />
          <kbd className="hidden shrink-0 rounded border border-border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground sm:inline">⌘K</kbd>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-[min(360px,calc(100vw-24px))] p-0" data-testid="seletor-empresas-painel">
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            autoFocus
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            onKeyDown={onTeclaBusca}
            placeholder={`Buscar entre ${total} empresas`}
            aria-label="Buscar empresa"
            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>

        <div ref={listaRef} className="max-h-[min(640px,calc(100vh-150px))] overflow-y-auto py-1.5" role="listbox" aria-label="Empresas">
          {navegaveis.length === 0 && (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">Nenhuma empresa com “{busca.trim()}”.</p>
          )}

          {grupos.map((g) => {
            const recolhido = g.key === "encerradas" && !encerradasAbertas && !buscando;
            if (buscando && g.empresas.length === 0) return null;
            if (g.key !== "encerradas" && g.empresas.length === 0) return null;
            return (
              <div key={g.key} className="px-1.5 pb-1" data-testid={`seletor-grupo-${g.key}`}>
                {g.key === "encerradas" ? (
                  <button
                    type="button"
                    onClick={() => setEncerradasAbertas((v) => !v)}
                    aria-expanded={!recolhido}
                    className="flex w-full items-center gap-1 rounded-md px-2 pb-1 pt-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
                  >
                    {recolhido ? <ChevronRight className="h-3 w-3" aria-hidden /> : <ChevronDown className="h-3 w-3" aria-hidden />}
                    {g.titulo}
                    <span className="ml-auto font-normal normal-case tracking-normal">{g.empresas.length}</span>
                  </button>
                ) : (
                  <p className="flex items-center gap-1 px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {g.key === "recentes" && <Clock className="h-3 w-3" aria-hidden />}
                    {g.titulo}
                    {g.key !== "recentes" && <span className="ml-auto font-normal normal-case tracking-normal">{g.empresas.length}</span>}
                  </p>
                )}

                {!recolhido && g.key === "encerradas" && g.empresas.length === 0 && (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">Nenhuma empresa encerrada.</p>
                )}

                {!recolhido &&
                  g.empresas.map((e) => {
                    indice += 1;
                    const meuIndice = indice;
                    const eAtivo = meuIndice === ativo;
                    const eSelecionada = e.id === selecionadaId;
                    return (
                      <button
                        key={`${g.key}-${e.id}`}
                        type="button"
                        role="option"
                        aria-selected={eSelecionada}
                        data-ativo={eAtivo}
                        data-testid={`seletor-empresa-${g.key}-${e.id}`}
                        onMouseEnter={() => setAtivo(meuIndice)}
                        onClick={() => escolher(e.id)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                          eAtivo ? "bg-accent text-accent-foreground" : "text-foreground",
                          g.key === "encerradas" && "text-muted-foreground"
                        )}
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-bold text-muted-foreground">
                          {nomeDaEmpresa(e).charAt(0).toUpperCase()}
                        </span>
                        <span className={cn("min-w-0 flex-1 truncate", eSelecionada && "font-semibold")}>{nomeDaEmpresa(e)}</span>
                        <Selos selo={selos[e.id]} />
                        <Check className={cn("h-4 w-4 shrink-0 text-primary", eSelecionada ? "opacity-100" : "opacity-0")} aria-hidden />
                      </button>
                    );
                  })}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-3 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1"><i className="h-1.5 w-1.5 rounded-full bg-red-500" />chip desconectado</span>
          <span className="inline-flex items-center gap-1"><i className="h-1.5 w-1.5 rounded-full bg-orange-500" />esperando resposta</span>
          <span className="ml-auto hidden sm:inline">↑↓ e Enter</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
