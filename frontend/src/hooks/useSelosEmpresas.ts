import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { fetchApi, readApiJson } from "@/lib/api";
import type { SeloEmpresa } from "@/components/seletorEmpresas/regrasSeletor";

/**
 * Selos do seletor de empresas: chips desconectados e pessoas esperando resposta, por empresa.
 * Cache leve: 60 s no navegador, sem refazer ao trocar de aba. Se a rota falhar, o seletor abre sem selos.
 */
export function useSelosEmpresas(enabled = true) {
  const { isInternalUser, getIdToken } = useAuth();
  return useQuery({
    queryKey: ["lead-clients", "selos"],
    enabled: enabled && Boolean(isInternalUser),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async (): Promise<Record<string, SeloEmpresa>> => {
      // A rota exige login (requireFirebaseAuth): sem o token, toda chamada volta 401.
      const token = await getIdToken();
      if (!token) return {};
      const res = await fetchApi("/api/lead-clients/selos", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return {};
      const body = await readApiJson<{ items?: Array<{ clientId: string } & SeloEmpresa> }>(res, "selos das empresas");
      const out: Record<string, SeloEmpresa> = {};
      for (const item of body?.items || []) {
        out[item.clientId] = {
          chipsDesconectados: Number(item.chipsDesconectados) || 0,
          esperando: Number(item.esperando) || 0,
        };
      }
      return out;
    },
  });
}
