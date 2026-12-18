import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchApi } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import type { CampoEditavel, GdCliente, GdEstado, GdEvento } from "@/lib/gdClientes";
import { CAMPOS_EDITAVEIS } from "@/lib/gdClientes";

// Erro da API com o code de sendError ({ error: { code, message, details } }): a tela decide pelo
// code (ESTADO_MUDOU, TELEFONE_INVALIDO...), não pelo texto.
export class GdApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: { estado_atual?: string; [chave: string]: unknown }) {
    super(message);
  }
}

async function lerErro(res: Response): Promise<GdApiError> {
  const data = await res.json().catch(() => null);
  const e = data?.error;
  return new GdApiError(
    res.status,
    typeof e?.code === "string" ? e.code : `HTTP_${res.status}`,
    typeof e?.message === "string" ? e.message : `Erro ${res.status} nos clientes da GD.`,
    e?.details
  );
}

function useChamar() {
  const { getIdToken } = useAuth();
  return async <T,>(caminho: string, init: RequestInit = {}): Promise<T> => {
    const token = await getIdToken();
    if (!token) throw new GdApiError(401, "UNAUTHENTICATED", "Usuário não autenticado.");
    const res = await fetchApi(caminho, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init.headers || {}) },
    });
    if (!res.ok) throw await lerErro(res);
    return res.json() as Promise<T>;
  };
}

export const CHAVE_CLIENTES = ["gdClientes"] as const;

export function useGdEstados() {
  const chamar = useChamar();
  return useQuery({
    queryKey: ["gdEstados"],
    queryFn: async () => (await chamar<{ estados: GdEstado[] }>("/api/gd/estados")).estados,
    staleTime: 5 * 60_000,
  });
}

export function useGdClientes(filtros: { estado?: string; fase?: string } = {}) {
  const chamar = useChamar();
  return useQuery({
    queryKey: [...CHAVE_CLIENTES, "lista", filtros.estado || "", filtros.fase || ""],
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (filtros.estado) qs.set("estado", filtros.estado);
      if (filtros.fase) qs.set("fase", filtros.fase);
      const sufixo = qs.toString() ? `?${qs}` : "";
      return (await chamar<{ clientes: GdCliente[] }>(`/api/gd/clientes${sufixo}`)).clientes;
    },
    retry: (n, err) => !(err instanceof GdApiError && err.status < 500) && n < 2,
  });
}

export function useGdCliente(id: string | null) {
  const chamar = useChamar();
  return useQuery({
    queryKey: [...CHAVE_CLIENTES, "detalhe", id],
    enabled: Boolean(id),
    queryFn: async () => chamar<{ cliente: GdCliente; eventos: GdEvento[] }>(`/api/gd/clientes/${id}`),
  });
}

export type NovoGdCliente = { nome: string; estado: string } & Partial<Record<Exclude<CampoEditavel, "nome">, unknown>>;

export function useCriarGdCliente() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dados: NovoGdCliente) =>
      chamar<{ cliente: GdCliente }>("/api/gd/clientes", { method: "POST", body: JSON.stringify(dados) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}

// Só campos da lista branca chegam ao corpo; qualquer outra chave (estado_atual, estado...) é
// descartada aqui antes de sair do navegador.
export function corpoDoPatch(mudancas: Record<string, unknown>): Partial<Record<CampoEditavel, unknown>> {
  const corpo: Partial<Record<CampoEditavel, unknown>> = {};
  for (const campo of CAMPOS_EDITAVEIS) {
    if (campo in mudancas) corpo[campo] = mudancas[campo];
  }
  return corpo;
}

export function useEditarGdCliente() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, mudancas }: { id: string; mudancas: Record<string, unknown> }) =>
      chamar<{ cliente: GdCliente }>(`/api/gd/clientes/${id}`, { method: "PATCH", body: JSON.stringify(corpoDoPatch(mudancas)) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}

export function useMoverGdCliente() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    // estado_esperado vai sempre: é o estado que a tela estava mostrando. Se outra pessoa moveu
    // antes, a API responde 409 ESTADO_MUDOU e nada é gravado.
    mutationFn: ({ id, estado, estadoEsperado, motivo }: { id: string; estado: string; estadoEsperado: string | null; motivo?: string }) =>
      chamar<{ cliente: GdCliente }>(`/api/gd/clientes/${id}/eventos`, {
        method: "POST",
        body: JSON.stringify({ estado, estado_esperado: estadoEsperado, ...(motivo ? { motivo } : {}) }),
      }),
    onSettled: (_data, err) => {
      if (!err || (err instanceof GdApiError && err.code === "ESTADO_MUDOU")) {
        qc.invalidateQueries({ queryKey: CHAVE_CLIENTES });
      }
    },
  });
}

export function useEmitirGdPortalToken() {
  const chamar = useChamar();
  return useMutation({
    mutationFn: (clienteId: string) =>
      chamar<{ token: string; url: string; criado_em: string }>(
        `/api/gd/clientes/${clienteId}/portal-token`,
        { method: "POST" }
      ),
  });
}

export interface GrupoDaPrevia { nome: string; ja_existe: boolean; pessoas: { nome: string; funcao: string | null; telefone: string; sugerida: boolean }[] }
export interface PreviaDosGrupos {
  cliente: { id: string; nome: string; aprovador_nome: string | null; telefone: string | null; telefone_ok: boolean; tem_pasta: boolean };
  pode_criar: boolean;
  chip_conectado: boolean;
  segurado: boolean;
  grupos: { interno: GrupoDaPrevia; cliente: GrupoDaPrevia };
  textos: { interno: string; boas_vindas: string; horarios: string };
  a_mao?: { interno: string; cliente: string };
}

/** O que será criado e enviado. Só leitura, sempre fresco: telefone e chip mudam. */
export function usePreviaGrupos(clienteId: string) {
  const chamar = useChamar();
  return useQuery({
    queryKey: [...CHAVE_CLIENTES, "previa-grupos", clienteId],
    queryFn: () => chamar<PreviaDosGrupos>(`/api/gd/clientes/${clienteId}/onboarding/previa`),
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useCriarGruposWhatsapp() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ clienteId, pedido }: {
      clienteId: string;
      pedido: {
        confirmado: true; grupos: ("interno" | "cliente")[]; pessoas_interno: string[]; pessoas_cliente: string[];
        cliente_telefone: string | null; textos: PreviaDosGrupos["textos"]; criar_pasta: boolean;
      };
    }) =>
      chamar<{ status: "created" | "already_created"; avisos: string[]; a_mao?: string[]; cliente: GdCliente }>(`/api/gd/clientes/${clienteId}/onboarding/whatsapp-groups`, {
        method: "POST",
        body: JSON.stringify(pedido),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}

export interface GrupoLigado { jid: string; nome: string; pessoas: number | null; nome_esperado: string; nome_confere: boolean }

/** Liga à ficha um grupo criado à mão, pelo link de convite. Sem `confirmado`, só confere. Não envia nada. */
export function useLigarGrupoExistente() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ clienteId, pedido }: { clienteId: string; pedido: { grupo: "interno" | "cliente"; link: string; confirmado: boolean } }) =>
      chamar<{ status: "previa" | "linked" | "already_linked"; grupo: GrupoLigado; avisos: string[]; a_mao: string[]; cliente: GdCliente }>(
        `/api/gd/clientes/${clienteId}/onboarding/ligar-grupo`,
        { method: "POST", body: JSON.stringify(pedido) }
      ),
    onSuccess: (r) => { if (r.status !== "previa") qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }); },
  });
}

/** Cliente GD do contrato, para oferecer os grupos depois de guardar o PDF assinado. */
export function useClienteDoContrato() {
  const chamar = useChamar();
  return (contratoId: string) =>
    chamar<{ cliente: { id: string; nome: string; falta_grupo: boolean } | null }>(`/api/gd/clientes/do-contrato/${contratoId}`).then((r) => r.cliente);
}

export function useOferecerHorariosBriefing() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (clienteId: string) =>
      chamar(`/api/gd/clientes/${clienteId}/briefing/oferecer-horarios`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}

export function useConfirmarAgendamentoBriefing() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ clienteId, opcao }: { clienteId: string; opcao: number }) =>
      chamar(`/api/gd/clientes/${clienteId}/briefing/agendar`, {
        method: "POST",
        body: JSON.stringify({ opcao }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}

export function useSintetizarBriefing() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (clienteId: string) =>
      chamar<{
        success: boolean;
        clienteId: string;
        documentos: Record<string, { nome: string; docxUrl?: string; pdfUrl?: string; driveFileIdDocx?: string; driveFileIdPdf?: string }>;
        estado_atual: string;
      }>(`/api/gd/clientes/${clienteId}/briefing/sintetizar`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}

export function useEnviarAprovacaoInterna() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (clienteId: string) =>
      chamar<{ success: boolean; clienteId: string }>(
        `/api/gd/clientes/${clienteId}/briefing/enviar-aprovacao-interna`,
        { method: "POST" }
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}

export function useEnviarAprovacaoCliente() {
  const chamar = useChamar();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (clienteId: string) =>
      chamar<{ success: boolean; clienteId: string }>(
        `/api/gd/clientes/${clienteId}/briefing/enviar-aprovacao-cliente`,
        { method: "POST" }
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: CHAVE_CLIENTES }),
  });
}
