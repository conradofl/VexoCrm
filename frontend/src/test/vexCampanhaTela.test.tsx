import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import LeadImports from "@/pages/LeadImports";
import type { Campaign, CampaignDispatch } from "@/hooks/useCampanhas";


// "Criar campanha com o Vex" na página de Campanhas REAL (05/12/2026): o botão novo aparece, o "Criar com IA" some,
// o assistente cria o rascunho pelas rotas de sempre (status "draft", sem disparo) e "Abrir na Jornada" abre o
// rascunho para editar. Servidor de mentira só no HTTP. Empresa, planilha e textos fictícios.

const mockFetchApi = vi.fn();
vi.mock("@/lib/api", () => ({
  fetchApi: (...args: any[]) => mockFetchApi(...args),
  API_BASE_URL: "",
  readApiErrorMessage: async (_res: any, fallback: string) => fallback,
}));

const mockToast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  toast: (...args: any[]) => mockToast(...args),
  useToast: () => ({ toast: mockToast }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    clientId: "cliente-teste",
    isInternalUser: true,
    isAuthenticated: true,
    isAdminUser: true,
    canAccessInternalPage: () => true,
    approvalLevel: "admin",
    getIdToken: async () => "mock-token",
    user: { uid: "user-1", email: "admin@vexo.com" },
    userProfile: { role: "admin" },
  }),
}));

const chip = (id: string, name: string, isDefault = false) => ({
  id,
  name,
  active: true,
  is_default: isDefault,
  dispatch_webhook_url: `https://evolution.test/message/sendText/${name}`,
});
const mockClient = {
  id: "cliente-teste",
  name: "Cliente Teste",
  created_at: "",
  plan_tier: "avancado",
  modulos_avulsos: ["disparador_campanhas"],
  n8n_settings: {
    evolution_instances: [chip("chip-caio", "Pessoal - Caio", true), chip("chip-gabriel", "Comercial - Gabriel")],
  },
};
vi.mock("@/hooks/useCrmClient", () => {
  const atual = () => ({
    selectedClientId: "cliente-teste",
    selectedClient: mockClient,
    clients: [mockClient],
  });
  return { useCrmClient: atual, useOptionalCrmClient: atual };
});

const mockCreateLeadImport = vi.fn().mockResolvedValue({ item: { id: "imp-1" } });
vi.mock("@/hooks/useLeadImports", () => ({
  ALL_IMPORTS_VALUE: "__all__",
  CRM_BASE_VALUE: "__crm__",
  useCreateLeadImport: () => ({ mutateAsync: mockCreateLeadImport, isPending: false }),
  useLeadImports: () => ({
    data: [{ id: "imp-feira", client_id: "cliente-teste", source_name: "Feira Exemplo", source_type: "csv", total_rows: 40, imported_rows: 40, skipped_rows: 0, uploaded_by_uid: null, uploaded_by_email: null, created_at: "2026-12-01T10:00:00.000Z" }],
    isLoading: false,
    refetch: vi.fn(),
  }),
  useLeadImportItems: () => ({ data: { items: [], total: 0 }, isLoading: false }),
  useLeadCustomFields: () => ({ data: [], isLoading: false }),
}));

let mockCampaignsList: Campaign[] = [];
let mockDispatchesList: CampaignDispatch[] = [];
let mockRecipientsResponse: any = { recipients: [], counts: { total: 0, sent: 0, pending: 0, failed: 0 } };

const mockCreateCampaign = vi.fn().mockImplementation(async (payload) => ({
  id: "camp-created-1",
  ...payload,
}));
const mockUpdateCampaign = vi.fn().mockImplementation(async (payload) => ({
  id: payload.id || "camp-updated-1",
  ...payload,
}));

vi.mock("@/hooks/useCampanhas", async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    saveCampaignWithSelfHeal: vi.fn().mockImplementation(async ({ editingCampaignId, payload, updateCampaign, createCampaign }) => {
      if (editingCampaignId) {
        return updateCampaign({ id: editingCampaignId, ...payload });
      }
      return createCampaign(payload);
    }),
    useCampanhas: () => ({ data: mockCampaignsList, isLoading: false, refetch: vi.fn() }),
    useCampaignAiStatus: () => ({ data: null, isLoading: false }),
    useCreateCampaign: () => ({ mutateAsync: mockCreateCampaign, isPending: false }),
    useDeleteCampaign: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useGenerateCampaignTemplateVariants: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useUpdateCampaign: () => ({ mutateAsync: mockUpdateCampaign, isPending: false }),
    useCampaignDispatches: () => ({ data: mockDispatchesList, isLoading: false }),
    useCreateDispatch: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useDeleteDispatch: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useTriggerDispatch: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useUpdateDispatch: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useAllDispatches: () => ({ data: mockDispatchesList, isLoading: false, refetch: vi.fn() }),
    useDispatchRecipients: () => ({ data: { items: [], summary: {} }, isLoading: false, refetch: vi.fn() }),
    useRetryFailedDispatchLeads: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useRunPendingDispatchLeads: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useJornadaContagem: () => ({ data: undefined, isLoading: false }),
    useCampaignRecipients: () => ({ data: mockRecipientsResponse, isLoading: false }),
  };
});

vi.mock("@/hooks/useConsultantSchedules", () => ({
  useConsultantSchedules: () => ({ data: [], isLoading: false }),
  useCreateConsultantSchedule: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateConsultantSchedule: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteConsultantSchedule: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/useCampaignPrompts", () => ({
  useCampaignPrompts: () => ({ data: [], isLoading: false }),
  useSaveCampaignPrompt: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteCampaignPrompt: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDispatchPrompt: () => ({ data: null, isLoading: false }),
  useSaveDispatchPrompt: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));


const META_VEX = {
  message: null,
  sequence: [
    { id: "vex-abertura", order: 1, enabled: true, triggerMode: "immediate", delayAfterSeconds: 5, buttons: [], image: null, type: "text", text: "Oi! Chegou novidade aqui na loja", textVariants: ["v1", "v2"] },
    { id: "vex-porta-1", order: 2, enabled: true, triggerMode: "after_reply", delayAfterSeconds: 3, buttons: [], image: null, type: "text", text: "Esta semana tem 15% nas fitas de LED.", textVariants: [] },
  ],
  segmentation: { filters: [] },
  dispatchOptions: { waitForReply: true, replyAgent: "passos" },
  vex: { origem: "crm", formato: "conversa" },
};

describe("Criar campanha com o Vex na página de Campanhas", () => {
  let chamadas: { caminho: string; corpo: any }[] = [];

  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    chamadas = [];
    mockCampaignsList = [];
    mockDispatchesList = [];
    mockFetchApi.mockImplementation(async (caminho: string, init?: any) => {
      const corpo = init?.body ? JSON.parse(init.body) : null;
      chamadas.push({ caminho, corpo });
      if (caminho.startsWith("/api/campaigns/vex/textos")) {
        return { ok: true, status: 200, json: async () => ({ item: { analyticsMeta: META_VEX, abertura: "Oi! Chegou novidade aqui na loja", variacoes: 11, porta: ["Esta semana tem 15% nas fitas de LED."], link: null } }) };
      }
      if (caminho.startsWith("/api/leads/facets")) return { ok: true, status: 200, json: async () => ({ tags: [] }) };
      return { ok: true, status: 200, json: async () => ({ items: [], total: 0 }) };
    });
    globalThis.fetch = vi.fn().mockImplementation(async () => ({ ok: true, json: async () => ({ success: true }) })) as any;
  });

  it("[OBRIGATÓRIO] botão do Vex no lugar do Criar com IA; rascunho criado como draft com a planilha escolhida e aberto na Jornada", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/crm/disparador?tab=enviadas"]}>
          <LeadImports fixedClientId="cliente-teste" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    // O servidor de verdade devolve a campanha em snake_case (analytics_meta), que é o que a Jornada lê ao editar.
    mockCreateCampaign.mockImplementationOnce(async (p: any) => ({
      id: "camp-vex-1", name: p.name, client_id: p.clientId, import_id: p.importId, limit_per_run: 5, status: "draft",
      mode: "disparo", created_at: "2026-12-05T12:00:00.000Z", analytics_meta: p.analyticsMeta,
    }));
    const botao = await screen.findByRole("button", { name: /Criar campanha com o Vex/ });
    expect(screen.queryByRole("button", { name: /Criar com IA/ })).toBeNull();
    fireEvent.click(botao);

    // F1: três passos (sem materiais)
    await screen.findByText("O que você quer vender nesta campanha?");
    expect(screen.queryByText(/Materiais/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Produto e oferta"), { target: { value: "Fitas de LED com 15% de desconto esta semana." } });
    fireEvent.click(screen.getByRole("button", { name: /Continuar/ }));

    await screen.findByText("Para quem vai a campanha?");
    expect(screen.getByRole("button", { name: /Uma tag do Banco/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Uma planilha que já subi/ }));
    fireEvent.click(screen.getByRole("button", { name: /Continuar/ }));

    await screen.findByText("Como a conversa deve andar?");
    fireEvent.click(screen.getByRole("button", { name: /Montar rascunho/ }));

    await screen.findByText(/Rascunho pronto/);
    expect(mockCreateCampaign).toHaveBeenCalledTimes(1);
    const payload = mockCreateCampaign.mock.calls[0][0];
    expect(payload).toMatchObject({ clientId: "cliente-teste", importId: "imp-feira", status: "draft", mode: "disparo" });
    expect(payload.analyticsMeta.vex).toMatchObject({ origem: "crm" });
    const textos = chamadas.find((c) => c.caminho === "/api/campaigns/vex/textos");
    expect(textos?.corpo).toMatchObject({ clientId: "cliente-teste", formato: "conversa", publico: 'planilha "Feira Exemplo"' });
    // Nada de lote de envio nem disparo
    expect(chamadas.some((c) => /\/dispatches|\/trigger/.test(c.caminho))).toBe(false);
    expect(chamadas.filter((c) => c.caminho === "/api/campaigns/vex/evento").map((c) => c.corpo.evento)).toEqual(["aberto", "rascunho_criado"]);

    fireEvent.click(screen.getByRole("button", { name: /Abrir na Jornada/ }));
    await waitFor(() => expect(screen.queryByText(/Rascunho pronto/)).toBeNull());
    // A Jornada abre o rascunho criado, com a abertura escrita pelo Vex.
    expect(await screen.findAllByText(/Chegou novidade aqui na loja/)).not.toHaveLength(0);
  });
});
