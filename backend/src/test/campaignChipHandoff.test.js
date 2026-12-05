import { describe, expect, it, vi, beforeEach } from "vitest";

const mockInstances = [
  {
    id: "chip-a-batedor-uuid",
    name: "CHIP BATEDOR",
    dispatch_webhook_url: "https://evo.vexo.com.br/message/sendText/chip-batedor",
    dispatch_webhook_token: "token-chip-a",
    is_default: true,
    active: true,
  },
  {
    id: "chip-b-fechador-uuid",
    name: "CHIP FECHADOR",
    dispatch_webhook_url: "https://evo.vexo.com.br/message/sendText/chip-fechador",
    dispatch_webhook_token: "token-chip-b",
    is_default: false,
    active: true,
  },
  {
    id: "chip-c-consultor2-uuid",
    name: "CHIP CONSULTOR 2",
    dispatch_webhook_url: "https://evo.vexo.com.br/message/sendText/chip-consultor2",
    dispatch_webhook_token: "token-chip-c",
    is_default: false,
    active: true,
  },
];

let mockHealthStatus = { state: "open" };
let mockEvolutionPayloads = [];
let mockDispatchedCalls = [];
let mockCampaignData = null;
let mockDispatchData = null;
let mockLeadImportItemData = null;
let mockInsertedLeadMessages = [];
let mockUpdatedLeads = [];
let mockUpdatedProgressPatches = [];

vi.mock("../services/evolution.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getLeadClientEvolutionInstances: vi.fn(async () => mockInstances),
    checkEvolutionInstanceHealth: vi.fn(async () => {
      if (mockHealthStatus.shouldThrow) {
        throw new Error(mockHealthStatus.errorMessage || "Instância desconectada");
      }
      return mockHealthStatus;
    }),
    resolveInstanceIdentifier: vi.fn(async ({ identifier }) => {
      const id = String(identifier || "").trim().toLowerCase();
      const matched = mockInstances.find(
        (i) =>
          i.id.toLowerCase() === id ||
          i.name.toLowerCase() === id ||
          actual.extractEvolutionInstanceSlug(i.dispatch_webhook_url)?.toLowerCase() === id
      );
      return {
        canonicalName: matched?.name || identifier,
        aliases: matched ? [matched.id, matched.name, actual.extractEvolutionInstanceSlug(matched.dispatch_webhook_url)] : [identifier],
        chip: matched || null,
      };
    }),
  };
});

vi.mock("../campaign-outbound.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    postEvolutionPayload: vi.fn(async (url, token, payload) => {
      mockEvolutionPayloads.push({ url, token, payload });
      return { ok: true };
    }),
    dispatchCampaignSequence: vi.fn(async (args) => {
      mockDispatchedCalls.push(args);
      const stepsToDispatch = args.steps || args.analyticsMeta?.sequence || [];
      if (typeof args.onStepDispatched === "function" && Array.isArray(stepsToDispatch) && stepsToDispatch.length > 0) {
        await args.onStepDispatched({
          step: stepsToDispatch[0],
          stepIndex: 0,
          sentAt: new Date().toISOString(),
          instanceName: "CHIP BATEDOR",
          activeChip: { instanceId: "chip-a-batedor-uuid", instanceName: "CHIP BATEDOR" },
        });
      }
      return {
        summary: {
          successCount: 1,
          failureCount: 0,
          successPhones: ["5534984400049"],
          failures: [],
          warnings: [],
        },
      };
    }),
  };
});

let mockSimulateOldSchema = false;
// Bastões já dados na campanha, por chip fechador (a vez exata conta em campaign_lead_state).
let mockBastoesPorChip = {};

vi.mock("../services/database.js", () => {
  const createChain = (table) => {
    let selectedColumns = "";
    const chain = {
      eq: () => chain,
      in: () => chain,
      not: () => chain,
      order: () => chain,
      limit: () => chain,
      select: (cols) => {
        selectedColumns = String(cols || "");
        return chain;
      },
      maybeSingle: async () => {
        if (table === "campaigns") return { data: mockCampaignData, error: null };
        if (table === "campaign_dispatches") {
          if (mockSimulateOldSchema && selectedColumns.includes("dispatch_options")) {
            return { data: null, error: { code: "42703", message: 'column "dispatch_options" does not exist' } };
          }
          return { data: mockDispatchData, error: null };
        }
        if (table === "lead_import_items") return { data: mockLeadImportItemData, error: null };
        return { data: null, error: null };
      },
      update: (data) => {
        if (table === "leads") mockUpdatedLeads.push(data);
        if (table === "lead_import_items") mockUpdatedProgressPatches.push(data);
        return chain;
      },
      insert: async (data) => {
        if (table === "lead_messages") {
          const payload = Array.isArray(data) ? data[0] : data;
          if (mockSimulateOldSchema && payload?.dispatch_id) {
            return { data: null, error: { code: "42703", message: 'column "dispatch_id" does not exist' } };
          }
          if (Array.isArray(data)) mockInsertedLeadMessages.push(...data);
          else mockInsertedLeadMessages.push(data);
          return { data, error: null };
        }
        return chain;
      },
    };
    return chain;
  };

  return {
    supabase: {
      from: (table) => {
        return {
          select: (cols) => createChain(table).select(cols),
          update: (data) => {
            if (table === "leads") mockUpdatedLeads.push(data);
            if (table === "lead_import_items") mockUpdatedProgressPatches.push(data);
            return createChain(table);
          },
          insert: async (data) => {
            return createChain(table).insert(data);
          },
        };
      },
    },
    pgDatabasePool: {
      query: vi.fn(async (sql, params) => {
        if (sql.includes("FROM public.campaign_lead_state") && sql.includes("handoffTargetChipId")) {
          return { rows: Object.entries(mockBastoesPorChip).map(([chip_id, bastoes]) => ({ chip_id, bastoes })) };
        }
        if (sql.includes("FROM public.campaign_dispatch_runs")) {
          return { rows: [{ evolution_instance_id: "chip-a-batedor-uuid" }] };
        }
        // Gravação atômica do andamento (campaign/progressSql.js): registra o patch da campanha como o update antigo.
        if (sql.includes("UPDATE public.lead_import_items SET normalized_data")) {
          const [, itemId, campaignId, patchJson] = params;
          const normalized_data = { campaign_progress: { [campaignId]: JSON.parse(patchJson) } };
          mockUpdatedProgressPatches.push({ normalized_data });
          return { rows: [{ id: itemId, normalized_data, status_conversa: null, ultima_interacao_bot: null, ultima_interacao_usuario: null }] };
        }
        return { rows: [] };
      }),
    },
  };
});

import { continueCampaignLeadFromReply, executeCampaignChipHandoff } from "../campaign/dispatch.js";

describe("Passagem de Bastão entre Chips na Campanha (Transbordo / Handoff Ativo)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEvolutionPayloads = [];
    mockDispatchedCalls = [];
    mockInsertedLeadMessages = [];
    mockUpdatedLeads = [];
    mockUpdatedProgressPatches = [];
    mockHealthStatus = { state: "open" };
    mockSimulateOldSchema = false;
    mockBastoesPorChip = {};

    mockCampaignData = {
      id: "camp-handoff-1",
      name: "Campanha Fria com Handoff",
      client_id: "tenant-vexo",
      status: "running",
      analytics_meta: {
        sequence: [
          { id: "step-1", type: "text", order: 1, text: "Olá! Tudo bem?", triggerMode: "immediate", enabled: true },
          { id: "step-2", type: "text", order: 2, text: "Gostaria de ver as opções?", triggerMode: "after_reply", enabled: true },
        ],
        dispatchOptions: {
          waitForReply: true,
          evolutionInstanceId: "chip-a-batedor-uuid",
          handoffEnabled: true,
          handoffChipId: "chip-b-fechador-uuid",
          handoffChipIds: ["chip-b-fechador-uuid"],
          handoffBridgingText: "Perfeito, {{nome}}! Vou pedir para o nosso especialista te chamar agora no WhatsApp dele para alinhar todos os detalhes.",
          handoffOpenerText: "Olá {{nome}}! Minha equipe me passou seu contato sobre nosso evento/campanha. Como posso te ajudar?",
        },
      },
    };

    mockDispatchData = {
      evolution_instance_id: "chip-a-batedor-uuid",
    };

    mockLeadImportItemData = {
      id: "item-lead-123",
      normalized_data: {
        nome: "Carlos Silva",
        primeiro_nome: "Carlos",
        telefone: "5534984400049",
        campaign_progress: {
          "camp-handoff-1": {
            status: "aguardando_usuario",
            leadStatus: "aguardando_resposta",
            nextStepIndex: 1,
            sentSteps: [0],
            leadName: "Carlos Silva",
          },
        },
      },
    };
  });

  describe("Teste 1: Conclusão de passos no Chip A -> Disparo de aviso no Chip A -> Abertura no Chip B", () => {
    it("conclui passos, envia mensagem ponte no Chip A e dispara abertura no Chip B com variáveis preenchidas", async () => {
      const campaignMatch = {
        id: "camp-handoff-1",
        leadImportItem: {
          id: "item-lead-123",
          progress: {
            waitForReply: true,
            status: "aguardando_usuario",
            nextStepIndex: 1,
            sentSteps: [0],
            dispatchId: "disp-1",
            leadName: "Carlos Silva",
          },
          normalized_data: {
            nome: "Carlos Silva",
            primeiro_nome: "Carlos",
            telefone: "5534984400049",
          },
        },
      };

      const result = await continueCampaignLeadFromReply({
        clientId: "tenant-vexo",
        phone: "5534984400049",
        campaignMatch,
        replyPayload: {
          instance: "chip-batedor",
          text: "Sim, gostaria de ver!",
        },
        delayMs: 1,
      });

      expect(result.continued).toBe(true);

      const bridgeCall = mockEvolutionPayloads.find(
        (p) => p.url === "https://evo.vexo.com.br/message/sendText/chip-batedor"
      );
      expect(bridgeCall).toBeDefined();
      expect(bridgeCall.payload.text).toContain("Perfeito, Carlos Silva!");
      expect(bridgeCall.payload.campaign.mode).toBe("campaign_handoff_bridge");

      const openerCall = mockEvolutionPayloads.find(
        (p) => p.url === "https://evo.vexo.com.br/message/sendText/chip-fechador"
      );
      expect(openerCall).toBeDefined();
      expect(openerCall.payload.text).toContain("Olá Carlos Silva! Minha equipe me passou seu contato");
      expect(openerCall.payload.campaign.mode).toBe("campaign_handoff_opener");

      const bridgeMessage = mockInsertedLeadMessages.find(
        (m) => m.meta?.is_handoff_bridge === true
      );
      expect(bridgeMessage).toBeDefined();
      expect(bridgeMessage.instance_name || bridgeMessage.instanceName).toBe("CHIP BATEDOR");
      expect(bridgeMessage.meta.transferred_to_chip).toBe("CHIP FECHADOR");

      const openerMessage = mockInsertedLeadMessages.find(
        (m) => m.meta?.is_handoff_opener === true
      );
      expect(openerMessage).toBeDefined();
      expect(openerMessage.instance_name || openerMessage.instanceName).toBe("CHIP FECHADOR");
      expect(openerMessage.meta.transferred_from_chip).toBe("CHIP BATEDOR");

      const leadUpdate = mockUpdatedLeads.find((u) => u.assigned_chip === "CHIP FECHADOR");
      expect(leadUpdate).toBeDefined();
      expect(leadUpdate.lead_temperature).toBe("QUENTE");

      const progressUpdate = mockUpdatedProgressPatches.find(
        (p) => p.normalized_data?.campaign_progress?.["camp-handoff-1"]?.handoffCompleted === true
      );
      expect(progressUpdate).toBeDefined();
    });
  });

  describe("Teste 2: Idempotência: lead respondendo novamente após handoff não redispara a abertura", () => {
    it("não dispara transbordo nem mensagem de abertura se handoffCompleted já for true", async () => {
      const alreadyHandoffProgress = {
        handoffCompleted: true,
        handoffAt: "2026-10-17T09:00:00.000Z",
        handoffTargetChipId: "chip-b-fechador-uuid",
        leadName: "Carlos Silva",
      };

      const handoffResult = await executeCampaignChipHandoff({
        clientId: "tenant-vexo",
        campaign: mockCampaignData,
        lead: { id: "lead-1", nome: "Carlos Silva" },
        phone: "5534984400049",
        chipA: { name: "CHIP BATEDOR" },
        progress: alreadyHandoffProgress,
        leadImportItemId: "item-lead-123",
        delayMs: 1,
      });

      expect(handoffResult.executed).toBe(false);
      expect(handoffResult.reason).toBe("handoff_already_completed");
      expect(mockEvolutionPayloads.length).toBe(0);
      expect(mockInsertedLeadMessages.length).toBe(0);
    });
  });

  describe("Teste 3: Chip B desconectado: sistema trata com segurança sem travar o processo", () => {
    it("captura falha de saúde do Chip B e salva no progresso sem quebrar o fluxo", async () => {
      mockHealthStatus = { shouldThrow: true, errorMessage: "Evolution socket closed" };

      const handoffResult = await executeCampaignChipHandoff({
        clientId: "tenant-vexo",
        campaign: mockCampaignData,
        lead: { id: "lead-1", nome: "Carlos Silva" },
        phone: "5534984400049",
        chipA: { name: "CHIP BATEDOR" },
        progress: { leadName: "Carlos Silva" },
        leadImportItemId: "item-lead-123",
        delayMs: 1,
      });

      expect(handoffResult.executed).toBe(false);
      expect(handoffResult.reason).toBe("chip_b_disconnected");
      expect(handoffResult.error).toContain("Evolution socket closed");

      const failureProgressUpdate = mockUpdatedProgressPatches.find(
        (p) => p.normalized_data?.campaign_progress?.["camp-handoff-1"]?.handoffFailed === true
      );
      expect(failureProgressUpdate).toBeDefined();
      expect(
        failureProgressUpdate.normalized_data.campaign_progress["camp-handoff-1"].handoffError
      ).toContain("Evolution socket closed");

      const openerCall = mockEvolutionPayloads.find(
        (p) => p.url === "https://evo.vexo.com.br/message/sendText/chip-fechador"
      );
      expect(openerCall).toBeUndefined();
    });
  });

  describe("Teste 4: Rodízio de Múltiplos Chips no Transbordo (Round-Robin)", () => {
    it("alterna exato: cada bastão vai para o chip fechador com menos bastões na campanha, não pela posição do lead", async () => {
      const multiChipCampaign = {
        ...mockCampaignData,
        analytics_meta: {
          ...mockCampaignData.analytics_meta,
          dispatchOptions: {
            ...mockCampaignData.analytics_meta.dispatchOptions,
            handoffChipIds: ["chip-b-fechador-uuid", "chip-c-consultor2-uuid"],
          },
        },
      };

      // Nenhum bastão ainda -> empate -> primeiro da tela (Chip B)
      const handoffResult0 = await executeCampaignChipHandoff({
        clientId: "tenant-vexo",
        campaign: multiChipCampaign,
        lead: { id: "lead-0", nome: "Lead Zero" },
        phone: "5534984400049",
        chipA: { name: "CHIP BATEDOR" },
        progress: { leadIndex: 0, leadName: "Lead Zero" },
        delayMs: 1,
      });

      expect(handoffResult0.executed).toBe(true);
      expect(handoffResult0.transferredTo).toBe("CHIP FECHADOR");
      expect(handoffResult0.targetChipIndex).toBe(0);

      // Chip B já tem 1 -> Chip C
      mockBastoesPorChip = { "chip-b-fechador-uuid": 1 };
      const handoffResult1 = await executeCampaignChipHandoff({
        clientId: "tenant-vexo",
        campaign: multiChipCampaign,
        lead: { id: "lead-1", nome: "Lead Um" },
        phone: "5534984400050",
        chipA: { name: "CHIP BATEDOR" },
        progress: { leadIndex: 1, leadName: "Lead Um" },
        delayMs: 1,
      });

      expect(handoffResult1.executed).toBe(true);
      expect(handoffResult1.transferredTo).toBe("CHIP CONSULTOR 2");
      expect(handoffResult1.targetChipIndex).toBe(1);

      // 1 a 1 -> empate -> Chip B de novo
      mockBastoesPorChip = { "chip-b-fechador-uuid": 1, "chip-c-consultor2-uuid": 1 };
      const handoffResult2 = await executeCampaignChipHandoff({
        clientId: "tenant-vexo",
        campaign: multiChipCampaign,
        lead: { id: "lead-2", nome: "Lead Dois" },
        phone: "5534984400051",
        chipA: { name: "CHIP BATEDOR" },
        progress: { leadIndex: 2, leadName: "Lead Dois" },
        delayMs: 1,
      });

      expect(handoffResult2.executed).toBe(true);
      expect(handoffResult2.transferredTo).toBe("CHIP FECHADOR");
      expect(handoffResult2.targetChipIndex).toBe(0);
    });
  });

  describe("Teste 5: Decoupling e Snapshot Imutável do Lote (Frente C)", () => {
    it("executa handoff com sucesso mesmo se a campanha ativa teve handoff desabilitado após o disparo do lote", async () => {
      // A campanha no banco foi editada depois e handoff foi desmarcado
      mockCampaignData = {
        id: "camp-handoff-edited",
        name: "Campanha Editada",
        client_id: "tenant-vexo",
        status: "running",
        analytics_meta: {
          sequence: [
            { id: "step-1", type: "text", order: 1, text: "Olá!", triggerMode: "immediate", enabled: true },
            { id: "step-2", type: "text", order: 2, text: "Gostaria de ver?", triggerMode: "after_reply", enabled: true },
          ],
          dispatchOptions: {
            waitForReply: true,
            evolutionInstanceId: "chip-a-batedor-uuid",
            handoffEnabled: false, // <-- EDITADA: desabilitado na campanha!
          },
        },
      };

      // O lote gravado no banco tem o snapshot com handoffEnabled: true!
      mockDispatchData = {
        id: "disp-frozen-snapshot",
        evolution_instance_id: "chip-a-batedor-uuid",
        dispatch_options: {
          waitForReply: true,
          evolutionInstanceId: "chip-a-batedor-uuid",
          handoffEnabled: true,
          handoffChipId: "chip-b-fechador-uuid",
          handoffChipIds: ["chip-b-fechador-uuid"],
          handoffBridgingText: "Aviso da ponte para {{nome}}",
          handoffOpenerText: "Olá {{nome}}, sou o especialista!",
        },
      };

      const campaignMatch = {
        id: "camp-handoff-edited",
        leadImportItem: {
          id: "item-lead-snapshot",
          progress: {
            waitForReply: true,
            status: "aguardando_usuario",
            nextStepIndex: 1,
            sentSteps: [0],
            dispatchId: "disp-frozen-snapshot",
            leadName: "Marcos Paulo",
          },
          normalized_data: {
            nome: "Marcos Paulo",
            telefone: "5534984400049",
          },
        },
      };

      const result = await continueCampaignLeadFromReply({
        clientId: "tenant-vexo",
        phone: "5534984400049",
        campaignMatch,
        replyPayload: {
          instance: "chip-batedor",
          text: "Sim!",
        },
        delayMs: 1,
      });

      expect(result.continued).toBe(true);
      expect(result.handoff?.executed).toBe(true);
      expect(result.handoff?.transferredTo).toBe("CHIP FECHADOR");

      // Verifica que as mensagens geradas (passo 2, bridge, opener) possuem dispatch_id gravado
      const step2Message = mockInsertedLeadMessages.find((m) => m.meta?.source === "campaign_reply_progression");
      expect(step2Message).toBeDefined();
      expect(step2Message.dispatch_id).toBe("disp-frozen-snapshot");
      expect(step2Message.meta.dispatchId).toBe("disp-frozen-snapshot");

      const bridgeMessage = mockInsertedLeadMessages.find((m) => m.meta?.is_handoff_bridge === true);
      expect(bridgeMessage).toBeDefined();
      expect(bridgeMessage.dispatch_id).toBe("disp-frozen-snapshot");
      expect(bridgeMessage.meta.dispatchId).toBe("disp-frozen-snapshot");

      const openerMessage = mockInsertedLeadMessages.find((m) => m.meta?.is_handoff_opener === true);
      expect(openerMessage).toBeDefined();
      expect(openerMessage.dispatch_id).toBe("disp-frozen-snapshot");
      expect(openerMessage.meta.dispatchId).toBe("disp-frozen-snapshot");
    });

    it("continua com sucesso mesmo se o banco estiver no schema antigo sem as colunas dispatch_options e dispatch_id (tolerância a erro 42703)", async () => {
      mockSimulateOldSchema = true;
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      mockCampaignData = {
        id: "camp-handoff-legacy",
        name: "Campanha em Schema Legado",
        client_id: "tenant-vexo",
        status: "running",
        analytics_meta: {
          sequence: [
            { id: "step-1", type: "text", order: 1, text: "Olá! Quer receber o convite?", triggerMode: "immediate", enabled: true },
            { id: "step-2", type: "text", order: 2, text: "Aqui está o link: https://evento.com", triggerMode: "after_reply", enabled: true },
          ],
          dispatchOptions: {
            waitForReply: true,
            evolutionInstanceId: "chip-a-batedor-uuid",
            handoffEnabled: true,
            handoffChipId: "chip-b-fechador-uuid",
            handoffChipIds: ["chip-b-fechador-uuid"],
            handoffBridgingText: "Aviso da ponte para {{nome}}",
            handoffOpenerText: "Olá {{nome}}, sou o especialista!",
          },
        },
      };

      // Disparo em schema antigo: sem dispatch_options
      mockDispatchData = {
        id: "disp-legacy-schema",
        evolution_instance_id: "chip-a-batedor-uuid",
        steps: mockCampaignData.analytics_meta.sequence,
      };

      const campaignMatch = {
        id: "camp-handoff-legacy",
        leadImportItem: {
          id: "item-lead-legacy",
          progress: {
            waitForReply: true,
            status: "aguardando_usuario",
            nextStepIndex: 1,
            sentSteps: [0],
            dispatchId: "disp-legacy-schema",
            leadName: "Ana Clara",
          },
          normalized_data: {
            nome: "Ana Clara",
            telefone: "5534984400049",
          },
        },
      };

      const result = await continueCampaignLeadFromReply({
        clientId: "tenant-vexo",
        phone: "5534984400049",
        campaignMatch,
        replyPayload: {
          instance: "chip-batedor",
          text: "Quero sim!",
        },
        delayMs: 1,
      });

      expect(result.continued).toBe(true);
      expect(result.handoff?.executed).toBe(true);
      expect(result.handoff?.transferredTo).toBe("CHIP FECHADOR");

      // Mensagem foi salva com sucesso no fallback
      expect(mockInsertedLeadMessages.length).toBeGreaterThan(0);

      // Garante que o fallback registrou alerta crítico no log e NÃO falhou em silêncio
      expect(consoleErrorSpy).toHaveBeenCalled();
      const loggedErrors = consoleErrorSpy.mock.calls.map((args) => args.join(" "));
      expect(loggedErrors.some((msg) => msg.includes("ALERTA CRÍTICO") && msg.includes("42703"))).toBe(true);
      consoleErrorSpy.mockRestore();
    });

    it("Teste 7: Passo com {{scheduling_link}} sem agenda prévia no lead resolve link e ativa handoff com sucesso", async () => {
      mockCampaignData = {
        id: "camp-handoff-link",
        name: "Campanha com Link de Agendamento",
        analytics_meta: {
          sequence: [
            { id: "step-1", order: 1, type: "text", text: "Olá! Quer agendar?", triggerMode: "immediate", enabled: true },
            { id: "step-2", order: 2, type: "text", text: "👉 Show! Clica aqui no link para garantir a sua vaga agora:\n\n{{scheduling_link}}", triggerMode: "after_reply", enabled: true },
          ],
          dispatchOptions: {
            waitForReply: true,
            evolutionInstanceId: "chip-a-batedor-uuid",
            handoffEnabled: true,
            handoffChipId: "chip-b-fechador-uuid",
            handoffChipIds: ["chip-b-fechador-uuid"],
            handoffBridgingText: "Passando para nosso consultor!",
            handoffOpenerText: "Olá {{nome}}, assumindo por aqui!",
          },
        },
      };

      mockDispatchData = {
        id: "disp-link-1",
        evolution_instance_id: "chip-a-batedor-uuid",
        steps: mockCampaignData.analytics_meta.sequence,
        dispatch_options: mockCampaignData.analytics_meta.dispatchOptions,
      };

      const campaignMatch = {
        id: "camp-handoff-link",
        leadImportItem: {
          id: "item-lead-link",
          progress: {
            waitForReply: true,
            status: "aguardando_usuario",
            nextStepIndex: 1,
            sentSteps: [0],
            dispatchId: "disp-link-1",
            leadName: "Roberto",
          },
          normalized_data: {
            nome: "Roberto",
            telefone: "5534984400049",
            // Sem scheduling_link propositalmente
          },
        },
      };

      const result = await continueCampaignLeadFromReply({
        clientId: "tenant-vexo",
        phone: "5534984400049",
        campaignMatch,
        replyPayload: {
          instance: "chip-batedor",
          text: "1",
        },
        delayMs: 1,
      });

      expect(result.continued).toBe(true);
      expect(result.handoff?.executed).toBe(true);
      expect(result.handoff?.transferredTo).toBe("CHIP FECHADOR");
    });
  });
});
