// VEX: o agente que monta campanha de disparo no Vexo. SÓ RASCUNHO: nunca dispara, agenda nem retoma. Quem dispara é
// gente, na tela de Campanhas, depois de revisar.
//
// Pela Wandinha, a equipe da GD (Caio, Duda) pede uma campanha para um cliente: "Vex, campanha para a UDI Capas ...".
// O rascunho nasce na EMPRESA DO CLIENTE no Vexo (é dela o chip e a base de leads) e passa pela mesma porta do agente
// (/api/campaign-agent), com o token da própria empresa em CAMPAIGN_AGENT_TOKENS. Assim valem as mesmas travas do
// servidor: só rascunho, só a empresa do token, mesmas validações da tela. Cliente sem empresa ou sem token no Vexo:
// o Vex recusa e diz o que falta (criar token pede o "pode" do Conrado).
//
// Regras de campanha (aprovadas pelo Conrado):
// - a 1ª mensagem é SEMPRE só texto, curta e com gancho, sorteada entre 12 variações. Nada de link, imagem, vídeo,
//   áudio ou anexo nela: ela sai igual para muita gente e mídia em massa queima o chip;
// - o conteúdo vem depois da resposta (passo "after_reply", com waitForReply ligado; sem ele o Vexo manda tudo junto);
// - link vai num passo de link (type "link" + linkUrl), nunca no texto;
// - bastão e chip ficam para quem revisa: o rascunho sai sem chip e sem bastão.
import { parseCampaignAgentTokens } from "../campaign/agentDraft.js";
import { callLlmChatCompletion } from "./llm/client.js";
import { extractJsonFromLlmText } from "./jsonExtractor.js";

export const VEX_LEADS_PADRAO = 50;
export const VEX_LEADS_MAX = 200;
const VARIACOES = 12;

export const normalizarNome = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const compacto = (s) => normalizarNome(s).replace(/ /g, "");

/**
 * Empresa do Vexo de um cliente da GD. 1º gd_clientes.cliente_client_id; senão o nome em leads_clients (nome ou id).
 * Devolve { clientId, nome } ou { erro }. Nunca inventa empresa.
 */
export async function resolverEmpresaDoCliente(pool, nomeCliente) {
  const alvo = compacto(nomeCliente);
  if (!alvo) return { erro: "Diga para qual cliente é a campanha." };
  const casa = (nome) => {
    const c = compacto(nome);
    return c && (c === alvo || c.startsWith(alvo) || alvo.startsWith(c));
  };
  try {
    const { rows } = await pool.query(
      "SELECT nome, cliente_client_id FROM public.gd_clientes WHERE cliente_client_id IS NOT NULL AND cliente_client_id <> ''"
    );
    const achados = rows.filter((r) => casa(r.nome));
    if (achados.length === 1) return { clientId: achados[0].cliente_client_id, nome: achados[0].nome };
  } catch {
    // tabela da GD ausente: segue pelo nome da empresa
  }
  const { rows: empresas } = await pool.query("SELECT id, name FROM public.leads_clients");
  const achadas = empresas.filter((e) => casa(e.name) || casa(e.id));
  if (achadas.length === 1) return { clientId: achadas[0].id, nome: achadas[0].name };
  if (achadas.length > 1) {
    return { erro: `Achei mais de uma empresa para "${nomeCliente}": ${achadas.map((e) => e.name).join(", ")}. Qual delas?` };
  }
  return { erro: `"${nomeCliente}" não tem empresa no Vexo. Sem empresa não tem chip nem base para a campanha.` };
}

export function tokenDaEmpresa(clientId, env = process.env) {
  return parseCampaignAgentTokens(env).find((p) => p.clientId === clientId)?.token || null;
}

// ---------- trava do passo 1 ----------
const CHAVES_MIDIA = ["image", "imageUrl", "video", "videoUrl", "audio", "audioUrl", "document", "documentUrl", "media", "mediaUrl", "mediaId", "file", "fileUrl", "attachment", "attachments", "linkUrl", "url"];
const TEM_LINK = /https?:\/\/|www\.|wa\.me\//i;

/** Problema (texto) se algo além de texto sai antes da resposta do lead; null se está limpo. */
export function conferirPasso1(sequencia, opcoes = {}) {
  const passos = (sequencia || []).filter((p) => p && p.enabled !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!passos.length) return "sequência vazia";
  // Sem waitForReply o Vexo manda todos os passos de uma vez (getCampaignStepPlan): tudo conta como antes da resposta.
  const ate = opcoes?.waitForReply === true ? passos.findIndex((p, i) => i > 0 && p.triggerMode === "after_reply") : -1;
  for (const p of ate === -1 ? passos : passos.slice(0, ate)) {
    const onde = `passo ${p.order ?? "?"}`;
    if (p.type !== "text") return `${onde} é "${p.type}" (só texto antes da resposta)`;
    const chave = CHAVES_MIDIA.find((k) => (Array.isArray(p[k]) ? p[k].length > 0 : !!p[k]));
    if (chave) return `${onde} leva ${chave}`;
    if ((p.buttons || []).some((b) => b?.url || b?.link)) return `${onde} tem botão com link`;
    if ([p.text, ...(p.textVariants || [])].some((t) => TEM_LINK.test(String(t || "")))) return `${onde} tem link no texto`;
  }
  return null;
}

// ---------- sequência ----------
// Formatos (Vex dentro do Vexo, 05/12/2026): "conversa" (abertura + conteúdo depois da resposta), "pergunta"
// (abertura com 1 Sim / 2 Não: Sim abre o conteúdo, Não encerra só esta campanha) e "convite" (abertura + uma frase e o
// link da página). Em todos a abertura é só texto.
export const VEX_FORMATOS = ["conversa", "pergunta", "convite"];
export const OPCOES_PERGUNTA = "\n\n1. Sim\n2. Não";

export function montarSequencia({ abertura, variacoes = [], porta = [], link = null, formato = "conversa" }) {
  const pergunta = formato === "pergunta";
  const comOpcoes = (t) => (pergunta ? `${String(t).trim()}${OPCOES_PERGUNTA}` : t);
  const seq = [{ id: "vex-abertura", order: 1, enabled: true, triggerMode: "immediate", delayAfterSeconds: 5, buttons: [], image: null, type: "text", text: comOpcoes(abertura), textVariants: variacoes.map(comOpcoes) }];
  if (pergunta) {
    seq[0].reply = {
      options: [
        { id: "vex-sim", number: 1, label: "Sim", aliases: ["quero", "pode", "claro"], goTo: "vex-porta-1", end: null },
        { id: "vex-nao", number: 2, label: "Não", aliases: ["nao", "agora não", "agora nao"], goTo: null, end: "close" },
      ],
      timeout: null,
    };
  }
  porta.forEach((texto, i) => {
    seq.push({ id: `vex-porta-${i + 1}`, order: seq.length + 1, enabled: true, triggerMode: i === 0 ? "after_reply" : "with_previous", delayAfterSeconds: 3, buttons: [], image: null, type: "text", text: texto, textVariants: [] });
  });
  if (link) {
    seq.push({ id: "vex-link", order: seq.length + 1, enabled: true, triggerMode: porta.length ? "with_previous" : "after_reply", delayAfterSeconds: 3, buttons: [], image: null, type: "link", text: "", linkUrl: link, textVariants: [] });
  }
  return seq;
}

export function opcoesDeDisparo() {
  return {
    batching: { size: 5, enabled: true, maxPerDay: 30, intervalHours: 1 },
    batchSize: 5, aiAssisted: false, replyAgent: "passos", waitForReply: true,
    handoffEnabled: false, handoffChipId: null, handoffChipIds: [], dispatchChipIds: [], evolutionInstanceId: null,
    minWaitSeconds: 15, maxWaitSeconds: 45, leadDelaySeconds: 120, templateStrategy: "ai_variations", templateVariantCount: VARIACOES,
    stopOnStepFailure: true, batchIntervalHours: 1, maxRepetitionsPerTemplate: 5,
  };
}

// ---------- textos ----------
const PROIBIDO = /assistente|sou (uma|a) ia|intelig[eê]ncia artificial|rob[oô]|—/i;

const REGRA_ABERTURA = {
  conversa: `- "abertura": a primeira mensagem. Curta (até 160 caracteres), com um gancho que dê vontade de responder. SÓ TEXTO: sem link, sem citar foto, vídeo ou anexo. Não despeja a oferta: ela vem depois da resposta.`,
  pergunta: `- "abertura": a primeira mensagem, uma PERGUNTA de sim ou não, curta (até 140 caracteres), que convide a pessoa a querer saber mais. SÓ TEXTO: sem link, sem citar foto, vídeo ou anexo. Não escreva as opções 1 e 2: o sistema coloca "1. Sim / 2. Não" embaixo.`,
  convite: `- "abertura": a primeira mensagem, um convite curto (até 160 caracteres) com gancho, que dê vontade de responder. SÓ TEXTO: sem link, sem citar foto, vídeo ou anexo.`,
};
const REGRA_PORTA = {
  conversa: (temLink) => `- "porta": de 1 a 3 mensagens curtas que saem logo depois que a pessoa responder, com o conteúdo e a oferta, fechando com uma pergunta simples.${temLink ? " O link vai sozinho logo depois da porta: a porta prepara o link e não o escreve." : ""}`,
  pergunta: (temLink) => `- "porta": de 1 a 3 mensagens curtas que saem quando a pessoa responde SIM, com o conteúdo e a oferta, fechando com uma pergunta simples.${temLink ? " O link vai sozinho logo depois da porta: a porta prepara o link e não o escreve." : ""}`,
  convite: () => `- "porta": UMA mensagem curta que sai depois que a pessoa responder e prepara o link da página, que vai sozinho logo em seguida (não escreva o link).`,
};

export async function escreverTextos({ cliente, objetivo, oferta, publico, observacoes, temLink, formato = "conversa" }, llm = callLlmChatCompletion) {
  const fmt = VEX_FORMATOS.includes(formato) ? formato : "conversa";
  const sistema = `Você é o Vex e escreve campanhas de WhatsApp para pequenas empresas brasileiras.
Escreva como uma pessoa comum no celular: curto, natural, sem cara de propaganda e sem frase pronta. Português do Brasil. Sem travessão. No máximo 1 emoji por mensagem. Nunca diga que é assistente, robô ou IA.
REGRAS FIXAS:
${REGRA_ABERTURA[fmt]}
- "variacoes": ${VARIACOES - 1} outras aberturas, mesmo sentido, jeitos diferentes.
${REGRA_PORTA[fmt](temLink)}
- "resumo": uma frase dizendo o que a campanha manda e o que vem depois.
Responda só JSON: {"abertura":"...","variacoes":["..."],"porta":["..."],"resumo":"..."}`;
  const pedido = [
    `Cliente: ${cliente}`,
    objetivo ? `Objetivo: ${objetivo}` : "",
    oferta ? `Oferta ou conteúdo: ${oferta}` : "",
    publico ? `Para quem: ${publico}` : "",
    observacoes ? `Pedido da equipe: ${observacoes}` : "",
  ].filter(Boolean).join("\n");
  let ultimoMotivo = "";
  for (let tentativa = 0; tentativa < 3; tentativa += 1) {
    let r;
    try {
      const bruto = await llm({ temperature: 0.7, max_tokens: 2000, messages: [{ role: "system", content: sistema }, { role: "user", content: pedido }], contexto: { origem: "vex_campanha" } });
      r = extractJsonFromLlmText(bruto);
    } catch (e) {
      ultimoMotivo = e?.message || "falha da IA";
      continue;
    }
    const limpa = (t) => String(t || "").trim();
    const aberturas = [...new Set([limpa(r?.abertura), ...(Array.isArray(r?.variacoes) ? r.variacoes.map(limpa) : [])].filter(Boolean))];
    const porta = (Array.isArray(r?.porta) ? r.porta.map(limpa) : []).filter(Boolean).slice(0, fmt === "convite" ? 1 : 3);
    const ruim = [...aberturas, ...porta].find((t) => PROIBIDO.test(t) || TEM_LINK.test(t) || t.length > 500)
      || aberturas.find((t) => t.length > 200);
    if (aberturas.length < 9 || !porta.length || ruim !== undefined) {
      ultimoMotivo = ruim ? `texto recusado: ${ruim.slice(0, 80)}` : `${aberturas.length} aberturas, ${porta.length} na porta`;
      continue;
    }
    return { abertura: aberturas[0], variacoes: aberturas.slice(1, VARIACOES), porta, resumo: limpa(r?.resumo) };
  }
  throw new Error(`o Vex não conseguiu escrever a campanha (${ultimoMotivo})`);
}

// ---------- porta do agente (mesmo servidor) ----------
function baseDaPorta(env) {
  return `http://127.0.0.1:${env.PORT || 3001}`;
}
async function chamarPorta({ env, fetchImpl, token, metodo, caminho, corpo }) {
  const r = await fetchImpl(`${baseDaPorta(env)}${caminho}`, {
    method: metodo,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const texto = await r.text();
  let j = null;
  try { j = JSON.parse(texto); } catch { /* corpo não JSON */ }
  return { ok: r.ok, status: r.status, j, erro: j?.error?.message || texto.slice(0, 200) };
}

async function acharPlanilha(pool, clientId, nome) {
  const { rows } = await pool.query(
    `SELECT id, source_name, imported_rows FROM public.lead_imports
      WHERE client_id = $1 AND source_name ILIKE $2 ORDER BY created_at DESC LIMIT 5`,
    [clientId, `%${String(nome).trim()}%`]
  );
  return rows;
}

/**
 * Monta o rascunho. args (da Wandinha): cliente, objetivo, oferta, publico_tag | publico_planilha, quantidade, link,
 * observacoes, nome_campanha. Devolve { ok, ... } ou { ok:false, erro }. Nunca dispara.
 */
export async function criarRascunhoVex(args = {}, { pool, env = process.env, fetchImpl = globalThis.fetch, llm = callLlmChatCompletion, pedidoPor = null } = {}) {
  const falha = (erro) => ({ ok: false, erro });
  const empresa = await resolverEmpresaDoCliente(pool, args.cliente);
  if (empresa.erro) return falha(empresa.erro);
  const token = tokenDaEmpresa(empresa.clientId, env);
  if (!token) return falha(`A empresa ${empresa.nome} (${empresa.clientId}) ainda não tem token do agente de campanha no Vexo. Criar o token pede o "pode" do Conrado.`);

  const link = String(args.link || "").trim() || null;
  if (link && !/^https?:\/\/\S+$/i.test(link)) return falha(`O link "${link}" não parece um endereço completo (precisa começar com https://).`);

  // Público: planilha que já existe, ou um lote novo tirado de uma tag.
  let importId = null;
  let leads = 0;
  let origemTexto = "";
  if (args.publico_planilha) {
    const achadas = await acharPlanilha(pool, empresa.clientId, args.publico_planilha);
    if (!achadas.length) return falha(`Não achei planilha "${args.publico_planilha}" na ${empresa.nome}.`);
    if (achadas.length > 1 && !achadas.some((p) => normalizarNome(p.source_name) === normalizarNome(args.publico_planilha))) {
      return falha(`Achei mais de uma planilha: ${achadas.map((p) => p.source_name).join("; ")}. Qual delas?`);
    }
    const escolhida = achadas.find((p) => normalizarNome(p.source_name) === normalizarNome(args.publico_planilha)) || achadas[0];
    importId = escolhida.id;
    leads = Number(escolhida.imported_rows || 0);
    origemTexto = `planilha "${escolhida.source_name}"`;
  } else if (args.publico_tag) {
    const tamanho = Math.min(Math.max(parseInt(args.quantidade, 10) || VEX_LEADS_PADRAO, 1), VEX_LEADS_MAX);
    const lote = await chamarPorta({
      env, fetchImpl, token, metodo: "POST", caminho: "/api/campaign-agent/lead-batches",
      corpo: { clientId: empresa.clientId, origem: { tipo: "tag", tag: String(args.publico_tag).trim() }, tamanho, quantidade: 1, nomeBase: `Vex · ${String(args.publico_tag).trim()}` },
    });
    if (!lote.ok) return falha(`Não consegui separar os leads da tag "${args.publico_tag}": ${lote.erro}`);
    const planilha = lote.j?.planilhas?.[0];
    if (!planilha?.id) return falha(`A tag "${args.publico_tag}" não tem lead disponível na ${empresa.nome}.`);
    importId = planilha.id;
    leads = Number(planilha.leads || 0);
    origemTexto = `tag "${args.publico_tag}" (${leads} leads separados na planilha "${planilha.nome}")`;
  } else {
    return falha("Diga o público: uma tag (ex.: tag Clientes) ou o nome de uma planilha da empresa.");
  }

  let textos;
  try {
    textos = await escreverTextos({ cliente: empresa.nome, objetivo: args.objetivo, oferta: args.oferta, publico: origemTexto, observacoes: args.observacoes, temLink: !!link }, llm);
  } catch (e) {
    return falha(e.message);
  }
  const sequence = montarSequencia({ ...textos, link });
  const dispatchOptions = opcoesDeDisparo();
  const problema = conferirPasso1(sequence, dispatchOptions);
  if (problema) return falha(`Recusei o rascunho: ${problema}. A primeira mensagem tem que ser só texto.`);

  const dia = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
  const nome = String(args.nome_campanha || "").trim().slice(0, 100) || `Vex · ${empresa.nome} · ${dia}`;
  const draft = await chamarPorta({
    env, fetchImpl, token, metodo: "POST", caminho: "/api/campaign-agent/drafts",
    corpo: {
      clientId: empresa.clientId, name: nome, importId, mode: "disparo", limitPerRun: 5,
      analyticsMeta: { message: null, sequence, segmentation: { filters: [] }, dispatchOptions, vex: { pedidoPor: pedidoPor || null, resumo: textos.resumo } },
    },
  });
  if (!draft.ok) return falha(`O Vexo recusou o rascunho: ${draft.erro}`);
  const id = draft.j?.item?.id || draft.j?.campaign?.id || draft.j?.id || null;
  return {
    ok: true,
    rascunho: { id, nome, empresa: empresa.nome, clientId: empresa.clientId },
    leads,
    publico: origemTexto,
    abertura: textos.abertura,
    porta: textos.porta,
    link,
    aviso: "Ficou como RASCUNHO, sem chip e sem disparo. Revise na tela de Campanhas da empresa do cliente, escolha o chip e dispare.",
  };
}

// ---------- Vex dentro do Vexo (tela "Criar campanha com o Vex", 05/12/2026) ----------
/**
 * Escreve a campanha para a tela. Só devolve textos e a sequência: quem cria o rascunho é a própria tela, pelas mesmas
 * rotas de sempre (separar lote, criar campanha). Nunca grava nada e nunca dispara.
 * Devolve { ok, analyticsMeta, abertura, variacoes, porta, resumo } ou { ok:false, erro }.
 */
export async function escreverCampanhaVex({ empresa, oferta, link, formato, publico, pedidoPor = null }, { llm = callLlmChatCompletion } = {}) {
  const falha = (erro) => ({ ok: false, erro });
  const textoOferta = String(oferta || "").trim();
  if (textoOferta.length < 10) return falha("Conte em poucas palavras o que você vende (pelo menos uma frase).");
  if (textoOferta.length > 2000) return falha("A descrição passou de 2000 caracteres. Resuma o essencial.");
  const fmt = VEX_FORMATOS.includes(formato) ? formato : "conversa";
  const url = String(link || "").trim() || null;
  if (url && !/^https?:\/\/\S+\.\S+$/i.test(url)) return falha(`O link "${url}" não parece um endereço completo (precisa começar com https://).`);
  if (fmt === "convite" && !url) return falha("O formato Convite para a página precisa do link da página.");

  let textos;
  try {
    textos = await escreverTextos({ cliente: empresa || "a empresa", oferta: textoOferta, publico, temLink: !!url, formato: fmt }, llm);
  } catch (e) {
    return falha(e.message);
  }
  const sequence = montarSequencia({ ...textos, link: url, formato: fmt });
  const dispatchOptions = opcoesDeDisparo();
  const problema = conferirPasso1(sequence, dispatchOptions);
  if (problema) return falha(`Recusei a campanha: ${problema}. A primeira mensagem tem que ser só texto.`);
  return {
    ok: true,
    analyticsMeta: {
      message: null,
      sequence,
      segmentation: { filters: [] },
      dispatchOptions,
      vex: { origem: "crm", formato: fmt, pedidoPor: pedidoPor || null, resumo: textos.resumo, em: new Date().toISOString() },
    },
    abertura: sequence[0].text,
    variacoes: textos.variacoes.length,
    porta: textos.porta,
    link: url,
    resumo: textos.resumo,
  };
}
