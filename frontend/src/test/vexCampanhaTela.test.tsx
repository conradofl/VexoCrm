import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import LeadImports from "@/pages/LeadImports";
import type { Campaign, CampaignDispatch } from "@/hooks/useCampanhas";


// "Criar campanha com o Vex" na página de Campanhas REAL (06/12/2026): o botão novo aparece, o "Criar com IA" some, a
// pessoa conversa com o Vex e joga uma foto; o Vex propõe um teste A/B; "Criar 2 rascunhos" separa um grupo por
// campanha, põe a foto de verdade no passo e cria cada uma como RASCUNHO pelas rotas de sempre (sem disparo); "Abrir na
// Jornada" abre o rascunho. Servidor de mentira só no HTTP. Empresa, planilha, foto e textos fictícios.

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



const onze = (b: string) => Array.from({ length: 11 }, (_, i) => `${b} ${i + 1}`);
const campanha = (rotulo: string, abertura: string) => ({
  nome: `LED ${rotulo}`,
  rotulo,
  ideia: `ângulo ${rotulo}`,
  anexosPorPasso: { foto: "a1" },
  avisos: [],
  analyticsMeta: {
    message: null,
    segmentation: { filters: [] },
    dispatchOptions: { waitForReply: true, replyAgent: "passos" },
    vex: { origem: "crm", criador: "conversa", rotulo },
    sequence: [
      { id: "abre", order: 1, enabled: true, triggerMode: "immediate", type: "text", text: abertura, textVariants: onze(abertura), buttons: [], image: null },
      { id: "oferta", order: 2, enabled: true, triggerMode: "after_reply", type: "text", text: "15% nas fitas de LED esta semana.", textVariants: [], buttons: [], image: null },
      { id: "foto", order: 3, enabled: true, triggerMode: "with_previous", type: "image", text: "Olha a vitrine", textVariants: [], buttons: [], image: { name: "vitrine.png", type: "image/png", size: 1, dataUrl: "" } },
    ],
  },
});

describe("Criar campanha com o Vex: a conversa na página de Campanhas", () => {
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
      if (caminho === "/api/campaigns/vex/conversa") {
        return { ok: true, status: 200, json: async () => ({ item: { resposta: "Montei um teste A/B com a sua foto.", campanhas: [campanha("A", "Oi! Novidade na loja"), campanha("B", "Você usa LED na loja?")] } }) };
      }
      if (caminho === "/api/leads/lotes") {
        return { ok: true, status: 201, json: async () => ({ planilhas: [{ id: "lote-a", nome: "Vex 1", leads: 20 }, { id: "lote-b", nome: "Vex 2", leads: 20 }] }) };
      }
      if (caminho.startsWith("/api/leads/facets")) return { ok: true, status: 200, json: async () => ({ tags: [] }) };
      return { ok: true, status: 200, json: async () => ({ items: [], total: 0 }) };
    });
    globalThis.fetch = vi.fn().mockImplementation(async () => ({ ok: true, json: async () => ({ success: true }) })) as any;
    let n = 0;
    mockCreateCampaign.mockImplementation(async (p: any) => ({
      id: `camp-vex-${++n}`, name: p.name, client_id: p.clientId, import_id: p.importId, limit_per_run: 5, status: "draft",
      mode: "disparo", created_at: "2026-12-06T12:00:00.000Z", analytics_meta: p.analyticsMeta,
    }));
  });

  it("[OBRIGATÓRIO] conversa com foto vira teste A/B; cada rascunho vai para um grupo, leva a foto de verdade e abre na Jornada", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/crm/disparador?tab=enviadas"]}>
          <LeadImports fixedClientId="cliente-teste" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const botao = await screen.findByRole("button", { name: /Criar campanha com o Vex/ });
    expect(screen.queryByRole("button", { name: /Criar com IA/ })).toBeNull();
    fireEvent.click(botao);

    await screen.findByText(/Me conta a ideia da campanha/);
    const foto = new File([new Uint8Array([137, 80, 78, 71])], "vitrine.png", { type: "image/png" });
    const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [foto] } });
    await screen.findByRole("button", { name: /Tirar vitrine.png/ });
    fireEvent.change(screen.getByLabelText("Mensagem para o Vex"), { target: { value: "Testa 2 jeitos de vender LED com essa foto" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));

    await screen.findByText("Montei um teste A/B com a sua foto.");
    const conversa = chamadas.find((c) => c.caminho === "/api/campaigns/vex/conversa")!;
    expect(conversa.corpo.anexos).toEqual([{ id: "a1", tipo: "imagem", nome: "vitrine.png" }]);
    expect(JSON.stringify(conversa.corpo)).not.toContain("base64"); // o arquivo não vai para a IA
    expect(conversa.corpo.mensagens.at(-1)).toMatchObject({ autor: "pessoa", texto: "Testa 2 jeitos de vender LED com essa foto" });
    expect(screen.getByText("LED A")).toBeTruthy();
    expect(screen.getByText("LED B")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Pessoas por campanha"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: /Criar 2 rascunhos/ }));
    await screen.findByText(/2 rascunhos criados/);

    const lote = chamadas.find((c) => c.caminho === "/api/leads/lotes")!;
    expect(lote.corpo).toMatchObject({ clientId: "cliente-teste", origem: { tipo: "planilha", importId: "imp-feira" }, tamanho: 20, quantidade: 2 });
    expect(mockCreateCampaign).toHaveBeenCalledTimes(2);
    const [a, b] = mockCreateCampaign.mock.calls.map((c: any[]) => c[0]);
    expect([a.importId, b.importId]).toEqual(["lote-a", "lote-b"]);
    expect(a).toMatchObject({ status: "draft", mode: "disparo", clientId: "cliente-teste" });
    expect(a.analyticsMeta.sequence[2].image.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(chamadas.some((c) => /\/dispatches|\/trigger/.test(c.caminho))).toBe(false);
    expect(chamadas.filter((c) => c.caminho === "/api/campaigns/vex/evento").map((c) => c.corpo.evento)).toEqual(["aberto", "rascunho_criado", "rascunho_criado"]);

    fireEvent.click(screen.getAllByRole("button", { name: /Abrir na Jornada/ })[1]);
    await waitFor(() => expect(screen.queryByText(/2 rascunhos criados/)).toBeNull());
    expect(await screen.findAllByText(/Você usa LED na loja\?/)).not.toHaveLength(0);
    void container;
  });
});
