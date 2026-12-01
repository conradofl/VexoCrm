// Torre de Clientes · Fila de Hoje, em Chromium de verdade, na página REAL. O que este arquivo prova, e jsdom não:
//   - os 5 contadores e a 1ª linha da fila estão DENTRO da janela, em 1440 e 375, sem rolagem lateral;
//   - a gaveta da empresa abre colada à direita e cabe na janela (no celular, ocupa a tela toda);
//   - Lembretes → clicar numa linha leva à empresa com o bloco de contato visível na janela;
//   - o modo escuro também abre (print).
//
// Uso: npx playwright test --config playwright.harness.config.ts torre-clientes
import { expect, test, type Page } from "@playwright/test";
import { torrePayload } from "../../src/test/fixtures/torrePayload";

const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";
const VIEWPORTS = [
  { nome: "computador", width: 1440, height: 900 },
  { nome: "celular", width: 375, height: 812 },
];

async function abrir(page: Page, viewport: { width: number; height: number }, tema = "") {
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/superadmin/torre-clientes") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(torrePayload()) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) });
  });
  await page.setViewportSize(viewport);
  await page.goto(`/e2e/harness/torre-clientes.html${tema ? `?tema=${tema}` : ""}`);
  await expect(page.getByTestId("torre-linha-alfa-advocacia")).toBeVisible();
}

function dentro(box: { x: number; y: number; width: number; height: number } | null, vp: { width: number; height: number }) {
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 1);
}

for (const vp of VIEWPORTS) {
  test(`fila de hoje na janela · ${vp.nome}`, async ({ page }) => {
    await abrir(page, vp);
    dentro(await page.getByTestId("torre-casos").getByRole("button").first().boundingBox(), vp);
    dentro(await page.getByTestId("torre-linha-alfa-advocacia").boundingBox(), vp);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vp.width);
    await page.screenshot({ path: `${SHOTS}/torre-fila-${vp.nome}.png`, fullPage: false });
  });

  test(`gaveta da empresa colada à direita e inteira na janela · ${vp.nome}`, async ({ page }) => {
    await abrir(page, vp);
    await page.getByTestId("torre-linha-alfa-advocacia").click();
    const gaveta = page.getByRole("dialog");
    await expect(gaveta.getByText("Precisa de você agora")).toBeVisible();
    await page.waitForTimeout(600); // fim da animação de entrada
    const box = await gaveta.boundingBox();
    dentro(box, vp);
    expect(Math.round(box!.x + box!.width)).toBe(vp.width);
    if (vp.width < 640) expect(box!.width).toBeGreaterThanOrEqual(vp.width - 1);
    dentro(await gaveta.getByRole("button", { name: "Reconectar" }).boundingBox(), vp);
    await page.screenshot({ path: `${SHOTS}/torre-gaveta-${vp.nome}.png` });
  });

  test(`lembretes levam direto ao contato da empresa · ${vp.nome}`, async ({ page }) => {
    await abrir(page, vp);
    await page.getByTestId("torre-botao-lembretes").click();
    const painel = page.getByTestId("torre-lembretes");
    await expect(painel.getByText("Atrasados · 1")).toBeVisible();
    await page.waitForTimeout(600);
    dentro(await painel.boundingBox(), vp);
    await page.screenshot({ path: `${SHOTS}/torre-lembretes-${vp.nome}.png` });

    await painel.getByRole("button", { name: /Alfa Advocacia/ }).click();
    const gaveta = page.getByTestId("torre-gaveta");
    await expect(gaveta.getByText("Alfa Advocacia")).toBeVisible();
    await page.waitForTimeout(900); // animação + rolagem até o contato
    dentro(await gaveta.getByTestId("torre-gaveta-contato").getByText("Assunto do próximo contato").boundingBox(), vp);
    await page.screenshot({ path: `${SHOTS}/torre-contato-${vp.nome}.png` });
  });
}

test("modo escuro abre legível", async ({ page }) => {
  await abrir(page, VIEWPORTS[0], "escuro");
  expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
  await page.screenshot({ path: `${SHOTS}/torre-fila-escuro.png` });
  await page.getByTestId("torre-linha-delta-led").click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/torre-gaveta-escuro.png` });
});
