import { describe, expect, it } from "vitest";
import {
  montarLembretes,
  nivelDaEmpresa,
  ordenarFila,
  problemasDaEmpresa,
  totaisPorCaso,
} from "@/components/torreClientes/torreFila";
import type { TorreClienteItem } from "@/components/torreClientes/types";

type Parcial = {
  id?: string;
  name?: string;
  chips?: Partial<TorreClienteItem["chips"]>;
  campanhas?: Partial<TorreClienteItem["campanhas"]>;
  disparos?: Partial<TorreClienteItem["disparos"]>;
  relacionamento?: Partial<TorreClienteItem["relacionamento"]>;
};

function cliente(p: Parcial = {}): TorreClienteItem {
  return {
    id: p.id ?? "empresa",
    name: p.name ?? "Empresa",
    createdAt: "2026-01-01T00:00:00Z",
    semaforo: "saudavel",
    alertas: [],
    chips: {
      total: 1, connected: 1, disconnected: 0, restricted: 0, usedQuotaToday: 0, totalSentAllChips: 0,
      totalDailyLimit: 100, quotaExhausted: false, items: [], ...p.chips,
    },
    campanhas: {
      total: 1, ativas: 1, pausadas: 0, travadas: 0, etapasRetidas: 0, totalLeads: 0, enviadosTotal: 0,
      filaRestante: 0, falhasTotal: 0, diasSemCriarCampanha: 1, items: [], ...p.campanhas,
    },
    disparos: {
      enviadosHoje: 10, respostasHoje: 0, taxaFalhaPct: 0, leadsAguardandoResposta: 0, diasSemDisparo: 0,
      ultimoDisparoAt: null, ultimaRespostaAt: null, ...p.disparos,
    },
    relacionamento: {
      responsavel: "", horarioContato: null, futuroContato: null, futuroContatoStatus: "agendado",
      demandaAtual: "", proximoAssunto: "", historicoContatos: [], ...p.relacionamento,
    },
  };
}

describe("problemasDaEmpresa", () => {
  it("empresa em dia não tem problema nenhum", () => {
    expect(problemasDaEmpresa(cliente())).toEqual([]);
    expect(nivelDaEmpresa(cliente())).toBe("em_dia");
  });

  it("chip fora do ar é urgente e diz quanto da fila ele trava", () => {
    const p = problemasDaEmpresa(cliente({ chips: { disconnected: 2 }, campanhas: { filaRestante: 5134 } }));
    expect(p[0]).toMatchObject({ caso: "chip", gravidade: 3, numero: 2, frase: "2 chips fora do ar", detalhe: "trava 5.134 na fila" });
  });

  it("chip restrito conta como fora do ar mesmo conectado", () => {
    const p = problemasDaEmpresa(cliente({ chips: { restricted: 1, disconnected: 0 } }));
    expect(p[0]).toMatchObject({ caso: "chip", numero: 1, frase: "Chip bloqueado pelo WhatsApp" });
  });

  it("campanha travada com fila é urgente", () => {
    const p = problemasDaEmpresa(
      cliente({ campanhas: { travadas: 1, filaRestante: 104 }, disparos: { diasSemDisparo: 4 } })
    );
    expect(p[0]).toMatchObject({ caso: "campanha", gravidade: 3, numero: 104, frase: "Campanha parada", detalhe: "104 esperando · 4d sem disparo" });
  });

  it("campanha pausada sem fila não é problema", () => {
    expect(problemasDaEmpresa(cliente({ campanhas: { pausadas: 1, filaRestante: 0 } }))).toEqual([]);
  });

  it("disparou hoje nunca vira 'dias sem disparar' (bug do '0 dia(s)')", () => {
    const p = problemasDaEmpresa(cliente({ campanhas: { ativas: 0, filaRestante: 0 }, disparos: { diasSemDisparo: 0 } }));
    expect(p).toEqual([]);
  });

  it("15 dias ou mais sem disparar entra para hoje; 14 ainda não (escolha do Conrado)", () => {
    expect(problemasDaEmpresa(cliente({ campanhas: { ativas: 0 }, disparos: { diasSemDisparo: 14 } }))).toEqual([]);
    const p = problemasDaEmpresa(cliente({ campanhas: { ativas: 0 }, disparos: { diasSemDisparo: 15 } }));
    expect(p[0]).toMatchObject({ caso: "campanha", gravidade: 2, frase: "15 dias sem disparar" });
  });

  it("empresa que nunca disparou aparece", () => {
    const p = problemasDaEmpresa(cliente({ disparos: { diasSemDisparo: null } }));
    expect(p[0]).toMatchObject({ caso: "campanha", frase: "Nenhum disparo registrado" });
  });

  it("leads esperando: 5 já conta, 20 ou mais é urgente, 4 não aparece", () => {
    expect(problemasDaEmpresa(cliente({ disparos: { leadsAguardandoResposta: 4 } }))).toEqual([]);
    expect(problemasDaEmpresa(cliente({ disparos: { leadsAguardandoResposta: 5 } }))[0]).toMatchObject({ caso: "leads", gravidade: 2, numero: 5 });
    expect(problemasDaEmpresa(cliente({ disparos: { leadsAguardandoResposta: 32 } }))[0]).toMatchObject({ caso: "leads", gravidade: 3, frase: "32 leads responderam" });
  });

  it("retorno combinado vencido ou para hoje vira contato", () => {
    const venc = problemasDaEmpresa(
      cliente({ relacionamento: { futuroContatoStatus: "atrasado", futuroContato: "2026-11-28T13:00:00Z", proximoAssunto: "Lista nova" } })
    );
    expect(venc[0]).toMatchObject({ caso: "contato", gravidade: 2, frase: "Retorno combinado venceu" });
    expect(venc[0].detalhe).toContain("Lista nova");
    const hoje = problemasDaEmpresa(cliente({ relacionamento: { futuroContatoStatus: "hoje", futuroContato: "2026-12-01T18:00:00Z" } }));
    expect(hoje[0]).toMatchObject({ caso: "contato", frase: "Retorno combinado para hoje" });
  });

  it("sem agendamento NÃO vira problema (era 13 dos 45 alertas)", () => {
    expect(problemasDaEmpresa(cliente({ relacionamento: { futuroContatoStatus: "sem_agendamento" } }))).toEqual([]);
  });

  it("falha alta precisa de 15% e pelo menos 10 erros", () => {
    expect(problemasDaEmpresa(cliente({ disparos: { taxaFalhaPct: 33.9 }, campanhas: { falhasTotal: 9 } }))).toEqual([]);
    const p = problemasDaEmpresa(cliente({ disparos: { taxaFalhaPct: 33.9 }, campanhas: { falhasTotal: 101 } }));
    expect(p[0]).toMatchObject({ caso: "falha", gravidade: 2, frase: "33,9% dos envios falharam", detalhe: "101 números com erro" });
  });

  it("ordena os problemas da empresa do mais grave para o menos grave", () => {
    const p = problemasDaEmpresa(
      cliente({
        chips: { disconnected: 1 },
        disparos: { taxaFalhaPct: 20, leadsAguardandoResposta: 6 },
        campanhas: { falhasTotal: 50 },
      })
    );
    expect(p.map((x) => x.caso)).toEqual(["chip", "leads", "falha"]);
    expect(nivelDaEmpresa(cliente({ disparos: { leadsAguardandoResposta: 6 } }))).toBe("hoje");
    expect(nivelDaEmpresa(cliente({ chips: { disconnected: 1 } }))).toBe("urgente");
  });
});

describe("ordenarFila e totaisPorCaso", () => {
  const a = cliente({ id: "a", name: "Alfa", disparos: { leadsAguardandoResposta: 6 } });
  const b = cliente({ id: "b", name: "Beta", chips: { disconnected: 1 }, campanhas: { filaRestante: 900 } });
  const c = cliente({ id: "c", name: "Gama", chips: { disconnected: 2 }, campanhas: { filaRestante: 5000 } });
  const d = cliente({ id: "d", name: "Delta" });

  it("mais grave primeiro; empate pela fila travada; em dia por último", () => {
    expect(ordenarFila([d, a, b, c]).map((x) => x.id)).toEqual(["c", "b", "a", "d"]);
  });

  it("totais somam chips e leads; os outros contam empresas", () => {
    const t = totaisPorCaso([a, b, c, d]);
    expect(t.chip).toEqual({ total: 3, empresas: 2 });
    expect(t.leads).toEqual({ total: 6, empresas: 1 });
    expect(t.campanha).toEqual({ total: 0, empresas: 0 });
  });
});

describe("montarLembretes", () => {
  it("separa atrasados, hoje e próximos por data e lista quem não tem nada agendado", () => {
    const r = montarLembretes([
      cliente({ id: "p2", name: "P2", relacionamento: { futuroContatoStatus: "agendado", futuroContato: "2026-12-05T12:00:00Z", proximoAssunto: "Reunião" } }),
      cliente({ id: "p1", name: "P1", relacionamento: { futuroContatoStatus: "agendado", futuroContato: "2026-12-03T12:00:00Z" } }),
      cliente({ id: "at", name: "At", relacionamento: { futuroContatoStatus: "atrasado", futuroContato: "2026-11-28T12:00:00Z", demandaAtual: "Cobrar lista" } }),
      cliente({ id: "hj", name: "Hj", relacionamento: { futuroContatoStatus: "hoje", futuroContato: "2026-12-01T18:00:00Z" } }),
      cliente({ id: "sem", name: "Sem", relacionamento: { futuroContatoStatus: "sem_agendamento" } }),
    ]);
    expect(r.atrasados.map((l) => l.clientId)).toEqual(["at"]);
    expect(r.atrasados[0].assunto).toBe("Cobrar lista");
    expect(r.hoje.map((l) => l.clientId)).toEqual(["hj"]);
    expect(r.proximos.map((l) => l.clientId)).toEqual(["p1", "p2"]);
    expect(r.proximos[1].assunto).toBe("Reunião");
    expect(r.semAgendamento.map((s) => s.clientId)).toEqual(["sem"]);
    expect(r.urgentes).toBe(2);
  });
});
