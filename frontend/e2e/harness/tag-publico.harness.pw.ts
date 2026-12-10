// Público por TAG no passo "Base de Leads" da Jornada, na página REAL de campanhas, em Chromium de verdade.
// Pedido de 10/12/2026 (Tinge Brasil): a tag de clientes que o dono definiu não aparecia para montar a campanha, só
// planilha importada; a saída era exportar e reimportar a base. Agora a tag aparece aqui e vira o público.
// Prova, em 1440 e 375 px: a caixa de tag aparece no painel, a busca acha "Clientes CL", "Usar estes leads" manda
// tags ao /api/leads/audience e a faixa "Público do Banco de Dados Ativo" aparece na tela, sem rolagem lateral.
// Dados fictícios (nomes e telefones de exemplo).
// Uso: npx playwright test --config playwright.harness.config.ts tag-publico
import { expect, test, type Page } from "@playwright/test";

const URL_PAGINA = "/e2e/harness/planilhas-pagina.html";
const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";

const TAGS = [
  { tag: "agenda-whatsapp", count: 2263, kind: "origem" },
  { tag: "Clientes CL", count: 557, kind: "minhas" },
  { tag: 'LEADS - "clientes" - TINGE BRASIL', count: 685, kind: "planilha" },
  { tag: "Clientes atendidos (conversas)", count: 56, kind: "minhas" },
];

async function servidor(page: Page) {
  const audiencias: unknown[] = [];
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p.endsWith("/api/leads/facets")) return route.fulfill({ json: { tags: TAGS, degraded: false, degradedParts: [] } });
    if (p.endsWith("/api/leads/audience")) {
      audiencias.push(route.request().postDataJSON());
      const items = [1, 2, 3].map((n) => ({ id: `lead-${n}`, nome: `Pessoa Exemplo ${n}`, telefone: `553499990000${n}`, phone: `553499990000${n}`, tags: ["Clientes CL"] }));
      return route.fulfill({ json: { items, total: 3, truncated: false, optedOut: 0 } });
    }
    return route.fulfill({ json: { items: [], data: [], imports: [], dispatches: [], prompts: [], consultants: [], total: 0, campaigns: [], counts: { active: 0, ended: 0, trashed: 0 } } });
  });
  return audiencias;
}

for (const vp of [
  { nome: "computador", width: 1440, height: 900 },
  { nome: "celular", width: 375, height: 812 },
]) {
  test(`${vp.nome}: escolhe a tag de clientes no passo Base de Leads e ela vira o público`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const erros: string[] = [];
    page.on("pageerror", (e) => erros.push(e.message));
    const audiencias = await servidor(page);
    await page.goto(URL_PAGINA);
    await expect(page.getByTestId("journey-builder")).toBeVisible({ timeout: 20_000 });

    const fechar = page.getByTestId("journey-panel").getByRole("button", { name: "Fechar" });
    if (await fechar.isVisible().catch(() => false)) await fechar.click();
    await page.getByTestId("journey-node-publico").click();

    const caixa = page.getByTestId("tag-audience-picker");
    await caixa.scrollIntoViewIfNeeded();
    await expect(caixa).toBeInViewport();
    await expect(caixa).toContainText("Ou escolha por tag do Banco de Dados");

    await caixa.getByLabel("Buscar tags").fill("clientes");
    const lista = caixa.getByRole("group", { name: "Lista de tags disponíveis" });
    await expect(lista.getByText("agenda-whatsapp")).toHaveCount(0);
    await lista.getByText("Clientes CL", { exact: true }).click();
    const usar = caixa.getByTestId("use-tag-audience");
    await expect(usar).toBeEnabled();
    await expect(usar).toContainText("557");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/tag-publico-${vp.nome}-marcada.png` });
    await usar.click();

    await expect.poll(() => audiencias.length).toBe(1);
    expect(audiencias[0]).toMatchObject({ clientId: "advocacia-exemplo", tags: ["Clientes CL"], stages: [], rules: [] });

    const faixa = page.getByText("Público do Banco de Dados Ativo");
    await faixa.scrollIntoViewIfNeeded();
    await expect(faixa).toBeInViewport();
    await expect(page.getByTestId("journey-panel")).toContainText('Tag "Clientes CL" (3 leads)');

    const r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
    expect(r.w).toBeLessThanOrEqual(r.c);
    const box = await caixa.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= vp.width + 0.5).toBe(true);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/tag-publico-${vp.nome}-publico.png` });
    expect(erros).toEqual([]);
  });
}
