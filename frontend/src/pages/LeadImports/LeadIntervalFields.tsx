// Campos "Intervalo entre envios" da tela de disparo (02/12/2026). Mínimo e máximo em minutos e segundos; o motor
// sorteia cada espera nessa faixa com segundos quebrados (ex.: 3 min 30 s, 5 min 24 s), sem ritmo fixo.
import type { Dispatch, SetStateAction } from "react";
import { Input } from "@/components/ui/input";
import { InfoTip } from "@/components/InfoTip";
import type { CampaignDispatchOptions } from "@/hooks/useCampanhas";
import {
  LEAD_INTERVAL_DEFAULT_MAX_SECONDS,
  LEAD_INTERVAL_DEFAULT_MIN_SECONDS,
  formatIntervalSeconds,
  splitMinutesSeconds,
  validateLeadInterval,
} from "@/lib/leadInterval";

type Props = {
  dispatchOptions: CampaignDispatchOptions;
  setDispatchOptions: Dispatch<SetStateAction<CampaignDispatchOptions>>;
};

type Campo = "minWaitSeconds" | "maxWaitSeconds";

function MinSecInput({
  label,
  total,
  onChange,
  testId,
}: {
  label: string;
  total: number;
  onChange: (seconds: number) => void;
  testId: string;
}) {
  const { minutes, seconds } = splitMinutesSeconds(total);
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0));
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <div className="flex items-center gap-1.5">
        <Input
          type="number"
          min="0"
          max="60"
          aria-label={`${label} (minutos)`}
          data-testid={`${testId}-min`}
          className="h-10 w-16 text-xs rounded-xl"
          value={minutes}
          onChange={(e) => onChange(num(e.target.value) * 60 + seconds)}
        />
        <span className="text-[11px] text-muted-foreground">min</span>
        <Input
          type="number"
          min="0"
          max="59"
          aria-label={`${label} (segundos)`}
          data-testid={`${testId}-sec`}
          className="h-10 w-16 text-xs rounded-xl"
          value={seconds}
          onChange={(e) => onChange(minutes * 60 + Math.min(59, num(e.target.value)))}
        />
        <span className="text-[11px] text-muted-foreground">s</span>
      </div>
    </div>
  );
}

export function LeadIntervalFields({ dispatchOptions, setDispatchOptions }: Props) {
  const min = Number(dispatchOptions.minWaitSeconds ?? LEAD_INTERVAL_DEFAULT_MIN_SECONDS);
  const max = Number(dispatchOptions.maxWaitSeconds ?? LEAD_INTERVAL_DEFAULT_MAX_SECONDS);
  const erro = validateLeadInterval({ minWaitSeconds: min, maxWaitSeconds: max });
  const set = (campo: Campo) => (seconds: number) => setDispatchOptions((curr) => ({ ...curr, [campo]: seconds }));

  return (
    <div className="space-y-1.5 pt-1" data-testid="lead-interval-fields">
      <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted-foreground flex items-center gap-1">
        Intervalo entre envios
        <InfoTip text="Cada contato espera um tempo sorteado entre o mínimo e o máximo, com segundos quebrados, para o envio não ficar com ritmo de robô. Mínimo permitido: 2 minutos." />
      </p>
      <div className="flex flex-wrap items-end gap-4">
        <MinSecInput label="Mínimo" total={min} onChange={set("minWaitSeconds")} testId="lead-interval-minimo" />
        <MinSecInput label="Máximo" total={max} onChange={set("maxWaitSeconds")} testId="lead-interval-maximo" />
      </div>
      {erro ? (
        <p className="text-[11px] text-destructive" role="alert" data-testid="lead-interval-erro">
          {erro}
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground" data-testid="lead-interval-resumo">
          Cada envio espera entre {formatIntervalSeconds(min)} e {formatIntervalSeconds(max)}, variando a cada contato.
        </p>
      )}
    </div>
  );
}
