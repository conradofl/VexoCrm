// Prova, no navegador, que: subir o PDF abre a pergunta; nada sai sem o clique; os textos cabem e são editáveis no
// computador e em 375 px; o clique duplo manda um pedido só; a ficha do cliente usa a mesma confirmação.
//
// Uso: npx playwright test --config playwright.harness.config.ts gd-grupos
import { expect, test, type Page } from "@playwright/test";

const PAGINA = "/e2e/harness/gd-grupos.html";
const FOTOS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";
const ID = "11111111-1111-4111-8111-111111111111";
const equipe = ["Diretora Um|Diretor - proprietário", "Sistema Dois|TI & Produto", "Gerente Três|Gerente de operações", "Arte Quatro|Diretor de arte", "Vídeo Cinco|Editor de vídeo", "Tráfego Seis|Gestor de tráfego"]
  .map((x, i) => ({ nome: x.split("|")[0], funcao: x.split("|")[1], telefone: `553490000000${i}` }));
const previa = {
  cliente: { id: ID, nome: "Loja de Mentira", aprovador_nome: "Fulana de Teste", telefone: "5534911112222", telefone_ok: true, tem_pasta: false },
  pode_criar: true, chip_conectado: true, segurado: false,
  grupos: {
    interno: { nome: "PASTA: LOJA DE MENTIRA", ja_existe: false, pessoas: equipe.map((p) => ({ ...p, sugerida: true })) },
    cliente: { nome: "MÁQUINA DE VENDAS: LOJA DE MENTIRA", ja_existe: false, pessoas: equipe.map((p, i) => ({ ...p, sugerida: i < 3 })) },
  },
  textos: {
    interno: "*Loja de Mentira: grupo da equipe*\n\nContato e aprovação: Fulana de Teste.\n\nPróximo passo: reunião de briefing.",
    boas_vindas: "Oi, Fulana! Boas-vindas à Geração Digital.\n\nEste grupo é o nosso canal com você. Dúvidas, pedidos e aprovações podem vir por aqui.\n\nO próximo passo é a reunião de briefing.",
    horarios: "",
  },
};
const cliente = { id: ID, nome: "Loja de Mentira", cnpj: null, aprovador_nome: "Fulana de Teste", aprovador_telefone: "5534911112222", estado_atual: "ASSINADO", estado_desde: "2026-12-17T12:00:00Z", escopo: [], grupo_interno_jid: null, grupo_cliente_jid: null };
const contrato = { id: "k1", status: "gerado", dados: { razao_social: "Loja de Mentira" }, created_at: "2026-12-17T12:00:00Z", proposal_id: null, arquivado: false };

let ligacoes: any[] = [];
async function preparar(page: Page, mudar: Partial<typeof previa> & Record<string, unknown> = {}) {
  const posts: any[] = [];
  ligacoes = [];
  await page.route("**/api/**", async (rota) => {
    const url = rota.request().url();
    const metodo = rota.request().method();
    const json = (corpo: unknown, status = 200) => rota.fulfill({ status, contentType: "application/json", body: JSON.stringify(corpo) });
    if (url.includes("/onboarding/whatsapp-groups")) {
      posts.push(rota.request().postDataJSON());
      await new Promise((r) => setTimeout(r, 300));
      return json({ status: "created", avisos: [], cliente }, 201);
    }
    if (url.includes("/onboarding/ligar-grupo")) {
      const corpo = rota.request().postDataJSON();
      ligacoes.push(corpo);
      return json({ status: corpo.confirmado ? "linked" : "previa", grupo: { jid: "1@g.us", nome: "MÁQUINA DE VENDAS: LOJA DE MENTIRA", pessoas: 12, nome_esperado: "MÁQUINA DE VENDAS: LOJA DE MENTIRA", nome_confere: true }, avisos: [], a_mao: ["Coloque o grupo do cliente na comunidade Máquinas de Vendas GD, como grupo oculto."], cliente });
    }
    if (url.includes("/onboarding/previa")) return json({ ...previa, ...mudar });
    if (url.includes("/do-contrato/")) return json({ cliente: { id: ID, nome: cliente.nome, falta_grupo: true } });
    if (url.includes("/signed") && metodo === "POST") return json({ ...contrato, status: "assinado", signed_file_path: "x.pdf" });
    if (url.includes("/api/gd/contracts")) return json([contrato]);
    if (url.includes("/api/gd/assinatura/config")) return json({ modo: "desligada", pode_aprovar: false });
    if (url.includes("/api/gd/estados")) return json({ estados: [{ codigo: "ASSINADO", ordem: 60, fase: "entrada", rotulo_interno: "Assinado", rotulo_portal: "Assinado", prazo_contagem: "horas_corridas", prazo_horas: null, terminal: false, ativo: true }] });
    if (url.includes(`/api/gd/clientes/${ID}`)) return json({ cliente, eventos: [] });
    if (url.includes("/api/gd/clientes")) return json({ clientes: [cliente] });
    return json({});
  });
  return posts;
}

for (const [aparelho, tamanho] of [["computador", { width: 1280, height: 800 }], ["celular", { width: 375, height: 740 }]] as const) {
  test.describe(aparelho, () => {
    test.use({ viewport: tamanho });

    test("subir o PDF pergunta antes, e só cria com o clique", async ({ page }) => {
      const posts = await preparar(page);
      page.on("pageerror", (e) => console.log("ERRO NA PÁGINA", e.message));
      await page.goto(PAGINA);
      await expect(page.getByText("Loja de Mentira").first()).toBeVisible();
      await page.getByRole("button", { name: "Ver detalhes de Loja de Mentira" }).click();
      const escolha = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Subir contrato assinado" }).first().click();
      await (await escolha).setFiles({ name: "assinado.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 teste") });

      const janela = page.getByRole("dialog");
      await expect(janela.getByText("Criar os grupos agora?")).toBeVisible();
      await expect(janela.getByText("MÁQUINA DE VENDAS: LOJA DE MENTIRA")).toBeAttached();
      expect(posts).toHaveLength(0);

      // Cabe na tela: sem rolagem lateral, e os botões ficam visíveis mesmo com o texto longo.
      const caixa = (await janela.boundingBox())!;
      expect(caixa.x).toBeGreaterThanOrEqual(0);
      expect(caixa.x + caixa.width).toBeLessThanOrEqual(tamanho.width);
      expect(caixa.y + caixa.height).toBeLessThanOrEqual(tamanho.height);
      expect(await janela.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(janela.getByRole("button", { name: "Agora não" })).toBeInViewport();
      const criar = janela.getByRole("button", { name: "Criar os grupos e enviar" });
      await expect(criar).toBeInViewport();
      await expect(janela.getByText(/O cliente vai receber mensagem: Fulana de Teste, \(34\) 91111-2222/)).toBeInViewport();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${FOTOS}/gd-grupos-${aparelho}-topo.png` });

      const boasVindas = janela.getByLabel("Mensagem de boas-vindas");
      await boasVindas.scrollIntoViewIfNeeded();
      await boasVindas.fill("Texto editado no navegador");
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${FOTOS}/gd-grupos-${aparelho}-texto.png` });
      await criar.dblclick();
      await expect(janela).toBeHidden();
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ confirmado: true, grupos: ["interno", "cliente"], cliente_telefone: "5534911112222", textos: { boas_vindas: "Texto editado no navegador" } });
      expect(posts[0].pessoas_cliente).toHaveLength(3);
    });

    test("'Agora não' deixa para depois, pela ficha, com a mesma confirmação", async ({ page }) => {
      const posts = await preparar(page);
      await page.goto(`${PAGINA}?cena=ficha`);
      await page.getByRole("button", { name: "Loja de Mentira", exact: true }).first().click();
      await page.getByRole("button", { name: "Criar grupos…" }).click();
      const janela = page.getByRole("dialog").filter({ hasText: "Criar os grupos do cliente" });
      await expect(janela.getByRole("button", { name: "Criar os grupos e enviar" })).toBeInViewport();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${FOTOS}/gd-grupos-${aparelho}-ficha.png` });
      await janela.getByRole("button", { name: "Agora não" }).click();
      await expect(janela).toBeHidden();
      expect(posts).toHaveLength(0);
    });

    test("grupo segurado criado à mão: liga pelo link, sem enviar nada", async ({ page }) => {
      const posts = await preparar(page, { segurado: true, a_mao: { interno: "Coloque o grupo interno na comunidade GD Operação Interna.", cliente: "Coloque o grupo do cliente na comunidade Máquinas de Vendas GD, como grupo oculto." } });
      await page.goto(`${PAGINA}?cena=ficha`);
      await page.getByRole("button", { name: "Loja de Mentira", exact: true }).first().click();
      await page.getByRole("button", { name: "Criar grupos…" }).click();
      const janela = page.getByRole("dialog").filter({ hasText: "Criar os grupos do cliente" });
      await janela.getByRole("button", { name: "Já criou o grupo do cliente à mão? Ligar pelo link" }).click();
      const campo = janela.getByLabel("Link de convite do grupo do cliente");
      await campo.fill("https://chat.whatsapp.com/AbCdEfGhIjKl");
      await janela.getByRole("button", { name: "Conferir o link" }).click();
      await expect(janela.getByText(/12 pessoas\. A Wandinha está nele/)).toBeVisible();
      const ligar = janela.getByRole("button", { name: "Ligar este grupo à ficha" });
      await ligar.scrollIntoViewIfNeeded();
      await expect(ligar).toBeInViewport();
      expect(await janela.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${FOTOS}/gd-grupos-${aparelho}-ligar.png` });
      await ligar.click();
      await expect.poll(() => ligacoes.length).toBe(2);
      expect(ligacoes.map((l) => l.confirmado)).toEqual([false, true]);
      await expect(janela.getByText(/como grupo oculto/).first()).toBeAttached();
      await page.screenshot({ path: `${FOTOS}/gd-grupos-${aparelho}-ligado.png` });
      expect(posts).toHaveLength(0);
    });

    test("chip desconectado avisa e trava o botão", async ({ page }) => {
      const posts = await preparar(page, { chip_conectado: false });
      await page.goto(`${PAGINA}?cena=ficha`);
      await page.getByRole("button", { name: "Loja de Mentira", exact: true }).first().click();
      await page.getByRole("button", { name: "Criar grupos…" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "desconectado" })).toBeInViewport();
      await expect(page.getByRole("button", { name: "Criar os grupos e enviar" })).toBeDisabled();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${FOTOS}/gd-grupos-${aparelho}-chip.png` });
      expect(posts).toHaveLength(0);
    });
  });
}
