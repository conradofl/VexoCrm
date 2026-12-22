// Resumo da configuração do disparo na aba Lotes, em Chromium de verdade (22/12/2026). Prova e prints para o Conrado:
//   - cartão fechado com a frase do ritmo ("100 por lote · a cada 1 hora · até 300 por dia · chip X");
//   - cartão aberto com janela, tempo entre pessoas, quem responde e chip que recebe a conversa (só leitura);
//   - aviso quando a conta não fecha (lote maior que o limite do chip e prazo longo);
//   - campanha antiga sem ritmo salvo: "ritmo não registrado", nunca o limit_per_run padrão de 50;
//   - claro, escuro e celular, sem rolagem lateral.
// Uso: npx playwright test --config playwright.harness.config.ts lotes-config
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";

function lotesDe(campanha: string, chip: string, porLote: number, dias: number, inicioDia = 22) {
  const out = [];
  for (let d = 0; d < dias; d += 1) {
    for (let h = 0; h < 3; h += 1) {
      out.push({
        id: `${campanha}-${d}-${h}`, campaign_id: campanha, client_id: "loja-exemplo", name: `Lote ${d * 3 + h + 1}`, steps: [], trigger_type: "scheduled",
        scheduled_at: new Date(Date.UTC(2026, 11, inicioDia + d, 12 + h)).toISOString(), status: "scheduled", sent_count: 0, failed_count: 0,
        target_count: porLote, limit_per_run: porLote, evolution_instance_id: chip, dispatch_options: null,
        triggered_at: null, finished_at: null, error_message: null, created_at: "2026-12-21T10:00:00Z", updated_at: "2026-12-21T10:00:00Z",
      });
    }
  }
  return out;
}

const CAMPANHAS = [
  { id: "camp-natal", name: "Natal · clientes antigos", status: "active", analytics_meta: { dispatchOptions: { batching: { enabled: true, size: 100, intervalHours: 1, maxPerDay: 300 }, evolutionInstanceId: "chip-vendas", replyAgent: "atendimento", minWaitSeconds: 180, maxWaitSeconds: 480, handoffEnabled: true, handoffChipIds: ["chip-ana"] } } },
  { id: "camp-base", name: "Black Friday · base inteira", status: "active", analytics_meta: { dispatchOptions: { batching: { enabled: true, size: 100, intervalHours: 1, maxPerDay: 300 }, evolutionInstanceId: "chip-novo", replyAgent: "passos" } } },
  { id: "camp-antiga", name: "Campanha de outubro", status: "active", analytics_meta: { dispatchOptions: { replyAgent: undefined } } },
];
const LOTES = [
  ...lotesDe("camp-natal", "chip-vendas", 100, 2),
  ...lotesDe("camp-base", "chip-novo", 100, 2),
  { id: "antiga-1", campaign_id: "camp-antiga", client_id: "loja-exemplo", name: "Lote 1", steps: [], trigger_type: "manual", scheduled_at: null, status: "done", sent_count: 50, failed_count: 0, target_count: 50, limit_per_run: 50, evolution_instance_id: "chip-vendas", dispatch_options: null, triggered_at: "2026-10-10T12:00:00Z", finished_at: "2026-10-10T13:00:00Z", error_message: null, created_at: "2026-10-10T12:00:00Z", updated_at: "2026-10-10T13:00:00Z" },
];
const resumo = (id: string, nome: string, chip: string, pendentes: number, status = "agendada", statusLabel = "Agendada") => ({
  campaignId: id, campaignName: nome, chipName: chip, loteCount: LOTES.filter((l) => l.campaign_id === id).length, leadsTotal: pendentes, leadsPending: pendentes,
  sentTotal: 0, failedTotal: 0, repliedCount: 0, pessoas: { receberam: 0, responderam: 0, falharam: 0 }, status, statusLabel,
  nextScheduledAt: LOTES.find((l) => l.campaign_id === id && l.scheduled_at)?.scheduled_at || null, eta: null, nextSendAt: null,
  leadsActionable: { pause: pendentes, resume: 0, cancel: pendentes },
  batches: LOTES.filter((l) => l.campaign_id === id).map((l) => ({ id: l.id, status: l.status, sentCount: l.sent_count, failedCount: 0, targetCount: l.target_count, scheduledAt: l.scheduled_at, createdAt: l.created_at, errorMessage: null })),
});

async function servidor(page: Page) {
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/campaigns/dispatch-summary") {
      const scope = url.searchParams.get("scope");
      const campaigns = scope === "active"
        ? [resumo("camp-natal", "Natal · clientes antigos", "Chip Vendas", 600), resumo("camp-base", "Black Friday · base inteira", "Chip Novo", 19000), { ...resumo("camp-antiga", "Campanha de outubro", "Chip Vendas", 0, "concluida", "Concluída"), sentTotal: 50, pessoas: { receberam: 50, responderam: 4, falharam: 0 } }]
        : [];
      return route.fulfill({ json: { campaigns, counts: { active: 3, ended: 0, trashed: 0 }, scope, page: 1, pageSize: 5000, totalForScope: campaigns.length, kpis: { periodLabel: "", campaigns: 3, leads: 0, sent: 0, deliveryRate: null } } });
    }
    if (url.pathname === "/api/campaigns") return route.fulfill({ json: { items: CAMPANHAS.map((c) => ({ ...c, client_id: "loja-exemplo", created_at: "2026-12-20T10:00:00Z" })) } });
    if (url.pathname === "/api/dispatches") return route.fulfill({ json: { dispatches: LOTES } });
    return route.fulfill({ json: {} });
  });
}

for (const [nome, largura, tema] of [["claro", 1366, ""], ["escuro", 1366, "escuro"], ["celular", 375, ""]] as const) {
  test(`configuração do disparo no cartão: ${nome}`, async ({ page }) => {
    await page.setViewportSize({ width: largura, height: largura > 500 ? 900 : 812 });
    await servidor(page);
    await page.goto(`/e2e/harness/lotes-config.html${tema ? `?tema=${tema}` : ""}`);

    const natal = page.getByTestId("dispatch-config-camp-natal");
    await expect(natal).toHaveText("100 por lote · a cada 1 hora · até 300 por dia · Chip Vendas");
    await expect(page.getByTestId("dispatch-config-camp-base")).toContainText("Cada lote tem 100 pessoas, mas o Chip Novo manda no máximo 50 mensagens por dia");
    await expect(page.getByTestId("dispatch-config-camp-antiga")).toHaveText("ritmo não registrado · Chip Vendas");
    await expect(page.getByTestId("dispatch-config-camp-antiga")).not.toContainText("50 por lote");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura);
    await page.screenshot({ path: `${SHOTS}/lotes-config-fechado-${nome}.png`, fullPage: true });

    await page.getByRole("button", { name: "Ver detalhes de Natal · clientes antigos" }).click();
    const painel = page.getByTestId("dispatch-config-panel-camp-natal");
    await expect(painel).toContainText("seg a sex, das 8h às 20h");
    await expect(painel).toContainText("de 3 min a 8 min, sorteado");
    await expect(painel).toContainText("O agente de atendimento da empresa responde");
    await expect(painel).toContainText("Passa para Chip Ana quando a pessoa pede atendimento");
    await expect(painel).toContainText("Chip Vendas (até 300 mensagens por dia)");
    await expect(painel.getByText("100 por lote · a cada 1 hora · até 300 por dia", { exact: true })).toBeVisible();
    await painel.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500); // fim da animação de abrir
    await page.screenshot({ path: `${SHOTS}/lotes-config-aberto-${nome}.png`, fullPage: true });

    await page.getByRole("button", { name: "Ver detalhes de Black Friday · base inteira" }).click();
    const aviso = page.getByTestId("dispatch-config-panel-camp-base");
    await expect(aviso).toContainText("19.000 pessoas a 50 por dia levam uns 380 dias de envio.");
    await aviso.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${SHOTS}/lotes-config-aviso-${nome}.png`, fullPage: true });
  });
}
