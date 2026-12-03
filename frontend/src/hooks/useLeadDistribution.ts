import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { fetchApi, readApiErrorMessage, readApiJson } from "@/lib/api";

// Distribuição automática de leads da empresa (backend: services/leadOwnerRotation.js).
export interface LeadDistributionConfig {
  enabled: boolean;
  memberUids: string[];
  updatedAt: string | null;
  updatedBy: string | null;
}

export const leadDistributionKey = (tenantId: string) => ["lead-distribution", tenantId] as const;

const path = (tenantId: string) => `/api/lead-clients/${encodeURIComponent(tenantId)}/lead-distribution`;

export function useLeadDistribution(tenantId: string | null | undefined, enabled = true) {
  const { getIdToken } = useAuth();
  return useQuery({
    queryKey: leadDistributionKey(tenantId || ""),
    enabled: Boolean(tenantId) && enabled,
    queryFn: async (): Promise<LeadDistributionConfig> => {
      const token = await getIdToken();
      if (!token) throw new Error("Usuario nao autenticado.");
      const res = await fetchApi(path(tenantId as string), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Não foi possível ler a distribuição de leads."));
      const payload = await readApiJson<{ item?: LeadDistributionConfig }>(res, "lead_distribution");
      return payload.item ?? { enabled: false, memberUids: [], updatedAt: null, updatedBy: null };
    },
  });
}

export function useSaveLeadDistribution(tenantId: string) {
  const { getIdToken } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { enabled: boolean; memberUids: string[] }): Promise<LeadDistributionConfig> => {
      const token = await getIdToken();
      if (!token) throw new Error("Usuario nao autenticado.");
      const res = await fetchApi(path(tenantId), {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Não foi possível salvar a distribuição de leads."));
      const payload = await readApiJson<{ item: LeadDistributionConfig }>(res, "save_lead_distribution");
      return payload.item;
    },
    onSuccess: (item) => {
      queryClient.setQueryData(leadDistributionKey(tenantId), item);
    },
  });
}
