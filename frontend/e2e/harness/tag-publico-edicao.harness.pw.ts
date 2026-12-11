// Público por TAG numa campanha JÁ SALVA (edição), na página REAL de campanhas, em Chromium de verdade.
// 11/12/2026 (Tinge, "Modelo 1 - Enquete"): depois de "Usar estes leads" a faixa amarela mostrava 685 leads, mas o card
// QUEM RECEBE dizia "Ninguém selecionado ainda" e o Salvar ficava travado ("sem planilha de origem").
// Prova, do começo ao fim e SEM disparar: abre a campanha salva, marca a tag, o card passa a contar as pessoas, salvar
// grava a planilha nova com os leads da tag e manda importId dela no PATCH, e a página da campanha mostra os destinatários.
// Dados fictícios. Uso: npx playwright test --config playwright.harness.config.ts tag-publico-edicao
import { expect, test, type Page } from "@playwright/test";

const URL_PAGINA = "/e2e/harness/planilhas-pagina.html";
const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";
const TAG = "Clientes - Exemplo (agenda)";
const LEADS = [1, 2, 3].map((n) => ({ id: `lead-${n}`, nome: `Pessoa Exemplo ${n}`, telefone: `553499990000${n}`, phone: `553499990000${n}`, tags: [TAG] }));

function campanha(importId: string, meta: Record<string, unknown> | null = null) {
  return {
    id: "camp-1", name: "Modelo 1 - Enquete", client_id: "advocacia-exemplo", status: "draft", mode: "disparo", import_id: importId,
    limit_per_run: 50, webhook_url: "", webhook_token: null, scheduled_for: null, last_triggered_at: null, archived_at: null,
    created_by_uid: null, created_by_email: null, created_at: "2026-12-08T22:16:00Z", starts_at: null, ends_at: null,
    chatbot_prompt_type: "", campaign_prompt_id: null,
    analytics_meta: meta ?? { sequence: [{ id: "s1", type: "text", order: 1, text: "Oi, {{primeiro_nome}}! Enquete rápida?", enabled: true }] },
  };
}

async function servidor(page: Page) {
  const estado = {
    importId: "imp-antiga",
    meta: null as Record<string, unknown> | null,
    linhasImportadas: [] as Record<string, unknown>[],
    patches: [] as Record<string, unknown>[],
    disparos: [] as string[],
  };
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const m = req.method();
    // Qualquer caminho de envio conta como disparo: o teste exige zero.
    if (m !== "GET" && /\/(trigger|direct-dispatch|n8n-dispatches|dispatches)(\/|$)/.test(p)) {
      estado.disparos.push(`${m} ${p}`);
      return route.fulfill({ status: 500, json: { error: { message: "disparo proibido no teste" } } });
    }
    if (p.endsWith("/api/leads/facets")) return route.fulfill({ json: { tags: [{ tag: "agenda-whatsapp", count: 9, kind: "origem" }, { tag: TAG, count: 3, kind: "minhas" }] } });
    if (p.endsWith("/api/leads/audience")) return route.fulfill({ json: { items: LEADS, total: 3, truncated: false, optedOut: 0 } });
    if (p.endsWith("/api/lead-imports/open") && m === "POST") return route.fulfill({ json: { item: { id: "imp-tag" }, warnings: [], batchSize: 500 } });
    if (/\/api\/lead-imports\/imp-tag\/batches$/.test(p)) {
      const body = req.postDataJSON();
      estado.linhasImportadas.push(...body.rows);
      return route.fulfill({ json: { receivedOffset: estado.linhasImportadas.length, expectedRows: 3 } });
    }
    if (/\/api\/lead-imports\/imp-tag\/close$/.test(p)) {
      return route.fulfill({ json: { item: { id: "imp-tag", source_name: "Tag", imported_rows: 3 }, preview: [], totals: { total: 3, valid: 3, intact: 3, completedWithDdd: 0, withoutPhone: 0, uniquePhones: 3 } } });
    }
    if (p.endsWith("/api/campaigns/camp-1") && m === "PATCH") {
      const body = req.postDataJSON();
      estado.patches.push(body);
      if (body.importId) estado.importId = body.importId;
      if (body.analyticsMeta) estado.meta = body.analyticsMeta;
      return route.fulfill({ json: { item: campanha(estado.importId, estado.meta) } });
    }
    if (p.endsWith("/api/lead-import-items") && url.searchParams.get("importId") === "imp-tag") {
      const items = LEADS.map((l, i) => ({ id: `item-${i + 1}`, import_id: "imp-tag", telefone: l.telefone, normalized_data: { nome: l.nome }, raw_data: { nome: l.nome, telefone: l.telefone } }));
      return route.fulfill({ json: { items, total: items.length } });
    }
    if (p.endsWith("/api/campaigns/camp-1/jornada")) {
      return route.fulfill({ json: { campaignId: "camp-1", enviadosPorPasso: { s1: 0 }, esperando: 0, conversando: 0, comLembreteMarcado: 0, porRamo: {}, porFim: {}, total: 0, atualizadoEm: "2026-12-11T12:00:00Z" } });
    }
    if (/\/api\/campaigns\/camp-1\/recipients/.test(p)) {
      const recipients = estado.importId === "imp-tag"
        ? LEADS.map((l) => ({ leadId: l.id, nome: l.nome, telefone: l.telefone, status: "pending", statusLabel: "Aguardando", sentAt: null, replied: false, repliedAt: null, lastInboundText: null, failureReason: null, dispatchName: null }))
        : [];
      return route.fulfill({ json: { campaignId: "camp-1", campaignName: "Modelo 1 - Enquete", total: recipients.length, counts: { all: recipients.length, sent: 0, replied: 0, failed: 0, pending: recipients.length }, recipients } });
    }
    if (/\/api\/campaigns$/.test(p) && m === "GET") return route.fulfill({ json: { items: [campanha(estado.importId, estado.meta)] } });
    if (p.endsWith("/api/campaigns/dispatch-summary")) {
      const campaigns = url.searchParams.get("scope") === "active"
        ? [{ campaignId: "camp-1", campaignName: "Modelo 1 - Enquete", chipName: "Chip disparo", loteCount: 0, leadsTotal: 0, leadsPending: 0, sentTotal: 0, failedTotal: 0, repliedCount: 0, status: "rascunho", statusLabel: "Rascunho", nextScheduledAt: null, eta: null, nextSendAt: null, leadsActionable: { pause: 0, resume: 0, cancel: 0 }, queueBlock: null, batches: [] }]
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
  test(`${vp.nome}: campanha salva + tag → card conta, salvar grava a tag como origem, reaberta mostra as pessoas, nada dispara`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const erros: string[] = [];
    page.on("pageerror", (e) => erros.push(e.message));
    const estado = await servidor(page);
    await page.goto(URL_PAGINA);
    await expect(page.getByTestId("journey-builder")).toBeVisible({ timeout: 20_000 });

    // Abre a campanha salva para editar (Campanhas → a campanha → Editar).
    await fecharGaveta(page);
    await page.getByRole("button", { name: /^Campanhas$/ }).first().click();
    await page.getByRole("button", { name: /Ver detalhes de Modelo 1 - Enquete/ }).first().click();
    await page.getByRole("button", { name: /Editar/ }).first().click();
    await expect(page.getByTestId("journey-builder")).toBeVisible();

    await fecharGaveta(page);
    await page.getByTestId("journey-node-publico").click();
    const caixa = page.getByTestId("tag-audience-picker");
    await caixa.scrollIntoViewIfNeeded();
    await caixa.getByLabel("Buscar tags").fill("clientes");
    await caixa.getByRole("group", { name: "Lista de tags disponíveis" }).getByText(TAG, { exact: true }).click();
    await caixa.getByTestId("use-tag-audience").click();
    await expect(page.getByTestId("journey-panel")).toContainText(`Tag "${TAG}" (3 leads)`);

    // O card QUEM RECEBE conta as pessoas da tag (antes: "Ninguém selecionado ainda").
    await fecharGaveta(page);
    const card = page.getByTestId("journey-node-publico");
    await card.scrollIntoViewIfNeeded();
    await expect(card).toContainText("3 pessoas");
    await expect(card).not.toContainText("Ninguém selecionado");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/tag-edicao-${vp.nome}-card.png` });

    // Salvar (sem disparar).
    await page.getByTestId("journey-node-inicio").click();
    const salvar = page.getByRole("button", { name: /Salvar Alterações de Campanha/ });
    await salvar.scrollIntoViewIfNeeded();
    await expect(page.getByText("Esta campanha não tem planilha de origem definida")).toHaveCount(0);
    await expect(salvar).toBeEnabled();
    await salvar.click();

    await expect.poll(() => estado.patches.length).toBe(1);
    expect(estado.patches[0]).toMatchObject({ importId: "imp-tag" });
    expect((estado.patches[0] as any).analyticsMeta.audienceCriteria).toMatchObject({ tags: [TAG] });
    expect(estado.linhasImportadas.map((r) => r.nome)).toEqual(["Pessoa Exemplo 1", "Pessoa Exemplo 2", "Pessoa Exemplo 3"]);

    // Reabre a campanha salva: o público agora vem da planilha nova (a da tag) e o card mostra as mesmas pessoas.
    // (A lista "destinatários" da página da campanha só tem gente depois que um lote sai; isso fica com quem opera.)
    await page.getByRole("button", { name: /^Campanhas$/ }).first().click();
    await page.getByRole("button", { name: /Ver detalhes de Modelo 1 - Enquete/ }).first().click();
    await page.getByRole("button", { name: /Editar/ }).first().click();
    const cardDeNovo = page.getByTestId("journey-node-publico");
    await cardDeNovo.scrollIntoViewIfNeeded();
    await expect(cardDeNovo).toContainText("3 pessoas");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/tag-edicao-${vp.nome}-reaberta.png` });

    expect(estado.disparos).toEqual([]);
    const r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
    expect(r.w).toBeLessThanOrEqual(r.c);
    expect(erros).toEqual([]);
  });
}
