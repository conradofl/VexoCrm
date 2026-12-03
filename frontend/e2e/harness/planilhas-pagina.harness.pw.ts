// Página REAL "Envios por Planilha" em Chromium: a Jornada e a página da campanha montadas dentro do LeadImports de
// verdade, com hooks reais. O servidor é de mentira: respostas mínimas para cada rota que a página chama.
// Prova: a aba Novo Disparo abre a Jornada (e não o formulário longo), clicar nos pontos abre os painéis reais
// (base de leads, mensagem, ritmo com os chips da empresa, resposta, começar), a aba Campanhas abre a lista
// nova e a página da campanha, sem erro no console e sem rolagem lateral, em 1440 e 375 px.
// Uso: npx playwright test --config playwright.harness.config.ts planilhas-pagina
import { expect, test, type Page } from "@playwright/test";

/** A gaveta do editor cobre a tela no celular: fecha antes de tocar em outra coisa (como a pessoa faria). */
async function fecharGaveta(page: Page) {
  const fechar = page.getByTestId("journey-panel").getByRole("button", { name: "Fechar" });
  if (await fechar.isVisible().catch(() => false)) await fechar.click();
}

const URL_PAGINA = "/e2e/harness/planilhas-pagina.html";

async function servidor(page: Page) {
  const naoAtendidas = new Set<string>();
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p.endsWith("/api/campaigns/dispatch-summary")) {
      const scope = url.searchParams.get("scope");
      const campaigns =
        scope === "active"
          ? [
              {
                campaignId: "camp-1", campaignName: "Terço de férias · Exemplo", chipName: "Atendimento Exemplo", loteCount: 2, leadsTotal: 4, leadsPending: 2,
                sentTotal: 2, failedTotal: 0, repliedCount: 1, status: "pausada", statusLabel: "Pausada", nextScheduledAt: null, eta: null, nextSendAt: null,
                leadsActionable: { pause: 0, resume: 1, cancel: 1 }, queueBlock: null,
                batches: [{ id: "b1", status: "paused", sentCount: 2, failedCount: 0, targetCount: 4, scheduledAt: null, createdAt: "2026-12-02T10:00:00Z", errorMessage: "Pausado pela equipe em 02/12 15:10." }],
              },
            ]
          : [];
      return route.fulfill({ json: { campaigns, counts: { active: 1, ended: 0, trashed: 0 }, scope, page: 1, pageSize: 500, totalForScope: campaigns.length, kpis: { periodLabel: "", campaigns: 1, leads: 4, sent: 2, deliveryRate: null } } });
    }
    if (/\/api\/campaigns\/camp-1\/recipients/.test(p)) {
      let n = 0;
      const r = (nome: string, status: string, o: Record<string, unknown> = {}) => ({ leadId: `lead-${++n}`, nome, telefone: `55349999${String(n).padStart(5, "0")}`, status, statusLabel: "", sentAt: null, replied: false, repliedAt: null, lastInboundText: null, failureReason: null, dispatchName: "Lote 1", ...o });
      // 30 pessoas: dá 3 páginas de 10, e a ordenação por situação tem o que mudar.
      const recipients = [
        r("Ana Exemplo", "sent", { replied: true, repliedAt: "2026-12-02T15:00:00Z", sentAt: "2026-12-02T14:00:00Z" }),
        ...Array.from({ length: 27 }, (_, i) => r(`Pessoa Exemplo ${String(i + 1).padStart(2, "0")}`, "pending")),
        r("Bruno Exemplo", "sent", { sentAt: "2026-12-02T14:05:00Z" }),
        r("Davi Exemplo", "invalid_number", { statusLabel: "Número inválido" }),
      ];
      return route.fulfill({ json: { campaignId: "camp-1", campaignName: "Terço de férias · Exemplo", total: 30, counts: { all: 30, sent: 2, replied: 1, failed: 1, pending: 27 }, recipients } });
    }
    if (/\/api\/campaigns$/.test(p)) {
      return route.fulfill({ json: { items: [{ id: "camp-1", name: "Terço de férias · Exemplo", client_id: "advocacia-exemplo", status: "active", mode: "disparo", import_id: null, limit_per_run: 0, webhook_url: "", webhook_token: null, scheduled_for: null, last_triggered_at: null, archived_at: null, created_by_uid: null, created_by_email: null, created_at: "2026-11-26T13:15:00Z", starts_at: null, ends_at: null, chatbot_prompt_type: "", campaign_prompt_id: null },
        // Rascunho sem lote: não está no resumo de lotes, mas tem que aparecer na lista (a tabela antiga mostrava).
        { id: "camp-2", name: "Pensão por morte · Rascunho exemplo", client_id: "advocacia-exemplo", status: "draft", mode: "disparo", import_id: null, limit_per_run: 0, webhook_url: "", webhook_token: null, scheduled_for: null, last_triggered_at: null, archived_at: null, created_by_uid: null, created_by_email: null, created_at: "2026-12-01T13:15:00Z", starts_at: null, ends_at: null, chatbot_prompt_type: "", campaign_prompt_id: null }] } });
    }
    naoAtendidas.add(`${route.request().method()} ${p}`);
    // Resposta vazia que as listas aceitam.
    return route.fulfill({ json: { items: [], data: [], imports: [], dispatches: [], prompts: [], consultants: [], total: 0 } });
  });
  return naoAtendidas;
}

for (const vp of [
  { nome: "computador", width: 1440, height: 900 },
  { nome: "celular", width: 375, height: 812 },
]) {
  test.describe(`página real Envios por Planilha — ${vp.nome}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("Novo Disparo abre a Jornada com os painéis reais; Campanhas abre a página da campanha", async ({ page }) => {
      const erros: string[] = [];
      page.on("pageerror", (e) => erros.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") erros.push(m.text());
      });
      const naoAtendidas = await servidor(page);
      await page.goto(URL_PAGINA);

      await expect(page.getByTestId("journey-builder")).toBeVisible({ timeout: 20_000 });
      // O formulário longo antigo não aparece mais de uma vez só: o cabeçalho "Configurações de Disparo" sumiu.
      await expect(page.getByText("Configurações de Disparo")).toHaveCount(0);

      // Base de leads: o painel real (nome da campanha) abre ao clicar.
      await fecharGaveta(page);
      await page.getByTestId("journey-node-publico").click();
      await expect(page.getByTestId("journey-panel").getByText(/Nome da Campanha/i).first()).toBeInViewport();

      // Ritmo: os chips da empresa aparecem no painel.
      await fecharGaveta(page);
      await page.getByTestId("journey-node-ritmo").click();
      await expect(page.getByTestId("journey-panel").getByRole("button", { name: /Atendimento Exemplo/ })).toBeInViewport();

      // Abertura: o editor de um passo só (sem o cabeçalho "Timeline de Envio").
      await fecharGaveta(page);
      await page.getByTestId("journey-node-passo-1").click();
      await expect(page.getByTestId("journey-panel").locator("textarea").first()).toBeVisible();
      await expect(page.getByText("Timeline de Envio")).toHaveCount(0);

      await fecharGaveta(page);

      await page.getByTestId("journey-node-resposta").click();
      await expect(page.getByTestId("journey-panel").getByText("Quando o lead responder").first()).toBeInViewport();

      await fecharGaveta(page);

      await page.getByTestId("journey-node-inicio").click();
      await expect(page.getByTestId("journey-panel").getByRole("button", { name: /Salvar e Disparar Lote Agora/ })).toBeVisible();
      let r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
      expect(r.w).toBeLessThanOrEqual(r.c);
      await page.waitForTimeout(800); // a rolagem suave termina antes da foto
      await page.screenshot({ path: `test-results/planilhas-jornada-${vp.nome}.png` });
      await fecharGaveta(page);
      await page.getByTestId("journey-node-publico").click();
      await page.waitForTimeout(800);
      await page.screenshot({ path: `test-results/planilhas-jornada-publico-${vp.nome}.png` });

      // Aba Campanhas: lista nova e página da campanha.
      await fecharGaveta(page);
      await page.getByRole("button", { name: /^Campanhas$/ }).first().click();
      await expect(page.getByTestId("campaign-hub")).toBeVisible();
      await expect(page.getByTestId("campaign-row")).toHaveCount(2);
      await expect(page.getByRole("button", { name: /Ver detalhes de Pensão por morte · Rascunho exemplo · Rascunho/ })).toBeVisible();
      await page.getByRole("button", { name: /Ver detalhes de Terço de férias/ }).click();
      await expect(page.getByTestId("campaign-headline")).toContainText("Pausada pela equipe");
      await expect(page.getByText("30 pessoas = 2 enviados + 27 na fila + 1 não vão receber")).toBeVisible();
      r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
      expect(r.w).toBeLessThanOrEqual(r.c);
      await page.screenshot({ path: `test-results/planilhas-campanha-${vp.nome}.png`, fullPage: true });

      console.log("rotas sem resposta própria:", [...naoAtendidas].join(" | "));
      expect(erros.filter((e) => !/Failed to load resource|favicon/.test(e))).toEqual([]);
    });

    test("tabela de pessoas: 10 por página, ordena por situação e monta campanha com as escolhidas", async ({ page }) => {
      const erros: string[] = [];
      page.on("pageerror", (e) => erros.push(e.message));
      await servidor(page);
      await page.goto(URL_PAGINA);
      await expect(page.getByTestId("journey-builder")).toBeVisible({ timeout: 20_000 });
      // A faixa da Jornada rola dentro dela mesma: a página não ganha rolagem lateral.
      let r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
      expect(r.w).toBeLessThanOrEqual(r.c);

      const abrirCampanha = async () => {
        await fecharGaveta(page);
      await page.getByRole("button", { name: /^Campanhas$/ }).first().click();
        await page.getByRole("button", { name: /Ver detalhes de Terço de férias/ }).click();
        await expect(page.getByText("30 pessoas = 2 enviados + 27 na fila + 1 não vão receber")).toBeVisible();
      };
      await abrirCampanha();
      const tabela = page.getByRole("region", { name: "Pessoas" }).locator("tbody tr");
      await expect(tabela).toHaveCount(10);
      await expect(page.getByText("1–10 de 30")).toBeVisible();
      await page.getByRole("group", { name: "Pessoas por página" }).getByRole("button", { name: "50", exact: true }).click();
      await expect(tabela).toHaveCount(30);
      await page.getByRole("group", { name: "Pessoas por página" }).getByRole("button", { name: "10", exact: true }).click();

      // Ordenar por situação: quem respondeu primeiro; de novo, ao contrário (quem não vai receber primeiro).
      // No celular a coluna Situação some (vira texto embaixo do nome) e a ordem vem do seletor "Ordenar por".
      const ordenar = async (alvo: "asc" | "desc" | "padrao") => {
        if (vp.width >= 640) return page.getByRole("button", { name: /^Situação/ }).click();
        await page.getByRole("combobox", { name: "Ordenar por" }).selectOption(alvo === "asc" ? "situacao:1" : alvo === "desc" ? "situacao:-1" : "");
      };
      await ordenar("asc");
      await expect(tabela.first()).toContainText("Ana Exemplo");
      await ordenar("desc");
      await expect(tabela.first()).toContainText("Davi Exemplo");
      await ordenar("padrao");

      // Enviados sem resposta → escolher → Mandar de novo: abre a Jornada com 1 pessoa, pronta em Começar.
      await page.getByRole("button", { name: "Enviados sem resposta", exact: true }).click();
      await expect(tabela).toHaveCount(1);
      await page.getByRole("checkbox", { name: "Selecionar Bruno Exemplo" }).click();
      await expect(page.getByText("1 pessoa selecionada")).toBeVisible();
      await page.getByRole("button", { name: "Mandar de novo" }).click();
      await expect(page.getByTestId("journey-builder")).toBeVisible();
      await expect(page.getByTestId("journey-node-publico")).toContainText("1 pessoa");
      await expect(page.getByTestId("journey-node-inicio")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("journey-panel").getByRole("button", { name: /Salvar e Disparar Lote Agora/ })).toBeInViewport();
      await page.screenshot({ path: `test-results/planilhas-mandar-de-novo-${vp.nome}.png` });

      // Na fila → selecionar a página inteira → Tentar de novo daqui a 10 dias: Começar agendado às 9h.
      page.on("dialog", (d) => void d.accept());
      await abrirCampanha();
      await page.getByRole("button", { name: "Na fila", exact: true }).click();
      await page.getByRole("checkbox", { name: "Selecionar as pessoas desta página" }).click();
      await expect(page.getByText("10 pessoas selecionadas")).toBeVisible();
      await page.getByRole("button", { name: "Selecionar todas as 27 deste filtro" }).click();
      await expect(page.getByText("27 pessoas selecionadas")).toBeVisible();
      await expect(page.getByText(/27 ainda estão na fila desta campanha/)).toBeVisible();
      await page.screenshot({ path: `test-results/planilhas-selecao-${vp.nome}.png`, fullPage: true });
      await page.getByRole("button", { name: /Tentar de novo daqui a/ }).click();
      await page.getByRole("button", { name: "10 dias" }).click();
      await expect(page.getByTestId("journey-node-publico")).toContainText("27 pessoas");
      const d = new Date();
      d.setDate(d.getDate() + 10);
      const dd = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
      await expect(page.getByTestId("journey-node-inicio")).toContainText(`Agendada para ${dd} às 09:00`);

      // Remarketing: mensagem nova em branco, já aberta no painel.
      await abrirCampanha();
      await page.getByRole("button", { name: "Responderam", exact: true }).click();
      await page.getByRole("checkbox", { name: "Selecionar Ana Exemplo" }).click();
      await page.getByRole("button", { name: /Nova campanha \(remarketing\)/ }).click();
      await expect(page.getByTestId("journey-node-passo-1")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("journey-node-passo-1")).toContainText("Mensagem vazia");
      await expect(page.getByTestId("journey-node-publico")).toContainText("Remarketing · Terço de férias");
      r = await page.evaluate(() => ({ w: document.scrollingElement!.scrollWidth, c: document.scrollingElement!.clientWidth }));
      expect(r.w).toBeLessThanOrEqual(r.c);
      expect(erros).toEqual([]);
    });
  });
}
