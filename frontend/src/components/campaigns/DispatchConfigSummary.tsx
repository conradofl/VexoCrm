// Como o disparo foi configurado, no cartão da aba Lotes (22/12/2026). Só leitura, sem edição.
// Os números vêm de lib/dispatchConfig.ts, que mostra o que VALE no envio (lotes criados, cota do chip, janela).
import { useMemo } from "react";
import { AlertTriangle, Clock, Gauge, MessageSquareReply, Smartphone, Timer } from "lucide-react";
import { useCampanhas, useAllDispatches, type DispatchSummaryCampaign } from "@/hooks/useCampanhas";
import { useOptionalCrmClient } from "@/hooks/useCrmClient";
import { montarConfigDisparo, type ChipParaConfig, type ConfigDisparo, type JanelaParaConfig, type LoteParaConfig } from "@/lib/dispatchConfig";
import { cn } from "@/lib/utils";

type Qualquer = Record<string, any>;

/** Monta a configuração de cada campanha com o que a página já carrega (campanhas, lotes e chips da empresa). */
export function useConfigsDisparo(clientId: string | null) {
  const { data: campanhas = [] } = useCampanhas(clientId || undefined);
  const { data: lotes = [] } = useAllDispatches(clientId);
  const crm = useOptionalCrmClient() as Qualquer | null;
  const empresa: Qualquer | null = useMemo(() => {
    const lista: Qualquer[] = crm?.clients || [];
    return lista.find((c) => c?.id === clientId) || (crm?.selectedClient?.id === clientId ? crm?.selectedClient : null) || null;
  }, [crm, clientId]);

  return useMemo(() => {
    const ajustes: Qualquer = empresa?.n8n_settings || {};
    const chips: ChipParaConfig[] = (ajustes.evolution_instances || []).map((i: Qualquer) => ({
      id: String(i.id),
      name: i.name || "Chip",
      chip_state: i.chip_state,
      daily_limit_override: i.daily_limit_override ?? null,
    }));
    const pega = (snake: string, camel: string) => ajustes[snake] ?? ajustes[camel] ?? empresa?.[snake] ?? empresa?.[camel];
    const janela: JanelaParaConfig = {
      enabled: pega("send_window_enabled", "sendWindowEnabled"),
      start: pega("send_window_start", "sendWindowStart"),
      end: pega("send_window_end", "sendWindowEnd"),
      days: pega("send_window_days", "sendWindowDays"),
    };
    const opcoesPor = new Map<string, Qualquer>();
    for (const c of campanhas as Qualquer[]) opcoesPor.set(String(c.id), c.analytics_meta?.dispatchOptions || {});
    const lotesPor = new Map<string, LoteParaConfig[]>();
    for (const d of lotes as Qualquer[]) {
      const k = String(d.campaign_id);
      if (!lotesPor.has(k)) lotesPor.set(k, []);
      lotesPor.get(k)!.push({
        status: d.status,
        scheduledAt: d.scheduled_at,
        limitPerRun: d.limit_per_run ?? null,
        targetCount: d.target_count ?? null,
        evolutionInstanceId: d.evolution_instance_id ?? null,
        dispatchOptions: d.dispatch_options ?? null,
      });
    }
    return (c: DispatchSummaryCampaign): ConfigDisparo | null => {
      if (!opcoesPor.has(c.campaignId) && !lotesPor.has(c.campaignId)) return null;
      const lotesDela = (lotesPor.get(c.campaignId) || []).sort((a, b) => String(a.scheduledAt || "").localeCompare(String(b.scheduledAt || "")));
      return montarConfigDisparo({
        opcoes: opcoesPor.get(c.campaignId) || null,
        lotes: lotesDela,
        chips,
        janela,
        pendentes: c.leadsPending,
        chipNomeResumo: c.chipName,
      });
    };
  }, [campanhas, lotes, empresa]);
}

/** Linha do cartão fechado: "100 por lote · a cada 1 hora · até 300 por dia · chip X". */
export function LinhaConfigDisparo({ config, testId }: { config: ConfigDisparo | null; testId?: string }) {
  if (!config) return null;
  const temAviso = config.avisos.length > 0;
  return (
    <p data-testid={testId} className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground" title="Como o disparo está configurado">
      <Gauge className={cn("mt-px h-3.5 w-3.5 shrink-0", temAviso ? "text-amber-600 dark:text-amber-400" : "text-slate-400")} aria-hidden="true" />
      <span className="min-w-0">
        <span className={cn(config.ritmo.fonte === null && "italic")}>{config.resumo}</span>
        {temAviso && <span className="mt-0.5 block text-amber-700 dark:text-amber-300">{config.avisos[0]}</span>}
      </span>
    </p>
  );
}

/** Bloco do cartão aberto: só leitura. */
export function PainelConfigDisparo({ config, testId }: { config: ConfigDisparo | null; testId?: string }) {
  if (!config) return null;
  const linhas: { icone: typeof Gauge; rotulo: string; valor: string }[] = [
    { icone: Gauge, rotulo: "Ritmo", valor: config.ritmo.fonte === null ? "Não registrado (campanha criada antes desse registro)" : config.ritmoTexto },
    { icone: Smartphone, rotulo: config.chipsEnvio.length > 1 ? "Chips que enviam" : "Chip que envia", valor: config.chipsEnvio.length ? `${config.chipsEnvio.join(" e ")}${config.limiteChip ? ` (até ${config.limiteChip.toLocaleString("pt-BR")} mensagens por dia${config.chipsEnvio.length > 1 ? " somados" : ""})` : ""}` : "Sem chip" },
    { icone: Clock, rotulo: "Janela de envio", valor: config.janela },
    { icone: Timer, rotulo: "Entre uma pessoa e outra", valor: config.intervaloPessoas.replace(/ entre uma pessoa e outra/, "") },
    { icone: MessageSquareReply, rotulo: "Quem responde", valor: config.quemResponde },
    { icone: Smartphone, rotulo: "Chip que recebe a conversa", valor: config.chipConversa },
  ];
  return (
    <section data-testid={testId} aria-label="Como o disparo está configurado" className="rounded-xl border border-border/70 bg-muted/30 p-3">
      <h4 className="mb-2 text-xs font-semibold text-foreground">Como o disparo está configurado</h4>
      <dl className="grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[auto,1fr]">
        {linhas.map(({ icone: Icone, rotulo, valor }) => (
          <div key={rotulo} className="contents">
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <Icone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {rotulo}
            </dt>
            <dd className="mb-1 pl-5 font-medium text-foreground sm:mb-0 sm:pl-0">{valor}</dd>
          </div>
        ))}
      </dl>
      {config.divergencia && <p className="mt-2 text-[11px] text-muted-foreground">{config.divergencia}</p>}
      {config.avisos.map((a) => (
        <p key={a} className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {a}
        </p>
      ))}
    </section>
  );
}
