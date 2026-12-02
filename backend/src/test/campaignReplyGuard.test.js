// Trava do envio liberado pela resposta (campaign/replyGuard.js). Caso real: GD 1 (02/12/2026), robô de fatura da HS
// Consórcios liberou a etapa 2 de uma campanha com lotes pausados e chip apagado, 26 dias depois do passo 1.
import { describe, expect, it } from "vitest";
import {
  evaluateReplyContinuation,
  isAutomatedInbound,
  isCampaignEnded,
  isCampaignStopped,
  isLotStopped,
  isReplyTooOld,
  queueAllowedByLots,
  readInboundShape,
} from "../campaign/replyGuard.js";

const HS =
  "✅ Olá, esse é o canal oficial da *HS Consórcios* para *envio de sua Fatura* no WhatsApp!\n\nValor: 423,56\nVencimento: 10/12/26\nLinha Digitável: 0339900037\n\n*Ficou com dúvidas ou deseja se descadastrar?*";
const SERASA = "Olá, Caio\n\nUma dívida vinculada ao seu CPF apresenta um valor atualizado pra negociar no *Feirão Serasa Limpa Nome*.";
const COOPACREDI =
  "Olá, tudo bem?\nNeste momento estou em atendimento, mas pode ficar tranquilo pois nossa Central de Relacionamento Conecta Coopacredi irá lhe atender. 🤝";

const NOW = Date.parse("2026-12-02T11:07:27Z");
const dias = (n) => new Date(NOW - n * 86400000).toISOString();

describe("estado de campanha e lote", () => {
  it("reconhece os estados que o banco usa (paused/cancelled/archived), não só 'pausada'", () => {
    for (const s of ["paused", "PAUSED", "pausada", "cancelled", "archived", "failed"]) expect(isCampaignStopped(s)).toBe(true);
    for (const s of ["active", "draft", "scheduled", "processing", null, undefined]) expect(isCampaignStopped(s)).toBe(false);
    expect(isLotStopped("paused")).toBe(true);
    expect(isLotStopped("cancelled")).toBe(true);
    expect(isLotStopped("done")).toBe(false);
    expect(isLotStopped("scheduled")).toBe(false);
  });

  it("encerrada (cancelled/archived) é diferente de pausada: só encerrada barra a etapa depois da resposta", () => {
    for (const s of ["cancelled", "CANCELLED", "cancelada", "archived", "arquivada"]) expect(isCampaignEnded(s)).toBe(true);
    for (const s of ["paused", "pausada", "active", "draft", "failed", null, undefined]) expect(isCampaignEnded(s)).toBe(false);
  });

  it("fila só inicia lead novo sem lotes ou com lote vivo", () => {
    expect(queueAllowedByLots([])).toBe(true);
    expect(queueAllowedByLots(null)).toBe(true);
    // GD 1 em 26/11: 9 pausados + 1 concluído
    expect(queueAllowedByLots(["paused", "paused", "done"])).toBe(false);
    expect(queueAllowedByLots(["cancelled"])).toBe(false);
    expect(queueAllowedByLots(["done", "scheduled"])).toBe(true);
    expect(queueAllowedByLots(["running"])).toBe(true);
  });
});

describe("mensagem de robô", () => {
  it("barra os gatilhos reais da GD 1", () => {
    expect(isAutomatedInbound({ text: HS })).toBe(true);
    expect(isAutomatedInbound({ text: SERASA })).toBe(true);
    expect(isAutomatedInbound({ text: COOPACREDI })).toBe(true);
    expect(isAutomatedInbound({ rawType: "templateMessage", text: "Olá" })).toBe(true);
    expect(isAutomatedInbound({ messageType: "interactiveMessage" })).toBe(true);
    expect(isAutomatedInbound({ messageType: "buttonsMessage" })).toBe(true);
  });

  it("não barra gente respondendo (respostas reais da GD 1 e de outras campanhas)", () => {
    for (const t of [
      "Boa tarde, tudo bem",
      "Oie! Boa tarde!",
      "e fala Caio beleza meu amigo boa tarde e aí como é que tá as coisas",
      "bem e vc?",
      "Caio",
      "Tenho interesse, aceita boleto?",
      "pode me mandar o valor da fatura?",
      "[sticker]",
      "",
    ]) {
      expect(isAutomatedInbound({ messageType: "conversation", text: t })).toBe(false);
    }
    expect(isAutomatedInbound({ messageType: "audioMessage", text: "Leonardo" })).toBe(false);
  });

  it("lê tipo e texto do corpo do webhook do Evolution", () => {
    const body = { data: { messageType: "templateMessage", message: { templateMessage: { hydratedTemplate: { hydratedContentText: HS } } } } };
    const shape = readInboundShape(body);
    expect(shape.messageType).toBe("templateMessage");
    expect(shape.rawType).toBe("templateMessage");
    expect(shape.text).toContain("canal oficial");
    expect(readInboundShape({ message: "oi", rawType: "conversation" })).toEqual({ messageType: null, rawType: "conversation", text: "oi" });
    expect(readInboundShape(undefined).text).toBe("");
  });
});

describe("idade da resposta", () => {
  it("mais de 7 dias depois do passo 1 não libera; sem carimbo não barra", () => {
    expect(isReplyTooOld({ updatedAt: dias(26) }, NOW)).toBe(true);
    expect(isReplyTooOld({ updatedAt: dias(1) }, NOW)).toBe(false);
    expect(isReplyTooOld({ firstSentAt: dias(26), updatedAt: dias(0) }, NOW)).toBe(true);
    expect(isReplyTooOld({}, NOW)).toBe(false);
  });
});

describe("evaluateReplyContinuation", () => {
  const base = {
    campaign: { status: "active" },
    lot: { status: "done", evolution_instance_id: "chip-1" },
    lotChipExists: true,
    progress: { updatedAt: dias(0.01) },
    inbound: { messageType: "conversation", text: "Boa tarde, tudo bem" },
    nowMs: NOW,
  };

  it("libera resposta de gente, no prazo, campanha e lote vivos", () => {
    expect(evaluateReplyContinuation(base)).toEqual({ allowed: true });
    expect(evaluateReplyContinuation({ ...base, lot: null, lotChipExists: null })).toEqual({ allowed: true });
  });

  it("caso HS Consórcios 02/12: barra (chip apagado, 26 dias e robô; lote pausado sozinho não barra mais)", () => {
    const hs = {
      campaign: { status: "active" },
      lot: { status: "paused", evolution_instance_id: "5e6eb8d0" },
      lotChipExists: false,
      progress: { status: "aguardando_usuario", nextStepIndex: 1, updatedAt: dias(26) },
      inbound: { rawType: "templateMessage", text: HS },
      nowMs: NOW,
    };
    expect(evaluateReplyContinuation(hs).allowed).toBe(false);
    expect(evaluateReplyContinuation(hs).reason).toBe("lot_chip_missing");
    expect(evaluateReplyContinuation({ ...hs, lotChipExists: true }).reason).toBe("reply_too_old");
    expect(evaluateReplyContinuation({ ...hs, lotChipExists: true, progress: { updatedAt: dias(0.01) } }).reason).toBe("automated_inbound");
  });

  it("caso Advocacia Almeida 02/12: campanha pausada para editar, lote cancelado, 'Sim' 1h20 depois LIBERA a etapa", () => {
    const rose = {
      campaign: { status: "paused" },
      lot: { status: "cancelled", evolution_instance_id: "chip-almeida" },
      lotChipExists: true,
      progress: { status: "aguardando_usuario", nextStepIndex: 1, updatedAt: new Date(NOW - 79 * 60000).toISOString() },
      inbound: { messageType: "conversation", text: "Sim." },
      nowMs: NOW,
    };
    expect(evaluateReplyContinuation(rose)).toEqual({ allowed: true });
    expect(evaluateReplyContinuation({ ...rose, lot: { ...rose.lot, status: "paused" } })).toEqual({ allowed: true });
    expect(evaluateReplyContinuation({ ...rose, campaign: { status: "cancelled" } }).reason).toBe("campaign_ended");
  });

  it("cada trava sozinha barra", () => {
    expect(evaluateReplyContinuation({ ...base, campaign: { status: "cancelled" } }).reason).toBe("campaign_ended");
    expect(evaluateReplyContinuation({ ...base, campaign: { status: "archived" } }).reason).toBe("campaign_ended");
    expect(evaluateReplyContinuation({ ...base, lotChipExists: false }).reason).toBe("lot_chip_missing");
    expect(evaluateReplyContinuation({ ...base, progress: { updatedAt: dias(26) } }).reason).toBe("reply_too_old");
    expect(evaluateReplyContinuation({ ...base, inbound: { text: HS } }).reason).toBe("automated_inbound");
  });
});
