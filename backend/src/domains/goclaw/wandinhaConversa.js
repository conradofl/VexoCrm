/**
 * Regras de conversa da Wandinha no WhatsApp (16/12/2026).
 *
 * Caso real (Caio, 15/12): ele mandou "nome da empresa + telefone" e, 11 s depois, um áudio explicando "coloca na minha
 * agenda para eu entrar em contato com esse cliente". Cada mensagem era tratada sozinha e sem histórico: o nome da
 * empresa foi enviado como mensagem para o telefone, e o áudio morreu sem resposta.
 *
 * Aqui mora o que decide ANTES e DEPOIS da IA, sem depender dela:
 * - mensagens em sequência viram um pedido só (agruparPedido);
 * - a conversa recente acompanha o pedido (carregarHistorico);
 * - mensagem a terceiro só com ordem de envio e depois do "sim" de quem pediu (temOrdemDeEnvio, confirmação);
 * - o texto final nunca afirma o que não aconteceu (resumoDasFerramentas, afirmaQueFez).
 */

import { toWhatsappNumberBr } from "../../services/canonicalPhone.js";

// ─── Texto ───────────────────────────────────────────────────────────────────

export function semAcento(texto) {
  return String(texto || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

const TELEFONE = /(?<!\d)(?:\+?55[\s.-]*)?\(?\d{2}\)?[\s.-]*9?\d{4}[\s.-]?\d{4}(?!\d)/;

const ORDEM_DE_ENVIO =
  /\b(mand[ae]|mandar|mandou|manda-lhe|envi[ae]|enviar|envie|avis[ae]|aviso|avisar|avise|cobr[ae]|cobrar|cobre|cobrando|cobranca|fal[ae]|falar|fale|dig[ao]|diz|dizer|pergunt[ae]|perguntar|respond[ae]|responder|encaminh[ae]|encaminhar|notific[ae]|notificar|notifique|lembr[ae]|lembrar|lembre|comunic[ae]|comunicar|comunique|repass[ae]|repassar|repasse|inform[ae]|informar|informe|dispar[ae]|disparar|dispare|cham[ae]|chamar|chame)\b/;

const OUTRO_PEDIDO =
  /\b(agend[ae]|agendar|marc[ae]r?|marque|coloc[ae]r?|coloque|bot[ae]|cadastr[ae]r?|cadastre|cri[ae]r?|crie|abr[ei]r?|abra|ger[ae]r?|gere|anot[ae]r?|anote|cancel[ae]r?|cancele|consult[ae]r?|consulte|ver|veja|procur[ae]r?|procure|busc[ae]r?|busque|faz|fazer|faca|lig[ae]r?|ligue|adicion[ae]r?|adicione|salv[ae]r?|salve|registr[ae]r?|registre|inclu[ia]|incluir|quero|preciso|pode|poderia|consegue|mud[ae]r?|mude|troc[ae]r?|troque|corrig[ei]|corrigir|corrija|consert[ae]r?|conserte|ajust[ae]r?|ajuste|mont[ae]r?|monte|traz|traga|mostr[ae]r?|mostre)\b/;

/** O pedido manda, com todas as letras, falar com alguém? */
export function temOrdemDeEnvio(texto) {
  return ORDEM_DE_ENVIO.test(semAcento(texto));
}

/** Nome + telefone (ou só telefone), sem dizer o que fazer. Devolve { nome, telefone } ou null. */
export function contatoSolto(texto) {
  const original = String(texto || "").trim();
  const achado = original.match(TELEFONE);
  if (!achado || original.includes("?")) return null;
  const normal = semAcento(original);
  if (ORDEM_DE_ENVIO.test(normal) || OUTRO_PEDIDO.test(normal)) return null;
  const nome = original.replace(achado[0], " ").replace(/[\n\r:,;|-]+/g, " ").replace(/\s+/g, " ").trim();
  if (nome.split(" ").filter(Boolean).length > 8) return null;
  return { nome, telefone: toWhatsappNumberBr(achado[0]) };
}

const PALAVRAS_SIM = new Set(["sim", "s", "ss", "ok", "okay", "pode", "confirmo", "confirma", "confirmado", "manda", "mande", "mandar", "envia", "envie", "enviar", "isso", "certo", "perfeito", "beleza", "blz", "positivo", "👍", "👍🏻", "👍🏼", "✅"]);
const PALAVRAS_NEUTRAS = new Set(["por", "favor", "pfv", "pf", "ai", "mesmo", "assim", "wandinha", "vandinha", "obrigado", "obg", "ta", "esta", "e", "ja", "la", "pra", "para", "ele", "ela", "eles"]);
const PALAVRAS_NAO = new Set(["nao", "n", "nn", "cancela", "cancele", "cancelar", "deixa", "esquece", "para", "pare", "negativo", "nada"]);

/**
 * "sim" | "nao" | null. Só aceita resposta curta e limpa: "sim, mas troca o nome" não é um sim, volta para a IA.
 */
export function interpretarConfirmacao(texto) {
  const palavras = semAcento(texto).replace(/[.,!;:*_"']+/g, " ").split(/\s+/).filter(Boolean);
  if (palavras.length === 0 || palavras.length > 6) return null;
  const temNao = PALAVRAS_NAO.has(palavras[0]) || palavras.includes("nao");
  if (temNao) {
    const soRecusa = palavras.every((p) => PALAVRAS_NAO.has(p) || PALAVRAS_SIM.has(p) || PALAVRAS_NEUTRAS.has(p));
    return soRecusa ? "nao" : null;
  }
  if (!palavras.some((p) => PALAVRAS_SIM.has(p))) return null;
  return palavras.every((p) => PALAVRAS_SIM.has(p) || PALAVRAS_NEUTRAS.has(p)) ? "sim" : null;
}

const FRASES_DE_FEITO =
  /\b(agendei|marquei|enviei|mandei|avisei|cobrei|cancelei|cadastrei|criei|registrei|anotei|coloquei|adicionei|inclui|salvei|abri|gerei|programei|remarquei|atualizei|ajustei|prontinho|(?:ja )?(?:esta|ta|ficou|foi) (?:na sua agenda|marcad[ao]|agendad[ao]|criad[ao]|enviad[ao]|cadastrad[ao])|(?:colocad|marcad|agendad|adicionad)[ao] na sua agenda|ja resolvi|com sucesso|mensagem enviada|foi enviad[ao]|foi agendad[ao])\b/;

/** A resposta afirma que uma ação foi feita? Usado quando NENHUMA ferramenta rodou. */
export function afirmaQueFez(texto) {
  return FRASES_DE_FEITO.test(semAcento(texto));
}

// ─── Mensagens em sequência viram um pedido só ───────────────────────────────

// Caso real: 11 s entre o telefone digitado e o áudio de 9 s que explicava o pedido.
const ESPERA_PADRAO = { curta: 5000, longa: 25000 };
let esperas = { ...ESPERA_PADRAO };

/** Só para teste. Sem argumento, volta ao padrão. */
export function definirEsperasWandinha(novas = ESPERA_PADRAO) {
  esperas = { ...ESPERA_PADRAO, ...novas };
}

const grupos = new Map(); // telefone -> { itens, timer, processar }
const filas = new Map(); // telefone -> Promise do pedido em andamento
const idsVistos = new Map(); // waMessageId -> quando
const ID_VISTO_MS = 10 * 60 * 1000;

function jaVisto(id) {
  if (!id) return false;
  const agora = Date.now();
  for (const [k, t] of idsVistos) if (agora - t > ID_VISTO_MS) idsVistos.delete(k);
  if (idsVistos.has(id)) return true;
  idsVistos.set(id, agora);
  return false;
}

/** Pedido incompleto (contato solto ou imagem) espera mais: a explicação costuma vir logo depois. */
export function esperaDoItem(item) {
  return item?.tipo === "image" || contatoSolto(item?.texto) ? esperas.longa : esperas.curta;
}

function juntar(itens) {
  const ordenados = [...itens].sort((a, b) => (a.quando || 0) - (b.quando || 0));
  const falho = ordenados.find((i) => i.audioFalhou);
  const comAudio = falho || ordenados.find((i) => i.audioBase64);
  return {
    texto: ordenados.filter((i) => !i.audioFalhou).map((i) => String(i.texto || "").trim()).filter(Boolean).join("\n"),
    audioBase64: comAudio?.audioBase64 || null,
    audioMimetype: comAudio?.audioMimetype || "audio/ogg",
    audioFalhou: Boolean(falho),
  };
}

function fecharGrupo(chave) {
  const grupo = grupos.get(chave);
  if (!grupo) return filas.get(chave) || Promise.resolve();
  clearTimeout(grupo.timer);
  grupos.delete(chave);
  const pedido = juntar(grupo.itens);
  const rodar = async () => {
    try {
      await grupo.processar(pedido);
    } catch (err) {
      console.error("[Wandinha] Erro no processamento do pedido:", err);
    }
  };
  // Um pedido por vez por pessoa: o segundo já enxerga o resultado do primeiro no histórico.
  const anterior = filas.get(chave);
  const atual = anterior ? anterior.then(rodar) : rodar();
  filas.set(chave, atual);
  atual.finally(() => {
    if (filas.get(chave) === atual) filas.delete(chave);
  });
  return atual;
}

/**
 * Guarda a mensagem e processa o conjunto quando a pessoa para de mandar.
 * A mesma mensagem recebida por duas instâncias (20/11/2026: dois eventos iguais na agenda) entra uma vez só.
 */
export function agruparPedido({ chave, id = null, item, processar }) {
  if (jaVisto(id)) return false;
  const grupo = grupos.get(chave) || { itens: [], timer: null };
  clearTimeout(grupo.timer);
  grupo.itens.push(item);
  grupo.processar = processar;
  grupos.set(chave, grupo);
  // Falta explicação só enquanto TODAS as partes forem incompletas.
  const espera = Math.min(...grupo.itens.map(esperaDoItem));
  if (espera <= 0) fecharGrupo(chave);
  else grupo.timer = setTimeout(() => fecharGrupo(chave), espera);
  return true;
}

/** Desligamento do processo: processa já o que está esperando e aguarda até o prazo. */
export async function drenarPedidosWandinha(prazoMs = 4500) {
  for (const chave of [...grupos.keys()]) fecharGrupo(chave);
  const pendentes = [...filas.values()];
  if (pendentes.length === 0) return { emAndamento: 0, terminou: true };
  let timer;
  const terminou = await Promise.race([
    Promise.allSettled(pendentes).then(() => true),
    new Promise((r) => { timer = setTimeout(() => r(false), prazoMs); }),
  ]);
  clearTimeout(timer);
  return { emAndamento: pendentes.length, terminou };
}

// ─── Conversa recente e confirmação pendente (tabela heloisa_execucoes) ──────

const HISTORICO_MAX = 6;
const CONFIRMACAO_VALE_MIN = 60;

const cortar = (t, n) => (String(t || "").length > n ? `${String(t).slice(0, n)}…` : String(t || ""));

/**
 * Últimas trocas desta pessoa nas últimas 24 h, da mais antiga para a mais nova, no formato do chat.
 * perguntaAberta: a última resposta da Wandinha foi uma pergunta, feita há menos de 15 min.
 */
export async function carregarHistorico(pool, { canal = "whatsapp", telefone }) {
  const vazio = { mensagens: [], perguntaAberta: false };
  if (!pool || typeof pool.query !== "function" || !telefone) return vazio;
  try {
    const { rows } = await pool.query(
      `SELECT texto_entrada, resposta_saida, created_at
         FROM public.heloisa_execucoes
        WHERE canal = $1 AND solicitante_telefone = $2 AND created_at > NOW() - INTERVAL '24 hours'
        ORDER BY created_at DESC
        LIMIT ${HISTORICO_MAX}`,
      [canal, telefone]
    );
    const trocas = (rows || []).filter((r) => r && String(r.texto_entrada || "").trim());
    const ultima = trocas[0];
    const perguntaAberta =
      Boolean(ultima) && String(ultima.resposta_saida || "").includes("?") && Date.now() - new Date(ultima.created_at).getTime() < 15 * 60 * 1000;
    const mensagens = trocas
      .reverse()
      .flatMap((r) => [
        { role: "user", content: cortar(r.texto_entrada, 700) },
        { role: "assistant", content: cortar(r.resposta_saida, 700) || "(Falha técnica: este pedido não foi atendido e nada foi feito.)" },
      ]);
    return { mensagens, perguntaAberta };
  } catch (err) {
    console.warn("[Wandinha] Sem histórico da conversa:", err.message);
    return vazio;
  }
}

/** Confirmação que a ÚLTIMA resposta da Wandinha deixou em aberto. Qualquer troca depois dela invalida. */
export async function obterConfirmacaoPendente(pool, { canal = "whatsapp", telefone = null, nome = null }) {
  if (!pool || typeof pool.query !== "function" || !(telefone || nome)) return null;
  try {
    const { rows } = await pool.query(
      `SELECT id, resultado->'_confirmacao' AS confirmacao
         FROM public.heloisa_execucoes
        WHERE canal = $1 AND ${telefone ? "solicitante_telefone" : "solicitante_nome"} = $2 AND created_at > NOW() - INTERVAL '${CONFIRMACAO_VALE_MIN} minutes'
        ORDER BY created_at DESC
        LIMIT 1`,
      [canal, telefone || nome]
    );
    const c = rows?.[0]?.confirmacao;
    if (c?.estado !== "aguardando" || !Array.isArray(c.envios) || c.envios.length === 0) return null;
    return { id: rows[0].id, envios: c.envios };
  } catch (err) {
    console.warn("[Wandinha] Falha ao ler confirmação pendente:", err.message);
    return null;
  }
}

/** Troca o estado numa instrução só: dois "sim" seguidos não enviam duas vezes. */
export async function encerrarConfirmacao(pool, id, estado) {
  const { rows } = await pool.query(
    `UPDATE public.heloisa_execucoes
        SET resultado = jsonb_set(resultado, '{_confirmacao,estado}', to_jsonb($2::text))
      WHERE id = $1 AND resultado->'_confirmacao'->>'estado' = 'aguardando'
      RETURNING id`,
    [id, estado]
  );
  return Boolean(rows?.length);
}

export function textoDeConfirmacao(envios) {
  const partes = envios.map((e) => e.previa);
  return `${partes.join("\n\n")}\n\nAinda não enviei nada. Posso seguir? Responde *sim* para confirmar ou me diz o que mudar.`;
}

export function telefoneLegivel(numero) {
  const d = String(numero || "").replace(/\D/g, "");
  const m = d.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `+55 ${m[1]} ${m[2]}-${m[3]}` : d;
}

export function perguntaDoContato({ nome, telefone }) {
  const quem = nome ? `*${nome}* (${telefoneLegivel(telefone)})` : telefoneLegivel(telefone);
  return `Recebi o contato ${quem}. O que você quer que eu faça com ele: marcar na sua agenda, mandar uma mensagem (me diz o texto) ou cadastrar?`;
}

// ─── Resposta que só diz o que aconteceu ─────────────────────────────────────

/** Falha de formato que a IA corrigiu numa chamada seguinte da mesma ferramenta não é falha do pedido. */
export function falhasReais(toolResults) {
  return toolResults.filter((r, i) => {
    if (r.resultado?.sucesso !== false) return false;
    if (!r.resultado.corrigivel) return true;
    return !toolResults.slice(i + 1).some((p) => p.name === r.name && p.resultado?.sucesso !== false);
  });
}

export function resumoDasFerramentas(toolResults) {
  const falhas = new Set(falhasReais(toolResults));
  return toolResults
    .filter((r) => falhas.has(r) || r.resultado?.sucesso === true)
    .map((r) =>
      falhas.has(r)
        ? `⚠️ ${r.resultado?.erro || r.resultado?.mensagem || `Não consegui concluir (${r.name}).`}`
        : `✅ ${r.resultado?.mensagem || `Feito: ${String(r.name).replace(/_/g, " ")}.`}`
    )
    .join("\n\n");
}

const EH_CONSULTA = /^(consultar|auditar)_/;

/**
 * Quem conta o que foi feito é o código, com o retorno da ferramenta. O texto da IA só entra para responder consulta ou
 * dar detalhe que a ferramenta não traz pronto (rascunho do Vex), e nunca se afirmar uma ação por conta própria.
 */
export function respostaDosFatos({ texto, toolResults }) {
  const acoes = toolResults.filter((t) => !EH_CONSULTA.test(t.name || ""));
  const consultas = toolResults.filter((t) => EH_CONSULTA.test(t.name || ""));
  if (acoes.length === 0) {
    const falhas = falhasReais(consultas);
    if (falhas.length > 0 && falhas.length === consultas.length) return resumoDasFerramentas(consultas);
    if (consultas.length > 0 && consultas.every((c) => c.name === "consultar_agenda")) return consultas.map((c) => c.resultado?.mensagem || `⚠️ ${c.resultado?.erro}`).join("\n\n");
    return texto;
  }
  const faltaDetalhe = acoes.some((a) => a.resultado?.sucesso === true && !a.resultado?.mensagem);
  const complemento = (consultas.length > 0 && !afirmaQueFez(texto)) || (faltaDetalhe && falhasReais(acoes).length === 0) ? texto : "";
  return [resumoDasFerramentas(acoes), complemento].filter(Boolean).join("\n\n");
}

export const REGRAS_DE_ACAO = `=== REGRAS DE AÇÃO (VALEM ACIMA DE TUDO) ===
1. Mensagens em linhas seguidas são UM pedido só: junte nome, telefone e explicação. "Esse cliente", "ele" e "isso" se referem ao que veio antes na conversa.
2. Nome com telefone, sem dizer o que fazer, NÃO é ordem de envio. Pergunte o que fazer.
3. "Coloca na minha agenda", "me lembra na agenda", "marca" = ferramenta agendar_compromisso, na agenda de quem pediu. Contato com cliente é compromisso na agenda, não é mensagem para o cliente. Ponha nome e telefone do cliente no título.
4. Mensagem para outra pessoa só quando o pedido manda enviar, avisar ou cobrar. O sistema pede a confirmação antes do envio; nunca diga que enviou sem o resultado da ferramenta.
5. Vários compromissos no mesmo pedido = uma chamada de ferramenta para CADA um.
6. Datas sempre em AAAA-MM-DD HH:mm, calculadas a partir da data e hora atual.
7. Só diga que fez o que a ferramenta devolveu como feito. Se falhou, diga que falhou. Nunca invente dado, horário, local ou participante.
8. Para dizer o que tem na agenda, use consultar_agenda. Nunca responda de memória.
9. "Na minha agenda e na da Geração Digital" = uma chamada para cada agenda. "Reunião com o Conrado" = participantes_extras "Conrado".
10. Hora sem "da manhã" ou "da tarde" é a próxima que ainda vai acontecer (às 17h59, "hoje às 6:30" é 18:30).
11. Não refaça pedidos antigos do histórico; atenda só o pedido atual.`;
