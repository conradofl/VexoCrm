// VEX CRIADOR: a conversa livre que monta campanhas dentro do Vexo (06/12/2026, pedido do Conrado).
//
// "Quero um criador igual eu faço no chat: jogo as imagens que o cliente quer usar, links, vídeo e áudio, coloco a
// ideia e peço para montar variações para teste, uma campanha ou outra coisa criativa." Nada de passo a passo com
// seleção: a pessoa conversa, o Vex propõe UMA ou VÁRIAS campanhas (teste A/B/C), com pergunta e opções, ramos,
// lembrete, passagem de bastão, o que a ideia pedir, e a pessoa continua conversando para ajustar.
//
// O Vex só PROPÕE. Cada campanha proposta já passa aqui pelas mesmas validações do POST /api/campaigns (normalize +
// validate + trava do passo 1); a tela cria o rascunho pelas rotas de sempre e a pessoa dispara na Jornada.
// Os arquivos (imagem, vídeo, áudio) ficam na tela: aqui chegam só nome, tipo e tamanho, e a campanha diz em que passo
// cada um entra (anexosPorPasso). Nunca grava nada e nunca dispara.
import { callLlmChatCompletion } from "./llm/client.js";
import { extractJsonFromLlmText } from "./jsonExtractor.js";
import { conferirPasso1, opcoesDeDisparo } from "./vexCampanha.js";
import { normalizeCampaignAnalyticsMeta, validateCampaignAnalyticsMeta } from "../campaign-outbound.js";
import { validateLeadInterval } from "../campaign/leadInterval.js";

export const VEX_MAX_CAMPANHAS = 5;
export const VEX_MAX_MENSAGENS = 24;
const TENTATIVAS = 3;
const PLACEHOLDER = {
  imagem: "data:image/png;base64,iVBORw0KGgo=",
  video: "data:video/mp4;base64,AAAAIGZ0eXA=",
  audio: "data:audio/ogg;base64,T2dnUwACAAAAAAAAAAA=",
};
const TIPOS_ANEXO = ["imagem", "video", "audio"];
const QUANDO = { inicio: "immediate", apos_resposta: "after_reply", junto: "with_previous" };
const FIM = { encerra: "close", bastao: "handoff" };
const DEPOIS = { espera: "wait", bastao: "handoff", encerra: "close" };
const PROIBIDO = /sou (uma|a) ia|intelig[eê]ncia artificial|sou um rob[oô]|assistente virtual/i;

// REGRAS DE ESCRITA (08/12/2026, aprovadas pelo Conrado: "aprovado o volume e os memes, pode colocar no Vex").
// Versão para campanha de WhatsApp das skills /storytelling, /ganchos-virais, /simplificar e /escrita-anti-ia
// (~/.claude/skills; mesma base de solo-marketing/equipe/escrita.mjs). SEM /voz-dna: a campanha fala na voz de cada
// empresa cliente, nunca na do Conrado.
export const ESCRITA_VEX = `COMO ESCREVER (vale para toda mensagem):
VOZ: a da empresa "{{empresa}}" falando com o cliente dela, de igual para igual. Não é a voz de agência nem de vendedor de anúncio.
ESTRUTURA DA CONVERSA: a abertura é o gancho (abre uma dúvida que a pessoa quer fechar respondendo); depois da resposta vem a tensão (a dor numa cena concreta: hora, lugar, número, o que o cliente faz hoje) e a virada (o jeito novo, mostrado com o material, dando crédito ao jeito antigo antes do "mas"); o final fecha a dúvida da abertura e pede UMA ação simples. Comece pela cena, não pela lição. Uma história por campanha. A oferta vem depois da virada, não antes.
GANCHO DA ABERTURA: curto e específico. Use um destes mecanismos e varie entre as 12 aberturas e entre as campanhas de um teste: pergunta de dinheiro ou de tempo ("quanto você perde quando..."), cena com hora ("sábado de manhã, loja cheia"), contrário ("todo mundo faz X, a gente parou"), identificação ("se você é do tipo que..."), bastidor ("ninguém conta isso, mas..."), novidade concreta ("chegou o modelo que você pediu"). Nunca prometa o que a campanha não entrega. Nada de "olá", apresentação da empresa ou "tudo bem?" sozinho como gancho.
SIMPLES: uma ideia por frase, até 15 palavras, palavra comum (usar, não utilizar; cliente, não lead; conversa, não interação), voz ativa, número em algarismo (3 clientes, R$ 150, 7h). Termo técnico (automação, CRM, funil, prompt, agentes) sai ou vira o que acontece de verdade. Corte "na verdade", "basicamente", "é importante destacar que".
SEM CARA DE IA: proibido "não é X, é Y", trinca de adjetivos, "O resultado? ...", "E o melhor?", "Imagine só", "Já parou para pensar", "Em suma", "Em resumo", frase de efeito solta no fim, elogio ao leitor, e as palavras mergulhar, jornada, potencializar, alavancar, impulsionar, desbloquear, elevar, robusto, crucial, essencial, fundamental, inovador, revolucionar, transformador, divisor de águas, sinergia, ecossistema, no cenário atual, no mundo de hoje, cada vez mais, vale ressaltar, vale destacar, nesse sentido, sem dúvida, "o poder de". Sem travessão e sem underline (troque por ponto, vírgula ou dois pontos). No máximo 1 emoji por mensagem, nunca como marcador.
NUNCA invente número, cliente, depoimento ou resultado: só use o que a pessoa contou.`;

// Revisor automático: só recusa quando a cara de IA é clara (travessão, ou 2 ou mais marcas na mesma campanha), para
// não travar a criação. A recusa volta para a IA reescrever, como as outras regras.
const MARCAS_DE_IA = [
  [/\bn[ãa]o [ée] (s[óo] )?[^.!?\n]{1,40}, [ée] /i, "\"não é X, é Y\""],
  [/\bo resultado\?/i, "\"O resultado?\""],
  [/\be o melhor\?/i, "\"E o melhor?\""],
  [/\bimagine s[óo](?![a-zà-ú])/i, "\"Imagine só\""], // \b não serve depois de letra acentuada
  [/j[áa] parou para pensar/i, "\"Já parou para pensar\""],
  [/\bem (suma|resumo)\b/i, "\"Em suma/Em resumo\""],
  [/\b(mergulh\w*|jornada|potencializ\w*|alavanc\w*|impulsion\w*|desbloque\w*|robust[oa]s?|crucial|inovador\w*|revolucion\w*|transformador\w*|divisor de [áa]guas|sinergia|ecossistema)\b/i, "palavra de IA"],
  [/no cen[áa]rio atual|no mundo de hoje|vale (ressaltar|destacar)|nesse sentido|o poder d[eao]/i, "expressão de IA"],
];
export function marcasDeIa(textos) {
  const achadas = [];
  for (const t of textos) {
    if (!t) continue;
    if (/[—–_]/.test(t)) achadas.push("travessão ou underline");
    for (const [re, nome] of MARCAS_DE_IA) {
      const m = t.match(re);
      if (m) achadas.push(nome === "palavra de IA" || nome === "expressão de IA" ? `${nome} ("${m[0]}")` : nome);
    }
  }
  return [...new Set(achadas)];
}
const TEM_LINK = /https?:\/\/|www\.|wa\.me\//i;

const limpa = (t, max = 1500) => String(t ?? "").trim().slice(0, max);

export function sistemaDoVex({ empresa, chips = [], anexos = [] }) {
  const listaChips = chips.length
    ? chips.map((c) => `- ${c.id}: ${c.name}`).join("\n")
    : "(a empresa não tem chip cadastrado: sem bastão)";
  const listaAnexos = anexos.length
    ? anexos.map((a) => `- ${a.id}: ${a.tipo} "${a.nome}"${a.descricao ? ` (${a.descricao})` : ""}`).join("\n")
    : "(nenhum arquivo enviado ainda)";
  return `Você é o Vex, o criador de campanhas de WhatsApp do Vexo, e está conversando com quem monta as campanhas da empresa "${empresa}".
Você é criativo de verdade: lê a ideia, o material e o público e propõe a campanha que melhor vende. Pode propor UMA campanha, VÁRIAS para teste A/B/C (cada uma com um ângulo diferente: gancho, oferta, formato, ordem do material), campanhas com pergunta e opções, ramos por resposta, lembrete para quem não respondeu, passagem de bastão para outro chip. Faça o que a pessoa pedir; se ela não disser, escolha você e explique em uma frase por quê. Se faltar algo essencial (o que vende, por exemplo), pergunte em vez de inventar.

Escreva como gente no celular: curto, natural, português do Brasil. Nunca diga que é IA, robô ou assistente.

${ESCRITA_VEX.replace("{{empresa}}", empresa)}

REGRAS QUE NÃO MUDAM (o WhatsApp bloqueia chip que desrespeita):
1. A primeira mensagem (passo 1, "quando":"inicio") é SÓ TEXTO, curta (até 200 caracteres), com gancho. Sem link, sem foto, sem vídeo, sem áudio. Ela leva "variacoes": 11 jeitos diferentes de dizer a mesma coisa (sai uma por pessoa).
2. Mídia e link só depois que a pessoa responder: o primeiro passo depois da abertura é "apos_resposta"; os seguintes do mesmo trecho são "junto".
3. Link vai num passo "tipo":"link" com "link", nunca escrito no texto.
4. Foto, vídeo e áudio usam os arquivos enviados, pelo id em "anexo". Não invente arquivo. Foto e vídeo podem ter "texto" (legenda curta).
5. Pergunta com opções: o passo leva "opcoes" ([{"numero":1,"rotulo":"Sim","vai_para":"id do passo"}, {"numero":2,"rotulo":"Não","fim":"encerra"}]). "vai_para" aponta para um passo "apos_resposta" que vem DEPOIS. "fim" pode ser "encerra" ou "bastao". Não escreva as opções no texto: o sistema escreve "1. Sim / 2. Não" embaixo. Pelo menos uma opção tem "vai_para".
6. "depois" no primeiro passo de um trecho diz o que acontece quando o trecho termina: "espera" (aguarda nova resposta), "bastao" (passa para o chip fechador) ou "encerra".
7. Lembrete para quem não respondeu: no passo que pergunta, "sem_resposta": {"dias": 1 a 6, "vai_para": "id do passo"} (o passo do lembrete é "apos_resposta").
8. Bastão: "bastao": {"chip_ids": [ids da lista], "ponte": "frase que o chip de disparo manda antes de passar", "abertura": "primeira mensagem do chip que assume"}. Só use chips da lista. Para dividir entre vários atendentes, ponha vários chips: o sistema alterna.
9. Ids dos passos: curtos, sem espaço (ex.: "abre", "oferta", "foto1", "lembrete").

Chips da empresa (para bastão):
${listaChips}

Arquivos que a pessoa enviou:
${listaAnexos}

RESPONDA SÓ JSON, neste formato:
{"resposta":"o que você diz para a pessoa (curto, explica o que montou e por quê, ou pergunta o que falta)",
 "campanhas":[{"nome":"nome curto","rotulo":"A" ou null,"ideia":"o ângulo desta campanha em uma frase",
   "passos":[{"id":"abre","tipo":"texto","quando":"inicio","texto":"...","variacoes":["..."],"opcoes":[...],"sem_resposta":{...},"depois":"espera"},
             {"id":"foto1","tipo":"imagem","quando":"apos_resposta","anexo":"a1","texto":"legenda"},
             {"id":"site","tipo":"link","quando":"junto","link":"https://...","texto":"chamada curta"}],
   "bastao":null}]}
Quando só estiver perguntando ou conversando, mande "campanhas": []. Quando a pessoa pedir ajuste, devolva a campanha inteira já ajustada (não só o pedaço). No máximo ${VEX_MAX_CAMPANHAS} campanhas.`;
}

function opcoesComTexto(texto, opcoes) {
  const t = String(texto || "").trim();
  if (!opcoes.length || /\n\s*1[.)]/.test(t)) return t;
  return `${t}\n\n${opcoes.map((o) => `${o.number}. ${o.label}`).join("\n")}`;
}

/**
 * Converte uma campanha do Vex para o formato do Vexo e confere com as mesmas regras da tela.
 * Devolve { ok, campanha } ou { ok:false, erro } (o erro volta para a IA corrigir).
 */
export function converterCampanha(bruta, { anexos = [], chips = [] } = {}) {
  const nome = limpa(bruta?.nome, 80) || "Campanha do Vex";
  const passosBrutos = Array.isArray(bruta?.passos) ? bruta.passos.slice(0, 20) : [];
  if (!passosBrutos.length) return { ok: false, erro: `"${nome}" veio sem passos.` };
  const porId = new Map(anexos.map((a) => [a.id, a]));
  const chipsValidos = new Set(chips.map((c) => String(c.id)));
  const anexosPorPasso = {};
  const avisos = [];
  const usados = new Set();

  const sequence = passosBrutos.map((p, i) => {
    let id = limpa(p?.id, 40).replace(/[^a-zA-Z0-9_-]/g, "") || `p${i + 1}`;
    while (usados.has(id)) id = `${id}x`;
    usados.add(id);
    const tipoBruto = String(p?.tipo || "texto").toLowerCase();
    const tipo = ["texto", "imagem", "video", "audio", "link"].includes(tipoBruto) ? tipoBruto : "texto";
    const triggerMode = i === 0 ? "immediate" : QUANDO[p?.quando] || "with_previous";
    const opcoes = (Array.isArray(p?.opcoes) ? p.opcoes : []).slice(0, 6).map((o, k) => ({
      id: `${id}-op${k + 1}`,
      number: Number.parseInt(o?.numero, 10) || k + 1,
      label: limpa(o?.rotulo, 40),
      aliases: [],
      goTo: limpa(o?.vai_para, 40) || null,
      end: FIM[o?.fim] || null,
    }));
    const passo = {
      id,
      order: i + 1,
      enabled: true,
      triggerMode,
      delayAfterSeconds: 3,
      buttons: [],
      image: null,
      type: "text",
      text: "",
      textVariants: [],
    };
    if (tipo === "link") {
      passo.type = "link";
      passo.linkUrl = limpa(p?.link, 500);
      passo.text = limpa(p?.texto, 300);
    } else if (tipo === "imagem" || tipo === "video" || tipo === "audio") {
      const anexo = porId.get(String(p?.anexo || ""));
      if (!anexo || (tipo === "audio") !== (anexo.tipo === "audio")) {
        // arquivo inexistente ou de outro tipo: a IA corrige
        passo.__erro = `o passo "${id}" usa o arquivo "${p?.anexo || ""}", que não existe ou não é ${tipo}`;
      } else {
        anexosPorPasso[id] = anexo.id;
        if (anexo.tipo === "audio") {
          passo.type = "audio";
          passo.audio = { name: anexo.nome, type: "audio/ogg", size: 1, dataUrl: PLACEHOLDER.audio };
        } else {
          passo.type = "image";
          passo.image = { name: anexo.nome, type: anexo.tipo === "video" ? "video/mp4" : "image/png", size: 1, dataUrl: PLACEHOLDER[anexo.tipo] };
          passo.text = limpa(p?.texto, 600);
        }
      }
    } else {
      passo.text = limpa(p?.texto, 1200);
      if (i === 0) passo.textVariants = (Array.isArray(p?.variacoes) ? p.variacoes : []).map((v) => limpa(v, 300)).filter(Boolean).slice(0, 11);
    }
    if (opcoes.length) {
      passo.reply = {
        options: opcoes,
        timeout:
          p?.sem_resposta && (p.sem_resposta.vai_para || p.sem_resposta.fim)
            ? { days: Math.min(Math.max(Number.parseInt(p.sem_resposta.dias, 10) || 3, 1), 6), goTo: limpa(p.sem_resposta.vai_para, 40) || null, end: FIM[p.sem_resposta.fim] || null }
            : null,
      };
      if (passo.type === "text") {
        passo.text = opcoesComTexto(passo.text, opcoes);
        passo.textVariants = passo.textVariants.map((v) => opcoesComTexto(v, opcoes));
      }
    }
    if (DEPOIS[p?.depois]) passo.then = DEPOIS[p.depois];
    return passo;
  });

  const erroAnexo = sequence.find((s) => s.__erro)?.__erro;
  if (erroAnexo) return { ok: false, erro: `${nome}: ${erroAnexo}.` };
  const textosRuins = sequence.flatMap((s) => [s.text, ...(s.textVariants || [])]).find((t) => t && PROIBIDO.test(t));
  if (textosRuins) return { ok: false, erro: `${nome}: texto se apresenta como IA ("${textosRuins.slice(0, 60)}").` };
  const marcas = marcasDeIa(sequence.flatMap((s) => [s.text, ...(s.textVariants || [])]));
  if (marcas.includes("travessão ou underline") || marcas.length >= 2) {
    return { ok: false, erro: `${nome}: texto com cara de IA (${marcas.join(", ")}). Reescreva do jeito simples, sem travessão.` };
  }
  if (sequence.some((s) => s.type === "text" && TEM_LINK.test(s.text))) return { ok: false, erro: `${nome}: link escrito no texto; use um passo tipo link.` };

  // Bastão: só com chip da lista. Pediram bastão sem chip válido: tira o bastão e avisa (a pessoa escolhe na Jornada).
  const bastao = bruta?.bastao && typeof bruta.bastao === "object" ? bruta.bastao : null;
  const chipIds = (Array.isArray(bastao?.chip_ids) ? bastao.chip_ids : []).map(String).filter((id) => chipsValidos.has(id));
  const pedeBastao = Boolean(bastao) || sequence.some((s) => s.then === "handoff" || s.reply?.options?.some((o) => o.end === "handoff"));
  const dispatchOptions = opcoesDeDisparo();
  if (pedeBastao && chipIds.length) {
    Object.assign(dispatchOptions, {
      handoffEnabled: true,
      handoffChipIds: chipIds,
      handoffChipId: chipIds[0],
      ...(limpa(bastao?.ponte, 300) ? { handoffBridgingText: limpa(bastao.ponte, 300) } : {}),
      ...(limpa(bastao?.abertura, 400) ? { handoffOpenerText: limpa(bastao.abertura, 400) } : {}),
    });
  } else if (pedeBastao) {
    avisos.push("O bastão ficou sem chip: escolha quem assume na Jornada antes de disparar.");
  }

  const analyticsMeta = {
    message: null,
    sequence,
    segmentation: { filters: [] },
    dispatchOptions,
    vex: { origem: "crm", criador: "conversa", rotulo: limpa(bruta?.rotulo, 4) || null, ideia: limpa(bruta?.ideia, 300) || null },
  };
  const validacao = validateCampaignAnalyticsMeta(analyticsMeta);
  if (!validacao.valid) return { ok: false, erro: `${nome}: ${validacao.message}` };
  const passo1 = conferirPasso1(validacao.analyticsMeta.sequence, dispatchOptions);
  if (passo1) return { ok: false, erro: `${nome}: ${passo1}. A primeira mensagem tem que ser só texto.` };
  const intervalo = validateLeadInterval(dispatchOptions);
  if (intervalo) return { ok: false, erro: `${nome}: ${intervalo}` };

  // Sai sem os arquivos de mentira: a tela põe os de verdade pelo anexosPorPasso.
  const limpo = normalizeCampaignAnalyticsMeta(analyticsMeta);
  for (const s of limpo.sequence) {
    if (anexosPorPasso[s.id]) {
      if (s.image) s.image = { ...s.image, dataUrl: "" };
      if (s.audio) s.audio = { ...s.audio, dataUrl: "" };
    }
  }
  return {
    ok: true,
    campanha: { nome, rotulo: analyticsMeta.vex.rotulo, ideia: analyticsMeta.vex.ideia, analyticsMeta: { ...limpo, vex: analyticsMeta.vex }, anexosPorPasso, avisos },
  };
}

function limparMensagens(mensagens) {
  return (Array.isArray(mensagens) ? mensagens : [])
    .slice(-VEX_MAX_MENSAGENS)
    .map((m) => {
      const autor = m?.autor === "vex" ? "assistant" : "user";
      let content = limpa(m?.texto, 4000);
      // A proposta anterior vai junto para a IA ajustar a partir dela.
      if (autor === "assistant" && Array.isArray(m?.proposta) && m.proposta.length) {
        content += `\n\n[campanhas que você propôs nesta mensagem]\n${JSON.stringify(m.proposta).slice(0, 12000)}`;
      }
      return { role: autor, content };
    })
    .filter((m) => m.content);
}

/**
 * Uma volta da conversa. Devolve { ok, resposta, campanhas } ou { ok:false, erro }.
 * `anexos`: [{ id, tipo: imagem|video|audio, nome, descricao? }]; `chips`: [{ id, name }].
 */
export async function conversarComVex({ empresa, mensagens, anexos = [], chips = [] }, { llm = callLlmChatCompletion } = {}) {
  const historico = limparMensagens(mensagens);
  if (!historico.length || historico.at(-1).role !== "user") return { ok: false, erro: "Escreva a ideia da campanha." };
  const anexosOk = (Array.isArray(anexos) ? anexos : [])
    .filter((a) => a && TIPOS_ANEXO.includes(a.tipo) && a.id)
    .slice(0, 20)
    .map((a) => ({ id: limpa(a.id, 20), tipo: a.tipo, nome: limpa(a.nome, 120) || a.id, descricao: limpa(a.descricao, 200) }));
  const sistema = sistemaDoVex({ empresa: empresa || "a empresa", chips, anexos: anexosOk });
  const mensagensIa = [{ role: "system", content: sistema }, ...historico];

  let ultimoMotivo = "";
  for (let tentativa = 0; tentativa < TENTATIVAS; tentativa += 1) {
    let r;
    try {
      const bruto = await llm({ temperature: 0.8, max_tokens: 8000, timeoutMs: 120_000, messages: mensagensIa, contexto: { origem: "vex_criador" } });
      r = extractJsonFromLlmText(bruto);
    } catch (e) {
      ultimoMotivo = e?.message || "falha da IA";
      continue;
    }
    const resposta = limpa(r?.resposta, 3000);
    const brutas = (Array.isArray(r?.campanhas) ? r.campanhas : []).slice(0, VEX_MAX_CAMPANHAS);
    if (!resposta && !brutas.length) {
      ultimoMotivo = "resposta vazia";
      continue;
    }
    const convertidas = brutas.map((b) => converterCampanha(b, { anexos: anexosOk, chips }));
    const erros = convertidas.filter((c) => !c.ok).map((c) => c.erro);
    if (erros.length) {
      ultimoMotivo = erros.join(" | ");
      // devolve o problema para a IA corrigir na próxima tentativa
      mensagensIa.push({ role: "assistant", content: JSON.stringify(r).slice(0, 12000) });
      mensagensIa.push({
        role: "user",
        content: `O sistema recusou: ${ultimoMotivo}. Corrija e mande o JSON completo de novo. Na "resposta", fale com a pessoa como se fosse a primeira versão: não mencione a correção nem o sistema.`,
      });
      continue;
    }
    return { ok: true, resposta, campanhas: convertidas.map((c) => c.campanha) };
  }
  return { ok: false, erro: `O Vex não conseguiu montar agora (${ultimoMotivo.slice(0, 300)}). Tente explicar de outro jeito.` };
}
