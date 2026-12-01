// Contrato do GET /api/superadmin/torre-clientes (backend/src/domains/superadmin/torreClientesService.js).

export interface TorreChipItem {
  id: string;
  name: string;
  phone: string | null;
  connected: boolean;
  connectionState: string;
  chipState: string;
  usedToday: number;
  totalSent: number;
  dailyLimit: number;
  isDefault: boolean;
  balancePercentToday: number;
  balancePercentTotal: number;
}

export interface TorreCampaignItem {
  id: string;
  name: string;
  status: string;
  startsAt: string | null;
  completedAt: string | null;
  estimatedEndAt: string | null;
  totalLeads: number;
  sentCount: number;
  remainingInQueue: number;
  failedCount: number;
  stepsCount?: number;
  isStuck?: boolean;
  pauseReason: string | null;
  lastTriggeredAt: string | null;
}

export interface TorreContatoLog {
  id: string;
  horarioContato: string;
  futuroContato: string | null;
  responsavel: string;
  resumo: string;
  proximoAssunto?: string;
  criadoEm: string;
  criadoPor: string;
}

export interface TorrePodiumEntry {
  posicao: number;
  clientId: string;
  clientName: string;
  responsavel: string;
  disparosTotal: number;
  disparosHoje: number;
  respostasTotal: number;
  leadsResponderam: number;
  taxaRetornoPct: number;
  scorePerformance: number;
}

export interface TorreRankingPodium {
  maisDispararam: TorrePodiumEntry[];
  maisResponderam: TorrePodiumEntry[];
  maiorTaxaRetorno: TorrePodiumEntry[];
  melhorPerformance: TorrePodiumEntry[];
}

export type FuturoContatoStatus = "atrasado" | "hoje" | "agendado" | "sem_agendamento";

export interface TorreClienteItem {
  id: string;
  name: string;
  createdAt: string;
  semaforo: "critico" | "atencao" | "saudavel";
  alertas: string[];
  chips: {
    total: number;
    connected: number;
    disconnected: number;
    restricted?: number;
    usedQuotaToday: number;
    totalSentAllChips: number;
    totalDailyLimit: number;
    quotaExhausted?: boolean;
    items: TorreChipItem[];
  };
  campanhas: {
    total: number;
    ativas: number;
    pausadas: number;
    travadas?: number;
    etapasRetidas?: number;
    totalLeads: number;
    enviadosTotal: number;
    filaRestante: number;
    falhasTotal: number;
    diasSemCriarCampanha?: number | null;
    items: TorreCampaignItem[];
  };
  disparos: {
    enviadosHoje: number;
    respostasHoje: number;
    enviados30d?: number;
    respostas30d?: number;
    leadsQueResponderam?: number;
    taxaRetornoPct?: number;
    taxaFalhaPct?: number;
    scorePerformance?: number;
    leadsAguardandoResposta?: number;
    diasSemDisparo?: number | null;
    ultimoDisparoAt: string | null;
    ultimaRespostaAt: string | null;
  };
  relacionamento: {
    responsavel: string;
    telefoneEmpresa?: string;
    instrucaoWandinha?: string;
    horarioContato: string | null;
    futuroContato: string | null;
    futuroContatoStatus: FuturoContatoStatus;
    demandaAtual: string;
    proximoAssunto: string;
    historicoContatos: TorreContatoLog[];
  };
}

export interface ColaboradorOption {
  nome: string;
  cargo?: string;
  telefone?: string;
}

/** O que a gaveta manda salvar quando registra ou edita um contato. */
export interface ContatoPayload {
  responsavel: string;
  telefoneEmpresa: string;
  instrucaoWandinha: string;
  horarioContato: string;
  futuroContato: string | null;
  resumo: string;
  proximoAssunto: string;
}

/** O que a gaveta manda salvar na configuração da Wandinha. */
export interface WandinhaPayload {
  responsavel: string;
  telefoneEmpresa: string;
  instrucaoWandinha: string;
}
