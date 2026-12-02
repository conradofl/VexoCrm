// Regras da "Fila de Hoje" da Torre de Clientes: quem precisa do Conrado hoje, por quê e o que fazer.
// Puro (sem React) para ser testado direto. Os limites seguem os alertas do backend (torreClientesService.js),
// com duas mudanças de propósito: "sem futuro contato agendado" não é problema (vira contador nos Lembretes) e
// a inatividade só conta a partir de 15 dias (escolha do Conrado: parar alguns dias é proposital).
import type { TorreClienteItem } from "./types";

export type CasoKey = "chip" | "campanha" | "leads" | "contato" | "falha";
export type Gravidade = 2 | 3;
export type Nivel = "urgente" | "hoje" | "em_dia";

export interface Problema {
  caso: CasoKey;
  gravidade: Gravidade;
  numero: number;
  frase: string;
  detalhe: string;
}

export const CASOS: Array<{ key: CasoKey; rotulo: string; acao: string }> = [
  { key: "chip", rotulo: "Chip caiu", acao: "Reconectar" },
  { key: "campanha", rotulo: "Disparo parado", acao: "Retomar" },
  { key: "leads", rotulo: "Lead esperando", acao: "Responder" },
  { key: "contato", rotulo: "Retorno pendente", acao: "Registrar" },
  { key: "falha", rotulo: "Falha alta", acao: "Ver falhas" },
];

const ORDEM_CASO: Record<CasoKey, number> = { chip: 0, campanha: 1, leads: 2, contato: 3, falha: 4 };

/** A partir de quantos dias sem disparar a empresa entra na fila como "Disparo parado". */
export const DIAS_SEM_DISPARO_ALERTA = 15;

export const fmtNum = (n: number) => Number(n || 0).toLocaleString("pt-BR");
const fmtPct = (n: number) => String(n).replace(".", ",");

export function fmtQuando(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function problemasDaEmpresa(c: TorreClienteItem): Problema[] {
  const out: Problema[] = [];
  const fila = c.campanhas.filaRestante || 0;
  const dias = c.disparos.diasSemDisparo;

  const restritos = c.chips.restricted || 0;
  const caidos = Math.max(c.chips.disconnected || 0, restritos);
  if (caidos > 0) {
    const nomesCaidos = (c.chips.items || []).filter((ch) => !ch.connected).map((ch) => ch.name);
    out.push({
      caso: "chip",
      gravidade: 3,
      numero: caidos,
      frase:
        restritos > 0 && (c.chips.disconnected || 0) === 0
          ? "Chip bloqueado pelo WhatsApp"
          : `${caidos} ${caidos > 1 ? "chips fora do ar" : "chip fora do ar"}`,
      detalhe: fila > 0 ? `trava ${fmtNum(fila)} na fila` : nomesCaidos.join(", "),
    });
  }

  const travada =
    (c.campanhas.travadas || 0) > 0 ||
    (c.campanhas.etapasRetidas || 0) > 0 ||
    ((c.campanhas.pausadas || 0) > 0 && fila > 0);
  if (travada && fila > 0) {
    out.push({
      caso: "campanha",
      gravidade: 3,
      numero: fila,
      frase: "Campanha parada",
      detalhe: `${fmtNum(fila)} esperando${typeof dias === "number" && dias > 0 ? ` · ${dias}d sem disparo` : ""}`,
    });
  } else if (dias === null || dias === undefined || dias >= DIAS_SEM_DISPARO_ALERTA) {
    const nunca = dias === null || dias === undefined;
    out.push({
      caso: "campanha",
      gravidade: 2,
      numero: nunca ? 0 : dias,
      frase: nunca ? "Nenhum disparo registrado" : `${dias} dias sem disparar`,
      detalhe: c.campanhas.ativas > 0 ? "campanha ativa sem enviar" : "nenhuma campanha rodando",
    });
  }

  const esperando = c.disparos.leadsAguardandoResposta || 0;
  if (esperando >= 5) {
    out.push({
      caso: "leads",
      gravidade: esperando >= 20 ? 3 : 2,
      numero: esperando,
      frase: `${esperando} leads responderam`,
      detalhe: "esperando há mais de 2h",
    });
  }

  const st = c.relacionamento.futuroContatoStatus;
  if (st === "atrasado" || st === "hoje") {
    const assunto = c.relacionamento.proximoAssunto || c.relacionamento.demandaAtual || "";
    out.push({
      caso: "contato",
      gravidade: 2,
      numero: 1,
      frase: st === "atrasado" ? "Retorno combinado venceu" : "Retorno combinado para hoje",
      detalhe: [fmtQuando(c.relacionamento.futuroContato), assunto].filter(Boolean).join(" · "),
    });
  }

  const pct = c.disparos.taxaFalhaPct || 0;
  const falhas = c.campanhas.falhasTotal || 0;
  if (pct >= 15 && falhas >= 10) {
    out.push({
      caso: "falha",
      gravidade: 2,
      numero: pct,
      frase: `${fmtPct(pct)}% dos envios falharam`,
      detalhe: `${fmtNum(falhas)} números com erro`,
    });
  }

  return out.sort((a, b) => b.gravidade - a.gravidade || ORDEM_CASO[a.caso] - ORDEM_CASO[b.caso]);
}

export function nivelDaEmpresa(c: TorreClienteItem): Nivel {
  const p = problemasDaEmpresa(c);
  if (p.some((x) => x.gravidade === 3)) return "urgente";
  return p.length ? "hoje" : "em_dia";
}

function pontos(c: TorreClienteItem): number {
  return problemasDaEmpresa(c).reduce((acc, p) => acc + p.gravidade * 10, 0);
}

export function ordenarFila(clientes: TorreClienteItem[]): TorreClienteItem[] {
  return [...clientes].sort(
    (a, b) =>
      pontos(b) - pontos(a) ||
      (b.campanhas.filaRestante || 0) - (a.campanhas.filaRestante || 0) ||
      a.name.localeCompare(b.name, "pt-BR")
  );
}

export function totaisPorCaso(clientes: TorreClienteItem[]): Record<CasoKey, { total: number; empresas: number }> {
  const t = {
    chip: { total: 0, empresas: 0 },
    campanha: { total: 0, empresas: 0 },
    leads: { total: 0, empresas: 0 },
    contato: { total: 0, empresas: 0 },
    falha: { total: 0, empresas: 0 },
  };
  for (const c of clientes) {
    for (const p of problemasDaEmpresa(c)) {
      t[p.caso].empresas += 1;
      t[p.caso].total += p.caso === "chip" || p.caso === "leads" ? p.numero : 1;
    }
  }
  return t;
}

export interface Lembrete {
  clientId: string;
  clientName: string;
  quando: string | null;
  assunto: string;
}

export interface LembretesAgrupados {
  atrasados: Lembrete[];
  hoje: Lembrete[];
  proximos: Lembrete[];
  semAgendamento: Array<{ clientId: string; clientName: string }>;
  /** atrasados + hoje: o número do selo no botão. */
  urgentes: number;
}

export function montarLembretes(clientes: TorreClienteItem[]): LembretesAgrupados {
  const r: LembretesAgrupados = { atrasados: [], hoje: [], proximos: [], semAgendamento: [], urgentes: 0 };
  for (const c of clientes) {
    const rel = c.relacionamento;
    if (!rel.futuroContato || rel.futuroContatoStatus === "sem_agendamento") {
      r.semAgendamento.push({ clientId: c.id, clientName: c.name });
      continue;
    }
    const item: Lembrete = {
      clientId: c.id,
      clientName: c.name,
      quando: rel.futuroContato,
      assunto: rel.proximoAssunto || rel.demandaAtual || "",
    };
    if (rel.futuroContatoStatus === "atrasado") r.atrasados.push(item);
    else if (rel.futuroContatoStatus === "hoje") r.hoje.push(item);
    else r.proximos.push(item);
  }
  const porData = (a: Lembrete, b: Lembrete) => new Date(a.quando || 0).getTime() - new Date(b.quando || 0).getTime();
  r.atrasados.sort(porData);
  r.hoje.sort(porData);
  r.proximos.sort(porData);
  r.semAgendamento.sort((a, b) => a.clientName.localeCompare(b.clientName, "pt-BR"));
  r.urgentes = r.atrasados.length + r.hoje.length;
  return r;
}
