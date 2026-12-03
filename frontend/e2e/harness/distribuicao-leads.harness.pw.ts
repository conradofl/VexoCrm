// Distribuição de leads em Chromium de verdade. O que este arquivo prova, e que jsdom não prova:
//   - o cartão aparece no painel de chips real, lê a configuração da empresa certa e mostra cada operador com o chip dele;
//   - ligar, marcar Bruno e Ana e salvar manda PUT com { enabled: true, memberUids: [bruno, ana] } na ordem marcada;
//   - o aviso de visão fechada aparece ao ligar; tudo cabe na largura em 1366 px e em 375 px, sem rolagem lateral.
//
// Uso: npx playwright test --config playwright.harness.config.ts distribuicao-leads
import { expect, test, type Page } from "@playwright/test";

const PAGE_URL = "/e2e/harness/distribuicao-leads.html";
const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";

const USUARIOS = [
  { uid: "uid-ana", email: "ana@exemplo.test", displayName: "Ana Exemplo", access: { role: "internal", clientId: "loja-exemplo", clientIds: ["loja-exemplo"] } },
  { uid: "uid-bruno", email: "bruno@exemplo.test", displayName: "Bruno Exemplo", access: { role: "internal", clientId: "loja-exemplo", clientIds: ["loja-exemplo"] } },
  { uid: "uid-carla", email: "carla@exemplo.test", displayName: "Carla Exemplo", access: { role: "internal", clientId: "loja-exemplo", clientIds: ["loja-exemplo"] } },
  // de outra empresa: não pode aparecer
  { uid: "uid-outra", email: "outra@exemplo.test", displayName: "Outra Empresa", access: { role: "internal", clientId: "outra-loja", clientIds: ["outra-loja"] } },
];

async function abrir(page: Page) {
  const gravados: unknown[] = [];
  const lidos: string[] = [];
  let config = { enabled: false, memberUids: [] as string[], updatedAt: null, updatedBy: null };
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === "/api/admin/users") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: USUARIOS }) });
    }
    if (url.pathname === "/api/lead-clients/loja-exemplo/lead-distribution") {
      if (method === "PUT") {
        const body = route.request().postDataJSON();
        gravados.push(body);
        config = { ...config, ...body, updatedBy: "gestor@exemplo.test" };
      } else {
        lidos.push(url.pathname);
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ item: config }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto(PAGE_URL);
  await expect(page.getByTestId("lead-distribution-card")).toBeVisible();
  return { gravados, lidos };
}

for (const viewport of [{ width: 1366, height: 900 }, { width: 375, height: 900 }]) {
  test(`distribuição de leads, ${viewport.width}px: liga, marca na ordem e salva`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { gravados, lidos } = await abrir(page);
    expect(lidos.length).toBeGreaterThan(0);

    const cartao = page.getByTestId("lead-distribution-card");
    const membros = cartao.getByTestId("lead-distribution-member");
    await expect(membros).toHaveCount(3);
    await expect(membros.nth(0)).toContainText("Ana Exemplo");
    await expect(membros.nth(0)).toContainText("Chip Ana");
    await expect(membros.nth(1)).toContainText("Chip Bruno");
    await expect(membros.nth(2)).toContainText("sem chip");
    await expect(cartao).not.toContainText("Outra Empresa");

    const salvar = cartao.getByRole("button", { name: "Salvar distribuição" });
    await expect(salvar).toBeDisabled();

    await cartao.getByRole("switch", { name: "Ligar distribuição de leads" }).click();
    await expect(cartao).toContainText("cada operador vê só os leads dele");
    await cartao.getByText("Bruno Exemplo").click();
    await cartao.getByText("Ana Exemplo").click();
    await expect(membros.nth(1)).toContainText("1º");
    await expect(membros.nth(0)).toContainText("2º");

    await salvar.scrollIntoViewIfNeeded();
    await expect(salvar).toBeVisible();
    await salvar.click();
    await expect.poll(() => gravados.length).toBe(1);
    expect(gravados[0]).toEqual({ enabled: true, memberUids: ["uid-bruno", "uid-ana"] });
    await expect(salvar).toBeDisabled();
    await expect(page.getByText("Distribuição ligada", { exact: true })).toBeVisible();

    // Cartão e cada operador dentro da janela; a página não ganha rolagem lateral no celular.
    const caixa = (await cartao.boundingBox())!;
    expect(caixa.x + caixa.width).toBeLessThanOrEqual(viewport.width + 0.5);
    for (let i = 0; i < 3; i += 1) {
      const m = (await membros.nth(i).boundingBox())!;
      expect(m.x).toBeGreaterThanOrEqual(caixa.x - 0.5);
      expect(m.x + m.width).toBeLessThanOrEqual(caixa.x + caixa.width + 0.5);
    }
    const larguraDoc = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(larguraDoc).toBeLessThanOrEqual(viewport.width);
    await cartao.scrollIntoViewIfNeeded();
    await cartao.screenshot({ path: `${SHOTS}/distribuicao-leads-${viewport.width}.png` });
  });
}
