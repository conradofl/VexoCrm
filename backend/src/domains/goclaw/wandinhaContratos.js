/**
 * A Wandinha acha e reenvia contrato da GD para quem pediu (autorizado pelo Conrado em 17/12/2026).
 *
 * Caso real (17/12, 14:52): o Caio pediu o contrato de uma cliente para assinar e ouviu que ele não existia.
 *
 * Regras:
 * - só Caio e Conrado pedem, e a resposta vai só para quem pediu. Nunca para o cliente nem para a equipe;
 * - só lê gd_contracts: não gera link, não chama o serviço de assinatura, não muda nada;
 * - quem assina pela GD assina na tela de contratos: não existe link pessoal no banco, e ela não promete um;
 * - link de assinatura não vai para a IA, o log nem o histórico: lá fica MARCA_DO_LINK, e o link de verdade viaja em
 *   `segredos`, uma propriedade que o JSON não enxerga.
 */
import { mensagemDoContrato } from "../geracaoDigitalContracts/contratoDoAceite.js";
import { getContractBuffer } from "../../services/storage.js";
import { semAcento } from "./wandinhaConversa.js";

export const MARCA_DO_LINK = "[link de assinatura]";

const GENERICAS = new Set(["contrato", "contratos", "do", "da", "de", "dos", "das", "o", "a", "e", "para", "pra", "cliente", "empresa", "ltda", "me", "mei", "eireli", "sa", "teste"]);
const palavras = (t) => semAcento(t).split(/[^a-z0-9]+/).filter((p) => p && !GENERICAS.has(p));
const colado = (t) => palavras(t).join("");
const nomeDo = (c) => c.dados?.razao_social || c.dados?.empresa || c.prospect_name || c.dados?.prospect_name || c.dados?.cliente_nome || "sem nome";

function distancia(a, b) {
  let linha = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const nova = [i];
    for (let j = 1; j <= b.length; j++) nova[j] = Math.min(linha[j] + 1, nova[j - 1] + 1, linha[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    linha = nova;
  }
  return linha[b.length];
}

/** O nome bate ("certo"), só lembra ("parecido": transcrição troca letra) ou nada. */
export function comparaNome(termo, contrato) {
  const pedidas = palavras(termo);
  if (pedidas.length === 0) return null;
  const nomes = [contrato.dados?.razao_social, contrato.dados?.empresa, contrato.prospect_name, contrato.dados?.prospect_name, contrato.dados?.cliente_nome].filter(Boolean);
  if (nomes.some((n) => pedidas.every((p) => palavras(n).includes(p)) || colado(n) === colado(termo))) return "certo";
  const lembra = nomes.some((n) =>
    palavras(n).some((w) => pedidas.some((p) => (p.length >= 4 && w.includes(p)) || (Math.min(p.length, w.length) >= 4 && distancia(p, w) <= (p.length >= 7 ? 2 : 1)))) ||
    (colado(termo).length >= 4 && colado(n).startsWith(colado(termo)))
  );
  return lembra ? "parecido" : null;
}

/** Em que pé está, pelo que o banco diz. */
export function situacaoDoContrato(c) {
  const provedor = String(c.provider_id || "");
  if (c.status === "assinado" || c.signed_file_path) return "assinado";
  if (c.dados?.assinatura?.situacao === "recusado") return "recusado"; // continua com sign_url, mas o link não vale mais
  if (c.status === "em_correcao") return "correcao";
  if (c.sign_url) return "falta_cliente";
  if (provedor && !provedor.startsWith("reservado:")) return "falta_gd";
  if (c.dados?.aprovacao?.sha256_pdf) return "aprovado";
  return "analise"; // inclui o "aguardando_assinatura" sem documento no serviço de assinatura
}

const FRASE = {
  assinado: "assinado pelos dois lados",
  correcao: "devolvido para correção, ninguém assinou",
  falta_cliente: "assinado pela GD, falta o cliente assinar",
  falta_gd: "a assinatura da GD parou no meio",
  aprovado: "aprovado, falta assinar",
  recusado: "assinatura recusada",
  analise: "em análise, ninguém assinou ainda",
};

const dataCurta = (d) => new Date(d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });

function comSegredo(resultado, link) {
  Object.defineProperty(resultado, "segredos", { value: [link], enumerable: false });
  return resultado;
}

/** Troca a marca pelo link na hora de enviar. O texto com a marca é o que fica registrado. */
export function revelarLinks(texto, toolResults) {
  const links = toolResults.flatMap((t) => t.resultado?.segredos || []);
  return links.reduce((t, link) => t.replace(MARCA_DO_LINK, () => link), texto);
}

async function lerContratos(pool) {
  const { rows } = await pool.query(
    `SELECT c.*, p.prospect_name
       FROM public.gd_contracts c
       LEFT JOIN public.gd_proposals p ON p.id = c.proposal_id
      WHERE COALESCE(c.arquivado, false) = false
        AND COALESCE(c.owner_company, 'geracao-digital') <> 'vexo'
      ORDER BY c.created_at DESC
      LIMIT 500`
  );
  return rows || [];
}

/** Contratos do cliente: { certos, parecidos }. Contrato [TESTE] só aparece se pedirem por teste. */
export async function procurarContratos(termo, pool) {
  const querTeste = /\bteste\b/i.test(termo);
  const todos = (await lerContratos(pool)).filter((c) => querTeste || !(c.dados?.teste === true || /\[teste\]/i.test(nomeDo(c))));
  const por = (tipo) => todos.filter((c) => comparaNome(termo, c) === tipo);
  return { certos: por("certo"), parecidos: por("parecido") };
}

/**
 * `mandarArquivo({ base64, nome })` entrega o PDF no WhatsApp de quem pediu. Na voz do CRM ele não existe: lá só vai a
 * situação, porque link não se fala.
 */
export async function reenviarContrato({ cliente, opcao = null }, { pool, mandarArquivo = null, porVoz = false, lerArquivo = getContractBuffer }) {
  if (palavras(cliente).length === 0) return { sucesso: false, pergunta: "De qual cliente é o contrato?", erro: "De qual cliente é o contrato?" };
  const { certos, parecidos } = await procurarContratos(cliente, pool);
  const lista = certos.length > 0 ? certos : parecidos;
  if (lista.length === 0) return { sucesso: false, erro: `Não achei contrato com o nome "${cliente}". Pode estar com outro nome: me diz a razão social ou confere na tela de contratos do Vexo.` };

  const escolhido = lista.length === 1 && certos.length === 1 ? lista[0] : lista[Number(opcao) - 1] || null;
  if (!escolhido) {
    const linhas = lista.slice(0, 8).map((c, i) => `${i + 1}. ${c.dados?.teste === true && !/\[teste\]/i.test(nomeDo(c)) ? "[TESTE] " : ""}${nomeDo(c)}, de ${dataCurta(c.created_at)}: ${FRASE[situacaoDoContrato(c)]}`);
    const pergunta = certos.length > 0
      ? `Tem mais de um contrato com esse nome. Qual deles?\n${linhas.join("\n")}`
      : `Não achei "${cliente}" com esse nome exato. É ${lista.length === 1 ? "este" : "um destes"}?\n${linhas.join("\n")}`;
    return { sucesso: false, pergunta, erro: pergunta };
  }

  const situacao = situacaoDoContrato(escolhido);
  const nome = nomeDo(escolhido);
  const cabeca = `Contrato da ${nome}: ${FRASE[situacao]}.`;
  const pronto = (mensagem) => ({ sucesso: true, contrato_id: escolhido.id, cliente: nome, situacao, mensagem });
  if (porVoz) return pronto(`${cabeca} Para receber o documento, me pede pelo WhatsApp.`);

  if (situacao === "analise") return pronto(`${cabeca}\n\n${mensagemDoContrato(escolhido)}`);
  if (situacao === "correcao") return pronto(`${cabeca} Quando a correção terminar, ele volta para análise.`);

  if (situacao === "recusado") {
    const motivo = String(escolhido.dados?.assinatura?.erro || "").trim();
    return pronto(`${cabeca}${motivo ? ` Motivo: ${motivo}` : " O motivo não foi registrado."} O link antigo não vale mais, por isso não mandei.`);
  }
  if (situacao === "falta_gd") return pronto(`${cabeca}. Abre a tela de contratos do Vexo e clica em assinar de novo.`.replace("..", "."));
  if (situacao === "aprovado") {
    return pronto(`${cabeca} Não tenho o link de assinatura para reenviar. Se ele já chegou nesta conversa, é aquele que vale. Não gerei outro.`);
  }

  if (situacao === "falta_cliente") {
    return comSegredo(pronto(`${cabeca} Link do cliente, para você repassar (não mandei nada a ele):\n${MARCA_DO_LINK}`), escolhido.sign_url);
  }

  const arquivo = escolhido.signed_file_path ? await lerArquivo(escolhido.signed_file_path).catch(() => null) : null;
  if (!arquivo?.buffer) return { sucesso: false, erro: `${cabeca} Mas o PDF final não está guardado no Vexo. Confere na tela de contratos.` };
  await mandarArquivo({ base64: arquivo.buffer.toString("base64"), nome: (escolhido.signed_file_name || `Contrato ${nome} assinado.pdf`).replace(/["\r\n]/g, "") });
  return pronto(`${cabeca} O PDF final está aqui na conversa.`);
}
