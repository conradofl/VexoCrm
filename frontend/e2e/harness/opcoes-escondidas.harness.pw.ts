// Pergunta jogada para "Fora do caminho" (12/12/2026, campanha de enquete da Tinge), na página REAL de campanhas, em
// Chromium de verdade. A imagem da Msg 2 guardava as opções antigas do Vex sem legenda e sem botões (o lead não as lê),
// e a Jornada tratava a imagem como a pergunta: a Msg 3, com as opções de verdade, ficava fora do caminho.
// Prova, SEM disparar: abre a campanha salva no estado do print (abertura, imagem "logo depois", pergunta "após
// resposta"), a Jornada mostra a pergunta no caminho e nada fora dele, e o salvar grava a imagem sem as opções escondidas.
// Dados fictícios. Uso: npx playwright test --config playwright.harness.config.ts opcoes-escondidas
import { expect, test, type Page } from "@playwright/test";

const URL_PAGINA = "/e2e/harness/planilhas-pagina.html";
const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const opcoes = (p: string) => [
  { id: `${p}-1`, number: 1, label: "Busca em casa", aliases: [], goTo: "coleta", end: null },
  { id: `${p}-2`, number: 2, label: "Levo na loja", aliases: [], goTo: "loja", end: null },
  { id: `${p}-3`, number: 3, label: "Tenho dúvida", aliases: [], goTo: "duvida", end: null },
];
const SEQUENCIA = [
  { id: "abre", type: "text", order: 1, text: "Oi, {{primeiro_nome}}! Já pensou em renovar suas roupas?", then: "wait", enabled: true, triggerMode: "immediate", delayAfterSeconds: 3, buttons: [] },
  { id: "foto", type: "image", order: 2, text: "", image: { name: "foto.png", size: 68, type: "image/png", dataUrl: PIXEL }, enabled: true, triggerMode: "with_previous", delayAfterSeconds: 3, buttons: [], reply: { options: opcoes("foto"), other: "agent", timeout: null } },
  {
    id: "pergunta", type: "text", order: 3, text: "Como fica mais fácil pra você?", enabled: true, triggerMode: "after_reply", delayAfterSeconds: 5,
    buttons: opcoes("perg").map((o) => ({ id: o.id, type: "reply", label: o.label, displayText: o.label, replyText: o.label, value: "", url: "" })),
    reply: { options: opcoes("perg"), other: "agent", timeout: null },
  },
  { id: "coleta", type: "text", order: 4, text: "Combinado! A gente busca aí.", then: "handoff", enabled: true, triggerMode: "after_reply", delayAfterSeconds: 3, buttons: [] },
  { id: "loja", type: "text", order: 5, text: "Estamos na avenida, pode trazer.", then: "handoff", enabled: true, triggerMode: "after_reply", delayAfterSeconds: 3, buttons: [] },
  { id: "duvida", type: "text", order: 6, text: "Vou te passar pro atendimento.", then: "handoff", enabled: true, triggerMode: "after_reply", delayAfterSeconds: 3, buttons: [] },
];

function campanha(meta: Record<string, unknown>) {
  return {
    id: "camp-1", name: "Modelo 1 - Enquete", client_id: "advocacia-exemplo", status: "paused", mode: "disparo", import_id: "imp-antiga",
    limit_per_run: 50, webhook_url: "", webhook_token: null, scheduled_for: null, last_triggered_at: null, archived_at: null,
    created_by_uid: null, created_by_email: null, created_at: "2026-12-08T22:16:00Z", starts_at: null, ends_at: null,
    chatbot_prompt_type: "", campaign_prompt_id: null, analytics_meta: meta,
  };
}

async function servidor(page: Page) {
  const estado = { meta: { sequence: SEQUENCIA } as Record<string, unknown>, patches: [] as Record<string, unknown>[], disparos: [] as string[] };
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const m = req.method();
    if (m !== "GET" && /\/(trigger|direct-dispatch|n8n-dispatches|dispatches)(\/|$)/.test(p)) {
      estado.disparos.push(`${m} ${p}`);
      return route.fulfill({ status: 500, json: { error: { message: "disparo proibido no teste" } } });
    }
    if (p.endsWith("/api/campaigns/camp-1") && m === "PATCH") {
      const body = req.postDataJSON();
      estado.patches.push(body);
      if (body.analyticsMeta) estado.meta = body.analyticsMeta;
      return route.fulfill({ json: { item: campanha(estado.meta) } });
    }
    if (p.endsWith("/api/lead-import-items") && url.searchParams.get("importId") === "imp-antiga") {
      const items = [1, 2, 3].map((n) => ({ id: `item-${n}`, import_id: "imp-antiga", telefone: `553499990000${n}`, normalized_data: { nome: `Pessoa Exemplo ${n}` }, raw_data: { nome: `Pessoa Exemplo ${n}`, telefone: `553499990000${n}` } }));
      return route.fulfill({ json: { items, total: items.length } });
    }
    if (p.endsWith("/api/lead-imports") && m === "GET") {
      return route.fulfill({ json: { items: [{ id: "imp-antiga", source_name: "Clientes exemplo", imported_rows: 3, total_rows: 3, created_at: "2026-12-11T12:00:00Z", status: "completed" }] } });
    }
    if (p.endsWith("/api/campaigns/camp-1/jornada")) {
      return route.fulfill({ json: { campaignId: "camp-1", enviadosPorPasso: { abre: 14, foto: 2, pergunta: 2 }, esperando: 13, conversando: 1, comLembreteMarcado: 0, porRamo: {}, porFim: {}, total: 14, atualizadoEm: "2026-12-12T12:00:00Z" } });
    }
    if (/\/api\/campaigns$/.test(p) && m === "GET") return route.fulfill({ json: { items: [campanha(estado.meta)] } });
    if (p.endsWith("/api/campaigns/dispatch-summary")) {
      const campaigns = url.searchParams.get("scope") === "active"
        ? [{ campaignId: "camp-1", campaignName: "Modelo 1 - Enquete", chipName: "Chip disparo", loteCount: 0, leadsTotal: 0, leadsPending: 0, sentTotal: 0, failedTotal: 0, repliedCount: 0, status: "pausada", statusLabel: "Pausada", nextScheduledAt: null, eta: null, nextSendAt: null, leadsActionable: { pause: 0, resume: 0, cancel: 0 }, queueBlock: null, batches: [] }]
        : [];
      return route.fulfill({ json: { campaigns, counts: { active: 1, ended: 0, trashed: 0 }, page: 1, pageSize: 500, totalForScope: campaigns.length, kpis: { periodLabel: "", campaigns: 1, leads: 0, sent: 0, deliveryRate: null } } });
    }
    return route.fulfill({ json: { items: [], data: [], imports: [], dispatches: [], prompts: [], consultants: [], total: 0 } });
  });
  return estado;
}

const fecharGaveta = async (page: Page) => {
  const fechar = page.getByTestId("journey-panel").getByRole("button", { name: "Fechar" });
  if (await fechar.isVisible().catch(() => false)) await fechar.click();
};

for (const vp of [
  { nome: "computador", width: 1440, height: 900 },
  { nome: "celular", width: 375, height: 812 },
]) {
  test(`${vp.nome}: imagem com opções escondidas não rouba a pergunta; nada fora do caminho; salvar limpa; nada dispara`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const erros: string[] = [];
    page.on("pageerror", (e) => erros.push(e.message));
    const estado = await servidor(page);
    await page.goto(URL_PAGINA);
    await expect(page.getByTestId("journey-builder")).toBeVisible({ timeout: 20_000 });

    await fecharGaveta(page);
    await page.getByRole("button", { name: /^Campanhas$/ }).first().click();
    await page.getByRole("button", { name: /Ver detalhes de Modelo 1 - Enquete/ }).first().click();
    await page.getByRole("button", { name: /Editar/ }).first().click();
    await expect(page.getByTestId("journey-builder")).toBeVisible();
    await fecharGaveta(page);

    // A pergunta (Msg 3) está no caminho, depois da espera, e os ramos saem dela. Nada "Fora do caminho".
    await expect(page.getByTestId("journey-branches")).toBeVisible();
    await expect(page.getByTestId("journey-outside")).toHaveCount(0);
    await expect(page.getByText("Nenhuma resposta leva a esta mensagem")).toHaveCount(0);
    const pergunta = page.getByTestId("journey-node-passo-3");
    await pergunta.scrollIntoViewIfNeeded();
    await expect(pergunta).toContainText("Como fica mais fácil pra você?");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/opcoes-escondidas-${vp.nome}-jornada.png`, fullPage: true });

    // Salvar grava a imagem sem as opções escondidas e mantém as da pergunta.
    await page.getByTestId("journey-node-inicio").click();
    const salvar = page.getByRole("button", { name: /Salvar Alterações de Campanha/ });
    await salvar.scrollIntoViewIfNeeded();
    await expect(salvar).toBeEnabled();
    await salvar.click();
    await expect.poll(() => estado.patches.length).toBe(1);
    const seq = (estado.patches[0] as any).analyticsMeta.sequence as Array<Record<string, any>>;
    expect(seq.find((s) => s.id === "foto")?.reply).toBeUndefined();
    expect(seq.find((s) => s.id === "pergunta")?.reply?.options?.map((o: any) => o.goTo)).toEqual(["coleta", "loja", "duvida"]);

    expect(estado.disparos).toEqual([]);
    const r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
    expect(r.w).toBeLessThanOrEqual(r.c);
    expect(erros).toEqual([]);
  });
}
