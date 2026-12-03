import { useRef, useState, type ChangeEvent, type RefObject } from "react";
import { ArrowDown, ArrowUp, ImagePlus, Info, Link2, Mic, Plus, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { EmojiPicker } from "./EmojiPicker";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { CampaignSequenceStep } from "@/hooks/useCampanhas";
import type { StepActionButton } from "@/lib/leadImports/spreadsheet";
import { branchProblem, routeOf, stepSummary, type BranchRoute } from "@/lib/journey";

type SequenceStep = CampaignSequenceStep & { buttons?: StepActionButton[] };

// Cor e rótulo do cartão do passo. O RÓTULO segue o TIPO escolhido (texto, imagem, link) — até 26/11/2026 seguia a
// POSIÇÃO: o passo 3 aparecia sempre como "MÍDIA / IMAGEM" (mesmo sendo texto), o 1 como "DISPARO INICIAL" e o 2 como
// "PÓS-RESPOSTA", e parecia que o tipo estava "chumbado". O tipo enviado sempre foi o escolhido; só o rótulo mentia.
// A cor do passo de texto continua variando pela posição, para distinguir um do outro.
const ESTILO_POR_COR = {
  blue: {
    container: "border-l-4 border-l-blue-600 dark:border-l-blue-400 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-xl shadow-xs",
    badge: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/80 dark:text-blue-300 dark:border-blue-800/70 border font-bold text-[10px] tracking-wide",
    marker: "bg-blue-600 text-white dark:bg-blue-500",
  },
  emerald: {
    container: "border-l-4 border-l-emerald-600 dark:border-l-emerald-400 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-xl shadow-xs",
    badge: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/80 dark:text-emerald-300 dark:border-emerald-800/70 border font-bold text-[10px] tracking-wide",
    marker: "bg-emerald-600 text-white dark:bg-emerald-500",
  },
  purple: {
    container: "border-l-4 border-l-purple-600 dark:border-l-purple-400 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-xl shadow-xs",
    badge: "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/80 dark:text-purple-300 dark:border-purple-800/70 border font-bold text-[10px] tracking-wide",
    marker: "bg-purple-600 text-white dark:bg-purple-500",
  },
  rose: {
    container: "border-l-4 border-l-rose-600 dark:border-l-rose-400 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-xl shadow-xs",
    badge: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/80 dark:text-rose-300 dark:border-rose-800/70 border font-bold text-[10px] tracking-wide",
    marker: "bg-rose-600 text-white dark:bg-rose-500",
  },
  amber: {
    container: "border-l-4 border-l-amber-500 dark:border-l-amber-400 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-xl shadow-xs",
    badge: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/80 dark:text-amber-300 dark:border-amber-800/70 border font-bold text-[10px] tracking-wide",
    marker: "bg-amber-500 text-white dark:bg-amber-400 dark:text-slate-950",
  },
  cyan: {
    container: "border-l-4 border-l-cyan-600 dark:border-l-cyan-400 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-xl shadow-xs",
    badge: "bg-cyan-50 text-cyan-700 dark:bg-cyan-950/80 dark:text-cyan-300 font-semibold text-xs border border-cyan-200 dark:border-cyan-800/70",
    marker: "bg-cyan-600 text-white dark:bg-cyan-500",
  },
} as const;

export function getStepChromaticStyle(order: number, type: "text" | "image" | "link" | "audio") {
  if (type === "audio") return { ...ESTILO_POR_COR.purple, badgeText: `🎙️ PASSO ${order} · ÁUDIO` };
  if (type === "link") return { ...ESTILO_POR_COR.cyan, badgeText: `🔗 PASSO ${order} · LINK / PÁGINA` };
  if (type === "image") return { ...ESTILO_POR_COR.amber, badgeText: `🖼️ PASSO ${order} · MÍDIA / IMAGEM` };
  const cor = order === 1 ? "blue" : order === 2 ? "emerald" : order % 2 === 0 ? "purple" : "rose";
  return { ...ESTILO_POR_COR[cor], badgeText: `💬 PASSO ${order} · TEXTO` };
}

const VARIAVEIS_DO_LINK = ["{{nome}}", "{{primeiro_nome}}", "{{telefone}}"];
const VARIAVEIS_DA_MENSAGEM = [...VARIAVEIS_DO_LINK, "{{scheduling_link}}"];

interface MessageSequenceStepProps {
  sequenceImageInputRef: RefObject<HTMLInputElement>;
  onSequenceImageChange: (event: ChangeEvent<HTMLInputElement>) => void;
  campaignSequence: SequenceStep[];
  updateCampaignStep: (stepId: string, patch: Partial<SequenceStep>) => void;
  moveCampaignStep: (stepId: string, direction: -1 | 1) => void;
  removeCampaignStep: (stepId: string) => void;
  addCampaignStep: (type: "text" | "image" | "link" | "audio") => void;
  onSelectImageStep: (stepId: string) => void;
  isGeneratingVariants: boolean;
  onGenerateVariants: (stepId: string, baseText: string) => void;
  variantCount: number;
  onVariantCountChange: (value: number | null) => void;
  suggestedVariantCount: number;
  dailyQuota: number;
  minVariantCount: number;
  maxVariantCount: number;
  onAddStepButton: (stepId: string) => void;
  onRemoveStepButton: (stepId: string, btnIndex: number) => void;
  onUpdateStepButton: (stepId: string, btnIndex: number, patch: Partial<StepActionButton>) => void;
  /** Mostra só este passo, sem o cabeçalho e sem os botões de adicionar (painel da Jornada). */
  onlyStepId?: string;
  /** Ramos por resposta (Jornada): para onde cada opção leva. Sem estes, o editor fica como antes. */
  onSetOptionRoute?: (stepId: string, btnIndex: number, route: BranchRoute) => void;
  onCreateBranchStep?: (stepId: string, btnIndex: number) => void;
  onApplyYesNo?: (stepId: string) => void;
  /** "Sem resposta em N dias" (route goTo "__nova__" = criar a mensagem do lembrete). */
  onSetReplyTimeout?: (stepId: string, timeout: { days: number; route: BranchRoute } | null) => void;
}

export function MessageSequenceStep({
  sequenceImageInputRef,
  onSequenceImageChange,
  campaignSequence,
  updateCampaignStep,
  moveCampaignStep,
  removeCampaignStep,
  addCampaignStep,
  onSelectImageStep,
  isGeneratingVariants,
  onGenerateVariants,
  variantCount,
  onVariantCountChange,
  suggestedVariantCount,
  dailyQuota,
  minVariantCount,
  maxVariantCount,
  onAddStepButton,
  onRemoveStepButton,
  onUpdateStepButton,
  onlyStepId,
  onSetOptionRoute,
  onCreateBranchStep,
  onApplyYesNo,
  onSetReplyTimeout,
}: MessageSequenceStepProps) {
  const ativos = campaignSequence.filter((s) => s.enabled !== false);
  const destinosDeRamo = new Set(ativos.flatMap((s) => (s.reply?.options || []).map((o) => o.goTo).filter(Boolean) as string[]));
  const temRamos = ativos.some((s) => (s.reply?.options || []).length > 0);
  const nomeDoPasso = (id: string) => {
    const i = campaignSequence.findIndex((s) => s.id === id);
    const passo = campaignSequence[i];
    const resumo = passo ? stepSummary(passo).split("\n")[0].slice(0, 40) : "";
    return `Mensagem ${i + 1}${resumo ? `: ${resumo}` : ""}`;
  };
  // Insere emoji e variavel na POSICAO DO CURSOR, nao no fim: escrever no meio do texto
  // e o uso normal, e concatenar quebraria a frase. Campo que nunca recebeu foco cai para
  // o fim: o selectionStart dele existe, mas nao foi o usuario quem escolheu. So texto
  // entra, entao {{nome}} e a contagem de caracteres do proprio campo seguem valendo.
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const [erroAudio, setErroAudio] = useState<Record<string, string>>({});
  const camposFocados = useRef(new Set<string>());

  function selecaoDoCampo(stepId: string, base: string) {
    const campo = textareaRefs.current[stepId];
    if (!campo || !camposFocados.current.has(stepId)) return { inicio: base.length, fim: base.length };
    return { inicio: campo.selectionStart, fim: campo.selectionEnd };
  }

  function inserirNoCursor(stepId: string, textoAtual: string, trecho: string) {
    const base = textoAtual || "";
    const { inicio, fim } = selecaoDoCampo(stepId, base);
    const novoTexto = base.slice(0, inicio) + trecho + base.slice(fim);
    updateCampaignStep(stepId, { text: novoTexto });
    // Reposiciona o cursor depois do que foi inserido, para continuar digitando.
    requestAnimationFrame(() => {
      const alvo = textareaRefs.current[stepId];
      if (!alvo) return;
      const posicao = inicio + trecho.length;
      alvo.focus();
      alvo.setSelectionRange(posicao, posicao);
    });
  }

  // A variavel nao gruda na palavra vizinha: separa com espaco so onde faltar.
  function inserirVariavel(stepId: string, textoAtual: string, variavel: string) {
    const base = textoAtual || "";
    const { inicio, fim } = selecaoDoCampo(stepId, base);
    const antes = inicio > 0 && !/[\s(]/.test(base[inicio - 1]) ? " " : "";
    const depois = /[\p{L}\p{N}]/u.test(base[fim] ?? "") ? " " : "";
    inserirNoCursor(stepId, base, `${antes}${variavel}${depois}`);
  }

  const repeticoesPorDia = variantCount > 0 ? Math.ceil(dailyQuota / variantCount) : dailyQuota;
  const riscoAlto = repeticoesPorDia > 40;
  const riscoMedio = !riscoAlto && repeticoesPorDia > 20;

  return (
    <Card className={cn("border-border bg-card shadow-sm text-card-foreground rounded-2xl", onlyStepId && "border-0 shadow-none bg-transparent")}>
      {!onlyStepId && (
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-500 text-[10px] text-white">2</span>
          Timeline de Envio
        </CardTitle>
        <CardDescription>Escreva a mensagem. Adicione mais passos de texto ou imagem para criar uma sequência</CardDescription>
      </CardHeader>
      )}
      <CardContent className={cn("space-y-4", onlyStepId && "p-0")}>
        <input ref={sequenceImageInputRef} type="file" accept="image/*" className="sr-only" onChange={onSequenceImageChange} />

        {/* Vertical Step cards */}
        <div className={cn("space-y-4 relative", !onlyStepId && "border-l border-slate-200/80 dark:border-white/10 ml-3.5 pl-5")}>
          {campaignSequence.map((step, index) => {
            if (onlyStepId && step.id !== onlyStepId) return null;
            const chromatic = getStepChromaticStyle(step.order, step.type);
            return (
              <div key={step.id} className={cn("relative space-y-3 p-4", chromatic.container)}>
                {/* Left icon marker */}
                {!onlyStepId && (
                <span className={cn("absolute -left-[30px] top-4 flex h-5 w-5 items-center justify-center rounded-full font-mono text-[9px] font-bold shadow-xs", chromatic.marker)}>
                  {step.order}
                </span>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className={cn("px-2.5 py-0.5 rounded-full inline-flex items-center", chromatic.badge)}>
                      {chromatic.badgeText}
                    </span>

                  <div className="flex items-center gap-1">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Gatilho:</span>
                    <Select
                      value={step.triggerMode || "immediate"}
                      onValueChange={(val) => updateCampaignStep(step.id, { triggerMode: val as "immediate" | "after_reply" | "with_previous" })}
                    >
                      <SelectTrigger className="h-7 text-[11px] font-semibold bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 w-[230px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="immediate">⚡ Enviar na hora (Imediato)</SelectItem>
                        <SelectItem value="after_reply">🚪 Enviar após resposta do lead</SelectItem>
                        <SelectItem value="with_previous">➕ Enviar junto com a anterior</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <Button type="button" variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => moveCampaignStep(step.id, -1)} disabled={index === 0}>
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => moveCampaignStep(step.id, 1)} disabled={index === campaignSequence.length - 1}>
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className="h-7 w-7 p-0 text-rose-500" onClick={() => removeCampaignStep(step.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              {step.triggerMode === "after_reply" && (
                <div className="flex items-center gap-1.5 text-[10px] font-medium text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 p-2 rounded-lg border border-amber-200/80 dark:border-amber-900/40">
                  <span className="font-bold">🚪 Porta de Parada:</span> O envio pausa aqui e aguarda uma nova resposta do lead para disparar esta mensagem (e qualquer passo &quot;junto com a anterior&quot; abaixo dela).
                </div>
              )}

              {step.triggerMode === "with_previous" && (
                <div className="flex items-center gap-1.5 text-[10px] font-medium text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/30 p-2 rounded-lg border border-sky-200/80 dark:border-sky-900/40">
                  <span className="font-bold">➕ Envio em Lote:</span> Esta mensagem é enviada no mesmo lote do passo anterior (com intervalo de segurança anti-ban entre elas).
                </div>
              )}

              {/* Link Step editor */}
              {step.type === "link" ? (
                <div className="space-y-3 bg-cyan-50/40 dark:bg-cyan-950/20 p-3 rounded-xl border border-cyan-200/70 dark:border-cyan-900/40">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                        <Link2 className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400" />
                        URL do Link <span className="text-rose-500">*</span>
                      </label>
                      <span className="text-[10px] text-muted-foreground">O WhatsApp gera o card com imagem e título</span>
                    </div>
                    <Input
                      value={step.linkUrl || ""}
                      placeholder="https://seusite.com/proposta ou {{scheduling_link}}"
                      className="h-8 text-xs font-mono bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800"
                      onChange={(e) => updateCampaignStep(step.id, { linkUrl: e.target.value })}
                    />
                    {step.linkUrl && !/^https?:\/\//i.test(step.linkUrl) && !step.linkUrl.includes("{{") && (
                      <p className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                        ⚠️ Dica: Inclua http:// ou https:// para o WhatsApp buscar a prévia OpenGraph automaticamente.
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                        Texto / Legenda de Acompanhamento (Opcional)
                      </label>
                      <span className="text-[10px] text-muted-foreground">Se vazio, envia apenas o link puro</span>
                    </div>
                    <Textarea
                      ref={(el) => { textareaRefs.current[step.id] = el; }}
                      placeholder="Olá {{nome}}, segue o link para acessar a apresentação:"
                      className="min-h-[72px] text-xs font-sans bg-white dark:bg-slate-900"
                      value={step.text}
                      onChange={(e) => updateCampaignStep(step.id, { text: e.target.value })}
                      onFocus={() => camposFocados.current.add(step.id)}
                    />
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                      <EmojiPicker onSelect={(emoji) => inserirNoCursor(step.id, step.text, emoji)} />
                      <span>Variáveis:</span>
                      {VARIAVEIS_DO_LINK.map((variavel) => (
                        <button key={variavel} type="button" onClick={() => inserirVariavel(step.id, step.text, variavel)} className="rounded-full bg-slate-100 hover:bg-slate-200 px-2 py-0.5 dark:bg-slate-800 dark:hover:bg-slate-700">{variavel}</button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : step.type === "audio" ? null : (
                /* Message editor */
                <div className="space-y-2">
                  <Textarea
                    ref={(el) => { textareaRefs.current[step.id] = el; }}
                    placeholder={step.type === "image" ? "Legenda opcional para a imagem" : "Olá {{nome}}, tudo bem? Escreva a mensagem de envio..."}
                    className="min-h-[96px] text-xs font-sans"
                    value={step.text}
                    onChange={(e) => updateCampaignStep(step.id, { text: e.target.value })}
                    onFocus={() => camposFocados.current.add(step.id)}
                  />

                  {/* Variables helper */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                    <EmojiPicker onSelect={(emoji) => inserirNoCursor(step.id, step.text, emoji)} />
                    <span>Variáveis:</span>
                    {VARIAVEIS_DA_MENSAGEM.map((variavel) => (
                      <button key={variavel} type="button" onClick={() => inserirVariavel(step.id, step.text, variavel)} className="rounded-full bg-slate-100 hover:bg-slate-200 px-2 py-0.5 dark:bg-slate-800 dark:hover:bg-slate-700">{variavel}</button>
                    ))}
                  </div>
                </div>
              )}

              {/* Audio selector (passo de áudio: sai como mensagem de voz) */}
              {step.type === "audio" && (
                <div className="space-y-2">
                  {step.audio ? (
                    <div className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50 p-2 dark:border-white/5 dark:bg-slate-900/40">
                      <div className="flex items-center gap-3">
                        <Mic className="h-5 w-5 shrink-0 text-purple-600" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">{step.audio.name}</p>
                          <p className="text-[10px] text-slate-500">{Math.round(step.audio.size / 1024)} KB · sai como mensagem de voz</p>
                        </div>
                        <Button type="button" variant="ghost" size="sm" onClick={() => updateCampaignStep(step.id, { audio: null })} className="h-8 text-xs text-rose-500">Remover</Button>
                      </div>
                      <audio controls src={step.audio.dataUrl} className="w-full" aria-label={`Ouvir ${step.audio.name}`} />
                    </div>
                  ) : (
                    <label className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm font-medium hover:bg-accent">
                      <Mic className="h-4 w-4" />
                      Carregar áudio do computador
                      <input
                        type="file"
                        accept="audio/*,.opus,.ogg,.mp3,.m4a,.wav"
                        className="sr-only"
                        aria-label="Escolher arquivo de áudio"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          if (file.size > 5 * 1024 * 1024) {
                            setErroAudio((m) => ({ ...m, [step.id]: "O áudio passa de 5 MB. Use um arquivo menor." }));
                            return;
                          }
                          const leitor = new FileReader();
                          leitor.onload = () => {
                            let dataUrl = String(leitor.result || "");
                            // .opus do WhatsApp chega sem tipo no navegador: marca como áudio ogg (o motor só aceita áudio).
                            if (dataUrl.startsWith("data:application/octet-stream") || dataUrl.startsWith("data:;")) {
                              dataUrl = dataUrl.replace(/^data:[^;]*;/, "data:audio/ogg;");
                            }
                            setErroAudio((m) => ({ ...m, [step.id]: "" }));
                            updateCampaignStep(step.id, { audio: { name: file.name, type: file.type || "audio/ogg", size: file.size, dataUrl } });
                          };
                          leitor.readAsDataURL(file);
                        }}
                      />
                    </label>
                  )}
                  {erroAudio[step.id] && <p className="text-[11px] font-medium text-rose-600">{erroAudio[step.id]}</p>}
                </div>
              )}

              {/* Image selector */}
              {step.type === "image" && (
                <div className="space-y-2">
                  {step.image ? (
                    <div className="flex items-center gap-3 rounded-lg border border-slate-200/80 bg-slate-50 p-2 dark:border-white/5 dark:bg-slate-900/40">
                      <img src={step.image.dataUrl} alt={step.image.name} className="h-12 w-12 rounded object-cover" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">{step.image.name}</p>
                        <p className="text-[10px] text-slate-500">{Math.round(step.image.size / 1024)} KB</p>
                      </div>
                      <Button type="button" variant="ghost" size="sm" onClick={() => updateCampaignStep(step.id, { image: null })} className="text-xs text-rose-500 h-8">Remover</Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full justify-center gap-1.5 h-9"
                      onClick={() => {
                        onSelectImageStep(step.id);
                        sequenceImageInputRef.current?.click();
                      }}
                    >
                      <ImagePlus className="h-4 w-4" />
                      Carregar Imagem do Computador
                    </Button>
                  )}
                </div>
              )}

              {/* AI Variations inline trigger */}
              {step.type === "text" && (
                <div className="border-t border-slate-100 dark:border-white/5 pt-2 space-y-2">
                  {step.triggerMode === "after_reply" && (
                    <div className="flex items-start gap-1.5 text-[10px] text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/20 p-2 rounded-lg border border-amber-200/60 dark:border-amber-900/30">
                      <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>
                        Variações têm pouco efeito aqui: esta etapa sai uma por vez, só para quem respondeu. Elas valem no disparo inicial, que sai para muita gente na mesma janela.
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        disabled={isGeneratingVariants}
                        onClick={() => onGenerateVariants(step.id, step.text)}
                        className="text-[11px] font-bold text-violet-500 hover:text-violet-600 flex items-center gap-1 bg-violet-50 dark:bg-violet-950/20 px-2 py-1 rounded-md"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        {isGeneratingVariants ? "Processando..." : "🤖 Gerar Variações Humanizadas (Evitar Spam)"}
                      </button>

                      {step.textVariants && step.textVariants.length > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            const count = step.textVariants?.length || 0;
                            if (count === 0) return;
                            const msg = count === 1 ? "Remover a variação?" : `Remover as ${count} variações?`;
                            if (window.confirm(msg)) {
                              updateCampaignStep(step.id, { textVariants: [] });
                            }
                          }}
                          className="h-7 text-[11px] text-rose-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 gap-1 px-2"
                          title="Limpar todas as variações desta etapa"
                        >
                          <Trash2 className="h-3 w-3" />
                          Limpar todas
                        </Button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <label className="text-[10px] font-bold uppercase text-slate-500">Quantidade</label>
                      <Input
                        type="number"
                        min={minVariantCount}
                        max={maxVariantCount}
                        value={variantCount}
                        onChange={(e) => {
                          const raw = Number.parseInt(e.target.value, 10);
                          if (Number.isNaN(raw)) {
                            onVariantCountChange(null);
                            return;
                          }
                          onVariantCountChange(Math.min(maxVariantCount, Math.max(minVariantCount, raw)));
                        }}
                        className="h-8 w-16 text-xs"
                      />
                    </div>
                  </div>

                  {/* Consequencia da escolha, em numero — o sistema sugere a partir
                      da cota ja configurada e mostra o efeito, sem decidir pelo usuario. */}
                  <p
                    className={
                      riscoAlto
                        ? "text-[10px] font-semibold text-red-600 dark:text-red-400"
                        : riscoMedio
                          ? "text-[10px] font-semibold text-amber-600 dark:text-amber-400"
                          : "text-[10px] text-muted-foreground"
                    }
                  >
                    Com {variantCount} variações e cota de {dailyQuota}/dia, cada mensagem se repete ~
                    {repeticoesPorDia} vezes por dia por chip.
                    {riscoAlto
                      ? " Repetição muito alta — risco elevado de bloqueio."
                      : riscoMedio
                        ? " Repetição alta para operação contínua."
                        : ""}
                    {variantCount !== suggestedVariantCount
                      ? ` Sugerido para esta cota: ${suggestedVariantCount}.`
                      : ""}
                  </p>

                  {step.textVariants && step.textVariants.length > 0 && (
                    <div className="rounded-lg border border-violet-100 bg-violet-50/20 p-2.5 dark:border-violet-900/10 dark:bg-violet-950/5 space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-bold text-violet-600 dark:text-violet-400">
                          Variações Alternativas Ativas ({step.textVariants.length}):
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            const count = step.textVariants?.length || 0;
                            if (count === 0) return;
                            const msg = count === 1 ? "Remover a variação?" : `Remover as ${count} variações?`;
                            if (window.confirm(msg)) {
                              updateCampaignStep(step.id, { textVariants: [] });
                            }
                          }}
                          className="text-[10px] font-semibold text-rose-500 hover:text-rose-600 hover:underline flex items-center gap-1"
                        >
                          <Trash2 className="h-3 w-3" />
                          Limpar todas ({step.textVariants.length})
                        </button>
                      </div>
                      <div className="grid gap-2">
                        {step.textVariants.map((variant, vIdx) => (
                          <div key={vIdx} className="flex items-start gap-1.5 group">
                            <span className="text-[9px] font-mono text-slate-400 dark:text-slate-500 pt-2 shrink-0 w-4 text-right">
                              {vIdx + 1}.
                            </span>
                            <textarea
                              value={variant}
                              onChange={(e) => {
                                const updatedVariants = [...(step.textVariants || [])];
                                updatedVariants[vIdx] = e.target.value;
                                updateCampaignStep(step.id, { textVariants: updatedVariants });
                              }}
                              className="w-full rounded border border-slate-200 bg-white/80 p-2 text-[10px] dark:border-white/5 dark:bg-black/30 font-sans min-h-[44px] resize-y focus:border-violet-400 focus:outline-none"
                              placeholder={`Variação ${vIdx + 1}...`}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                const updatedVariants = (step.textVariants || []).filter((_, idx) => idx !== vIdx);
                                updateCampaignStep(step.id, { textVariants: updatedVariants });
                              }}
                              className="h-8 w-8 p-0 text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 shrink-0"
                              title={`Remover variação ${vIdx + 1}`}
                              aria-label={`Remover variação ${vIdx + 1}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* WhatsApp Response Options */}
              {step.type === "text" && (
                <div className="border-t border-slate-100 dark:border-white/5 pt-2 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Opções de Resposta para o Lead (Max 3)</span>
                    <span className="flex items-center gap-3">
                      {onApplyYesNo && !(step.buttons || []).length && (
                        <button
                          type="button"
                          onClick={() => onApplyYesNo(step.id)}
                          className="text-[10px] font-bold text-indigo-500 hover:text-indigo-600"
                        >
                          Montar Sim / Não
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onAddStepButton(step.id)}
                        className="text-[10px] font-bold text-indigo-500 hover:text-indigo-600 flex items-center gap-1"
                      >
                        <Plus className="h-3 w-3" /> Adicionar
                      </button>
                    </span>
                  </div>

                  <p className="text-[10px] rounded-md border border-slate-200 bg-slate-50 p-2 text-slate-600 dark:border-white/10 dark:bg-slate-900/30 dark:text-slate-300 leading-relaxed">
                    As opções são numeradas no final da mensagem (Ex: 1 - Sim, 2 - Não). O agente da campanha reconhece a escolha do lead por número ou texto.
                  </p>

                  {step.buttons && step.buttons.length > 0 && (
                    <div className="grid gap-2 pt-1">
                      {step.buttons.map((btn, btnIdx) => (
                        <div key={btnIdx} className="space-y-1 bg-slate-50 dark:bg-slate-900/40 p-2 rounded-lg border border-slate-200/60 dark:border-white/5">
                          <div className="flex gap-2 items-center">
                            <span className="text-[11px] font-mono font-bold text-slate-400 w-4 text-center shrink-0">
                              {btnIdx + 1}.
                            </span>
                            <Input
                              value={btn.displayText || btn.replyText || btn.url || ""}
                              placeholder="Texto da opção (Ex: Quero saber mais, Sim, Não)"
                              className="h-8 text-[11px] flex-1 bg-white dark:bg-slate-900"
                              onChange={(e) =>
                                onUpdateStepButton(step.id, btnIdx, {
                                  displayText: e.target.value,
                                  replyText: e.target.value,
                                  type: "reply",
                                  url: "",
                                })
                              }
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => onRemoveStepButton(step.id, btnIdx)}
                              className="h-8 w-8 p-0 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/20 shrink-0"
                              title="Remover opção"
                              aria-label="Remover opção"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                          {onSetOptionRoute && btn.type === "reply" && (btn.displayText || "").trim() && (() => {
                            const rota = routeOf(step, btn.id);
                            const valor = !rota ? "" : "goTo" in rota ? `goto:${rota.goTo}` : `end:${rota.end}`;
                            const depois = campaignSequence.slice(index + 1).filter((s) => s.enabled !== false);
                            return (
                              <label className="flex items-center gap-2 pl-6 text-[11px] text-slate-600 dark:text-slate-300">
                                <span className="shrink-0">Quem escolher vai para</span>
                                <select
                                  aria-label={`Caminho da opção ${btnIdx + 1}`}
                                  value={valor}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    if (v === "nova") return onCreateBranchStep?.(step.id, btnIdx);
                                    if (!v) return onSetOptionRoute(step.id, btnIdx, null);
                                    if (v.startsWith("goto:")) return onSetOptionRoute(step.id, btnIdx, { goTo: v.slice(5) });
                                    onSetOptionRoute(step.id, btnIdx, { end: v.slice(4) as "close" | "handoff" });
                                  }}
                                  className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] dark:border-white/10 dark:bg-slate-900"
                                >
                                  <option value="">Segue a conversa (sem caminho próprio)</option>
                                  {depois.map((s) => (
                                    <option key={s.id} value={`goto:${s.id}`}>{nomeDoPasso(s.id)}</option>
                                  ))}
                                  {onCreateBranchStep && <option value="nova">+ Nova mensagem para este caminho</option>}
                                  <option value="end:close">Encerra para esta pessoa (sem interesse)</option>
                                  <option value="end:handoff">Passa para o fechador</option>
                                </select>
                              </label>
                            );
                          })()}
                        </div>
                      ))}
                    </div>
                  )}
                  {onSetReplyTimeout && step.reply && (() => {
                    const t = step.reply.timeout;
                    const dias = t?.days || 0;
                    const destino = !t ? "" : t.goTo ? `goto:${t.goTo}` : t.end ? `end:${t.end}` : "";
                    const depois = campaignSequence.slice(index + 1).filter((s) => s.enabled !== false);
                    const mudar = (novosDias: number, valor: string) => {
                      if (!novosDias) return onSetReplyTimeout(step.id, null);
                      const route: BranchRoute =
                        valor === "nova" ? { goTo: "__nova__" }
                        : valor.startsWith("goto:") ? { goTo: valor.slice(5) }
                        : valor.startsWith("end:") ? { end: valor.slice(4) as "close" | "handoff" }
                        : { end: "close" };
                      onSetReplyTimeout(step.id, { days: novosDias, route });
                    };
                    return (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200/60 bg-slate-50 p-2 text-[11px] text-slate-600 dark:border-white/5 dark:bg-slate-900/40 dark:text-slate-300">
                        <span className="shrink-0">Quem não responder em</span>
                        <select
                          aria-label="Prazo sem resposta"
                          value={String(dias)}
                          onChange={(e) => mudar(Number(e.target.value), destino || (depois[0] ? "nova" : "end:close"))}
                          className="h-8 rounded-md border border-slate-200 bg-white px-2 text-[11px] dark:border-white/10 dark:bg-slate-900"
                        >
                          <option value="0">nunca (sem prazo)</option>
                          {[1, 2, 3, 4, 5, 6].map((d) => (
                            <option key={d} value={d}>{d} {d === 1 ? "dia" : "dias"}</option>
                          ))}
                        </select>
                        {dias > 0 && (
                          <>
                            <span className="shrink-0">vai para</span>
                            <select
                              aria-label="Caminho de quem não responder"
                              value={destino}
                              onChange={(e) => mudar(dias, e.target.value)}
                              className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] dark:border-white/10 dark:bg-slate-900"
                            >
                              {depois.map((s) => (
                                <option key={s.id} value={`goto:${s.id}`}>{nomeDoPasso(s.id)}</option>
                              ))}
                              <option value="nova">+ Nova mensagem de lembrete</option>
                              <option value="end:close">Encerra para esta pessoa</option>
                              <option value="end:handoff">Passa para o fechador</option>
                            </select>
                          </>
                        )}
                      </div>
                    );
                  })()}
                  {onSetOptionRoute && branchProblem(campaignSequence, step) && (
                    <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                      {branchProblem(campaignSequence, step)}
                    </p>
                  )}
                </div>
              )}

              {/* Fim do caminho: só para mensagem que abre o caminho de uma opção */}
              {onSetOptionRoute && temRamos && destinosDeRamo.has(step.id) && (
                <label className="flex items-center gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-600 dark:border-white/5 dark:text-slate-300">
                  <span className="shrink-0 font-semibold">Depois desta mensagem</span>
                  <select
                    aria-label="Depois desta mensagem"
                    value={step.then === "close" || step.then === "handoff" ? step.then : ""}
                    onChange={(e) => updateCampaignStep(step.id, { then: (e.target.value || undefined) as SequenceStep["then"] })}
                    className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] dark:border-white/10 dark:bg-slate-900"
                  >
                    <option value="">Espera a resposta e segue para a próxima mensagem</option>
                    <option value="handoff">Passa para o fechador</option>
                    <option value="close">Encerra para esta pessoa</option>
                  </select>
                </label>
              )}
            </div>
            );
          })}
        </div>

        {!onlyStepId && (
        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5 border-blue-300 dark:border-blue-700/80 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/30 font-medium"
            onClick={() => addCampaignStep("text")}
          >
            <Plus className="h-3.5 w-3.5" /> Envio de Texto
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5 border-amber-300 dark:border-amber-700/80 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 font-medium"
            onClick={() => addCampaignStep("image")}
          >
            <Plus className="h-3.5 w-3.5" /> Envio de Imagem
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5 border-cyan-300 dark:border-cyan-700/80 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/30 font-medium"
            onClick={() => addCampaignStep("link")}
          >
            <Link2 className="h-3.5 w-3.5" /> + Envio de Link
          </Button>
        </div>
        )}
      </CardContent>
    </Card>
  );
}
