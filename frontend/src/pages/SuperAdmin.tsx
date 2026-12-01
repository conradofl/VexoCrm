// Torre de Clientes (superadmin): em 10 segundos, quem precisa do Conrado hoje e o que fazer em cada caso.
// Esta página só cuida dos dados (GET/POST da Torre). O desenho mora em components/torreClientes.
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarClock, Lock, RefreshCw, Unlock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useOptionalCrmClient } from "@/hooks/useCrmClient";
import { fetchApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { TorreFilaHoje } from "@/components/torreClientes/TorreFilaHoje";
import { TorreLembretes } from "@/components/torreClientes/TorreLembretes";
import { TorreEmpresaGaveta, type FocoGaveta } from "@/components/torreClientes/TorreEmpresaGaveta";
import { montarLembretes, type CasoKey } from "@/components/torreClientes/torreFila";
import type {
  ColaboradorOption,
  ContatoPayload,
  TorreClienteItem,
  TorreRankingPodium,
  WandinhaPayload,
} from "@/components/torreClientes/types";

// Para onde cada ação leva, já dentro da empresa certa.
const DESTINO_DA_ACAO: Partial<Record<CasoKey, string>> = {
  chip: "/crm/chips-whatsapp",
  campanha: "/crm/planilhas",
  leads: "/crm/whatsapp",
  falha: "/crm/planilhas",
};

const COLABORADORES_PADRAO: ColaboradorOption[] = [
  { nome: "Gabriel Oliveira" },
  { nome: "Caio Almeida" },
  { nome: "Conrado Finzi" },
  { nome: "Santana" },
  { nome: "Éflen" },
  { nome: "Duda" },
  { nome: "Humberto" },
  { nome: "Carlos" },
];

function horaAgora(d: Date | null): string {
  if (!d) return "carregando...";
  return `atualizado às ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

export default function SuperAdmin() {
  const navigate = useNavigate();
  const { getIdToken } = useAuth();
  const crmClient = useOptionalCrmClient();

  const [loading, setLoading] = useState(false);
  const [atualizadoEm, setAtualizadoEm] = useState<Date | null>(null);
  const [isSuperAdmin, setIsSuperAdmin] = useState(true);
  const [gdAccessEnabled, setGdAccessEnabled] = useState(true);
  const [togglingGdAccess, setTogglingGdAccess] = useState(false);
  const [colaboradores, setColaboradores] = useState<ColaboradorOption[]>(COLABORADORES_PADRAO);
  const [clientes, setClientes] = useState<TorreClienteItem[]>([]);
  const [ranking, setRanking] = useState<TorreRankingPodium | null>(null);

  const [empresaAbertaId, setEmpresaAbertaId] = useState<string | null>(null);
  const [focoGaveta, setFocoGaveta] = useState<FocoGaveta>(null);
  const [lembretesAbertos, setLembretesAbertos] = useState(false);

  const empresaAberta = useMemo(() => clientes.find((c) => c.id === empresaAbertaId) || null, [clientes, empresaAbertaId]);
  const lembretesUrgentes = useMemo(() => montarLembretes(clientes).urgentes, [clientes]);

  const getAuthHeaders = async () => {
    try {
      const token = await getIdToken();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      return headers;
    } catch {
      return { "Content-Type": "application/json" };
    }
  };

  const fetchTorreData = async () => {
    try {
      setLoading(true);
      const headers = await getAuthHeaders();
      const res = await fetchApi("/api/superadmin/torre-clientes", { headers });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.message || "Não foi possível carregar a Torre de Clientes.");
      }
      const data = await res.json();
      setIsSuperAdmin(data.isSuperAdmin !== false);
      setGdAccessEnabled(data.gdAccessEnabled !== false);
      if (Array.isArray(data.colaboradoresDisponiveis) && data.colaboradoresDisponiveis.length > 0) {
        setColaboradores(data.colaboradoresDisponiveis);
      }
      if (data.rankingPodium) setRanking(data.rankingPodium);
      if (Array.isArray(data.clientes)) setClientes(data.clientes);
      setAtualizadoEm(new Date());
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao carregar a Torre de Clientes.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTorreData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const postJson = async (url: string, method: string, body?: unknown) => {
    const headers = await getAuthHeaders();
    return fetchApi(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };

  const handleToggleGdAccess = async () => {
    try {
      setTogglingGdAccess(true);
      const next = !gdAccessEnabled;
      const res = await postJson("/api/superadmin/torre-clientes/gd-access", "POST", { enabled: next });
      if (!res.ok) throw new Error("Não deu para mudar o acesso da GD.");
      setGdAccessEnabled(next);
      toast.success(next ? "Equipe GD pode ver a Torre." : "Equipe GD não vê mais a Torre.");
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao mudar o acesso da GD.");
    } finally {
      setTogglingGdAccess(false);
    }
  };

  const entrarNaEmpresa = (cliente: TorreClienteItem, destino = "/crm/dashboard") => {
    if (typeof window !== "undefined") window.localStorage.setItem("vexo.crm.selected-client", cliente.id);
    crmClient?.setSelectedClientId?.(cliente.id);
    toast.success(`Abrindo ${cliente.name}...`);
    setTimeout(() => navigate(destino), 250);
  };

  const abrirEmpresa = (clientId: string, foco: FocoGaveta = null) => {
    setLembretesAbertos(false);
    setFocoGaveta(foco);
    setEmpresaAbertaId(clientId);
  };

  const handleAcao = (cliente: TorreClienteItem, caso: CasoKey) => {
    const destino = DESTINO_DA_ACAO[caso];
    if (destino) entrarNaEmpresa(cliente, destino);
    else abrirEmpresa(cliente.id, "contato");
  };

  const salvarContato = async (clientId: string, payload: ContatoPayload, contatoId: string | null) => {
    try {
      const url = contatoId
        ? `/api/superadmin/torre-clientes/${clientId}/contatos/${contatoId}`
        : `/api/superadmin/torre-clientes/${clientId}/contatos`;
      const res = await postJson(url, contatoId ? "PUT" : "POST", { ...payload, demandaAtual: payload.resumo });
      if (!res.ok) throw new Error("Não deu para salvar o contato.");
      toast.success(contatoId ? "Contato atualizado." : "Contato registrado.");
      await fetchTorreData();
      return true;
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao salvar o contato.");
      return false;
    }
  };

  const excluirContato = async (clientId: string, contatoId: string) => {
    try {
      const res = await postJson(`/api/superadmin/torre-clientes/${clientId}/contatos/${contatoId}`, "DELETE");
      if (!res.ok) throw new Error("Não deu para excluir o contato.");
      toast.success("Registro de contato excluído.");
      await fetchTorreData();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao excluir o contato.");
    }
  };

  const salvarWandinha = async (clientId: string, payload: WandinhaPayload) => {
    try {
      const res = await postJson(`/api/superadmin/torre-clientes/${clientId}/wandinha-config`, "POST", payload);
      if (!res.ok) throw new Error("Não deu para salvar a instrução da Wandinha.");
      toast.success("Instrução da Wandinha salva.");
      await fetchTorreData();
      return true;
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao salvar a Wandinha.");
      return false;
    }
  };

  const cobrar = async (cliente: TorreClienteItem, destino: "colaborador" | "empresa", payload: WandinhaPayload) => {
    try {
      const res = await postJson(`/api/superadmin/torre-clientes/${cliente.id}/cobrar`, "POST", {
        clientName: cliente.name,
        destino,
        ...payload,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.sucesso === false) throw new Error(data?.message || "A Wandinha não conseguiu mandar a mensagem.");
      toast.success(`A Wandinha mandou a mensagem para ${data.destinatario}.`);
      await fetchTorreData();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Erro ao mandar pela Wandinha.");
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-background p-4 pb-28 text-foreground md:p-6">
      <div className="mx-auto max-w-[1400px] space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground md:text-[28px]">Torre de Clientes</h1>
            <p className="text-sm text-muted-foreground">
              {clientes.length} empresas · {horaAgora(atualizadoEm)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setLembretesAbertos(true)} data-testid="torre-botao-lembretes">
              <CalendarClock className="mr-2 h-4 w-4" aria-hidden /> Lembretes
              {lembretesUrgentes > 0 && (
                <span className="ml-2 rounded-full bg-red-500 px-1.5 text-[11px] font-bold leading-5 text-white">{lembretesUrgentes}</span>
              )}
            </Button>
            {isSuperAdmin && (
              <Button
                variant="outline"
                size="icon"
                disabled={togglingGdAccess}
                onClick={handleToggleGdAccess}
                title={gdAccessEnabled ? "Equipe GD vê a Torre. Clique para bloquear." : "Equipe GD não vê a Torre. Clique para liberar."}
                aria-label={gdAccessEnabled ? "Bloquear acesso da GD" : "Liberar acesso da GD"}
                className={cn(gdAccessEnabled ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400")}
              >
                {gdAccessEnabled ? <Unlock className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
              </Button>
            )}
            <Button variant="outline" onClick={fetchTorreData} disabled={loading}>
              <RefreshCw className={cn("mr-2 h-4 w-4", loading && "animate-spin")} aria-hidden /> Atualizar
            </Button>
          </div>
        </header>

        {loading && clientes.length === 0 ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" aria-busy="true">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-36 animate-pulse rounded-2xl bg-muted" />
            ))}
          </div>
        ) : (
          <TorreFilaHoje
            clientes={clientes}
            maisResponderam={ranking?.maisResponderam || []}
            onAbrirEmpresa={(id) => abrirEmpresa(id)}
            onAcao={handleAcao}
            onAbrirLembretes={() => setLembretesAbertos(true)}
          />
        )}
      </div>

      <TorreLembretes
        open={lembretesAbertos}
        onOpenChange={setLembretesAbertos}
        clientes={clientes}
        onAbrirPendencia={(id) => abrirEmpresa(id, "contato")}
      />

      <TorreEmpresaGaveta
        cliente={empresaAberta}
        open={Boolean(empresaAberta)}
        onOpenChange={(o) => !o && setEmpresaAbertaId(null)}
        foco={focoGaveta}
        colaboradores={colaboradores}
        onAcao={handleAcao}
        onEntrarNaEmpresa={(c) => entrarNaEmpresa(c)}
        onSalvarContato={salvarContato}
        onExcluirContato={excluirContato}
        onSalvarWandinha={salvarWandinha}
        onCobrar={cobrar}
      />
    </div>
  );
}
