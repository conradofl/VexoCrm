// Seletor de empresas do topo, em Chromium de verdade, no PageShell REAL. O que este arquivo prova, e jsdom não:
//   - Cmd+K abre o seletor de qualquer lugar da tela, com o foco já na busca;
//   - grupos na ordem Recentes, Vexo direto, GD parceria, Encerradas (recolhido), e selos ao lado do nome;
//   - digitar "da" filtra sem acento (acha "Advocacia Almeida" e "Daflo") e esconde os Recentes;
//   - o painel cabe na janela em 1440 e 375, sem rolagem lateral.
//
// Uso: npx playwright test --config playwright.harness.config.ts e2e/harness/seletor-empresas.harness
import { expect, test, type Page } from "@playwright/test";
import { empresasSeletor, recentesSeletor, selosSeletor } from "./seletor-empresas.dados";

const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";

async function abrir(page: Page, viewport: { width: number; height: number }, tema = "") {
  await page.addInitScript((recentes) => {
    window.localStorage.setItem("vexo.crm.empresas-recentes", JSON.stringify(recentes));
    window.localStorage.setItem("vexo.crm.selected-client", "geracao-digital");
  }, recentesSeletor);
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/lead-clients") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: empresasSeletor }) });
    }
    if (url.pathname === "/api/lead-clients/selos") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: selosSeletor }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, items: [] }) });
  });
  await page.setViewportSize(viewport);
  await page.goto(`/e2e/harness/seletor-empresas.html${tema ? `?tema=${tema}` : ""}`);
  await expect(page.getByTestId("seletor-empresas")).toContainText("Geração Digital");
}

function dentro(box: { x: number; y: number; width: number; height: number } | null, vp: { width: number; height: number }) {
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 1);
}

for (const vp of [
  { nome: "computador", width: 1440, height: 900 },
  { nome: "celular", width: 375, height: 812 },
]) {
  test(`seletor aberto por Cmd+K, em grupos e com selos · ${vp.nome}`, async ({ page }) => {
    await abrir(page, vp);
    await page.keyboard.press("ControlOrMeta+k");
    const painel = page.getByTestId("seletor-empresas-painel");
    await expect(painel).toBeVisible();
    await expect(page.getByLabel("Buscar empresa")).toBeFocused();

    const titulos = await painel.locator('[data-testid^="seletor-grupo-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(titulos).toEqual(["seletor-grupo-recentes", "seletor-grupo-conrado", "seletor-grupo-gd", "seletor-grupo-encerradas"]);
    await expect(page.getByTestId("seletor-empresa-conrado-vexo-adm")).toBeVisible();
    await expect(page.getByTestId("seletor-empresa-gd-nous-gestao")).toContainText("4");
    await expect(page.getByTestId("seletor-grupo-encerradas").getByRole("button")).toHaveAttribute("aria-expanded", "false");

    dentro(await painel.boundingBox(), vp);
    const larguraPagina = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(larguraPagina).toBeLessThanOrEqual(vp.width);
    await page.screenshot({ path: `${SHOTS}/seletor-aberto-${vp.nome}.png` });

    // Fim da lista: Encerradas recolhido; um clique abre e mostra que está vazio.
    await page.getByTestId("seletor-grupo-encerradas").getByRole("button").click();
    await expect(page.getByTestId("seletor-grupo-encerradas")).toContainText("Nenhuma empresa encerrada.");
    await page.getByTestId("seletor-grupo-encerradas").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/seletor-fim-${vp.nome}.png` });
  });

  test(`busca "da" sem acento · ${vp.nome}`, async ({ page }) => {
    await abrir(page, vp);
    await page.getByTestId("seletor-empresas").click();
    await page.getByLabel("Buscar empresa").fill("da");
    const painel = page.getByTestId("seletor-empresas-painel");
    await expect(page.getByTestId("seletor-grupo-recentes")).toHaveCount(0);
    const nomes = await painel.getByRole("option").allInnerTexts();
    const limpos = nomes.map((n) => n.split("\n").find((l) => l.trim().length > 1)?.trim());
    expect(limpos).toEqual(["Advocacia Almeida", "Daflo"]);
    dentro(await painel.boundingBox(), vp);
    await page.screenshot({ path: `${SHOTS}/seletor-busca-da-${vp.nome}.png` });

    // Enter escolhe a primeira e o topo troca de empresa.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("seletor-empresas")).toContainText("Advocacia Almeida");
  });
}

test("modo escuro abre igual", async ({ page }) => {
  await abrir(page, { width: 1440, height: 900 }, "escuro");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("seletor-empresas-painel")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/seletor-aberto-escuro.png` });
});
