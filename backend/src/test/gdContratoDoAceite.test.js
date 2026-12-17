import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import http from "http";
import { readFileSync } from "fs";
import { resolve } from "path";
import { createPgliteDb } from "./helpers/pgliteDb.js";
import zlib from "zlib";
import { renderContractPdf } from "../domains/geracaoDigitalContracts/contractVisualRenderer.js";
import { registerGeracaoDigitalRoutes, _setEvolutionSenderForTesting } from "../domains/geracaoDigitalRoutes.js";
import { registerContractRoutes } from "../domains/geracaoDigitalContracts/contractRoutes.js";
import { _setPgDatabasePoolForTesting } from "../services/database.js";
import {
  mensagemDoContrato,
  quadroDoContrato,
  ehPropostaDeTeste,
  textoPrazo,
  escopoDaProposta,
  dadosDoContratoDaProposta,
  prepararTextoDoContrato,
  aplicarAjusteDoCaio,
} from "../domains/geracaoDigitalContracts/contratoDoAceite.js";
import { executarEnviarLinkProposta, executarAjustarContrato } from "../domains/goclaw/heloisaEngine.js";

/** Texto do PDF sem espaços (o PDFKit quebra as palavras em pedaços). */
function textoDoPdf(pdf) {
  let saida = "";
  for (let i = 0; ; ) {
    const a = pdf.indexOf("stream\n", i);
    if (a < 0) break;
    const b = pdf.indexOf("endstream", a);
    try { saida += zlib.inflateSync(pdf.subarray(a + 7, b)).toString("latin1"); } catch { /* imagem */ }
    i = b + 9;
  }
  return [...saida.matchAll(/\[([^\]]*)\]\s*TJ/g)]
    .map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/gi)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""))
    .join("").replace(/\s/g, "");
}

// Proposta no formato da Mestre dos Jogos (14/12): R$ 3.000/mês, metade em VP$, Pix, 1º pagamento 15/01.
const PROPOSTA_MDJ = {
  prospect_name: "[TESTE] Mestre dos Jogos",
  valor_total: 3000,
  valor_vp: 1500,
  periodo_plano: "mensal",
  vp_percent: 50,
  carencia_dias: 30,
  condicoes: "",
  itens: [
    { descricao: "Pacote: Mestre dos Jogos · Mensal (Recorrência)", categoria: "gd", recorrencia: "mensal", meses: 1, valor: 3000, valor_vp: 1500 },
    { descricao: "Gestão de redes sociais - Facebook", valor: 0 },
    { descricao: "Gestão de redes sociais - Instagram", valor: 0 },
  ],
  condicoes_pagamento: {
    escolhida: { id: "cartao10", nome: "Entrada em 10x no cartão", aplica_a: "setup" },
    ofertadas: [
      { id: "pix_recorrente", nome: "Pix Recorrente", aplica_a: "mensalidade" },
      { id: "cartao10", nome: "Entrada em 10x no cartão", aplica_a: "setup" },
    ],
    primeiro_vencimento: "2027-01-15",
  },
};

// Proposta no formato da Dalu (09/12): plano anual com 30% de desconto, entrada de R$ 3.000 com 50% e metade em VP$.
// A página mostra R$ 3.500/mês (R$ 1.750 em reais + VP$ 1.750) e entrada de R$ 1.500. `valor_total` é 8.000.
const PROPOSTA_DALU = {
  prospect_name: "[TESTE] Perfumaria",
  valor_total: 8000,
  valor_vp: 2500,
  vp_percent: 50,
  periodo_plano: "anual",
  cobrar_setup: true,
  valor_setup_vexo: 3000,
  desconto_setup_pct: 50,
  desconto_mensal_pct: 30,
  descontos_por_periodo: { anual: 30, mensal: 0, semestral: 15, trimestral: 10 },
  condicoes: "Contrato de 6 meses. Faturamento recorrente mensal.",
  itens: [
    { descricao: "Pacote: Perfumaria · Anual (Recorrência)", categoria: "gd", recorrencia: "mensal", meses: 12, valor: 5000, valor_vp: 30000, product_id: null },
    { descricao: "Cobertura de eventos", valor: 0, recorrencia: "mensal", product_id: "p1", categoria: "gd" },
  ],
  condicoes_pagamento: {
    escolhida: null,
    ofertadas: [
      { id: "cartao_parcelado", nome: "Parcelado no Cartão em 3x", aplica_a: "setup" },
      { id: "cartao_parcelado_periodo", nome: "Parcelado no Cartão em 12x", aplica_a: "mensalidade" },
    ],
  },
};

describe("contratoDoAceite: regras puras", () => {
  it("marca proposta de teste pelo prefixo [TESTE]", () => {
    expect(ehPropostaDeTeste({ prospect_name: "[TESTE] Mestre dos Jogos" })).toBe(true);
    expect(ehPropostaDeTeste({ prospect_name: "Mestre dos Jogos" })).toBe(false);
  });

  it("prazo por extenso com singular e plural", () => {
    expect(textoPrazo(1)).toBe("1 (um) mês");
    expect(textoPrazo(6)).toBe("6 (seis) meses");
  });

  it("Mestre dos Jogos continua igual ao contrato já conferido", () => {
    const d = dadosDoContratoDaProposta(PROPOSTA_MDJ);
    expect(d.problemas).toEqual([]);
    expect(d.valor_total).toBe(3000);
    expect(d.condicao_permuta).toBe("VP$ 1.500,00 por mês (50% do valor), pagos em permuta pela rede Via Permuta (VP$ 1 = R$ 1).");
    expect(d.pagamento_em_reais).toBe("R$ 1.500,00 por mês, via Pix Recorrente.\n1º pagamento em 15/01/2027.");
    expect(d.prazo_texto).toBe("1 (um) mês");
  });

  it("Dalu: plano anual com desconto, entrada separada e VP$ por mês (antes saía R$ 5.500,00 por ano)", () => {
    const d = dadosDoContratoDaProposta(PROPOSTA_DALU);
    expect(d.problemas).toEqual([]);
    expect(d.valor_total).toBe(42000);
    expect(d.prazo_texto).toBe("12 (doze) meses");
    expect(d.condicao_permuta).toBe(
      "VP$ 1.750,00 por mês (50% do valor), pagos em permuta pela rede Via Permuta (VP$ 1 = R$ 1).\nTotal em permuta no período: VP$ 21.000,00."
    );
    expect(d.pagamento_em_reais.split("\n")).toEqual([
      "R$ 1.750,00 por mês, via Parcelado no Cartão em 12x.",
      "1º pagamento na assinatura.",
      "Total em reais no período: R$ 21.000,00 (12 mensalidades).",
      "Entrada (implantação): R$ 1.500,00, cobrada uma única vez, via Parcelado no Cartão em 3x. Não está somada no compromisso do período.",
    ]);
    expect(JSON.stringify(d)).not.toMatch(/por ano|5\.500|6 meses/);
  });

  it.each([
    ["trimestral", 3, 4500, 13500],
    ["semestral", 6, 4250, 25500],
    ["anual", 12, 3500, 42000],
  ])("%s: desconto do prazo, total do período e reais + VP$ fecham", (periodo, meses, mensal, total) => {
    const itens = [{ ...PROPOSTA_DALU.itens[0], meses }];
    const d = dadosDoContratoDaProposta({ ...PROPOSTA_DALU, periodo_plano: periodo, itens });
    expect(d.problemas).toEqual([]);
    expect(d.valor_mensalidade).toBe(mensal);
    expect(d.valor_total).toBe(total);
    expect(d.valor_reais + d.valor_vp).toBe(mensal);
    expect(d.valores.dinheiroPeriodo + d.valores.vpPeriodo).toBe(total);
  });

  it("condição sem aplica_a é da entrada; várias formas ficam a confirmar, nunca escolhidas pelo sistema", () => {
    const d = dadosDoContratoDaProposta({
      ...PROPOSTA_MDJ,
      condicoes_pagamento: { ofertadas: [{ nome: "Cartão 10x" }, { nome: "Pix", aplica_a: "mensalidade" }, { nome: "Boleto", aplica_a: "mensalidade" }] },
    });
    expect(d.pagamento_em_reais).toContain("R$ 1.500,00 por mês (forma a confirmar entre: Pix; Boleto).");
    expect(d.pagamento_em_reais).not.toContain("Cartão 10x");
  });

  it.each([
    ["sem prazo", { periodo_plano: null }, /prazo do plano/],
    ["prazo diferente do pacote", { periodo_plano: "semestral" }, /semestral, mas o pacote está com 12/],
    ["sem mensalidade", { itens: [] }, /valor da mensalidade/],
    ["entrada sem valor", { valor_setup_vexo: null }, /valor da entrada/],
    ["tudo em VP$", { vp_percent: 100 }, /cobre a mensalidade inteira/],
  ])("faltou dado (%s): não monta valores e diz o motivo", (_n, extra, motivo) => {
    const d = dadosDoContratoDaProposta({ ...PROPOSTA_DALU, ...extra });
    expect(d.problemas.join(" ")).toMatch(motivo);
    expect(d.valor_total).toBeUndefined();
    expect(d.pagamento_em_reais).toBeUndefined();
  });

  it("PDF mostra TODAS as linhas do pagamento (1º pagamento, total e entrada sumiam da tabela)", async () => {
    const modelo =
      "CONTRATO DE TESTE\n\nCláusula Quarta – Do Preço e Condições\nCompromisso do Período:\n{{valor_total}}\n\nCOMPOSIÇÃO DO PERÍODO\n\n" +
      "Em reais (conforme condições de pagamento):\n{{cronograma_pagamento}}\n\nEm permuta:\n{{condicao_permuta}}\n\nTexto depois da tabela.\n\nCláusula Quinta – Do Prazo\nPrazo.";
    const d = dadosDoContratoDaProposta(PROPOSTA_DALU);
    const texto = textoDoPdf(await renderContractPdf(modelo, { ...d, cronograma_pagamento: d.pagamento_em_reais }));
    for (const trecho of ["42.000,00", "1.750,00", "pagamento na assinatura", "Total em reais", "Entrada", "1.500,00", "Total em permuta", "depois da tabela"]) {
      expect(texto).toContain(trecho.replace(/\s/g, ""));
    }
  });

  describe("mensagem do contrato ao Caio = quadro do PDF", () => {
    const MODELO =
      "CONTRATO DE TESTE\n\nCláusula Quarta – Do Preço e Condições\nCompromisso do Período:\n{{valor_total}}\n\nCOMPOSIÇÃO DO PERÍODO\n\n" +
      "Em reais (conforme condições de pagamento):\n{{cronograma_pagamento}}\n\nEm permuta:\n{{condicao_permuta}}\n\nCláusula Quinta – Do Prazo\nPelo prazo de {{prazo_meses}} meses.";
    const SIMPLES = { ...PROPOSTA_MDJ, valor_vp: 0, vp_percent: 0, itens: [{ ...PROPOSTA_MDJ.itens[0], valor_vp: 0 }] };
    const contrato = (p) => {
      const d = dadosDoContratoDaProposta(p);
      return { razao_social: "EMPRESA TESTE", ...d, cronograma_pagamento: d.pagamento_em_reais };
    };

    it("Dalu: o quadro completo", () => {
      expect(mensagemDoContrato({ id: "abc", dados: contrato(PROPOSTA_DALU) }).split("\n")).toEqual([
        "Contrato da EMPRESA TESTE para você analisar.", "",
        "Valor total: R$ 42.000,00 em 12 meses",
        "Em reais: R$ 1.750,00 por mês, via Parcelado no Cartão em 12x",
        "Total em reais: R$ 21.000,00",
        "1º pagamento: na assinatura",
        "Entrada: R$ 1.500,00, uma vez, via Parcelado no Cartão em 3x (não está no total)",
        "Em permuta: VP$ 1.750,00 por mês (50%), Via Permuta",
        "Total em permuta: VP$ 21.000,00", "",
        "https://crm.vexoia.com/api/gd/contracts/abc/pdf", "",
        "Está tudo certo ou tem algo para corrigir?",
      ]);
    });

    it("Mestre dos Jogos: sem entrada e de 1 mês, só as linhas que existem", () => {
      expect(quadroDoContrato(contrato(PROPOSTA_MDJ))).toEqual([
        "Valor total: R$ 3.000,00 em 1 mês", "Em reais: R$ 1.500,00 por mês, via Pix Recorrente", "1º pagamento: em 15/01/2027",
        "Em permuta: VP$ 1.500,00 por mês (50%), Via Permuta",
      ]);
    });

    it("sem permuta e sem entrada: nenhuma das duas aparece", () => {
      const q = quadroDoContrato(contrato(SIMPLES));
      expect(q).toEqual(["Valor total: R$ 3.000,00 em 1 mês", "Em reais: R$ 3.000,00 por mês, via Pix Recorrente", "1º pagamento: em 15/01/2027"]);
    });

    it.each([["Dalu", PROPOSTA_DALU], ["Mestre dos Jogos", PROPOSTA_MDJ], ["sem permuta e sem entrada", SIMPLES]])("%s: mensagem e PDF têm os mesmos valores, nem a mais nem a menos", async (_n, p) => {
      const dados = contrato(p);
      const valores = (t) => [...new Set(t.replace(/\s/g, "").match(/(?:VP|R)\$\d[\d.]*,\d\d/g) || [])].sort();
      const pdf = textoDoPdf(await renderContractPdf(MODELO, dados));
      expect(valores(quadroDoContrato(dados).join("\n"))).toEqual(valores(pdf));
      for (const l of quadroDoContrato(dados)) for (const forma of l.match(/via [^(]+/g) || []) expect(pdf).toContain(forma.trim().replace(/\s/g, ""));
    });

    it("texto escrito pelo Caio vai como está; contrato editado à mão não inventa quadro", () => {
      const d = aplicarAjusteDoCaio(contrato(PROPOSTA_DALU), { pagamento_em_reais: "Pix todo dia 10, R$ 1.700,00" }).dados;
      expect(quadroDoContrato(d)).toContain("Em reais: Pix todo dia 10, R$ 1.700,00");
      expect(quadroDoContrato({ ...d, texto_final: "CONTRATO..." })).toBeNull();
      expect(quadroDoContrato({ ...d, texto_final: "CONGELADO", aprovacao: { sha256_pdf: "abc" } })).toEqual(quadroDoContrato(d));
      expect(mensagemDoContrato({ id: "x", dados: { ...d, texto_final: "CONTRATO..." } })).toContain("direto no PDF");
    });
  });

  it("emoji do nome do serviço não vira lixo no contrato", () => {
    expect(escopoDaProposta({ itens: [{ descricao: "Módulo: 🟢 Plano Essencial" }] })).toEqual(["Módulo: Plano Essencial"]);
  });

  it("Caio muda o prazo: refaz os totais com a mesma mensalidade; texto que ele escreveu não é sobrescrito", () => {
    const base = dadosDoContratoDaProposta(PROPOSTA_DALU);
    const { dados, mudancas } = aplicarAjusteDoCaio(base, { prazo_meses: 6 });
    expect(dados.valor_total).toBe(21000);
    expect(dados.pagamento_em_reais).toContain("R$ 10.500,00 (6 mensalidades)");
    expect(dados.condicao_permuta).toContain("VP$ 10.500,00");
    expect(mudancas.join(" ")).toContain("confira se o desconto muda");
    const manual = aplicarAjusteDoCaio(base, { pagamento_em_reais: "Pix todo dia 10" }).dados;
    expect(aplicarAjusteDoCaio(manual, { prazo_meses: 6 }).dados.pagamento_em_reais).toBe("Pix todo dia 10");
  });

  it("serviços vêm dos itens sem a linha do pacote; prazo sai do período", () => {
    expect(escopoDaProposta(PROPOSTA_MDJ)).toEqual(["Gestão de redes sociais - Facebook", "Gestão de redes sociais - Instagram"]);
    const d = dadosDoContratoDaProposta(PROPOSTA_MDJ);
    expect(d.prazo_meses).toBe("1");
    expect(d.prazo_texto).toBe("1 (um) mês");
    expect(d.valor_reais).toBe(1500);
    expect(d.valor_vp).toBe(1500);
  });

  it("texto do modelo: prazo por extenso, serviços no objeto e ajustes antes do prazo", () => {
    const modelo = "Cláusula Segunda – Dos Objetos\nObjeto.\n\nCláusula Terceira – Das Obrigações\nX\n\nCláusula Quinta – Do Prazo\nPelo prazo de {{prazo_meses}} meses.";
    const dados = { ...dadosDoContratoDaProposta(PROPOSTA_MDJ), ajustes_caio: ["2 postagens por dia no Instagram"] };
    const t = prepararTextoDoContrato(modelo, dados);
    expect(t).toContain("Pelo prazo de {{prazo_texto}}.");
    expect(t.indexOf("Serviços contratados")).toBeLessThan(t.indexOf("Cláusula Terceira"));
    expect(t.indexOf("2 postagens por dia")).toBeLessThan(t.indexOf("Cláusula Quinta"));
    // contrato antigo (sem os campos novos) sai igual
    expect(prepararTextoDoContrato(modelo, {})).toBe(modelo);
  });

  it("ajuste do Caio gera nova versão com histórico e pode remover condição", () => {
    const base = dadosDoContratoDaProposta(PROPOSTA_MDJ);
    const v2 = aplicarAjusteDoCaio(base, { ajustes: ["2 postagens por dia", "4 vídeos por mês"], prazo_meses: 6 }, { por: "Caio" });
    expect(v2.dados.versao).toBe(2);
    expect(v2.dados.prazo_texto).toBe("6 (seis) meses");
    expect(v2.dados.ajustes_caio).toEqual(["2 postagens por dia", "4 vídeos por mês"]);
    expect(v2.dados.historico_ajustes).toHaveLength(1);
    const v3 = aplicarAjusteDoCaio(v2.dados, { remover_ajustes: ["vídeos"] });
    expect(v3.dados.versao).toBe(3);
    expect(v3.dados.ajustes_caio).toEqual(["2 postagens por dia"]);
    expect(aplicarAjusteDoCaio(v3.dados, {}).mudancas).toEqual([]);
  });
});

const MIGRATION_ESTADOS = readFileSync(
  resolve("supabase/migrations/20261102120000_create_gd_estados_clientes.sql"),
  "utf8"
);
const MIGRATION_CAMPOS = readFileSync(
  resolve("supabase/migrations/20261103120000_gd_clientes_aprovador_drive_escopo.sql"),
  "utf8"
);
const MIGRATION_TRILHA = readFileSync(
  resolve("supabase/migrations/20261103180000_gd_estados_acao_rotulo_portal.sql"),
  "utf8"
);
const MIGRATION_CONTRACTS = readFileSync(
  resolve("supabase/migrations/20260715140000_create_gd_contracts_tables.sql"),
  "utf8"
);
const MIGRATION_CLAUSULAS = readFileSync(
  resolve("supabase/migrations/20260929120000_add_clausulas_to_gd_contract_templates.sql"),
  "utf8"
);
const MIGRATION_CALENDAR = readFileSync(
  resolve("supabase/migrations/20261108100000_gd_clientes_google_calendar_email.sql"),
  "utf8"
);
const MIGRATION_BRIEFING = readFileSync(
  resolve("supabase/migrations/20261108110000_gd_clientes_briefing_scheduling.sql"),
  "utf8"
);
const MIGRATION_FRENTE5 = readFileSync(
  resolve("supabase/migrations/20261108120000_gd_clientes_briefing_docs_approval.sql"),
  "utf8"
);
const MIGRATION_FRENTE6 = readFileSync(
  resolve("supabase/migrations/20261108160000_gd_clientes_vexto_briefing_and_chips.sql"),
  "utf8"
);

let db;
let server;
let baseUrl;

function poolDe(pg) {
  const query = async (sql, params) => pg.query(sql, params);
  const client = { query, release() {} };
  return { query, connect: async () => client };
}

async function chamar(metodo, caminho, body) {
  const res = await fetch(`${baseUrl}${caminho}`, {
    method: metodo,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

describe("Aceite público: travas, modo teste e contrato da proposta", () => {
  beforeAll(async () => {
    db = await createPgliteDb(`
      SET TimeZone = 'UTC';
      CREATE TABLE public.leads_clients (id text PRIMARY KEY, name text NOT NULL);
      INSERT INTO public.leads_clients VALUES ('geracao-digital', 'Geração Digital');

      CREATE TABLE public.tenants (id uuid PRIMARY KEY, name text);
      INSERT INTO public.tenants VALUES ('00000000-0000-0000-0000-000000000000', 'Geração Digital');

      CREATE TABLE public.tenant_modules (tenant_id uuid PRIMARY KEY, config jsonb);
      INSERT INTO public.tenant_modules VALUES (
        '00000000-0000-0000-0000-000000000000',
        '{"contratada":{"razao_social":"Geração Digital Treinamentos","cnpj":"40.508.817/0001-90","representante":"Caio Vinícius","endereco":"Av. Paraná, 65","telefone":"5534997719779","email":"contato@geracaodigital.com","comarca":"Uberlândia"}}'::jsonb
      );
    `);

    await db.exec(MIGRATION_ESTADOS);
    await db.exec(MIGRATION_CAMPOS);
    await db.exec(MIGRATION_TRILHA);
    await db.exec(MIGRATION_CONTRACTS);
    await db.exec(MIGRATION_CLAUSULAS);
    await db.exec(MIGRATION_CALENDAR);
    await db.exec(MIGRATION_BRIEFING);
    await db.exec(MIGRATION_FRENTE5);
    await db.exec(MIGRATION_FRENTE6);
    // Tabelas da GD que o boot criava (gd_proposals, gd_packages...): migration 20261126040000, a ÚLTIMA (como em produção).
    await db.exec(readFileSync(resolve("supabase/migrations/20261126040000_gd_ddl_de_runtime.sql"), "utf8"));
    // Colunas de migrations anteriores que o aceite e a Wandinha leem.
    await db.exec(`
      ALTER TABLE public.gd_proposals ADD COLUMN IF NOT EXISTS carencia_dias INTEGER;
      ALTER TABLE public.gd_proposals ADD COLUMN IF NOT EXISTS arquivada BOOLEAN NOT NULL DEFAULT false;
    `);

    // Template ativo padrão para a GD (com cláusulas estruturadas)
    await db.exec(`
      INSERT INTO public.gd_contract_templates (id, tenant_id, nome, conteudo, clausulas, ativo)
      VALUES (
        '11111111-2222-3333-4444-555555555555',
        '00000000-0000-0000-0000-000000000000',
        'Template GD Padrão',
        'CONTRATO DE PRESTAÇÃO DE SERVIÇOS\\n\\nContratante: {{razao_social}}, CNPJ: {{cnpj}}',
        '[{"id": "clausula-1", "titulo": "Cláusula 1 - Objeto", "conteudo": "Prestação de serviços digitais para {{razao_social}}"}]'::jsonb,
        true
      ) ON CONFLICT DO NOTHING;
    `);

    _setPgDatabasePoolForTesting(poolDe(db));

    const app = express();
    app.use(express.json());

    const noopAuth = (req, _res, next) => next();
    registerGeracaoDigitalRoutes(app, poolDe(db), noopAuth, () => noopAuth);
    registerContractRoutes(app);

    server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    baseUrl = `http://localhost:${server.address().port}`;
  });

  afterAll(async () => {
    _setPgDatabasePoolForTesting(null);
    _setEvolutionSenderForTesting(null);
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.close();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const payload = {
    assinatura: "assinatura-desenho",
    signer_name: "Responsável Teste",
    assinatura_metodo: "desenho",
    razao_social: "[TESTE] Mestre dos Jogos Ltda",
    cnpj: "11.222.333/0001-81",
    endereco: { cep: "38400-000", logradouro: "Rua Teste", numero: "100", bairro: "Centro", cidade: "Uberlândia", uf: "MG" },
    responsavel_nome: "Responsável Teste",
    responsavel_cpf: "529.982.247-25",
    telefone: "34900000000",
    email_contratante: "teste@exemplo.com",
    email_agenda_google: "teste@exemplo.com",
    condicao_escolhida_id: "pix_recorrente",
  };

  async function inserirProposta(id, extra = {}) {
    const p = { ...PROPOSTA_MDJ, ...extra };
    await db.query(
      `INSERT INTO public.gd_proposals (id, tenant_id, prospect_name, valor_total, valor_vp, periodo_plano, carencia_dias, condicoes, status, itens, condicoes_pagamento, validade_ate,
         vp_percent, cobrar_setup, valor_setup_vexo, desconto_setup_pct, desconto_mensal_pct, descontos_por_periodo)
       VALUES ($1, '00000000-0000-0000-0000-000000000000', $2, $3, $4, $5, $6, $7, 'enviada', $8, $9, $10, $11, COALESCE($12, false), $13, $14, $15, $16)`,
      [id, p.prospect_name, p.valor_total, p.valor_vp, p.periodo_plano, p.carencia_dias, p.condicoes,
       JSON.stringify(p.itens), JSON.stringify(p.condicoes_pagamento), p.validade_ate || null,
       p.vp_percent ?? null, p.cobrar_setup ?? null, p.valor_setup_vexo ?? null, p.desconto_setup_pct ?? null, p.desconto_mensal_pct ?? null,
       p.descontos_por_periodo ? JSON.stringify(p.descontos_por_periodo) : null]
    );
  }

  it("proposta [TESTE]: grava contrato certo e não avisa ninguém; 2º aceite é barrado", async () => {
    const id = "c1111111-0000-4000-8000-000000000001";
    await inserirProposta(id);
    const avisos = [];
    _setEvolutionSenderForTesting(async (p) => { avisos.push(p); return { success: true }; });

    const r1 = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, payload);
    expect(r1.status).toBe(200);
    expect(r1.json.teste).toBe(true);
    expect(avisos).toHaveLength(0);

    const { rows } = await db.query(`SELECT dados FROM public.gd_contracts WHERE proposal_id = $1`, [id]);
    expect(rows).toHaveLength(1);
    const d = rows[0].dados;
    expect(d.condicao_permuta).toContain("VP$ 1.500,00 por mês");
    expect(d.prazo_texto).toBe("1 (um) mês");
    expect(d.cronograma_pagamento).toContain("via Pix Recorrente");
    expect(d.cronograma_pagamento).toContain("15/01/2027");
    expect(d.teste).toBe(true);

    const r2 = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, payload);
    expect(r2.status).toBe(409);
    expect(r2.json.error).toBe("PROPOSTA_JA_ACEITA");
    const again = await db.query(`SELECT count(*)::int n FROM public.gd_contracts WHERE proposal_id = $1`, [id]);
    expect(again.rows[0].n).toBe(1);
  });

  it("Dalu pelo aceite real: contrato com mensalidade, entrada e total do período certos", async () => {
    const id = "c1111111-0000-4000-8000-000000000005";
    await inserirProposta(id, PROPOSTA_DALU);
    const r = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, { ...payload, razao_social: "[TESTE] Perfumaria Ltda", cnpj: "11.444.777/0001-61", condicao_escolhida_id: "cartao_parcelado_periodo" });
    expect(r.status).toBe(200);
    const { rows } = await db.query(`SELECT dados FROM public.gd_contracts WHERE proposal_id = $1`, [id]);
    expect(Number(rows[0].dados.valor_total)).toBe(42000);
    expect(rows[0].dados.valor_setup).toBe(1500);
    expect(rows[0].dados.cronograma_pagamento).toContain("R$ 1.750,00 por mês");
  });

  it("proposta real sem prazo: aceite vale, contrato não sai, a diretoria é avisada do motivo e o cliente não é", async () => {
    const id = "c1111111-0000-4000-8000-000000000006";
    await inserirProposta(id, { ...PROPOSTA_DALU, prospect_name: "Loja Sem Prazo", periodo_plano: null });
    const avisos = [];
    _setEvolutionSenderForTesting(async (p) => { avisos.push(p); return { success: true }; });
    const r = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, { ...payload, razao_social: "Loja Sem Prazo Ltda", cnpj: "00.000.000/0001-91" });
    expect(r.status).toBe(200);
    expect(r.json.contract_id).toBeNull();
    const { rows } = await db.query(
      `SELECT p.status, (SELECT count(*)::int FROM public.gd_contracts c WHERE c.proposal_id = p.id) n, cl.estado_atual
         FROM public.gd_proposals p JOIN public.gd_clientes cl ON cl.proposal_id = p.id WHERE p.id = $1`, [id]);
    expect(rows[0]).toEqual({ status: "aceita", n: 0, estado_atual: "PROPOSTA_ACEITA" });
    expect(avisos).toHaveLength(1);
    expect(avisos[0].text).toContain("contrato NÃO foi gerado");
    expect(avisos[0].text).toContain("prazo do plano");
    expect(avisos.some((a) => String(a.number).includes("900000000"))).toBe(false);
  });

  it("recusa diz o campo e fica no log, sem dado do cliente", async () => {
    const id = "c1111111-0000-4000-8000-000000000007";
    await inserirProposta(id);
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, { ...payload, telefone: "119000000000" });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ error: "TELEFONE_INVALIDO", campo: "telefone" });
    const linhas = log.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(linhas).toContain(`proposta ${id} · 400 TELEFONE_INVALIDO · campo telefone`);
    expect(linhas).not.toContain("119000000000");
    expect(linhas).not.toContain(payload.email_contratante);
  });

  it("proposta vencida não aceita", async () => {
    const id = "c1111111-0000-4000-8000-000000000002";
    await inserirProposta(id, { validade_ate: "2020-01-01T00:00:00Z" });
    const r = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, payload);
    expect(r.status).toBe(410);
    expect(r.json.error).toBe("PROPOSTA_VENCIDA");
  });

  it("Wandinha: link de proposta [TESTE] não envia; ajuste do Caio vira versão 2", async () => {
    const id = "c1111111-0000-4000-8000-000000000003";
    await inserirProposta(id, { prospect_name: "[TESTE] Loja Link" });
    const pool = poolDe(db);

    const envio = await executarEnviarLinkProposta({ cliente: "Loja Link" }, pool);
    expect(envio.sucesso).toBe(true);
    expect(envio.enviado).toBe(false);
    expect(envio.link).toBe(`https://crm.vexoia.com/proposta/${id}`);

    const semContrato = await executarAjustarContrato({ cliente: "Loja Link", ajustes: ["x"] }, pool);
    expect(semContrato.sucesso).toBe(false);

    const ok = await chamar("POST", `/api/gd/public/proposals/${id}/assinar`, { ...payload, razao_social: "[TESTE] Loja Link Ltda" });
    expect(ok.status).toBe(200);

    const aceita = await executarEnviarLinkProposta({ cliente: "Loja Link" }, pool);
    expect(aceita.sucesso).toBe(false);

    const aj = await executarAjustarContrato({ cliente: "Loja Link", ajustes: ["2 postagens por dia no Instagram"] }, pool, { nome: "Caio" });
    expect(aj.sucesso).toBe(true);
    expect(aj.versao).toBe(2);
    expect(aj.pdf).toMatch(/\/api\/gd\/contracts\/.+\/pdf$/);
    const { rows } = await db.query(`SELECT dados FROM public.gd_contracts WHERE proposal_id = $1`, [id]);
    expect(rows[0].dados.ajustes_caio).toEqual(["2 postagens por dia no Instagram"]);
  });

  it("Wandinha: proposta real sem telefone pede o WhatsApp do cliente", async () => {
    const id = "c1111111-0000-4000-8000-000000000004";
    await inserirProposta(id, { prospect_name: "Cliente Real Sem Fone" });
    const r = await executarEnviarLinkProposta({ cliente: "Cliente Real Sem Fone" }, poolDe(db));
    expect(r.sucesso).toBe(false);
    expect(r.erro).toMatch(/WhatsApp/);
  });
});
