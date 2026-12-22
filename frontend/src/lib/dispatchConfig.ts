// Como o disparo de uma campanha foi configurado, em palavras (22/12/2026, ideia do Gabriel: "deixar explícito como
// ficou configurado os lotes"; aprovado pelo Conrado). Só leitura: nada aqui muda o envio.
//
// Regra de ouro: mostrar o que VALE no envio, não o que foi digitado. Conferido no motor (origin/main 83f71786):
//   - ritmo: o servidor só usa, por lote, limit_per_run (pessoas), scheduled_at e a fila. Então o ritmo mostrado sai
//     dos LOTES criados; o salvo em dispatchOptions.batching só aparece se ainda não há lote, e a diferença é avisada.
//   - máximo por dia (batching.maxPerDay): o envio NÃO lê. Ele só espaça os lotes na hora de criar. Por isso o "por dia"
//     mostrado é o que os lotes agendados dão de verdade (lotes por dia x pessoas por lote), não o número salvo.
//   - cota do chip: vale a do chip (daily_limit_override, senão 50 chip frio e 500 aquecido; services/chipQuota.js),
//     em MENSAGENS por dia. dispatchOptions.dailyQuotaPerChip (200 na tela) o envio não lê: não aparece aqui.
//   - tempo entre uma pessoa e outra: min/maxWaitSeconds do lote, senão da campanha, senão 3 a 8 min
//     (campaign/leadInterval.js). leadDelaySeconds o envio não lê: não aparece.
//   - janela: a da empresa (send_window_*), padrão seg a sex 8h às 20h (services/sendWindow.js).
//   - campanha antiga sem ritmo salvo: "não registrado". Nunca o limit_per_run padrão (50) como se fosse escolha.

export interface LoteParaConfig {
  status: string;
  scheduledAt: string | null;
  limitPerRun?: number | null;
  targetCount?: number | null;
  evolutionInstanceId?: string | null;
  dispatchOptions?: { minWaitSeconds?: number | null; maxWaitSeconds?: number | null } | null;
}

export interface ChipParaConfig {
  id: string;
  name: string;
  chip_state?: "cold" | "warm" | string | null;
  daily_limit_override?: number | null;
}

export interface JanelaParaConfig {
  enabled?: boolean | null;
  start?: string | null;
  end?: string | null;
  days?: string[] | null;
}

export interface OpcoesSalvas {
  batching?: { enabled?: boolean; size?: number | null; intervalHours?: number | null; maxPerDay?: number | null } | null;
  batchSize?: number | string | null;
  batchIntervalHours?: number | string | null;
  batchMaxPerDay?: number | string | null;
  minWaitSeconds?: number | null;
  maxWaitSeconds?: number | null;
  replyAgent?: string | null;
  handoffEnabled?: boolean | null;
  handoffChipIds?: string[] | null;
  handoffChipId?: string | null;
  dispatchChipIds?: string[] | null;
  evolutionInstanceId?: string | null;
}

export interface Ritmo {
  /** "lotes" = tirado dos lotes criados (é o que vale); "salvo" = ainda não há lote; null = não registrado. */
  fonte: "lotes" | "salvo" | null;
  unico: boolean;
  porLote: number | null;
  intervaloHoras: number | null;
  porDia: number | null;
}

export interface ConfigDisparo {
  /** Frase do cartão fechado: "100 por lote · a cada 1 hora · até 300 por dia · chip X". */
  resumo: string;
  /** Só o ritmo, sem o chip ("100 por lote · a cada 1 hora · até 300 por dia"). */
  ritmoTexto: string;
  ritmo: Ritmo;
  chipsEnvio: string[];
  limiteChip: number | null;
  janela: string;
  intervaloPessoas: string;
  quemResponde: string;
  chipConversa: string;
  /** O ritmo salvo na campanha é diferente do que os lotes fazem (vale o dos lotes). */
  divergencia: string | null;
  avisos: string[];
}

const FIM = new Set(["done", "cancelled", "failed"]);
export const LIMITE_PADRAO_CHIP = { cold: 50, warm: 500 } as const;
const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sab"];
const NOME_DIA: Record<string, string> = { dom: "dom", seg: "seg", ter: "ter", qua: "qua", qui: "qui", sex: "sex", sab: "sáb" };
const DIA_EN: Record<string, string> = { sun: "dom", mon: "seg", tue: "ter", wed: "qua", thu: "qui", fri: "sex", sat: "sab", sunday: "dom", monday: "seg", tuesday: "ter", wednesday: "qua", thursday: "qui", friday: "sex", saturday: "sab" };

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const fmt = (n: number) => n.toLocaleString("pt-BR");

/** Limite diário do chip como o servidor aplica (services/chipQuota.js resolveChipDailyLimit). */
export function limiteDoChip(chip?: ChipParaConfig | null): number | null {
  if (!chip) return null;
  const fixo = num(chip.daily_limit_override);
  if (fixo) return Math.floor(fixo);
  return chip.chip_state === "warm" ? LIMITE_PADRAO_CHIP.warm : LIMITE_PADRAO_CHIP.cold;
}

function horasTexto(h: number) {
  if (h < 1) return `a cada ${Math.round(h * 60)} min`;
  const r = Math.round(h * 10) / 10;
  return r === 1 ? "a cada 1 hora" : `a cada ${fmt(r)} horas`;
}

function diaLocal(iso: string) {
  // Dia do calendário de São Paulo (a janela da empresa é em horário de Brasília).
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

/** Ritmo tirado dos lotes que ainda vão sair (ou, sem nenhum pendente, de todos). */
export function ritmoDosLotes(lotes: LoteParaConfig[]): Omit<Ritmo, "fonte"> | null {
  const pendentes = lotes.filter((l) => !FIM.has(l.status));
  // Com 2 ou mais lotes por sair, o ritmo é o deles; senão o de todos (o último lote sozinho não é "envio único").
  const base = pendentes.length >= 2 ? pendentes : lotes;
  if (!base.length) return null;
  const tamanhos = base.map((l) => num(l.limitPerRun) ?? num(l.targetCount)).filter((n): n is number => n !== null);
  // tamanho mais comum (o último lote costuma ser menor)
  const conta = new Map<number, number>();
  for (const t of tamanhos) conta.set(t, (conta.get(t) || 0) + 1);
  const porLote = [...conta.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? null;
  if (base.length === 1) return { unico: true, porLote, intervaloHoras: null, porDia: porLote };
  const horarios = base.map((l) => l.scheduledAt).filter((s): s is string => !!s).map((s) => new Date(s).getTime()).sort((a, b) => a - b);
  // intervalo: o espaço mais comum entre lotes seguidos do mesmo dia (a noite e o fim de semana não contam)
  const difs: number[] = [];
  for (let i = 1; i < horarios.length; i += 1) {
    const d = (horarios[i] - horarios[i - 1]) / 3_600_000;
    if (d > 0 && diaLocal(new Date(horarios[i]).toISOString()) === diaLocal(new Date(horarios[i - 1]).toISOString())) difs.push(Math.round(d * 4) / 4);
  }
  const contaDif = new Map<number, number>();
  for (const d of difs) contaDif.set(d, (contaDif.get(d) || 0) + 1);
  const intervaloHoras = [...contaDif.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
  const porDiaMap = new Map<string, number>();
  for (const l of base) {
    if (!l.scheduledAt) continue;
    const k = diaLocal(l.scheduledAt);
    porDiaMap.set(k, (porDiaMap.get(k) || 0) + (num(l.limitPerRun) ?? num(l.targetCount) ?? 0));
  }
  const porDia = porDiaMap.size ? Math.max(...porDiaMap.values()) : null;
  return { unico: false, porLote, intervaloHoras, porDia };
}

/** Ritmo salvo na campanha (batching novo ou campos antigos). null = não registrado. */
export function ritmoSalvo(o?: OpcoesSalvas | null): Omit<Ritmo, "fonte"> | null {
  if (!o) return null;
  const b = o.batching;
  if (b && typeof b === "object") {
    if (b.enabled === false) return { unico: true, porLote: null, intervaloHoras: null, porDia: null };
    if (b.enabled) {
      const porLote = num(b.size);
      const intervaloHoras = num(b.intervalHours);
      const max = num(b.maxPerDay);
      return { unico: false, porLote, intervaloHoras, porDia: max };
    }
  }
  const size = num(o.batchSize);
  if (size) return { unico: false, porLote: size, intervaloHoras: num(o.batchIntervalHours), porDia: num(o.batchMaxPerDay) };
  return null;
}

function textoRitmo(r: Omit<Ritmo, "fonte">) {
  if (r.unico) return "envio único";
  const partes = [];
  if (r.porLote) partes.push(`${fmt(r.porLote)} por lote`);
  if (r.intervaloHoras) partes.push(horasTexto(r.intervaloHoras));
  if (r.porDia) partes.push(`até ${fmt(r.porDia)} por dia`);
  return partes.join(" · ") || "em lotes";
}

export function textoJanela(j?: JanelaParaConfig | null) {
  if (j && j.enabled === false) return "Sem janela: envia a qualquer hora";
  const ini = (j?.start || "08:00").slice(0, 5).replace(/^0/, "").replace(":00", "h").replace(":", "h");
  const fim = (j?.end || "20:00").slice(0, 5).replace(/^0/, "").replace(":00", "h").replace(":", "h");
  const dias = (j?.days?.length ? j.days : ["seg", "ter", "qua", "qui", "sex"])
    .map((d) => String(d).toLowerCase().slice(0, 3))
    .map((d) => DIA_EN[d] || d)
    .filter((d) => DIAS.includes(d));
  const ordenados = DIAS.filter((d) => dias.includes(d));
  let diasTxt = ordenados.map((d) => NOME_DIA[d]).join(", ");
  if (ordenados.join() === "seg,ter,qua,qui,sex") diasTxt = "seg a sex";
  else if (ordenados.join() === "seg,ter,qua,qui,sex,sab") diasTxt = "seg a sáb";
  else if (ordenados.length === 7) diasTxt = "todos os dias";
  return `${diasTxt}, das ${ini} às ${fim}`;
}

function textoIntervalo(lotes: LoteParaConfig[], o?: OpcoesSalvas | null) {
  const fontes = [...lotes.filter((l) => !FIM.has(l.status)).map((l) => l.dispatchOptions), o];
  for (const f of fontes) {
    const min = num(f?.minWaitSeconds);
    const max = num(f?.maxWaitSeconds);
    if (min && max && min >= 60 && max >= min && max <= 3600) {
      const m = (s: number) => (s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)} min ${s % 60} s`);
      return min === max ? `${m(min)} entre uma pessoa e outra` : `de ${m(min)} a ${m(max)} entre uma pessoa e outra, sorteado`;
    }
  }
  return "de 3 a 8 min entre uma pessoa e outra, sorteado (padrão)";
}

const QUEM: Record<string, string> = {
  passos: "Ninguém responde sozinho: só saem as mensagens da campanha; a resposta vai para Conversas",
  campanha: "A IA responde com o roteiro desta campanha",
  atendimento: "O agente de atendimento da empresa responde",
};

export function montarConfigDisparo({
  opcoes,
  lotes,
  chips,
  janela,
  pendentes,
  chipNomeResumo,
}: {
  opcoes?: OpcoesSalvas | null;
  lotes: LoteParaConfig[];
  chips: ChipParaConfig[];
  janela?: JanelaParaConfig | null;
  /** pessoas que ainda vão receber (resumo da campanha) */
  pendentes?: number | null;
  /** nome do chip que o resumo já mostra (lote mais recente) */
  chipNomeResumo?: string | null;
}): ConfigDisparo {
  const porId = new Map(chips.map((c) => [String(c.id), c]));
  const salvo = ritmoSalvo(opcoes);
  const dosLotes = lotes.length > 1 || (lotes.length === 1 && salvo) ? ritmoDosLotes(lotes) : null;

  let ritmo: Ritmo;
  let divergencia: string | null = null;
  if (dosLotes) {
    ritmo = { fonte: "lotes", ...dosLotes };
    if (salvo && !salvo.unico && !dosLotes.unico) {
      const difere = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) > 0.01;
      if (difere(salvo.porLote, dosLotes.porLote) || difere(salvo.intervaloHoras, dosLotes.intervaloHoras)) {
        divergencia = `O ritmo salvo na campanha era ${textoRitmo(salvo)}; vale o dos lotes criados.`;
      }
    }
  } else if (salvo) {
    ritmo = { fonte: "salvo", ...salvo };
  } else {
    ritmo = { fonte: null, unico: false, porLote: null, intervaloHoras: null, porDia: null };
  }

  // Chips que enviam: rodízio salvo, senão o chip dos lotes pendentes, senão o da campanha.
  const idsEnvio = [
    ...(opcoes?.dispatchChipIds || []),
    ...lotes.filter((l) => !FIM.has(l.status)).map((l) => l.evolutionInstanceId || ""),
    opcoes?.evolutionInstanceId || "",
    // campanha que já terminou: o chip do último lote
    ...[...lotes].reverse().map((l) => l.evolutionInstanceId || ""),
  ].filter(Boolean);
  const rodizio = (opcoes?.dispatchChipIds || []).length > 1 ? opcoes!.dispatchChipIds! : null;
  const ids = rodizio || [...new Set(idsEnvio)].slice(0, 1);
  const chipsEnvio = ids.map((id) => porId.get(String(id))?.name).filter((n): n is string => !!n);
  if (!chipsEnvio.length && chipNomeResumo) chipsEnvio.push(chipNomeResumo);
  const chipsObj = ids.map((id) => porId.get(String(id))).filter((c): c is ChipParaConfig => !!c);
  const limites = chipsObj.map((c) => limiteDoChip(c)).filter((n): n is number => n !== null);
  // Em rodízio, o limite somado dos chips é o teto do dia.
  const limiteChip = limites.length ? limites.reduce((a, b) => a + b, 0) : null;

  // "chip Chip Vendas" não: nome que já começa com "chip" vai sem o prefixo.
  const comChip = (nome: string) => (/^chip\b/i.test(nome.trim()) ? nome : `chip ${nome}`);
  const textoChips = chipsEnvio.length ? (chipsEnvio.length > 1 ? `chips ${chipsEnvio.join(" e ")}` : comChip(chipsEnvio[0])) : "sem chip";
  const ritmoTxt = ritmo.fonte === null ? "ritmo não registrado" : textoRitmo(ritmo);
  const resumo = `${ritmoTxt} · ${textoChips}`;

  const handoff = opcoes?.handoffEnabled
    ? (opcoes.handoffChipIds?.length ? opcoes.handoffChipIds : opcoes.handoffChipId ? [opcoes.handoffChipId] : [])
    : [];
  const nomesHandoff = handoff.map((id) => porId.get(String(id))?.name || "chip removido");
  const chipConversa = nomesHandoff.length
    ? `Passa para ${nomesHandoff.join(" e ")}${nomesHandoff.length > 1 ? " (alternando)" : ""} quando a pessoa pede atendimento`
    : "O mesmo chip que enviou";

  const avisos: string[] = [];
  if (limiteChip !== null && ritmo.fonte) {
    const nomeLimite = chipsObj.length > 1 ? "os chips juntos mandam" : `o ${comChip(chipsEnvio[0] || "chip")} manda`;
    if (ritmo.porLote && ritmo.porLote > limiteChip) {
      avisos.push(`Cada lote tem ${fmt(ritmo.porLote)} pessoas, mas ${nomeLimite} no máximo ${fmt(limiteChip)} mensagens por dia: o lote para no meio e continua no dia seguinte.`);
    } else if (ritmo.porDia && ritmo.porDia > limiteChip) {
      avisos.push(`Os lotes somam ${fmt(ritmo.porDia)} pessoas num dia, mas ${nomeLimite} no máximo ${fmt(limiteChip)} mensagens por dia: o que passar fica para o dia seguinte.`);
    }
  }
  const pend = num(pendentes);
  if (pend && ritmo.fonte) {
    const tetos = [ritmo.porDia, limiteChip].filter((n): n is number => !!n);
    const porDiaReal = tetos.length ? Math.min(...tetos) : null;
    if (porDiaReal) {
      const dias = Math.ceil(pend / porDiaReal);
      if (dias >= 15) avisos.push(`${fmt(pend)} pessoas a ${fmt(porDiaReal)} por dia levam uns ${fmt(dias)} dias de envio.`);
    }
  }

  return {
    resumo,
    ritmoTexto: ritmoTxt,
    ritmo,
    chipsEnvio,
    limiteChip,
    janela: textoJanela(janela),
    intervaloPessoas: textoIntervalo(lotes, opcoes),
    quemResponde: opcoes?.replyAgent ? QUEM[opcoes.replyAgent] || "não registrado" : "não registrado",
    chipConversa,
    divergencia,
    avisos,
  };
}
