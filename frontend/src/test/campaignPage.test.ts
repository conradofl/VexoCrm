import { describe, expect, it } from "vitest";
import type { CampaignRecipientItem, DispatchSummaryCampaign } from "@/hooks/useCampanhas";
import { campaignHeadline, campaignPeopleNumbers, personGroup, plainReason, summarizePeople, todayTimeline } from "@/lib/campaignPage";

// Página da campanha: uma conta só de pessoas. O caso real que motivou (Advocacia Exemplo, 02/12/2026) mostrava
// a mesma campanha com 2538, 9758 e 2579 "leads", e "falharam" 1 numa tela e 50 na outra. Aqui a conta fecha:
// total = enviados + na fila + não vão receber.

function p(status: string, extra: Partial<CampaignRecipientItem> = {}): CampaignRecipientItem {
  return {
    leadId: null,
    nome: "Pessoa",
    telefone: "5534999990000",
    status,
    statusLabel: "",
    sentAt: null,
    replied: false,
    repliedAt: null,
    lastInboundText: null,
    failureReason: null,
    dispatchName: null,
    ...extra,
  };
}

function camp(extra: Partial<DispatchSummaryCampaign> = {}): DispatchSummaryCampaign {
  return {
    campaignId: "c1",
    campaignName: "Terço de férias",
    chipName: "Atendimento",
    loteCount: 3,
    leadsTotal: 100,
    leadsPending: 50,
    sentTotal: 50,
    failedTotal: 0,
    repliedCount: 5,
    status: "pausada",
    statusLabel: "Pausada",
    nextScheduledAt: null,
    eta: null,
    nextSendAt: null,
    leadsActionable: { pause: 0, resume: 1, cancel: 1 },
    batches: [],
    queueBlock: null,
    ...extra,
  };
}

describe("summarizePeople", () => {
  it("fecha a conta: total = enviados + na fila + não vão receber, e responderam é parte dos enviados", () => {
    const items = [
      p("sent", { replied: true }),
      p("sent"),
      p("sent"),
      p("pending"),
      p("claimed"),
      p("skipped", { failureReason: "Já recebeu em outro lote deste ciclo da campanha" }),
      p("invalid_number", { statusLabel: "Número inválido" }),
      p("failed", { failureReason: "Token de autenticacao invalido para a Evolution API (HTTP 401). Verifique o dispatch_webhook_token." }),
    ];
    const s = summarizePeople(items);
    expect(s.total).toBe(8);
    expect(s.enviados).toBe(3);
    expect(s.responderam).toBe(1);
    expect(s.naFila).toBe(2);
    expect(s.naoVaoReceber).toBe(3);
    expect(s.enviados + s.naFila + s.naoVaoReceber).toBe(s.total);
  });

  it("pulado (já recebeu) não vai para a fila: ele não vai receber", () => {
    expect(personGroup(p("skipped"))).toBe("fora");
    expect(summarizePeople([p("skipped")]).naFila).toBe(0);
  });

  it("agrupa os motivos em português simples, do maior para o menor", () => {
    const s = summarizePeople([
      p("skipped", { failureReason: 'Já recebeu a campanha "Terço de férias 1" (pulado por decisão)' }),
      p("skipped", { failureReason: 'Já recebeu a campanha "Terço de férias 1" (pulado por decisão)' }),
      p("invalid_number", { failureReason: 'Limpeza antes do envio: número que já deu "não existe no WhatsApp"' }),
    ]);
    expect(s.motivos).toEqual([
      { texto: 'Já recebeu a campanha "Terço de férias 1"', quantidade: 2 },
      { texto: "Número sem WhatsApp", quantidade: 1 },
    ]);
  });
});

describe("plainReason", () => {
  it("tira o jargão técnico do erro da Evolution", () => {
    const t = plainReason("Token de autenticacao invalido para a Evolution API (HTTP 401). Verifique o dispatch_webhook_token nas configuracoes da empresa.");
    expect(t).not.toMatch(/Evolution|HTTP|token/i);
    expect(t).toMatch(/chip/i);
  });
  it("sem texto, usa o rótulo do status", () => {
    expect(plainReason(null, "Número inválido")).toBe("Número sem WhatsApp");
  });
});

describe("campaignHeadline: por que não está saindo", () => {
  it("cota do chip: tom de aviso e sem botão (volta sozinha)", () => {
    const h = campaignHeadline(
      camp({ batches: [{ id: "b", status: "paused", sentCount: 0, failedCount: 0, targetCount: 10, scheduledAt: null, createdAt: "", errorMessage: "Pausado — cota diária do chip atingida (50/50). Retoma amanhã." }] })
    );
    expect(h.tone).toBe("warn");
    expect(h.why).toMatch(/cota/);
    expect(h.action).toBeNull();
  });

  it("pausa da equipe: mostra quem pausou e oferece Retomar", () => {
    const h = campaignHeadline(
      camp({ batches: [{ id: "b", status: "paused", sentCount: 0, failedCount: 0, targetCount: 10, scheduledAt: null, createdAt: "", errorMessage: "Pausado pela equipe em 02/12 15:10." }] })
    );
    expect(h.title).toBe("Pausada pela equipe");
    expect(h.action).toBe("retomar");
  });

  it("chip fora do ar na fila de resposta: vermelho com Trocar chip", () => {
    const h = campaignHeadline(
      camp({ status: "enviando", queueBlock: { reason: "chip_offline", message: "O chip saiu do aparelho.", chipName: "Comercial 2", connectionState: "close", since: "", retryAfter: "", attempts: 1 } })
    );
    expect(h.tone).toBe("bad");
    expect(h.action).toBe("trocar_chip");
  });

  it("pausa antiga sem motivo continua dizendo alguma coisa", () => {
    const h = campaignHeadline(camp({ batches: [{ id: "b", status: "paused", sentCount: 0, failedCount: 0, targetCount: 10, scheduledAt: null, createdAt: "", errorMessage: null }] }));
    expect(h.why.length).toBeGreaterThan(10);
  });
});

describe("todayTimeline", () => {
  it("conta os envios de hoje, lista as respostas e termina com o estado de agora", () => {
    const now = new Date(2026, 11, 2, 16, 0);
    const hoje = (h: number, m: number) => new Date(2026, 11, 2, h, m).toISOString();
    const ontem = new Date(2026, 11, 1, 10, 0).toISOString();
    const items = [
      p("sent", { sentAt: hoje(8, 0) }),
      p("sent", { sentAt: hoje(14, 47), replied: true, repliedAt: hoje(15, 48), nome: "Marta", lastInboundText: "1" }),
      p("sent", { sentAt: ontem }),
    ];
    const h = campaignHeadline(camp());
    const ev = todayTimeline(items, h, now);
    expect(ev[0].label).toMatch(/^2 mensagens enviadas/);
    expect(ev.some((e) => e.label.startsWith('Marta respondeu: "1"'))).toBe(true);
    expect(ev[ev.length - 1].at).toBe("agora");
  });
});

describe("campaignPeopleNumbers: cartão e lista contam pessoas", () => {
  it("[OBRIGATÓRIO] com contagem por pessoa do servidor, usa ela (Terço 3: 58 pessoas, não 9758 de soma de lotes)", () => {
    expect(campaignPeopleNumbers({ pessoas: { receberam: 58, responderam: 10, falharam: 22 }, sentTotal: 9758, repliedCount: 3, failedTotal: 1 }))
      .toEqual({ enviados: 58, responderam: 10, falharam: 22 });
  });
  it("servidor antigo (sem pessoas): cai nos números dos lotes", () => {
    expect(campaignPeopleNumbers({ pessoas: null, sentTotal: 7, repliedCount: 2, failedTotal: 1 })).toEqual({ enviados: 7, responderam: 2, falharam: 1 });
  });
});
