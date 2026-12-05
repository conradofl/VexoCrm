// "Criar campanha com o Vex" em Chromium de verdade.
//   - desenho: prints de cada passo em 1366 e 375 px (aprovado pelo Conrado em 05/12), nada passa da largura;
//   - fase 1 de verdade (?tela=fluxo): três passos, e "Montar rascunho" chama, nesta ordem, separar lote da tag,
//     o Vex escrever e criar a campanha como RASCUNHO; nenhuma rota de lote de envio ou disparo é chamada.
// Uso: npx playwright test --config playwright.harness.config.ts vex-campanha
import { expect, test } from "@playwright/test";

const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";
const TELAS = [
  { nome: "0-topo", q: "tela=topo" },
  { nome: "1-oferta", q: "passo=0" },
  { nome: "2-materiais", q: "passo=1" },
  { nome: "3-publico", q: "passo=2" },
  { nome: "4-formato", q: "passo=3" },
  { nome: "5-pronto", q: "passo=pronto" },
];

for (const largura of [1366, 375]) {
  test(`desenho do Vex em ${largura}px`, async ({ page }) => {
    await page.setViewportSize({ width: largura, height: largura > 500 ? 900 : 812 });
    for (const t of TELAS) {
      await page.goto(`/e2e/harness/vex-campanha.html?${t.q}`);
      await expect(page.getByText("Criar campanha com o Vex").first()).toBeVisible();
      const larguraDoc = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(larguraDoc).toBeLessThanOrEqual(largura);
      await page.waitForTimeout(700); // fim da animação de abrir a janela
      await page.screenshot({ path: `${SHOTS}/vex-${t.nome}-${largura}.png`, fullPage: true });
    }
  });
}

test("fase 1: tag → lote, Vex escreve, rascunho criado como draft; nada dispara", async ({ page }) => {
  const chamadas: { caminho: string; corpo: any }[] = [];
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const corpo = route.request().postDataJSON?.() ?? null;
    chamadas.push({ caminho: url.pathname, corpo });
    if (url.pathname === "/api/leads/lotes") {
      return route.fulfill({ status: 201, json: { planilhas: [{ id: "imp-vex-1", nome: "Vex · Clientes antigos 1", leads: 50 }] } });
    }
    if (url.pathname === "/api/campaigns/vex/textos") {
      return route.fulfill({ json: { item: { analyticsMeta: { sequence: [], dispatchOptions: { waitForReply: true }, vex: { origem: "crm", formato: corpo.formato } }, abertura: "Oi! Chegou novidade aqui na loja 😊", variacoes: 11, porta: ["Esta semana tem 15% nas fitas de LED."], link: "https://lojaexemplo.com.br/led" } } });
    }
    if (url.pathname === "/api/campaigns") {
      return route.fulfill({ status: 201, json: { item: { id: "camp-vex-1", name: corpo.name, status: "draft", analytics_meta: corpo.analyticsMeta } } });
    }
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/e2e/harness/vex-campanha.html?tela=fluxo");

  await expect(page.getByText("Materiais")).toHaveCount(0);
  await page.getByLabel("Produto e oferta").fill("Fitas de LED para loja e casa. Esta semana 15% de desconto.");
  await page.getByLabel(/Link da sua página/).fill("https://lojaexemplo.com.br/led");
  await page.getByRole("button", { name: /Continuar/ }).click();
  await page.getByRole("button", { name: /Uma tag do Banco/ }).click();
  await page.getByRole("button", { name: /Continuar/ }).click();
  await page.getByRole("button", { name: /Pergunta com opções/ }).click();
  await page.getByRole("button", { name: /Montar rascunho/ }).click();
  await expect(page.getByText(/Rascunho pronto/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/vex-fluxo-pronto-1366.png`, fullPage: true });

  expect(chamadas.map((c) => c.caminho)).toEqual(["/api/leads/lotes", "/api/campaigns/vex/textos", "/api/campaigns"]);
  expect(chamadas[0].corpo).toMatchObject({ clientId: "loja-exemplo", origem: { tipo: "tag", tag: "Clientes antigos" }, tamanho: 50, quantidade: 1 });
  expect(chamadas[1].corpo).toMatchObject({ formato: "pergunta", link: "https://lojaexemplo.com.br/led" });
  expect(chamadas[2].corpo).toMatchObject({ clientId: "loja-exemplo", importId: "imp-vex-1", status: "draft", mode: "disparo" });

  await page.getByRole("button", { name: /Abrir na Jornada/ }).click();
  await expect(page.getByTestId("jornada-aberta")).toHaveText(/camp-vex-1/);
});
