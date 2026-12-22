import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { fetchApi, readApiErrorMessage, readApiJson } from "@/lib/api";

export interface LeadClient {
  id: string;
  name: string;
  /** De qual operação é a empresa: "gd" = GD parceria, "conrado" = Vexo direto. */
  operacao?: "gd" | "conrado" | null;
  ticket_medio?: number | null;
  created_at?: string;
  leads_table?: LeadClientTableStatus;
  n8n_settings?: LeadClientN8nSettingsSummary;
  n8n_onboarding_status?: string;
}

export interface LeadClientTableStatus {
  tableName: string;
  exists: boolean;
  unavailable?: boolean;
  columns?: string[];
}

export interface CreateLeadClientPayload {
  id: string;
  name: string;
  /** De qual operação é a empresa: "gd" = cliente GD em parceria, "conrado" = Vexo direto. */
  operacao: "gd" | "conrado";
  chatbotModel?: string;
  segmentationConfig?: LeadClientSegmentationConfig;
  n8nSettings?: LeadClientN8nSettingsPayload;
}

export interface LeadClientSegmentationKpi {
  id: string;
  label: string;
  field: string;
  type: "category" | "money" | "number" | "date";
  enabled: boolean;
}

export interface LeadClientSegmentationConfig {
  version: number;
  kpis: LeadClientSegmentationKpi[];
}

export interface LeadClientN8nSettingsPayload {
  dispatchWebhookUrl?: string | null;
  dispatchWebhookToken?: string | null;
  inboundBearerToken?: string | null;
  active?: boolean;
  chatbotEnabled?: boolean;
  chatbotModel?: string;
  chatbotLlmModel?: string;
  chatbotInstances?: string[];
  chatbotInboundScope?: "leads_only" | "all" | string;
  chatbot_inbound_scope?: "leads_only" | "all" | string;
  recontactMessage?: string | null;
  recontact_message?: string | null;
  segmentationConfig?: LeadClientSegmentationConfig;
  sdrWhatsappNumber?: string | null;
  sdrWhatsappNumbers?: string[];
  /** "todos" (padrão) avisa a lista inteira; "rodizio" gira um consultor por vez, fixo por lead. */
  sdrDistribution?: "todos" | "rodizio";
  allowedTabs?: string[] | null;
  plan_tier?: "essencial" | "avancado" | string;
  planTier?: "essencial" | "avancado" | string;
  modulos_avulsos?: string[];
  modulosAvulsos?: string[];
  degustacao_expira_em?: string | null;
  degustacaoExpiraEm?: string | null;
  send_window_start?: string;
  sendWindowStart?: string;
  send_window_end?: string;
  sendWindowEnd?: string;
  send_window_days?: string[];
  sendWindowDays?: string[];
  send_window_timezone?: string;
  sendWindowTimezone?: string;
  send_window_enabled?: boolean;
  sendWindowEnabled?: boolean;
  agent_replies_outside_window?: boolean;
  agentRepliesOutsideWindow?: boolean;
  agent_pause_on_device_reply?: boolean;
  agentPauseOnDeviceReply?: boolean;
  agent_pause_expiry_days?: number;
  agentPauseExpiryDays?: number;
  chatbot_voice_mode?: "disabled" | "mirror" | "always" | string;
  chatbotVoiceMode?: "disabled" | "mirror" | "always" | string;
  chatbot_voice_id?: string;
  chatbotVoiceId?: string;
  chatbot_voice_speed?: number;
  chatbotVoiceSpeed?: number;
}

export interface LeadClientEvolutionInstancePayload {
  name?: string;
  dispatchWebhookUrl?: string | null;
  dispatchWebhookToken?: string | null;
  inboundBearerToken?: string | null;
  ownerUid?: string | null;
  active?: boolean;
  isDefault?: boolean;
  chipState?: "cold" | "warm";
  dailyLimitOverride?: number | null;
  webhookEnabled?: boolean;
}

export interface LeadClientEvolutionInstance {
  id: string;
  client_id: string;
  name: string;
  dispatch_webhook_url: string | null;
  has_dispatch_webhook_token: boolean;
  inbound_bearer_token_label?: string | null;
  owner_uid?: string | null;
  active: boolean;
  is_default: boolean;
  chip_state: "cold" | "warm";
  connection_state?: string | null;
  daily_limit_override: number | null;
  sent_count_today: number;
  webhook_enabled: boolean;
  /** Preenchido quando a Evolution recusou a configuração do webhook ao salvar. */
  webhook_error?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  updated_by_email?: string | null;
}

// QR + metadados retornados pela Evolution no provision (server.js:1978-1983).
export interface EvolutionProvisionQr {
  instanceName?: string | null;
  status?: string | null;
  qrcode?: {
    code?: string | null;
    base64?: string | null;
  } | null;
}

// Resposta completa do provision: a instância salva (item) + o QR (evolution).
export interface LeadClientEvolutionProvisionResult {
  item: LeadClientEvolutionInstance;
  evolution: EvolutionProvisionQr | null;
}

export interface LeadClientN8nSettingsSummary {
  client_id?: string;
  dispatch_webhook_url: string | null;
  has_dispatch_webhook_token: boolean;
  has_inbound_bearer_token: boolean;
  active: boolean;
  chatbot_enabled: boolean;
  chatbot_model: string;
  chatbot_llm_model?: string;
  /** Chips que este chatbot atende. Vazio = qualquer chip sem agente inbound. */
  chatbot_instances?: string[];
  chatbot_inbound_scope?: "leads_only" | "all" | string;
  recontact_message?: string | null;
  segmentation_config?: LeadClientSegmentationConfig;
  sdr_whatsapp_number: string | null;
  /** Destinos do briefing. Substitui o campo único; os dois convivem no deploy. */
  sdr_whatsapp_numbers?: string[];
  /** "todos" (padrão) avisa a lista inteira; "rodizio" gira um consultor por vez, fixo por lead. */
  sdr_distribution?: "todos" | "rodizio";
  evolution_instances?: LeadClientEvolutionInstance[];
  send_window_start?: string;
  send_window_end?: string;
  send_window_days?: string[];
  send_window_timezone?: string;
  send_window_enabled?: boolean;
  agent_replies_outside_window?: boolean;
  agent_pause_on_device_reply?: boolean;
  agent_pause_expiry_days?: number;
  chatbot_voice_mode?: "disabled" | "mirror" | "always" | string;
  chatbot_voice_id?: string;
  chatbot_voice_speed?: number;
  updated_at: string | null;
  updated_by_email?: string | null;
  allowed_tabs?: string[] | null;
  plan_tier?: string;
  modulos_avulsos?: string[];
  degustacao_expira_em?: string | null;
}

export function useLeadClients() {
  const { isAuthenticated, getIdToken } = useAuth();

  return useQuery({
    queryKey: ["lead-clients"],
    enabled: isAuthenticated,
    queryFn: async (): Promise<LeadClient[]> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi("/api/lead-clients", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errText = await readApiErrorMessage(res, "Lead clients fetch failed");
        throw new Error(`Lead clients fetch failed: ${res.status} ${errText}`);
      }

      const payload = await readApiJson<{ items?: LeadClient[] }>(res, "lead_clients");
      return Array.isArray(payload.items) ? payload.items : [];
    },
    retry: 1,
    staleTime: 5 * 60 * 1000,
  });
}

export function useCreateLeadClient() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: CreateLeadClientPayload): Promise<LeadClient> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi("/api/lead-clients", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, "Lead client create failed"));
      }

      const responsePayload = await readApiJson<{ item?: LeadClient }>(res, "create_lead_client");
      if (!responsePayload?.item) {
        throw new Error("Lead client create failed: missing response payload");
      }

      return responsePayload.item;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

export function useDeleteLeadClient() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (tenantId: string): Promise<{ id: string; name?: string }> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (!res.ok) {
        let message = await readApiErrorMessage(res, "Lead client delete failed");
        if (!message || message.includes("<!DOCTYPE") || message.includes("<html")) {
          message =
            res.status === 404
              ? "Endpoint de exclusao nao encontrado. Verifique o deploy do backend."
              : res.status === 403
                ? "Sem permissao para excluir empresas."
                : `Erro ao excluir empresa (${res.status}).`;
        }

        throw new Error(message);
      }

      try {
        const data = await readApiJson<{ item?: { id: string; name?: string } }>(res, "delete_lead_client");
        return data?.item || { id: tenantId };
      } catch {
        return { id: tenantId };
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

export function useUpdateLeadClientN8nSettings() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      tenantId,
      ...payload
    }: LeadClientN8nSettingsPayload & { tenantId: string }): Promise<LeadClientN8nSettingsSummary> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/n8n-settings`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        }
      );

      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, "Falha ao salvar configurações do cliente"));
      }

      const responsePayload = await readApiJson<{ item?: LeadClientN8nSettingsSummary }>(res, "update_lead_client_n8n_settings");
      if (!responsePayload?.item) {
        throw new Error("Falha ao salvar configurações: resposta vazia do servidor");
      }

      return responsePayload.item;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

export function useUpdateLeadClientSegmentationConfig() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      tenantId,
      segmentationConfig,
    }: {
      tenantId: string;
      segmentationConfig: LeadClientSegmentationConfig;
    }): Promise<LeadClientN8nSettingsSummary> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/segmentation-config`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ segmentationConfig }),
        }
      );

      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, "Segmentation config update failed"));
      }

      const responsePayload = await readApiJson<{ item?: LeadClientN8nSettingsSummary }>(res, "update_lead_client_segmentation_config");
      if (!responsePayload?.item) {
        throw new Error("Segmentation config update failed: missing response payload");
      }

      return responsePayload.item;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

export function useSaveLeadClientEvolutionInstance() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      tenantId,
      instanceId,
      ...payload
    }: LeadClientEvolutionInstancePayload & {
      tenantId: string;
      instanceId?: string;
    }): Promise<LeadClientEvolutionInstance> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const path = instanceId
        ? `/api/lead-clients/${encodeURIComponent(tenantId)}/evolution-instances/${encodeURIComponent(instanceId)}`
        : `/api/lead-clients/${encodeURIComponent(tenantId)}/evolution-instances`;

      const res = await fetchApi(path, {
        method: instanceId ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, "Evolution instance save failed"));
      }

      const responsePayload = await readApiJson<{ item?: LeadClientEvolutionInstance }>(res, "save_lead_client_evolution_instance");
      if (!responsePayload?.item) {
        throw new Error("Evolution instance save failed: missing response payload");
      }

      return responsePayload.item;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

export function useProvisionLeadClientEvolutionInstance() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      tenantId,
      ...payload
    }: LeadClientEvolutionInstancePayload & {
      tenantId: string;
      instanceName?: string;
    }): Promise<LeadClientEvolutionProvisionResult> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/evolution-instances/provision`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        }
      );

      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, "Evolution instance provision failed"));
      }

      const responsePayload = await readApiJson<{
        item?: LeadClientEvolutionInstance;
        evolution?: EvolutionProvisionQr | null;
      }>(res, "provision_lead_client_evolution_instance");
      if (!responsePayload?.item) {
        throw new Error("Evolution instance provision failed: missing response payload");
      }

      // Propaga o QR (evolution.qrcode.base64) além da instância salva.
      return {
        item: responsePayload.item,
        evolution: responsePayload.evolution ?? null,
      };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

export function useDeleteLeadClientEvolutionInstance() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      tenantId,
      instanceId,
    }: {
      tenantId: string;
      instanceId: string;
    }): Promise<void> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/evolution-instances/${encodeURIComponent(instanceId)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, "Evolution instance delete failed"));
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

export interface EvolutionInstanceStatusResult {
  connected: boolean;
  /** Evolution dizia "open", mas o socket do chip caiu (o WhatsApp encerrou a sessão). */
  sessionLost?: boolean;
  /** O servidor mudou o estado gravado do chip nesta consulta. */
  stateChanged?: boolean;
  profileName: string | null;
  ownerJid: string | null;
  error?: string;
}

export function useLeadClientEvolutionInstanceStatus(tenantId: string, instanceId: string) {
  const { isAuthenticated, getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useQuery({
    queryKey: ["lead-clients", tenantId, "evolution-instances", instanceId, "status"],
    enabled: isAuthenticated && !!tenantId && !!instanceId,
    queryFn: async (): Promise<EvolutionInstanceStatusResult> => {
      const token = await getIdToken();
      if (!token) throw new Error("Usuario nao autenticado.");

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/evolution-instances/${encodeURIComponent(instanceId)}/status`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) throw new Error("Falha ao consultar status da Evolution");

      const result: EvolutionInstanceStatusResult = await res.json();
      // O servidor gravou um estado novo (chip caiu ou voltou): atualiza a bolinha do seletor de empresas e a contagem
      // de chips da empresa sem recarregar. "exact" para não refazer o status dos outros chips (cada um consulta a Evolution).
      if (result?.stateChanged) {
        queryClient.invalidateQueries({ queryKey: ["lead-clients", "selos"], exact: true });
        queryClient.invalidateQueries({ queryKey: ["lead-clients"], exact: true });
      }
      return result;
    },
    staleTime: 60 * 1000,
    retry: 1,
  });
}

export interface EvolutionInstanceSyncProgress {
  client_id: string;
  instance_id: string;
  instance_name?: string | null;
  status: "idle" | "running" | "completed" | "failed" | "deferred";
  total_chats: number;
  processed_chats: number;
  synced_chats: number;
  inserted_messages: number;
  last_remote_jid?: string | null;
  current_batch: number;
  total_batches: number;
  error_message?: string | null;
  blocked_by_campaign?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  updated_at?: string | null;
}

export interface SyncLeadClientEvolutionInstanceResult {
  success: boolean;
  started?: boolean;
  deferred?: boolean;
  running?: boolean;
  campaignName?: string;
  instance?: string;
  message?: string;
  progress?: EvolutionInstanceSyncProgress;
}

/**
 * Importa as conversas de UM chip para a aba Conversas. Explícito: antes o sync
 * só rodava como efeito colateral de salvar o webhook, então não havia como
 * sincronizar um chip específico (o segundo chip nunca puxava as conversas).
 */
export function useSyncLeadClientEvolutionInstance(tenantId: string) {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (instanceId: string): Promise<SyncLeadClientEvolutionInstanceResult> => {
      const token = await getIdToken();
      if (!token) throw new Error("Usuario nao autenticado.");

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/evolution-instances/${encodeURIComponent(instanceId)}/sync`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          // Importar o histórico (chats + mensagens + perfis) passa dos 15s
          // padrão; sem isto o AbortController cortava a resposta e a tela
          // dizia "signal is aborted without reason" mesmo com o sync rodando.
          timeoutMs: 5 * 60 * 1000,
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || "Falha ao sincronizar conversas deste chip.");
      }
      return data as SyncLeadClientEvolutionInstanceResult;
    },
    onSuccess: (_, instanceId) => {
      queryClient.invalidateQueries({ queryKey: ["evolution-instance-sync-status", tenantId, instanceId] });
      queryClient.invalidateQueries({ queryKey: ["whatsapp-chats"] });
      queryClient.invalidateQueries({ queryKey: ["whatsapp-messages"] });
    },
  });
}

/**
 * Consulta o progresso em tempo real da sincronização de histórico de um chip.
 * Quando o status for 'running', atualiza via polling a cada 2 segundos.
 */
export function useEvolutionInstanceSyncStatus(tenantId: string, instanceId: string | null) {
  const { getIdToken } = useAuth();

  return useQuery({
    queryKey: ["evolution-instance-sync-status", tenantId, instanceId],
    queryFn: async () => {
      if (!instanceId) return null;
      const token = await getIdToken();
      if (!token) throw new Error("Usuario nao autenticado.");

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/evolution-instances/${encodeURIComponent(instanceId)}/sync-status`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return null;
      return (data?.progress || null) as EvolutionInstanceSyncProgress | null;
    },
    enabled: Boolean(tenantId && instanceId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "running" ? 2000 : false;
    },
  });
}

export function useVerifyLeadClientTable() {
  const { getIdToken } = useAuth();

  return useMutation({
    mutationFn: async (tenantId: string): Promise<LeadClientTableStatus> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}/table-status`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (!res.ok) {
        throw new Error(await readApiErrorMessage(res, "Nao foi possivel verificar a tabela"));
      }

      const payload = await readApiJson<{ item?: { table?: LeadClientTableStatus } }>(res, "lead_client_table_status");
      if (!payload.item?.table) {
        throw new Error("Resposta sem status da tabela.");
      }

      return payload.item.table;
    },
  });
}

export function useUpdateLeadClientTicketMedio() {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      tenantId,
      ticketMedio,
    }: {
      tenantId: string;
      ticketMedio: number | null;
    }): Promise<LeadClient> => {
      const token = await getIdToken();
      if (!token) {
        throw new Error("Usuario nao autenticado.");
      }

      const res = await fetchApi(
        `/api/lead-clients/${encodeURIComponent(tenantId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ ticket_medio: ticketMedio }),
        }
      );

      if (!res.ok) {
        let message = await readApiErrorMessage(res, "Falha ao atualizar ticket medio");
        if (res.status === 403) {
          message = "Apenas gestores ou administradores podem alterar o ticket médio da empresa.";
        }
        throw new Error(message || `Erro ${res.status}`);
      }

      const data = await readApiJson<{ item?: LeadClient }>(res, "update_ticket_medio");
      return data?.item || { id: tenantId, name: tenantId, ticket_medio: ticketMedio };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lead-clients"] });
    },
  });
}

// ─── Rodízio de SDR — "a lista mostra quem é o próximo" ────────────────────
// Leitura pura: só espia o que o próximo lead SEM DONO receberia, nunca
// avança o cursor. Refetch automático depois de qualquer ação que mude a
// lista de SDR ou o modo (invalidateQueries(["lead-clients"]) já cobre,
// mas o próprio hook também refaz a busca ao trocar de tenant).
export function useSdrRotationNext(tenantId: string | null, enabled: boolean) {
  const { getIdToken } = useAuth();
  return useQuery<{ next: string | null }>({
    queryKey: ["sdr-rotation-next", tenantId],
    enabled: !!tenantId && enabled,
    staleTime: 10_000,
    queryFn: async () => {
      const token = await getIdToken();
      if (!token) throw new Error("Usuario nao autenticado.");
      const res = await fetchApi(`/api/lead-clients/${encodeURIComponent(tenantId!)}/sdr-rotation-next`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Falha ao consultar o próximo da volta"));
      return readApiJson<{ next: string | null }>(res, "sdr_rotation_next");
    },
  });
}

