// Redesenho de Campanhas (02/12/2026) em Chromium de verdade. jsdom não tem layout: aqui a prova é de pixel.
//   Criar (Jornada): clicar num ponto abre o painel certo DENTRO da janela, no computador e em 375 px;
//   adicionar mensagem cria o ponto e já abre ele; a página não rola para o lado.
//   Gerenciar: a lista põe o que precisa de você primeiro; a página da campanha abre com o motivo no topo,
//   a conta de pessoas fecha (total = enviados + na fila + não vão receber) e o motivo técnico vira português.
// Uso: npx playwright test --config playwright.harness.config.ts campanha-redesenho
import { expect, test, type Page } from "@playwright/test";

/** A gaveta do editor cobre a tela no celular: fecha antes de tocar em outra coisa (como a pessoa faria). */
async function fecharGaveta(page: Page) {
  const fechar = page.getByTestId("journey-panel").getByRole("button", { name: "Fechar" });
  if (await fechar.isVisible().catch(() => false)) await fechar.click();
}

const CRIAR = "/e2e/harness/campanha-redesenho.html?tela=criar";
const GERENCIAR = "/e2e/harness/campanha-redesenho.html?tela=gerenciar";
const RAMOS = "/e2e/harness/campanha-redesenho.html?tela=ramos";

async function semRolagemLateral(page: Page) {
  const r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
  expect(r.w).toBeLessThanOrEqual(r.c);
}

async function naJanela(page: Page, testId: string) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const vh = page.viewportSize()!.height;
  expect(box.y).toBeLessThan(vh);
  expect(box.y + 40).toBeGreaterThan(0);
  return box;
}

const batch = (o: Record<string, unknown>) => ({ id: "b1", status: "paused", sentCount: 50, failedCount: 0, targetCount: 100, scheduledAt: null, createdAt: "2026-12-02T10:00:00Z", errorMessage: null, ...o });
const camp = (o: Record<string, unknown>) => ({
  campaignId: "x", campaignName: "x", chipName: "Atendimento Exemplo", loteCount: 1, leadsTotal: 100, leadsPending: 50, sentTotal: 50, failedTotal: 0, repliedCount: 5,
  status: "pausada", statusLabel: "Pausada", nextScheduledAt: null, eta: null, nextSendAt: null, leadsActionable: { pause: 0, resume: 1, cancel: 1 }, batches: [], queueBlock: null, ...o,
});

function hojeIso(h: number, m: number) {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

async function servidor(page: Page) {
  await page.route("**/api/campaigns/dispatch-summary**", (route) => {
    const scope = new URL(route.request().url()).searchParams.get("scope");
    const campaigns =
      scope === "active"
        ? [
            camp({ campaignId: "camp-inss", campaignName: "Revisão de aposentadoria · INSS", status: "enviando", statusLabel: "Enviando", chipName: "Comercial 3", nextSendAt: hojeIso(16, 4), eta: { isToday: true, weekday: null, label: "hoje, por volta das 17h" }, batches: [batch({ status: "running" })] }),
            camp({ campaignId: "camp-t3", campaignName: "Terço de férias · Servidor Público 3", batches: [batch({ errorMessage: "Pausado — cota diária do chip atingida (50/50). Retoma amanhã." })] }),
            camp({ campaignId: "camp-aux", campaignName: "Auxílio-doença · Retorno", queueBlock: { reason: "chip_offline", message: "O WhatsApp do Comercial 2 saiu do aparelho às 10:12.", chipName: "Comercial 2", connectionState: "close", since: "", retryAfter: "", attempts: 2 } }),
          ]
        : [];
    return route.fulfill({ json: { campaigns, counts: { active: 3, ended: 0, trashed: 0 }, scope, page: 1, pageSize: 500, totalForScope: campaigns.length, kpis: { periodLabel: "", campaigns: 3, leads: 0, sent: 0, deliveryRate: null } } });
  });
  await page.route("**/api/campaigns/camp-t3/recipients**", (route) => {
    const r = (nome: string, status: string, o: Record<string, unknown> = {}) => ({ leadId: null, nome, telefone: "5534999990000", status, statusLabel: "", sentAt: null, replied: false, repliedAt: null, lastInboundText: null, failureReason: null, dispatchName: "Lote 1", ...o });
    const recipients = [
      r("Marta Ribeiro", "sent", { sentAt: hojeIso(14, 40), replied: true, repliedAt: hojeIso(15, 48), lastInboundText: "1" }),
      r("José Carvalho", "sent", { sentAt: hojeIso(14, 47) }),
      ...Array.from({ length: 6 }, (_, i) => r(`Pessoa na fila ${i + 1}`, "pending")),
      r("Sandra Moreira", "skipped", { failureReason: 'Já recebeu a campanha "Terço de férias 1" (pulado por decisão)' }),
      r("Paulo Dias", "failed", { failureReason: "Token de autenticacao invalido para a Evolution API (HTTP 401). Verifique o dispatch_webhook_token nas configuracoes da empresa." }),
    ];
    return route.fulfill({ json: { campaignId: "camp-t3", campaignName: "Terço de férias · Servidor Público 3", total: recipients.length, counts: { all: 10, sent: 2, replied: 1, failed: 1, pending: 7 }, recipients } });
  });
}

for (const vp of [
  { nome: "computador", width: 1440, height: 900 },
  { nome: "celular", width: 375, height: 812 },
]) {
  test.describe(`Criar (Jornada) — ${vp.nome}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("clicar num ponto abre o painel certo na janela; adicionar mensagem já abre ela", async ({ page }) => {
      await page.goto(CRIAR);
      await expect(page.getByTestId("journey-builder")).toBeVisible();
      await semRolagemLateral(page);

      await fecharGaveta(page);

      await page.getByTestId("journey-node-resposta").click();
      await expect(page.getByTestId("journey-panel").getByRole("heading", { name: "Quando o lead responder" })).toBeInViewport();
      await page.waitForTimeout(500);
      await naJanela(page, "journey-panel");

      await fecharGaveta(page);

      await page.getByTestId("journey-node-passo-2").click();
      await expect(page.getByTestId("journey-panel").getByRole("heading", { name: "Mensagem 2" })).toBeVisible();
      await expect(page.getByTestId("journey-panel").locator("textarea").first()).toHaveValue(/Que bom/);
      await page.waitForTimeout(500);
      await naJanela(page, "journey-panel");

      // O gatilho "após resposta" aparece no mapa como uma espera, em palavras.
      await expect(page.getByText("espera o lead responder")).toBeVisible();

      await fecharGaveta(page);
      await page.getByRole("group", { name: "Adicionar mensagem" }).getByRole("button", { name: /Link/ }).click();
      await expect(page.getByTestId("journey-node-passo-3")).toBeVisible();
      await expect(page.getByTestId("journey-panel").getByRole("heading", { name: "Mensagem 3" })).toBeInViewport();
      await expect(page.getByTestId("journey-node-passo-3")).toContainText("Falta o endereço do link");

      await fecharGaveta(page);

      await page.getByTestId("journey-node-inicio").click();
      await expect(page.getByTestId("journey-panel").getByRole("heading", { name: "Quando começar" })).toBeInViewport();
      await expect(page.getByTestId("journey-panel").getByRole("button", { name: /Salvar e Disparar/ })).toBeVisible();
      await semRolagemLateral(page);
      await page.screenshot({ path: `test-results/campanha-criar-${vp.nome}.png`, fullPage: false });
    });
  });

  test.describe(`Criar com ramos por resposta (protótipo B) — ${vp.nome}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("depois da pergunta o mapa abre em colunas, uma por resposta, cada uma com o seu fim; trocar o caminho no editor muda a coluna", async ({ page }) => {
      await page.goto(RAMOS);
      await expect(page.getByTestId("journey-branches")).toBeVisible();
      await semRolagemLateral(page);
      const ramos = page.getByTestId("journey-branches");
      for (const rotulo of ["Respondeu 1 · Sim", "Respondeu 2 · Não", "Respondeu 3 · Mais tarde", "Escreveu outra coisa", "Sem resposta em 3 dias"]) {
        await expect(ramos.getByText(rotulo, { exact: true })).toBeVisible();
      }
      const sim = page.getByTestId("journey-branch-o1");
      await expect(sim).toContainText("Que bom");
      await expect(sim).toContainText("exemplo.com/agenda");
      await expect(sim).toContainText("Passa para Comercial 3");
      await expect(sim).toContainText("Áudio: recado-da-doutora.opus");
      await expect(page.getByTestId("journey-branch-o2")).toContainText('Marca "sem interesse"');
      await expect(page.getByTestId("journey-branch-o3")).toContainText("Encerra para esta pessoa");
      await expect(page.getByTestId("journey-node-outra")).toBeVisible();
      await expect(page.getByTestId("journey-branch-sem_resposta")).toContainText("conseguiu ver minha mensagem");
      await expect(page.getByTestId("journey-node-espera")).toContainText("Até 3 dias");
      if (vp.width >= 1200) {
        // Colunas lado a lado no computador (como o protótipo).
        const a = (await page.getByTestId("journey-branch-o1").boundingBox())!;
        const b = (await page.getByTestId("journey-branch-o2").boundingBox())!;
        expect(Math.abs(a.y - b.y)).toBeLessThan(4);
        expect(b.x).toBeGreaterThan(a.x + a.width - 1);
      }
      await page.waitForTimeout(500);
      await page.screenshot({ path: `test-results/campanha-ramos-${vp.nome}.png`, fullPage: true });

      // A espera abre o editor da pergunta: cada opção diz para onde vai.
      await page.getByTestId("journey-node-espera").click();
      const painel = page.getByTestId("journey-panel");
      await expect(painel.getByLabel("Caminho da opção 1")).toHaveValue("goto:s2");
      await expect(painel.getByLabel("Caminho da opção 2")).toHaveValue("end:close");
      await expect(painel.getByLabel("Prazo sem resposta")).toHaveValue("3");
      await expect(painel.getByLabel("Caminho de quem não responder")).toHaveValue("goto:s5");
      await painel.getByLabel("Caminho da opção 2").selectOption("end:handoff");
      await fecharGaveta(page);
      await expect(page.getByTestId("journey-branch-o2")).toContainText("Passa para Comercial 3");
      await semRolagemLateral(page);
    });
  });

  test.describe(`Passo de áudio — ${vp.nome}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    test("o passo de áudio abre com o player para ouvir e o botão + Áudio cria um novo pedindo o arquivo", async ({ page }) => {
      await page.goto(RAMOS);
      await page.getByText("Áudio: recado-da-doutora.opus").click();
      const painel = page.getByTestId("journey-panel");
      await expect(painel.getByLabel("Ouvir recado-da-doutora.opus")).toBeVisible();
      await expect(painel.getByText("sai como mensagem de voz")).toBeVisible();
      await fecharGaveta(page);
      await page.getByRole("group", { name: "Adicionar mensagem" }).getByRole("button", { name: /Áudio/ }).click();
      await expect(page.getByTestId("journey-panel").getByText("Carregar áudio do computador")).toBeVisible();
      await semRolagemLateral(page);
    });
  });

  test.describe(`Jornada ao vivo (campanha que já existe) — ${vp.nome}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    test("cada ponto mostra quantas pessoas estão nele", async ({ page }) => {
      await page.goto(RAMOS + "&aovivo=1");
      await expect(page.getByText("Ao vivo · 63 pessoas no caminho")).toBeVisible();
      await expect(page.getByTestId("journey-node-passo-1")).toContainText("58 receberam");
      await expect(page.getByTestId("journey-node-espera")).toContainText("38 esperando");
      await expect(page.getByTestId("journey-branches").getByText("Respondeu 1 · Sim · 6")).toBeVisible();
      await expect(page.getByTestId("journey-branches").getByText("Escreveu outra coisa · 2")).toBeVisible();
      await expect(page.getByTestId("journey-branches").getByText("Sem resposta em 3 dias · 12")).toBeVisible();
      await semRolagemLateral(page);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `test-results/campanha-aovivo-${vp.nome}.png`, fullPage: true });
    });
  });

  test.describe(`Gerenciar — ${vp.nome}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("lista com o que precisa de você primeiro; página com motivo, conta que fecha e motivo em português", async ({ page }) => {
      await servidor(page);
      await page.goto(GERENCIAR);
      const rows = page.getByTestId("campaign-row");
      await expect(rows).toHaveCount(3);
      // Vermelho (chip fora do ar) antes do amarelo (cota) antes do verde (enviando).
      await expect(rows.nth(0)).toContainText("Auxílio-doença");
      await expect(rows.nth(1)).toContainText("Terço de férias");
      await expect(rows.nth(2)).toContainText("INSS");
      await semRolagemLateral(page);
      await page.screenshot({ path: `test-results/campanha-lista-${vp.nome}.png` });

      await rows.nth(1).click();
      const head = page.getByTestId("campaign-headline");
      await expect(head).toContainText("Parou por hoje");
      await expect(head).toContainText("cota diária do chip");
      await naJanela(page, "campaign-headline");
      await expect(page.getByText("10 pessoas = 2 enviados + 6 na fila + 2 não vão receber")).toBeVisible();

      await page.getByRole("button", { name: /Não vão receber/ }).first().click();
      const motivos = page.getByRole("list", { name: "Motivos" });
      await expect(motivos).toContainText('Já recebeu a campanha "Terço de férias 1"');
      await expect(motivos).toContainText("O chip recusou o envio");
      await expect(page.getByTestId("campaign-page")).not.toContainText("HTTP 401");
      await expect(page.getByTestId("campaign-page")).not.toContainText("Evolution");

      await expect(page.getByRole("region", { name: "O que aconteceu hoje" })).toContainText('Marta Ribeiro respondeu: "1"');

      await page.getByRole("toolbar", { name: "Ações da campanha" }).getByRole("button", { name: "Pausar" }).click();
      expect(await page.evaluate(() => (window as any).__acao)).toBe("pause:camp-t3");
      await semRolagemLateral(page);
      await page.screenshot({ path: `test-results/campanha-pagina-${vp.nome}.png`, fullPage: true });
    });
  });
}
