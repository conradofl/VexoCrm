// 02/12/2026: intervalo entre envios sorteado entre mínimo e máximo (padrão 3 a 8 min, mínimo absoluto 2 min).
import { describe, it, expect } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { LeadIntervalFields } from "@/pages/LeadImports/LeadIntervalFields";
import type { CampaignDispatchOptions } from "@/hooks/useCampanhas";
import {
  formatIntervalSeconds,
  formatNextSend,
  validateLeadInterval,
  withLeadIntervalDefaults,
} from "@/lib/leadInterval";

describe("regras do intervalo", () => {
  it("recusa abaixo de 2 min, acima de 60 min e máximo menor que mínimo", () => {
    expect(validateLeadInterval({ minWaitSeconds: 180, maxWaitSeconds: 480 })).toBeNull();
    expect(validateLeadInterval({ minWaitSeconds: 120, maxWaitSeconds: 120 })).toBeNull();
    expect(validateLeadInterval({ minWaitSeconds: 15, maxWaitSeconds: 45 })).toMatch(/2 minutos/);
    expect(validateLeadInterval({ minWaitSeconds: 180, maxWaitSeconds: 3601 })).toMatch(/60 minutos/);
    expect(validateLeadInterval({ minWaitSeconds: 300, maxWaitSeconds: 200 })).toMatch(/maior ou igual/);
    expect(validateLeadInterval({ minWaitSeconds: 300 })).toMatch(/mínimo e o máximo/);
    expect(validateLeadInterval({})).toBeNull();
  });

  it("campanha antiga com 15 s / 45 s abre no padrão de 3 a 8 min; valor válido fica", () => {
    expect(withLeadIntervalDefaults({ minWaitSeconds: 15, maxWaitSeconds: 45 })).toEqual({ minWaitSeconds: 180, maxWaitSeconds: 480 });
    expect(withLeadIntervalDefaults({})).toEqual({ minWaitSeconds: 180, maxWaitSeconds: 480 });
    expect(withLeadIntervalDefaults({ minWaitSeconds: 210, maxWaitSeconds: 324 })).toEqual({ minWaitSeconds: 210, maxWaitSeconds: 324 });
  });

  it("formata minutos e segundos e a previsão do próximo envio", () => {
    expect(formatIntervalSeconds(330)).toBe("5 min 30 s");
    expect(formatIntervalSeconds(180)).toBe("3 min");
    const now = Date.parse("2026-12-02T17:00:00Z");
    expect(formatNextSend("2026-12-02T17:05:24Z", now)).toBe("Próximo envio ~14:05 (em 5 min 24 s)");
    expect(formatNextSend(null, now)).toBeNull();
    expect(formatNextSend("lixo", now)).toBeNull();
  });
});

function Harness({ initial }: { initial: Partial<CampaignDispatchOptions> }) {
  const [opts, setOpts] = useState<CampaignDispatchOptions>({ leadDelaySeconds: 2, stopOnStepFailure: true, aiAssisted: false, ...initial });
  return (
    <>
      <LeadIntervalFields dispatchOptions={opts} setDispatchOptions={setOpts} />
      <output data-testid="valores">{`${opts.minWaitSeconds}/${opts.maxWaitSeconds}`}</output>
    </>
  );
}

describe("campos na tela de disparo", () => {
  it("mostra o padrão 3 a 8 min e grava minutos + segundos", () => {
    render(<Harness initial={{ minWaitSeconds: 180, maxWaitSeconds: 480 }} />);
    expect(screen.getByTestId("lead-interval-resumo").textContent).toContain("entre 3 min e 8 min");
    fireEvent.change(screen.getByTestId("lead-interval-minimo-sec"), { target: { value: "30" } });
    fireEvent.change(screen.getByTestId("lead-interval-maximo-min"), { target: { value: "5" } });
    fireEvent.change(screen.getByTestId("lead-interval-maximo-sec"), { target: { value: "24" } });
    expect(screen.getByTestId("valores").textContent).toBe("210/324");
    expect(screen.getByTestId("lead-interval-resumo").textContent).toContain("entre 3 min 30 s e 5 min 24 s");
  });

  it("avisa quando o mínimo fica abaixo de 2 min", () => {
    render(<Harness initial={{ minWaitSeconds: 180, maxWaitSeconds: 480 }} />);
    fireEvent.change(screen.getByTestId("lead-interval-minimo-min"), { target: { value: "1" } });
    expect(screen.getByTestId("lead-interval-erro").textContent).toMatch(/2 minutos/);
  });
});
