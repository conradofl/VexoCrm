import { useEffect, useMemo, useState } from "react";
import { Shuffle, Smartphone, AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/use-toast";
import { useLeadDistribution, useSaveLeadDistribution } from "@/hooks/useLeadDistribution";

interface OperatorOption {
  uid: string;
  displayName?: string | null;
  email?: string | null;
}

interface ChipOption {
  id: string;
  name?: string | null;
  owner_uid?: string | null;
}

interface Props {
  tenantId: string;
  operators: OperatorOption[];
  chips: ChipOption[];
  canManage: boolean;
}

const nomeDe = (op: OperatorOption) => op.displayName || op.email || op.uid;

/**
 * Distribuição automática de leads da empresa. Ligada:
 *   - lead novo de formulário ou webhook vai para o próximo operador marcado (rodízio);
 *   - lead sem dono que recebe campanha fica com o dono do chip que enviou;
 *   - cada operador vê só os leads dele e só as conversas do chip dele (gestor vê tudo).
 */
export function LeadDistributionCard({ tenantId, operators, chips, canManage }: Props) {
  const query = useLeadDistribution(tenantId, canManage);
  const save = useSaveLeadDistribution(tenantId);

  const [enabled, setEnabled] = useState(false);
  const [members, setMembers] = useState<string[]>([]);

  useEffect(() => {
    if (!query.data) return;
    setEnabled(query.data.enabled);
    setMembers(query.data.memberUids);
  }, [query.data]);

  const chipsDe = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const chip of chips) {
      const dono = chip.owner_uid?.trim();
      if (!dono) continue;
      map.set(dono, [...(map.get(dono) || []), chip.name || chip.id]);
    }
    return map;
  }, [chips]);

  if (!canManage) return null;

  // Marcado que saiu da empresa (não está mais na lista de operadores) sai do rodízio ao salvar.
  const foraDaLista = operators.length > 0 ? members.filter((uid) => !operators.some((op) => op.uid === uid)) : [];
  const paraSalvar = members.filter((uid) => !foraDaLista.includes(uid));

  const salvo = query.data;
  const mudou =
    !!salvo &&
    (salvo.enabled !== enabled || salvo.memberUids.length !== paraSalvar.length || salvo.memberUids.some((u, i) => u !== paraSalvar[i]));
  const semChip = paraSalvar.filter((uid) => !chipsDe.has(uid));

  const alternar = (uid: string, marcado: boolean) => {
    setMembers((cur) => (marcado ? (cur.includes(uid) ? cur : [...cur, uid]) : cur.filter((u) => u !== uid)));
  };

  const salvar = async () => {
    try {
      await save.mutateAsync({ enabled, memberUids: paraSalvar });
      toast({
        title: enabled ? "Distribuição ligada" : "Distribuição desligada",
        description: enabled
          ? `${paraSalvar.length} ${paraSalvar.length === 1 ? "operador recebe" : "operadores recebem"} os leads novos.`
          : "Os operadores voltam a ver os leads sem dono.",
      });
    } catch (err) {
      toast({
        title: "Não foi possível salvar",
        description: err instanceof Error ? err.message : "Tente de novo.",
        variant: "destructive",
      });
    }
  };

  return (
    <section
      data-testid="lead-distribution-card"
      className="grid gap-3 rounded-2xl border border-slate-200/60 bg-white/80 p-4 dark:border-white/10 dark:bg-white/[0.02]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Shuffle className="h-4 w-4 text-sky-500" />
            Distribuição de leads
          </p>
          <p className="text-xs text-muted-foreground">
            Divide os leads novos entre os operadores marcados. Lead de formulário ou webhook vai para o próximo da vez; lead
            sem dono que recebe campanha fica com o dono do chip que enviou.
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-xs font-medium text-foreground">
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            disabled={query.isLoading || save.isPending}
            aria-label="Ligar distribuição de leads"
          />
          {enabled ? "Ligada" : "Desligada"}
        </label>
      </div>

      {enabled && (
        <p className="rounded-xl bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-300">
          Com a distribuição ligada, cada operador vê só os leads dele e só as conversas do chip dele. Gestor continua
          vendo tudo.
        </p>
      )}

      {query.isError ? (
        <p className="text-xs text-destructive">Não foi possível ler a configuração. Recarregue a página.</p>
      ) : operators.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300/80 p-3 text-center text-xs text-muted-foreground dark:border-white/10">
          Nenhum operador cadastrado nesta empresa.
        </p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2" aria-label="Quem entra no rodízio">
          {operators.map((op) => {
            const marcado = members.includes(op.uid);
            const seusChips = chipsDe.get(op.uid) || [];
            const ordem = paraSalvar.indexOf(op.uid);
            const id = `dist-${op.uid}`;
            return (
              <li
                key={op.uid}
                data-testid="lead-distribution-member"
                className="flex min-w-0 items-center gap-2.5 rounded-xl border border-slate-200/70 bg-slate-50/60 p-2.5 dark:border-white/10 dark:bg-white/[0.02]"
              >
                <Checkbox
                  id={id}
                  checked={marcado}
                  onCheckedChange={(v) => alternar(op.uid, v === true)}
                  disabled={save.isPending}
                />
                <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                  <span className="block truncate text-xs font-semibold text-foreground">{nomeDe(op)}</span>
                  <span className="flex flex-wrap items-center gap-1 pt-0.5">
                    {seusChips.length > 0 ? (
                      seusChips.map((c) => (
                        <Badge key={c} variant="outline" className="h-5 max-w-full gap-1 rounded-md px-1.5 text-[10px] font-normal">
                          <Smartphone className="h-3 w-3 shrink-0" />
                          <span className="truncate">{c}</span>
                        </Badge>
                      ))
                    ) : (
                      <span className="text-[10px] text-muted-foreground">sem chip</span>
                    )}
                  </span>
                </label>
                {marcado && (
                  <span className="shrink-0 rounded-md bg-sky-500/10 px-1.5 py-0.5 font-num text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                    {ordem + 1}º
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {enabled && semChip.length > 0 && (
        <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {semChip.length === 1 ? "Um operador marcado não tem chip" : `${semChip.length} operadores marcados não têm chip`}: recebe
          leads, mas não vê conversa nenhuma. Escolha o operador no cartão do chip.
        </p>
      )}
      {foraDaLista.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {foraDaLista.length} {foraDaLista.length === 1 ? "usuário marcado não está" : "usuários marcados não estão"} mais
          na lista de operadores e {foraDaLista.length === 1 ? "sai" : "saem"} do rodízio quando você salvar.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] text-muted-foreground">
          {enabled && paraSalvar.length === 0 ? "Sem ninguém marcado, só a regra do chip vale." : "A vez segue a ordem em que foram marcados."}
        </p>
        <Button size="sm" className="h-8 rounded-xl text-xs" onClick={() => void salvar()} disabled={!mudou || save.isPending}>
          {save.isPending ? "Salvando…" : "Salvar distribuição"}
        </Button>
      </div>
    </section>
  );
}
