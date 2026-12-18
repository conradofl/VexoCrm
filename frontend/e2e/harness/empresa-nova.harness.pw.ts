// Empresa nova escolhe a operação (18/12/2026), em Chromium de verdade, com o diálogo e o hook reais.
// O que este arquivo prova, em 1366 e em 375 px:
//   - nenhuma operação vem marcada e o botão de criar fica travado até escolher;
//   - as duas opções cabem na janela, sem rolagem lateral;
//   - o pedido que sai para POST /api/lead-clients leva a operação escolhida.
// Uso: npx playwright test --config playwright.harness.config.ts empresa-nova
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";
const URL_PAGINA = "/e2e/harness/empresa-nova.html";

async function abrir(page: Page) {
  const corpos: Record<string, unknown>[] = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.url().endsWith("/api/lead-clients")) {
      const corpo = req.postDataJSON();
      corpos.push(corpo);
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ item: { id: corpo.id, name: corpo.name, operacao: corpo.operacao, leads_table: { exists: true, tableName: "leads" } } }),
      });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) });
  });
  await page.goto(URL_PAGINA);
  await page.getByRole("button", { name: /Nova empresa/i }).click();
  await page.getByLabel(/Nome da empresa/i).fill("Padaria Beta");
  return corpos;
}

for (const tela of [{ nome: "computador", w: 1366, h: 768 }, { nome: "celular", w: 375, h: 812 }]) {
  test(`operação obrigatória, ${tela.nome}`, async ({ page }) => {
    await page.setViewportSize({ width: tela.w, height: tela.h });
    const corpos = await abrir(page);

    const criar = page.getByRole("button", { name: /Criar empresa e tabela/i });
    const gd = page.getByRole("radio", { name: /Cliente GD em parceria/i });
    const direto = page.getByRole("radio", { name: /Vexo direto/i });
    await expect(gd).not.toBeChecked();
    await expect(direto).not.toBeChecked();
    await expect(criar).toBeDisabled();

    await direto.scrollIntoViewIfNeeded();
    for (const opcao of [gd, direto]) {
      const box = (await opcao.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(tela.w);
    }
    const largura = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
    expect(largura.w).toBeLessThanOrEqual(largura.c);

    await page.getByText("Vexo direto", { exact: true }).click();
    await expect(direto).toBeChecked();
    await page.screenshot({ path: `${SHOTS}/empresa-nova-${tela.nome}.png`, fullPage: false });
    await expect(criar).toBeEnabled();
    await criar.click();

    await expect.poll(() => corpos.length).toBe(1);
    expect(corpos[0]).toMatchObject({ name: "Padaria Beta", operacao: "conrado" });
  });
}
