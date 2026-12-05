// "Criar campanha com o Vex" dentro do Vexo (desenho para aprovação, 05/12/2026).
//
// Pedido do Conrado: o usuário sobe imagem, vídeo, áudio e o link da página, diz o público e o formato, e o Vex monta
// a campanha. O resultado é SEMPRE um rascunho que abre na Jornada: o Vex nunca dispara, quem dispara é o usuário.
// Quatro passos curtos: (1) o que vende + link, (2) materiais, (3) público, (4) formato.
import { useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Check,
  FileSpreadsheet,
  Image as ImageIcon,
  Link2,
  Loader2,
  MessageCircle,
  ListChecks,
  Sparkles,
  Tag,
  Upload,
  Video,
  X,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export type VexFormato = "conversa" | "pergunta" | "convite";
export type VexMaterial = { tipo: "imagem" | "video" | "audio"; nome: string; tamanho: number };
export type VexPublico = { origem: "tag"; tag: string; quantidade: number } | { origem: "planilha"; planilhaId: string };

export interface VexPedido {
  oferta: string;
  link: string;
  materiais: VexMaterial[];
  publico: VexPublico | null;
  formato: VexFormato | null;
}

export interface VexRascunho {
  id: string;
  nome: string;
  abertura: string;
  variacoes: number;
  depoisDaResposta: string[];
  pessoas: number;
}

export interface VexCampaignWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tags: { nome: string; leads: number }[];
  planilhas: { id: string; nome: string; leads: number }[];
  /** Monta o rascunho no servidor. Nunca dispara. */
  onMontar: (pedido: VexPedido) => Promise<VexRascunho>;
  onAbrirNaJornada: (rascunhoId: string) => void;
  /** Passo de materiais (imagem, vídeo, áudio). Desligado na fase 1: só texto e link. */
  comMateriais?: boolean;
  /** Só para o harness de desenho: abre direto num passo, com o pedido preenchido. */
  inicial?: { passo?: number; pedido?: Partial<VexPedido>; rascunho?: VexRascunho | null };
}

type ChavePasso = "oferta" | "materiais" | "publico" | "formato";
const TODOS_OS_PASSOS: { chave: ChavePasso; titulo: string }[] = [
  { chave: "oferta", titulo: "O que você vende" },
  { chave: "materiais", titulo: "Materiais" },
  { chave: "publico", titulo: "Público" },
  { chave: "formato", titulo: "Formato" },
];

const LIMITE = { imagem: 5, video: 16, audio: 5 } as const; // MB
const QUANT_PADRAO = 50;
const QUANT_MAX = 200;

const FORMATOS: { id: VexFormato; titulo: string; texto: string; fluxo: string[]; recomendado?: boolean }[] = [
  {
    id: "conversa",
    titulo: "Conversa",
    texto: "Abre com uma frase curta. Quando a pessoa responde, chegam a oferta e os materiais.",
    fluxo: ["Oi! Posso te mostrar uma novidade?", "Pessoa responde", "Oferta + foto, vídeo, áudio + link"],
    recomendado: true,
  },
  {
    id: "pergunta",
    titulo: "Pergunta com opções",
    texto: "Abre com uma pergunta de 1 Sim / 2 Não. Cada resposta segue um caminho na Jornada.",
    fluxo: ["Quer saber mais?  1 Sim  2 Não", "Respondeu 1", "Oferta + materiais · Não: encerra"],
  },
  {
    id: "convite",
    titulo: "Convite para a página",
    texto: "Abre com um convite curto. Quando a pessoa responde, recebe uma frase e o link da página.",
    fluxo: ["Separei uma coisa para você", "Pessoa responde", "Uma frase + link da página"],
  },
];

const formatarMb = (bytes: number) => `${(bytes / 1024 / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;

export function VexCampaignWizard({ open, onOpenChange, tags, planilhas, onMontar, onAbrirNaJornada, comMateriais = true, inicial }: VexCampaignWizardProps) {
  const PASSOS = useMemo(() => TODOS_OS_PASSOS.filter((p) => comMateriais || p.chave !== "materiais"), [comMateriais]);
  const [passo, setPasso] = useState(Math.min(inicial?.passo ?? 0, PASSOS.length - 1));
  const chave = PASSOS[passo]?.chave ?? "oferta";
  const ultimo = passo === PASSOS.length - 1;
  const [pedido, setPedido] = useState<VexPedido>({
    oferta: "",
    link: "",
    materiais: [],
    publico: null,
    formato: "conversa",
    ...inicial?.pedido,
  });
  const [montando, setMontando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [rascunho, setRascunho] = useState<VexRascunho | null>(inicial?.rascunho ?? null);

  const linkValido = !pedido.link.trim() || /^https?:\/\/\S+\.\S+/i.test(pedido.link.trim());
  const podeSeguir = useMemo(() => {
    if (chave === "oferta") return pedido.oferta.trim().length >= 10 && linkValido;
    if (chave === "materiais") return true; // materiais são opcionais
    if (chave === "publico") {
      const pub = pedido.publico;
      return !!pub && (pub.origem === "tag" ? !!pub.tag : !!pub.planilhaId);
    }
    if (chave === "formato") return !!pedido.formato && (pedido.formato !== "convite" || !!pedido.link.trim());
    return false;
  }, [chave, pedido, linkValido]);

  const montar = async () => {
    setMontando(true);
    setErro(null);
    try {
      setRascunho(await onMontar(pedido));
    } catch (e) {
      setErro(e instanceof Error ? e.message : "O Vex não conseguiu montar agora. Tente de novo.");
    } finally {
      setMontando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] w-[calc(100vw-24px)] max-w-3xl flex-col gap-0 overflow-hidden p-0">
        <div className="border-b border-border bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-4 text-white sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-lg font-bold">V</div>
            <div className="min-w-0">
              <DialogTitle className="text-base font-semibold text-white sm:text-lg">Criar campanha com o Vex</DialogTitle>
              <DialogDescription className="text-xs text-indigo-100 sm:text-sm">
                Você conta, o Vex monta. Sai como rascunho: nada é enviado sem você.
              </DialogDescription>
            </div>
          </div>
          {!rascunho && (
            <ol className={cn("mt-4 grid gap-1.5", PASSOS.length === 4 ? "grid-cols-4" : "grid-cols-3")} aria-label="Passos">
              {PASSOS.map((p, i) => (
                <li key={p.titulo} className="min-w-0">
                  <div className={cn("h-1.5 rounded-full", i <= passo ? "bg-white" : "bg-white/25")} />
                  <span className={cn("mt-1.5 block truncate text-[11px] sm:text-xs", i === passo ? "font-semibold text-white" : "text-indigo-100")}>
                    {i + 1}. {p.titulo}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {rascunho ? (
            <Pronto rascunho={rascunho} />
          ) : montando ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
              <p className="text-sm font-medium">O Vex está escrevendo a campanha…</p>
              <p className="max-w-sm text-xs text-muted-foreground">Abertura curta com 12 variações, conteúdo para depois da resposta e o link no passo certo.</p>
            </div>
          ) : chave === "oferta" ? (
            <PassoOferta pedido={pedido} setPedido={setPedido} linkValido={linkValido} />
          ) : chave === "materiais" ? (
            <PassoMateriais pedido={pedido} setPedido={setPedido} />
          ) : chave === "publico" ? (
            <PassoPublico pedido={pedido} setPedido={setPedido} tags={tags} planilhas={planilhas} />
          ) : (
            <PassoFormato pedido={pedido} setPedido={setPedido} />
          )}
          {erro && <p className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{erro}</p>}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border bg-muted/30 px-5 py-3 sm:px-6">
          {rascunho ? (
            <>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Fechar</Button>
              <Button className="bg-indigo-600 text-white hover:bg-indigo-500" onClick={() => onAbrirNaJornada(rascunho.id)}>
                Abrir na Jornada <ArrowRight className="ml-1.5 h-4 w-4" />
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={montando} onClick={() => (passo === 0 ? onOpenChange(false) : setPasso(passo - 1))}>
                {passo === 0 ? "Cancelar" : (<><ArrowLeft className="mr-1.5 h-4 w-4" />Voltar</>)}
              </Button>
              {!ultimo ? (
                <Button disabled={!podeSeguir} className="bg-indigo-600 text-white hover:bg-indigo-500" onClick={() => setPasso(passo + 1)}>
                  {chave === "materiais" && pedido.materiais.length === 0 ? "Pular" : "Continuar"} <ArrowRight className="ml-1.5 h-4 w-4" />
                </Button>
              ) : (
                <Button disabled={!podeSeguir || montando} className="bg-indigo-600 text-white hover:bg-indigo-500" onClick={montar}>
                  <Sparkles className="mr-1.5 h-4 w-4" /> Montar rascunho
                </Button>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type SetPedido = React.Dispatch<React.SetStateAction<VexPedido>>;

function Pergunta({ titulo, ajuda }: { titulo: string; ajuda: string }) {
  return (
    <div className="mb-4">
      <h3 className="text-base font-semibold">{titulo}</h3>
      <p className="mt-0.5 text-sm text-muted-foreground">{ajuda}</p>
    </div>
  );
}

function PassoOferta({ pedido, setPedido, linkValido }: { pedido: VexPedido; setPedido: SetPedido; linkValido: boolean }) {
  return (
    <div>
      <Pergunta titulo="O que você quer vender nesta campanha?" ajuda="Escreva do seu jeito, como explicaria para um cliente. O Vex transforma em mensagens." />
      <Label htmlFor="vex-oferta" className="text-xs font-medium">Produto e oferta</Label>
      <Textarea
        id="vex-oferta"
        rows={4}
        className="mt-1.5 text-sm"
        placeholder="Ex.: Fitas de LED para loja e casa. Esta semana 15% de desconto e frete grátis acima de R$ 300."
        value={pedido.oferta}
        onChange={(e) => setPedido((p) => ({ ...p, oferta: e.target.value }))}
      />
      <Label htmlFor="vex-link" className="mt-4 block text-xs font-medium">Link da sua página <span className="font-normal text-muted-foreground">(opcional)</span></Label>
      <div className="relative mt-1.5">
        <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="vex-link"
          className={cn("pl-9 text-sm", !linkValido && "border-red-400 focus-visible:ring-red-400")}
          placeholder="https://sualoja.com.br/oferta"
          value={pedido.link}
          onChange={(e) => setPedido((p) => ({ ...p, link: e.target.value }))}
        />
      </div>
      {!linkValido && <p className="mt-1 text-xs text-red-600">Cole o endereço completo, começando com https://</p>}
      <p className="mt-2 text-xs text-muted-foreground">O link nunca vai na primeira mensagem: ele chega depois que a pessoa responder.</p>
    </div>
  );
}

function PassoMateriais({ pedido, setPedido }: { pedido: VexPedido; setPedido: SetPedido }) {
  const tipos = [
    { tipo: "imagem" as const, titulo: "Imagem", icone: ImageIcon, aceita: "image/*", dica: `JPG ou PNG, até ${LIMITE.imagem} MB` },
    { tipo: "video" as const, titulo: "Vídeo", icone: Video, aceita: "video/mp4", dica: `MP4, até ${LIMITE.video} MB` },
    { tipo: "audio" as const, titulo: "Áudio", icone: AudioLines, aceita: "audio/*", dica: `Recado de voz, até ${LIMITE.audio} MB` },
  ];
  return (
    <div>
      <Pergunta titulo="Tem foto, vídeo ou áudio para mandar?" ajuda="Opcional. Eles saem depois que a pessoa responder: a primeira mensagem é sempre só texto, para proteger o seu chip." />
      <div className="grid gap-3 sm:grid-cols-3">
        {tipos.map((t) => {
          const lista = pedido.materiais.filter((m) => m.tipo === t.tipo);
          return <CaixaUpload key={t.tipo} {...t} itens={lista} setPedido={setPedido} />;
        })}
      </div>
    </div>
  );
}

function CaixaUpload({
  tipo, titulo, icone: Icone, aceita, dica, itens, setPedido,
}: { tipo: VexMaterial["tipo"]; titulo: string; icone: typeof ImageIcon; aceita: string; dica: string; itens: VexMaterial[]; setPedido: SetPedido }) {
  const ref = useRef<HTMLInputElement>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const escolher = (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    if (f.size > LIMITE[tipo] * 1024 * 1024) {
      setAviso(`Passa de ${LIMITE[tipo]} MB`);
      return;
    }
    setAviso(null);
    setPedido((p) => ({ ...p, materiais: [...p.materiais.filter((m) => m.tipo !== tipo), { tipo, nome: f.name, tamanho: f.size }] }));
  };
  const item = itens[0];
  return (
    <div className={cn("flex min-h-[150px] flex-col rounded-xl border-2 border-dashed p-3 transition-colors", item ? "border-indigo-300 bg-indigo-50/60 dark:border-indigo-800 dark:bg-indigo-950/30" : "border-border hover:border-indigo-300")}>
      <div className="flex items-center gap-2 text-sm font-semibold"><Icone className="h-4 w-4 text-indigo-600" />{titulo}</div>
      {item ? (
        <div className="mt-auto flex items-center gap-2 rounded-lg bg-white px-2.5 py-2 text-xs shadow-sm dark:bg-slate-900">
          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span className="min-w-0 flex-1 truncate">{item.nome}</span>
          <span className="shrink-0 text-muted-foreground">{formatarMb(item.tamanho)}</span>
          <button type="button" aria-label={`Tirar ${titulo.toLowerCase()}`} className="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => setPedido((p) => ({ ...p, materiais: p.materiais.filter((m) => m.tipo !== tipo) }))}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => ref.current?.click()} className="mt-auto flex flex-col items-center gap-1 rounded-lg py-3 text-center text-xs text-muted-foreground hover:text-foreground">
          <Upload className="h-5 w-5" />
          <span className="font-medium">Escolher arquivo</span>
          <span>{dica}</span>
        </button>
      )}
      {aviso && <p className="mt-1 text-[11px] text-red-600">{aviso}</p>}
      <input ref={ref} type="file" accept={aceita} className="hidden" onChange={(e) => escolher(e.target.files)} />
    </div>
  );
}

function PassoPublico({ pedido, setPedido, tags, planilhas }: { pedido: VexPedido; setPedido: SetPedido; tags: VexCampaignWizardProps["tags"]; planilhas: VexCampaignWizardProps["planilhas"] }) {
  const pub = pedido.publico;
  const porTag = pub?.origem === "tag";
  const porPlanilha = pub?.origem === "planilha";
  const tagAtual = porTag ? tags.find((t) => t.nome === pub.tag) : null;
  const quantidade = porTag ? pub.quantidade : QUANT_PADRAO;
  return (
    <div>
      <Pergunta titulo="Para quem vai a campanha?" ajuda="Escolha uma tag do Banco de Dados ou uma planilha que você já subiu." />
      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          disabled={tags.length === 0}
          onClick={() => setPedido((p) => ({ ...p, publico: { origem: "tag", tag: tags[0]?.nome || "", quantidade: Math.min(QUANT_PADRAO, tags[0]?.leads || QUANT_PADRAO) } }))}
          className={cn("rounded-xl border-2 p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50", porTag ? "border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30" : "border-border hover:border-indigo-300")}
        >
          <div className="flex items-center gap-2 text-sm font-semibold"><Tag className="h-4 w-4 text-indigo-600" />Uma tag do Banco</div>
          <p className="mt-1 text-xs text-muted-foreground">{tags.length ? "O Vex separa as pessoas da tag num lote novo." : "Nenhuma tag com pessoas no Banco ainda."}</p>
        </button>
        <button
          type="button"
          disabled={planilhas.length === 0}
          onClick={() => setPedido((p) => ({ ...p, publico: { origem: "planilha", planilhaId: planilhas[0]?.id || "" } }))}
          className={cn("rounded-xl border-2 p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50", porPlanilha ? "border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30" : "border-border hover:border-indigo-300")}
        >
          <div className="flex items-center gap-2 text-sm font-semibold"><FileSpreadsheet className="h-4 w-4 text-indigo-600" />Uma planilha que já subi</div>
          <p className="mt-1 text-xs text-muted-foreground">{planilhas.length ? "Usa a lista inteira, como ela está." : "Nenhuma planilha subida ainda."}</p>
        </button>
      </div>

      {porTag && (
        <div className="mt-4 space-y-4 rounded-xl border border-border p-4">
          <div>
            <Label htmlFor="vex-tag" className="text-xs font-medium">Tag</Label>
            <select
              id="vex-tag"
              className="mt-1.5 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={pub.tag}
              onChange={(e) => setPedido((p) => ({ ...p, publico: { origem: "tag", tag: e.target.value, quantidade } }))}
            >
              {tags.map((t) => <option key={t.nome} value={t.nome}>{t.nome} · {t.leads.toLocaleString("pt-BR")} pessoas</option>)}
            </select>
          </div>
          <div>
            <div className="flex items-baseline justify-between">
              <Label htmlFor="vex-quantidade" className="text-xs font-medium">Quantas pessoas neste lote</Label>
              <span className="text-sm font-semibold tabular-nums">{quantidade}</span>
            </div>
            <input
              id="vex-quantidade"
              type="range"
              min={10}
              max={Math.min(QUANT_MAX, tagAtual?.leads || QUANT_MAX)}
              step={10}
              value={quantidade}
              onChange={(e) => setPedido((p) => ({ ...p, publico: { origem: "tag", tag: pub.tag, quantidade: Number(e.target.value) } }))}
              className="mt-2 w-full accent-indigo-600"
            />
            <p className="mt-1 text-xs text-muted-foreground">Até {QUANT_MAX} por campanha. Chip novo aguenta cerca de 50 por dia.</p>
          </div>
        </div>
      )}
      {porPlanilha && (
        <div className="mt-4 rounded-xl border border-border p-4">
          <Label htmlFor="vex-planilha" className="text-xs font-medium">Planilha</Label>
          <select
            id="vex-planilha"
            className="mt-1.5 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={pub.planilhaId}
            onChange={(e) => setPedido((p) => ({ ...p, publico: { origem: "planilha", planilhaId: e.target.value } }))}
          >
            {planilhas.map((pl) => <option key={pl.id} value={pl.id}>{pl.nome} · {pl.leads.toLocaleString("pt-BR")} pessoas</option>)}
          </select>
        </div>
      )}
    </div>
  );
}

function PassoFormato({ pedido, setPedido }: { pedido: VexPedido; setPedido: SetPedido }) {
  return (
    <div>
      <Pergunta titulo="Como a conversa deve andar?" ajuda="Em todos, a primeira mensagem é curta e só texto. Você pode mudar tudo depois na Jornada." />
      <div className="grid gap-3">
        {FORMATOS.map((f) => {
          const ativo = pedido.formato === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setPedido((p) => ({ ...p, formato: f.id }))}
              className={cn("rounded-xl border-2 p-3 text-left transition-colors sm:p-4", ativo ? "border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30" : "border-border hover:border-indigo-300")}
            >
              <div className="flex items-center gap-2">
                <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2", ativo ? "border-indigo-600" : "border-muted-foreground/40")}>
                  {ativo && <span className="h-2 w-2 rounded-full bg-indigo-600" />}
                </span>
                <span className="text-sm font-semibold">{f.titulo}</span>
                {f.recomendado && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">Recomendado</span>}
              </div>
              <p className="mt-1 pl-6 text-xs text-muted-foreground">{f.texto}</p>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-6 text-[11px]">
                {f.fluxo.map((etapa, i) => (
                  <span key={etapa} className="flex items-center gap-1.5">
                    <span className={cn("rounded-full px-2 py-0.5", i === 1 ? "bg-muted text-muted-foreground" : "bg-white text-foreground shadow-sm dark:bg-slate-800")}>{etapa}</span>
                    {i < f.fluxo.length - 1 && <ArrowRight className="h-3 w-3 text-muted-foreground" />}
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </div>
      {pedido.formato === "convite" && !pedido.link.trim() && (
        <p className="mt-3 text-xs text-red-600">Convite para a página precisa do link: volte ao primeiro passo e cole o endereço.</p>
      )}
      <p className="mt-4 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
        <MessageCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        O Vex monta só o rascunho. Nada sai até você abrir na Jornada, escolher o chip e clicar em Disparar.
      </p>
    </div>
  );
}

function Pronto({ rascunho }: { rascunho: VexRascunho }) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"><Check className="h-4 w-4" /></span>
        <h3 className="text-base font-semibold">Rascunho pronto: {rascunho.nome}</h3>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{rascunho.pessoas} pessoas · nada foi enviado ainda.</p>

      <div className="mt-4 rounded-xl bg-[#e9e3da] p-3 dark:bg-slate-800 sm:p-4">
        <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-600 dark:text-slate-300">Primeira mensagem</p>
        <div className="max-w-[85%] rounded-lg rounded-tl-none bg-white px-3 py-2 text-sm shadow-sm dark:bg-slate-900">{rascunho.abertura}</div>
        <p className="mt-2 text-[11px] text-slate-600 dark:text-slate-300">+ {rascunho.variacoes} jeitos diferentes de dizer a mesma coisa, sorteados por pessoa.</p>
        <p className="mb-2 mt-4 text-[11px] font-medium uppercase tracking-wide text-slate-600 dark:text-slate-300">Quando a pessoa responder</p>
        <div className="space-y-1.5">
          {rascunho.depoisDaResposta.map((m) => (
            <div key={m} className="max-w-[85%] rounded-lg rounded-tl-none bg-white px-3 py-2 text-sm shadow-sm dark:bg-slate-900">{m}</div>
          ))}
        </div>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">Na Jornada você revisa cada mensagem, escolhe o chip e decide quando disparar.</p>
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
