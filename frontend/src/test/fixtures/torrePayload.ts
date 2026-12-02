// Resposta de exemplo do GET /api/superadmin/torre-clientes (empresas fictícias), usada no teste de tela e no
// harness de Chromium. Cobre os 5 casos da Fila de Hoje e os 3 grupos dos Lembretes.
import type { TorreClienteItem } from "@/components/torreClientes/types";

type Parcial = {
  id: string;
  name: string;
  chips?: Partial<TorreClienteItem["chips"]>;
  campanhas?: Partial<TorreClienteItem["campanhas"]>;
  disparos?: Partial<TorreClienteItem["disparos"]>;
  relacionamento?: Partial<TorreClienteItem["relacionamento"]>;
};

export function torreCliente(p: Parcial): TorreClienteItem {
  return {
    id: p.id,
    name: p.name,
    createdAt: "2026-01-10T12:00:00Z",
    semaforo: "atencao",
    alertas: [],
    chips: {
      total: 1, connected: 1, disconnected: 0, restricted: 0, usedQuotaToday: 0, totalSentAllChips: 0, totalDailyLimit: 200,
      quotaExhausted: false,
      items: [{ id: `${p.id}-chip`, name: "Atendimento", phone: null, connected: true, connectionState: "open", chipState: "warm", usedToday: 0, totalSent: 300, dailyLimit: 200, isDefault: true, balancePercentToday: 100, balancePercentTotal: 100 }],
      ...p.chips,
    },
    campanhas: {
      total: 1, ativas: 1, pausadas: 0, travadas: 0, etapasRetidas: 0, totalLeads: 0, enviadosTotal: 0, filaRestante: 0,
      falhasTotal: 0, diasSemCriarCampanha: 2, items: [], ...p.campanhas,
    },
    disparos: {
      enviadosHoje: 0, respostasHoje: 0, enviados30d: 100, respostas30d: 10, taxaRetornoPct: 10, taxaFalhaPct: 0,
      leadsAguardandoResposta: 0, diasSemDisparo: 1, ultimoDisparoAt: null, ultimaRespostaAt: null, ...p.disparos,
    },
    relacionamento: {
      responsavel: "Caio Almeida", telefoneEmpresa: "", instrucaoWandinha: "", horarioContato: null, futuroContato: null,
      futuroContatoStatus: "sem_agendamento", demandaAtual: "", proximoAssunto: "", historicoContatos: [], ...p.relacionamento,
    },
  };
}

export function torrePayload() {
  const clientes: TorreClienteItem[] = [
    torreCliente({
      id: "alfa-advocacia",
      name: "Alfa Advocacia",
      chips: {
        disconnected: 1, connected: 0,
        items: [{ id: "alfa-chip", name: "Atendimento Alfa", phone: null, connected: false, connectionState: "close", chipState: "warm", usedToday: 0, totalSent: 526, dailyLimit: 500, isDefault: true, balancePercentToday: 100, balancePercentTotal: 100 }],
      },
      campanhas: {
        travadas: 1, pausadas: 1, filaRestante: 5134, falhasTotal: 101, totalLeads: 5373, enviadosTotal: 197,
        items: [{ id: "camp-alfa", name: "Terço de férias · Servidor 2", status: "paused", startsAt: null, completedAt: null, estimatedEndAt: null, totalLeads: 5373, sentCount: 76, remainingInQueue: 5134, failedCount: 101, isStuck: true, pauseReason: null, lastTriggeredAt: null }],
      },
      disparos: { leadsAguardandoResposta: 32, taxaFalhaPct: 33.9, diasSemDisparo: 4, taxaRetornoPct: 14.1 },
      relacionamento: {
        futuroContatoStatus: "hoje", futuroContato: "2026-12-01T20:00:00Z", proximoAssunto: "Trocar chip de atendimento",
        horarioContato: "2026-11-28T14:00:00Z",
        historicoContatos: [{ id: "h-alfa-1", horarioContato: "2026-11-28T14:00:00Z", futuroContato: "2026-12-01T20:00:00Z", responsavel: "Caio Almeida", resumo: "Pediu relatório da campanha", criadoEm: "2026-11-28T14:05:00Z", criadoPor: "Conrado" }],
      },
    }),
    torreCliente({
      id: "beta-capas",
      name: "Beta Capas",
      chips: { total: 2, connected: 1, disconnected: 1 },
      campanhas: { travadas: 1, filaRestante: 1820 },
      disparos: { leadsAguardandoResposta: 6, diasSemDisparo: 4 },
    }),
    torreCliente({ id: "delta-led", name: "Delta Led", disparos: { leadsAguardandoResposta: 27, diasSemDisparo: 0, enviadosHoje: 50, taxaRetornoPct: 22.8 }, relacionamento: { futuroContatoStatus: "agendado", futuroContato: "2026-12-03T12:00:00Z", proximoAssunto: "Resultado da Black Friday" } }),
    torreCliente({ id: "gama-tintas", name: "Gama Tintas", disparos: { leadsAguardandoResposta: 7, diasSemDisparo: 3 }, relacionamento: { futuroContatoStatus: "atrasado", futuroContato: "2026-11-28T13:00:00Z", proximoAssunto: "Aprovar nova lista de leads" } }),
    torreCliente({ id: "omega-gestao", name: "Ômega Gestão", campanhas: { ativas: 0 }, disparos: { diasSemDisparo: 18 } }),
    torreCliente({ id: "sigma-spa", name: "Sigma Spa", disparos: { taxaFalhaPct: 21.2, diasSemDisparo: 2 }, campanhas: { falhasTotal: 14 } }),
    torreCliente({ id: "teta-digital", name: "Teta Digital", disparos: { diasSemDisparo: 0, enviadosHoje: 12 }, relacionamento: { futuroContatoStatus: "agendado", futuroContato: "2026-12-05T17:00:00Z", proximoAssunto: "Reunião de alinhamento" } }),
  ];
  const top = [...clientes]
    .sort((a, b) => (b.disparos.respostas30d || 0) - (a.disparos.respostas30d || 0))
    .slice(0, 5)
    .map((c, i) => ({
      posicao: i + 1, clientId: c.id, clientName: c.name, responsavel: "", disparosTotal: c.disparos.enviados30d || 0,
      disparosHoje: c.disparos.enviadosHoje, respostasTotal: (c.disparos.respostas30d || 0) + (5 - i) * 20,
      leadsResponderam: 0, taxaRetornoPct: c.disparos.taxaRetornoPct || 0, scorePerformance: 0,
    }));
  return {
    isSuperAdmin: true,
    gdAccessEnabled: true,
    colaboradoresDisponiveis: [{ nome: "Caio Almeida" }, { nome: "Gabriel Oliveira" }],
    resumoGlobal: {},
    quadroAlertas: [],
    rankingPodium: { maisDispararam: top, maisResponderam: top, maiorTaxaRetorno: top, melhorPerformance: top },
    clientes,
  };
}
