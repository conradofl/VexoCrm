import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, PenTool, RefreshCw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { fetchApi, readApiErrorMessage } from "@/lib/api";

export interface ConfigAssinatura { modo: "desligada" | "teste" | "liberados" | "ligada"; pode_aprovar: boolean }

export function useConfigAssinatura() {
  const { isAuthenticated, getIdToken } = useAuth();
  return useQuery({
    queryKey: ["gdAssinaturaConfig"],
    enabled: isAuthenticated,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<ConfigAssinatura> => {
      const res = await fetchApi("/api/gd/assinatura/config", { headers: { Authorization: `Bearer ${await getIdToken()}` } });
      if (!res.ok) return { modo: "desligada", pode_aprovar: false };
      return res.json();
    },
  });
}

const SITUACAO: Record<string, string> = {
  com_o_caio: "Corrigido. Com o Caio para revisar e assinar.",
  em_correcao: "Devolvido para correção.",
  enviado: "Documento criado no Autentique. Falta a assinatura da GD.",
  aguardando_cliente: "A GD já assinou. Falta o cliente assinar.",
  recusado: "O cliente recusou assinar.",
  assinado: "Assinado por todos e conferido no Autentique.",
};

/** Assinatura pelo Autentique. Com a chave desligada no servidor, não mostra nada. */
export function AssinaturaContrato({ contract, config }: { contract: any; config?: ConfigAssinatura }) {
  const { getIdToken, clientId } = useAuth();
  const fila = useQueryClient();
  const [ocupado, setOcupado] = useState(false);
  const [devolvendo, setDevolvendo] = useState(false);
  const [motivo, setMotivo] = useState("");
  const a = contract.dados?.assinatura || {};
  const enviado = contract.provider_name === "autentique" && Boolean(contract.provider_id);
  if (!config || config.modo === "desligada") return null;
  if (!enviado && contract.signed_file_path) return null;
  if (!enviado && config.modo === "teste" && contract.dados?.teste !== true) return null;
  if (!enviado && config.modo === "liberados" && contract.dados?.teste !== true && !contract.dados?.aprovacao && contract.status !== "em_correcao") return null;

  const chamar = async (caminho: string, ok: string, corpo: object = {}) => {
    setOcupado(true);
    try {
      const res = await fetchApi(`/api/gd/contracts/${contract.id}/${caminho}?client_id=${clientId || ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await getIdToken()}` },
        body: JSON.stringify(corpo),
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res, "Não foi possível concluir."));
      toast({ title: ok });
      setDevolvendo(false);
      setMotivo("");
    } catch (err: any) {
      toast({ title: "Assinatura do contrato", description: err.message, variant: "destructive" });
    } finally {
      setOcupado(false);
      fila.invalidateQueries({ queryKey: ["gdContracts"] });
    }
  };

  const segurado = contract.dados?.aprovacao?.segurar_cliente === true;
  const aprovar = () => {
    const nome = contract.dados?.razao_social || "este cliente";
    const aviso = contract.dados?.teste
      ? `Assinar o contrato de TESTE de "${nome}"? Não vale como assinatura.`
      : `Assinar o contrato de "${nome}" pela GD?\n\nA assinatura sai agora${segurado ? ". O cliente ainda não recebe nada." : " e o cliente recebe o link por e-mail."}`;
    if (window.confirm(aviso)) chamar("assinatura", segurado ? "Assinado pela GD. O link do cliente está guardado." : "Assinado pela GD. O cliente já pode assinar.");
  };

  const pronto = contract.status === "assinado";
  const emCorrecao = contract.status === "em_correcao";
  const gdAssinou = enviado && ["aguardando_cliente", "recusado"].includes(a.situacao);
  const situacao = emCorrecao || enviado || a.situacao === "com_o_caio" ? SITUACAO[a.situacao] : "Com o Caio para revisar e assinar.";
  const podeDevolver = !pronto && !emCorrecao && config.pode_aprovar;
  return (
    <div className="w-full space-y-2 rounded-lg border border-violet-200 dark:border-violet-900 p-2.5 text-xs">
      {contract.dados?.teste && <p className="font-bold text-amber-600">TESTE: não vale como assinatura.</p>}
      {gdAssinou && !pronto && segurado && !a.link_enviado_em && <p className="font-semibold text-amber-700 dark:text-amber-300">O cliente ainda não recebeu o link.</p>}
      {situacao && <p className="text-slate-600 dark:text-slate-300">{situacao}</p>}
      {emCorrecao && a.motivo && <p className="font-semibold text-amber-700 dark:text-amber-300">O que corrigir: {a.motivo}</p>}
      {a.erro && <p role="alert" className="font-semibold text-red-600 dark:text-red-400">{a.erro}</p>}

      {devolvendo ? (
        <div className="space-y-2">
          <Textarea autoFocus rows={3} maxLength={1000} value={motivo} onChange={(e) => setMotivo(e.target.value)} aria-label="O que precisa ser corrigido" placeholder="O que precisa ser corrigido?" className="text-xs" />
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-300" disabled={ocupado || motivo.trim().length < 5} onClick={() => chamar("assinatura/devolver", "Devolvido para correção.", { motivo: motivo.trim() })}>
              {ocupado ? "Devolvendo..." : "Devolver"}
            </Button>
            <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setDevolvendo(false)}>Cancelar</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {!pronto && !emCorrecao && !gdAssinou && config.pode_aprovar && (
            <Button size="sm" className="bg-violet-600 hover:bg-violet-500 text-white" disabled={ocupado} onClick={aprovar}>
              <PenTool className="h-4 w-4 mr-2" />
              {ocupado ? "Assinando..." : enviado ? "Tentar assinar de novo" : "Aprovar e assinar"}
            </Button>
          )}
          {gdAssinou && !pronto && (
            <>
              <Button size="sm" variant="outline" disabled={ocupado} onClick={() => chamar("assinatura/conferir", "Conferido no Autentique.")}>
                <RefreshCw className="h-4 w-4 mr-2" /> Conferir agora
              </Button>
              {contract.sign_url && (
                <Button size="sm" variant="outline" onClick={() => { navigator.clipboard?.writeText(contract.sign_url); toast({ title: "Link do cliente copiado." }); }}>
                  <Copy className="h-4 w-4 mr-2" /> Copiar link do cliente
                </Button>
              )}
            </>
          )}
          {podeDevolver && (
            <Button size="sm" variant="outline" disabled={ocupado} onClick={() => setDevolvendo(true)}>
              <Undo2 className="h-4 w-4 mr-2" /> Devolver para correção
            </Button>
          )}
          {emCorrecao && (
            <Button size="sm" className="bg-violet-600 hover:bg-violet-500 text-white" disabled={ocupado} onClick={() => chamar("assinatura/corrigido", "Contrato de volta com o Caio.")}>
              Corrigido: devolver ao Caio
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
