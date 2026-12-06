// "Criar campanha com o Vex": a conversa criativa (06/12/2026, pedido do Conrado).
//
// Igual ao chat: a pessoa joga fotos, vídeo, áudio e links, conta a ideia e pede o que quiser (uma campanha, um teste
// A/B/C, pergunta com opções, bastão...). O Vex responde e propõe as campanhas em cartões; a pessoa segue conversando
// para ajustar e, quando gostar, escolhe o público e cria os rascunhos. Nada dispara daqui.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  AudioLines,
  Check,
  FileSpreadsheet,
  GitBranch,
  Hand,
  Image as ImageIcon,
  Lightbulb,
  Link2,
  Loader2,
  MessageSquareText,
  Paperclip,
  Send,
  Sparkles,
  Tag,
  Video,
  X,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  LIMITE_MB,
  lerArquivo,
  tipoDoArquivo,
  type AnexoVex,
  type CampanhaVex,
  type MensagemVex,
  type PublicoVex,
} from "./vexApi";
import { DICAS_VEX, EXEMPLOS_VEX } from "./vexExemplos";

export interface RascunhoCriado {
  id: string;
  nome: string;
  pessoas: number;
}

export interface VexCriadorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tags: { nome: string; leads: number }[];
  planilhas: { id: string; nome: string; leads: number }[];
  chips?: { id: string; name: string }[];
  onConversar: (mensagens: MensagemVex[], anexos: AnexoVex[]) => Promise<{ resposta: string; campanhas: CampanhaVex[] }>;
  onCriar: (args: { campanhas: CampanhaVex[]; anexos: AnexoVex[]; publico: PublicoVex; porCampanha: number }) => Promise<RascunhoCriado[]>;
  onAbrirNaJornada: (rascunhoId: string) => void;
  /** Só para o harness: começa com uma conversa pronta. */
  inicial?: { mensagens?: MensagemVex[]; anexos?: AnexoVex[] };
}


const ICONE_ANEXO = { imagem: ImageIcon, video: Video, audio: AudioLines } as const;

let contadorAnexo = 0;
const novoIdAnexo = () => `a${++contadorAnexo}`;

export function VexCriador({ open, onOpenChange, tags, planilhas, chips = [], onConversar, onCriar, onAbrirNaJornada, inicial }: VexCriadorProps) {
  const [mensagens, setMensagens] = useState<MensagemVex[]>(inicial?.mensagens ?? []);
  const [anexos, setAnexos] = useState<AnexoVex[]>(inicial?.anexos ?? []);
  const [texto, setTexto] = useState("");
  const [pendentes, setPendentes] = useState<string[]>([]); // anexos ainda não enviados numa mensagem
  const [pensando, setPensando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [arrastando, setArrastando] = useState(false);
  const fimRef = useRef<HTMLDivElement>(null);
  const caixaRef = useRef<HTMLTextAreaElement>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (inicial?.anexos?.length) contadorAnexo = Math.max(contadorAnexo, inicial.anexos.length);
  }, [inicial]);
  useEffect(() => {
    fimRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [mensagens.length, pensando]);
  // A caixa cresce com o texto (exemplo longo cabe inteiro), até 160 px.
  useEffect(() => {
    const el = caixaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [texto]);

  const ultimaProposta = useMemo(() => {
    for (let i = mensagens.length - 1; i >= 0; i -= 1) if (mensagens[i].proposta?.length) return i;
    return -1;
  }, [mensagens]);

  const anexar = async (files: FileList | File[] | null) => {
    const lista = Array.from(files || []);
    if (!lista.length) return;
    setErro(null);
    const novos: AnexoVex[] = [];
    for (const f of lista.slice(0, 12)) {
      const tipo = tipoDoArquivo(f);
      if (!tipo) {
        setErro(`"${f.name}" não é foto, vídeo nem áudio.`);
        continue;
      }
      if (f.size > LIMITE_MB[tipo] * 1024 * 1024) {
        setErro(`"${f.name}" passa de ${LIMITE_MB[tipo]} MB.`);
        continue;
      }
      try {
        novos.push({ id: novoIdAnexo(), tipo, nome: f.name, tamanho: f.size, mime: f.type, dataUrl: await lerArquivo(f) });
      } catch (e) {
        setErro(e instanceof Error ? e.message : `Não consegui ler ${f.name}.`);
      }
    }
    if (novos.length) {
      setAnexos((a) => [...a, ...novos]);
      setPendentes((p) => [...p, ...novos.map((n) => n.id)]);
    }
  };

  const enviar = async (conteudo?: string) => {
    const t = (conteudo ?? texto).trim();
    if ((!t && !pendentes.length) || pensando) return;
    const nomes = anexos.filter((a) => pendentes.includes(a.id)).map((a) => a.nome);
    const fala: MensagemVex = { autor: "pessoa", texto: t || `Material: ${nomes.join(", ")}`, anexos: pendentes };
    const historico = [...mensagens, fala];
    setMensagens(historico);
    setTexto("");
    setPendentes([]);
    setPensando(true);
    setErro(null);
    try {
      const r = await onConversar(historico, anexos);
      setMensagens((m) => [...m, { autor: "vex", texto: r.resposta || "Pronto.", proposta: r.campanhas }]);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "O Vex não respondeu agora. Tente de novo.");
    } finally {
      setPensando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[92vh] w-[calc(100vw-16px)] max-w-5xl flex-col gap-0 overflow-hidden p-0"
        onDragOver={(e) => {
          e.preventDefault();
          setArrastando(true);
        }}
        onDragLeave={() => setArrastando(false)}
        onDrop={(e) => {
          e.preventDefault();
          setArrastando(false);
          void anexar(e.dataTransfer.files);
        }}
      >
        <div className="flex items-center gap-3 border-b border-border bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-3 text-white sm:px-6">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 font-bold">V</div>
          <div className="min-w-0">
            <DialogTitle className="text-base font-semibold text-white">Criar campanha com o Vex</DialogTitle>
            <DialogDescription className="truncate text-xs text-indigo-100">
              Joga o material e a ideia. O Vex cria; você ajusta conversando e dispara na Jornada.
            </DialogDescription>
          </div>
        </div>

        <div className="relative flex-1 overflow-y-auto bg-muted/20 px-3 py-4 sm:px-6">
          {arrastando && (
            <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-indigo-400 bg-indigo-50/80 text-sm font-medium text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-200">
              Solte as fotos, vídeos e áudios aqui
            </div>
          )}
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            <BolhaVex>
              <p>Oi! Me conta a ideia da campanha e joga aqui o que você tem: fotos, vídeo, áudio, o link da página.</p>
              <p className="mt-1.5">
                Posso montar uma campanha, um teste A/B/C, pergunta com opções, lembrete para quem não respondeu, passar para o time no meio da conversa… o que fizer sentido.
              </p>
              {mensagens.length === 0 && (
                <ul className="mt-2.5 space-y-1 text-xs text-muted-foreground">
                  {DICAS_VEX.map((d) => (
                    <li key={d} className="flex gap-1.5"><Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />{d}</li>
                  ))}
                </ul>
              )}
            </BolhaVex>

            {mensagens.length === 0 && (
              <div className="ml-9" aria-label="Exemplos de pedido">
                <p className="mb-2 text-xs font-semibold text-muted-foreground">Não sabe por onde começar? Toque num exemplo e troque o que está entre [colchetes]:</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {EXEMPLOS_VEX.map((ex) => (
                    <button
                      key={ex.titulo}
                      type="button"
                      onClick={() => {
                        setTexto(ex.pedido);
                        requestAnimationFrame(() => caixaRef.current?.focus());
                      }}
                      className="rounded-xl border border-border bg-background p-2.5 text-left shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/30"
                    >
                      <span className="block text-sm font-semibold">{ex.titulo}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{ex.quando}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mensagens.map((m, i) =>
              m.autor === "pessoa" ? (
                <BolhaPessoa key={i} texto={m.texto} anexos={anexos.filter((a) => m.anexos?.includes(a.id))} />
              ) : (
                <div key={i} className="flex flex-col gap-3">
                  <BolhaVex>
                    <p className="whitespace-pre-wrap">{m.texto}</p>
                  </BolhaVex>
                  {!!m.proposta?.length && (
                    <Proposta
                      campanhas={m.proposta}
                      anexos={anexos}
                      chips={chips}
                      ativa={i === ultimaProposta}
                      tags={tags}
                      planilhas={planilhas}
                      onCriar={(publico, porCampanha) => onCriar({ campanhas: m.proposta!, anexos, publico, porCampanha })}
                      onAbrirNaJornada={onAbrirNaJornada}
                    />
                  )}
                </div>
              )
            )}
            {pensando && (
              <BolhaVex>
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Criando…
                </span>
              </BolhaVex>
            )}
            {erro && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{erro}</p>}
            <div ref={fimRef} />
          </div>
        </div>

        <div className="border-t border-border bg-background px-3 py-3 sm:px-6">
          <div className="mx-auto max-w-3xl">
            {pendentes.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2" aria-label="Arquivos para enviar">
                {anexos
                  .filter((a) => pendentes.includes(a.id))
                  .map((a) => (
                    <MiniAnexo key={a.id} anexo={a} onTirar={() => { setPendentes((p) => p.filter((x) => x !== a.id)); setAnexos((l) => l.filter((x) => x.id !== a.id)); }} />
                  ))}
              </div>
            )}
            <div className="flex items-end gap-2 rounded-2xl border border-input bg-background p-2 focus-within:ring-2 focus-within:ring-indigo-400">
              <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Anexar fotos, vídeo ou áudio" onClick={() => arquivoRef.current?.click()}>
                <Paperclip className="h-5 w-5" />
              </Button>
              <Textarea
                ref={caixaRef}
                aria-label="Mensagem para o Vex"
                rows={1}
                value={texto}
                placeholder="Conte a ideia da campanha…"
                className="max-h-40 min-h-[40px] flex-1 resize-none border-0 bg-transparent p-2 text-sm shadow-none focus-visible:ring-0"
                onChange={(e) => setTexto(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void enviar();
                  }
                }}
              />
              <Button type="button" size="icon" aria-label="Enviar" disabled={pensando || (!texto.trim() && !pendentes.length)} className="shrink-0 rounded-xl bg-indigo-600 text-white hover:bg-indigo-500" onClick={() => void enviar()}>
                <Send className="h-4 w-4" />
              </Button>
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">Fotos até {LIMITE_MB.imagem} MB, vídeo até {LIMITE_MB.video} MB, áudio até {LIMITE_MB.audio} MB. Arraste para cá ou use o clipe.</p>
            <input
              ref={arquivoRef}
              type="file"
              multiple
              accept="image/*,video/mp4,video/*,audio/*,.ogg,.opus"
              className="hidden"
              onChange={(e) => {
                void anexar(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BolhaVex({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-600 to-violet-600 text-xs font-bold text-white">V</div>
      <div className="min-w-0 max-w-[90%] rounded-2xl rounded-tl-sm bg-background px-3.5 py-2.5 text-sm shadow-sm ring-1 ring-border">{children}</div>
    </div>
  );
}

function BolhaPessoa({ texto, anexos }: { texto: string; anexos: AnexoVex[] }) {
  return (
    <div className="flex flex-col items-end gap-1.5">
      {anexos.length > 0 && (
        <div className="flex max-w-[90%] flex-wrap justify-end gap-1.5">
          {anexos.map((a) => (
            <MiniAnexo key={a.id} anexo={a} />
          ))}
        </div>
      )}
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-indigo-600 px-3.5 py-2.5 text-sm text-white">{texto}</div>
    </div>
  );
}

function MiniAnexo({ anexo, onTirar }: { anexo: AnexoVex; onTirar?: () => void }) {
  const Icone = ICONE_ANEXO[anexo.tipo];
  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background py-1 pl-1 pr-2 text-xs shadow-sm">
      {anexo.tipo === "imagem" ? (
        <img src={anexo.dataUrl} alt="" className="h-8 w-8 rounded object-cover" />
      ) : (
        <span className="flex h-8 w-8 items-center justify-center rounded bg-indigo-50 text-indigo-600 dark:bg-indigo-950"><Icone className="h-4 w-4" /></span>
      )}
      <span className="max-w-[140px] truncate">{anexo.nome}</span>
      {onTirar && (
        <button type="button" aria-label={`Tirar ${anexo.nome}`} onClick={onTirar} className="text-muted-foreground hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function Proposta({
  campanhas,
  anexos,
  chips,
  ativa,
  tags,
  planilhas,
  onCriar,
  onAbrirNaJornada,
}: {
  campanhas: CampanhaVex[];
  anexos: AnexoVex[];
  chips: { id: string; name: string }[];
  ativa: boolean;
  tags: { nome: string; leads: number }[];
  planilhas: { id: string; nome: string; leads: number }[];
  onCriar: (publico: PublicoVex, porCampanha: number) => Promise<RascunhoCriado[]>;
  onAbrirNaJornada: (id: string) => void;
}) {
  const [origem, setOrigem] = useState<"tag" | "planilha">(tags.length ? "tag" : "planilha");
  const [tag, setTag] = useState(tags[0]?.nome || "");
  const [planilhaId, setPlanilhaId] = useState(planilhas[0]?.id || "");
  const [porCampanha, setPorCampanha] = useState(50);
  const [criando, setCriando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [criados, setCriados] = useState<RascunhoCriado[] | null>(null);
  const varias = campanhas.length > 1;
  const precisaQuantidade = origem === "tag" || varias;
  const publicoOk = origem === "tag" ? !!tag : !!planilhaId;

  const criar = async () => {
    setCriando(true);
    setErro(null);
    try {
      setCriados(await onCriar(origem === "tag" ? { origem: "tag", tag } : { origem: "planilha", planilhaId }, porCampanha));
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não consegui criar os rascunhos.");
    } finally {
      setCriando(false);
    }
  };

  return (
    <div className={cn("ml-9 flex flex-col gap-3", !ativa && "opacity-60")}>
      <div className={cn("grid gap-3", campanhas.length >= 3 ? "lg:grid-cols-3" : campanhas.length === 2 ? "md:grid-cols-2" : "")}>
        {campanhas.map((c, i) => (
          <CartaoCampanha key={`${c.nome}-${i}`} campanha={c} anexos={anexos} chips={chips} />
        ))}
      </div>

      {ativa && !criados && (
        <div className="rounded-2xl border border-indigo-200 bg-background p-3 shadow-sm dark:border-indigo-900 sm:p-4">
          <p className="text-sm font-semibold">Gostou? Escolha quem recebe e crie {varias ? `os ${campanhas.length} rascunhos` : "o rascunho"}.</p>
          {varias && <p className="mt-0.5 text-xs text-muted-foreground">Cada campanha vai para um grupo diferente de pessoas, para o teste ser justo.</p>}
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="flex rounded-lg border border-border p-0.5">
              <button type="button" disabled={!tags.length} onClick={() => setOrigem("tag")} className={cn("flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium disabled:opacity-40", origem === "tag" ? "bg-indigo-600 text-white" : "text-muted-foreground")}>
                <Tag className="h-3.5 w-3.5" /> Tag do Banco
              </button>
              <button type="button" disabled={!planilhas.length} onClick={() => setOrigem("planilha")} className={cn("flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium disabled:opacity-40", origem === "planilha" ? "bg-indigo-600 text-white" : "text-muted-foreground")}>
                <FileSpreadsheet className="h-3.5 w-3.5" /> Planilha
              </button>
            </div>
            {origem === "tag" ? (
              <select aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value)} className="h-9 min-w-0 max-w-full flex-1 rounded-md border border-input bg-background px-2 text-sm">
                {tags.map((t) => <option key={t.nome} value={t.nome}>{t.nome} · {t.leads.toLocaleString("pt-BR")} pessoas</option>)}
              </select>
            ) : (
              <select aria-label="Planilha" value={planilhaId} onChange={(e) => setPlanilhaId(e.target.value)} className="h-9 min-w-0 max-w-full flex-1 rounded-md border border-input bg-background px-2 text-sm">
                {planilhas.map((p) => <option key={p.id} value={p.id}>{p.nome} · {p.leads.toLocaleString("pt-BR")} pessoas</option>)}
              </select>
            )}
            {precisaQuantidade && (
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {varias ? "pessoas por campanha" : "pessoas"}
                <input aria-label="Pessoas por campanha" type="number" min={1} max={500} value={porCampanha} onChange={(e) => setPorCampanha(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} className="h-9 w-20 rounded-md border border-input bg-background px-2 text-sm text-foreground" />
              </label>
            )}
            <Button disabled={!publicoOk || criando} onClick={criar} className="bg-indigo-600 text-white hover:bg-indigo-500">
              {criando ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Sparkles className="mr-1.5 h-4 w-4" />}
              Criar {varias ? `${campanhas.length} rascunhos` : "rascunho"}
            </Button>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Sai como rascunho, sem chip de disparo. Na Jornada você revisa, escolhe o chip e dispara.</p>
          {erro && <p className="mt-2 text-xs text-red-600">{erro}</p>}
        </div>
      )}

      {criados && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-900 dark:bg-emerald-950/30 sm:p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-emerald-800 dark:text-emerald-200">
            <Check className="h-4 w-4" /> {criados.length > 1 ? `${criados.length} rascunhos criados` : "Rascunho criado"}. Nada foi enviado.
          </p>
          <ul className="mt-2 space-y-1.5">
            {criados.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background px-3 py-2 text-sm shadow-sm">
                <span className="min-w-0 truncate">{r.nome} <span className="text-muted-foreground">· {r.pessoas} pessoas</span></span>
                <Button size="sm" variant="outline" onClick={() => onAbrirNaJornada(r.id)}>
                  Abrir na Jornada <ArrowRight className="ml-1 h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function CartaoCampanha({ campanha, anexos, chips }: { campanha: CampanhaVex; anexos: AnexoVex[]; chips: { id: string; name: string }[] }) {
  const porId = new Map(anexos.map((a) => [a.id, a]));
  const opcoes = campanha.analyticsMeta.dispatchOptions || {};
  const bastao = opcoes.handoffEnabled ? (opcoes.handoffChipIds || []).map((id: string) => chips.find((c) => c.id === id)?.name || "chip") : [];
  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-border bg-background p-3 shadow-sm">
      <div className="flex items-start gap-2">
        {campanha.rotulo && <span className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md bg-indigo-600 px-1.5 text-xs font-bold text-white">{campanha.rotulo}</span>}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{campanha.nome}</p>
          {campanha.ideia && <p className="text-xs text-muted-foreground">{campanha.ideia}</p>}
        </div>
      </div>
      <ol className="mt-3 space-y-1.5">
        {campanha.analyticsMeta.sequence.map((s: any, i: number) => {
          const anexo = porId.get(campanha.anexosPorPasso[s.id]);
          const video = String(s.image?.type || anexo?.mime || "").startsWith("video/");
          const Icone = s.type === "link" ? Link2 : s.type === "audio" ? AudioLines : s.type === "image" ? (video ? Video : ImageIcon) : MessageSquareText;
          const quando = i === 0 ? "abre" : s.triggerMode === "after_reply" ? "depois da resposta" : null;
          return (
            <li key={s.id} className="text-xs">
              {quando && <p className="mb-0.5 text-[10px] font-medium uppercase tracking-wide text-indigo-600 dark:text-indigo-300">{quando}</p>}
              <div className="flex gap-1.5 rounded-lg bg-muted/50 px-2 py-1.5">
                <Icone className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600" />
                <div className="min-w-0">
                  {anexo?.tipo === "imagem" && <img src={anexo.dataUrl} alt="" className="mb-1 h-16 w-full max-w-[160px] rounded object-cover" />}
                  {anexo && anexo.tipo !== "imagem" && <p className="truncate font-medium">{anexo.nome}</p>}
                  {s.type === "link" && <p className="truncate font-medium text-indigo-700 dark:text-indigo-300">{s.linkUrl}</p>}
                  {s.text && <p className="line-clamp-4 whitespace-pre-wrap">{s.text}</p>}
                  {i === 0 && s.textVariants?.length > 0 && <p className="mt-0.5 text-[10px] text-muted-foreground">+ {s.textVariants.length} variações</p>}
                  {s.reply?.options?.length > 0 && (
                    <p className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                      <GitBranch className="h-3 w-3" />
                      {s.reply.options.map((o: any) => `${o.number} ${o.label} → ${o.goTo || (o.end === "close" ? "encerra" : "bastão")}`).join(" · ")}
                      {s.reply.timeout && ` · sem resposta em ${s.reply.timeout.days}d → ${s.reply.timeout.goTo || "encerra"}`}
                    </p>
                  )}
                  {s.then === "handoff" && <p className="mt-0.5 text-[10px] font-medium text-violet-700 dark:text-violet-300">depois: passa o bastão</p>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {bastao.length > 0 && (
        <p className="mt-2 flex items-center gap-1 text-[11px] text-violet-700 dark:text-violet-300">
          <Hand className="h-3.5 w-3.5" /> Bastão para {bastao.join(" e ")}{bastao.length > 1 ? " (alternando)" : ""}
        </p>
      )}
      {campanha.avisos?.map((a) => (
        <p key={a} className="mt-1.5 text-[11px] text-amber-700 dark:text-amber-300">{a}</p>
      ))}
    </div>
  );
}

/** Botão grande do topo de Campanhas. Substitui o "Criar com IA". */
export function VexCampaignButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/25 transition-all hover:from-indigo-500 hover:to-violet-500 active:scale-[0.98]"
    >
      <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-white/20 text-xs font-bold">V</span>
      Criar campanha com o Vex
    </button>
  );
}
