/**
 * Teto de gasto da transcrição de reserva (autorizado pelo Conrado em 17/12/2026: até US$ 3 por mês, todas as empresas).
 *
 * A Groq continua primeiro. Quando ela recusa (cota de 100 áudios por dia, dividida por todas as empresas) ou demora, o
 * Gemini transcreve. Cada uso vira uma linha em llm_usage (origem "transcricao") com a empresa, e o gasto do mês sai
 * dessa soma: reinício do servidor não zera a conta.
 *
 * - aviso ao Conrado em 80% e ao bater o teto, uma vez por mês cada;
 * - no teto, volta a ser como antes: áudio que a Groq recusa fica sem transcrição;
 * - os últimos US$ 0,50 ficam para a Wandinha, para um mês cheio de áudio de cliente não deixar os sócios sem resposta;
 * - sem conseguir ler o gasto, as empresas não usam a reserva: na dúvida, não gasta.
 *
 * Sem migration: llm_usage e heloisa_config já existem.
 */
import { pgDatabasePool } from "./database.js";
import { gravarUsoLlm } from "./llmUsage.js";
import { enviarAvisoWhatsApp } from "./inboundDelayAlert.js";

export const TETO_USD = 3;
export const AVISO_EM = 0.8;
const SO_DA_WANDINHA_USD = 0.5;
const FOLGA_USD = 0.03; // um áudio de 17 min custa perto de US$ 0,02
const CACHE_MS = 30_000;

/**
 * US$ por milhão de tokens (entrada com áudio, saída com raciocínio), da página oficial em 17/12/2026. O Flash está no
 * preço que passa a valer em 01/01/2027, o dobro do atual: o teto erra para o lado de gastar menos.
 */
const PRECO = {
  "gemini-flash-lite-latest": { entrada: 0.3, saida: 2.5 },
  "gemini-flash-latest": { entrada: 1.5, saida: 7.5 },
};

export function custoUsd({ model, promptTokens = 0, completionTokens = 0 }) {
  const p = PRECO[model] || PRECO["gemini-flash-latest"];
  return (Number(promptTokens || 0) * p.entrada + Number(completionTokens || 0) * p.saida) / 1e6;
}

const mesAtual = (agora = new Date()) => agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).slice(0, 7);
let cache = { mes: null, usd: 0, lidoEm: 0 };
export function _zerarCacheParaTeste() {
  cache = { mes: null, usd: 0, lidoEm: 0 };
}

/** Gasto do mês em US$, ou null se não der para saber. */
export async function gastoDoMes(pool = pgDatabasePool) {
  const mes = mesAtual();
  if (cache.mes === mes && Date.now() - cache.lidoEm < CACHE_MS) return cache.usd;
  if (!pool || typeof pool.query !== "function") return null;
  try {
    const { rows } = await pool.query(
      `SELECT model, COALESCE(SUM(prompt_tokens), 0) AS entrada, COALESCE(SUM(completion_tokens), 0) AS saida
         FROM public.llm_usage
        WHERE origem = 'transcricao' AND created_at >= ($1 || '-01 00:00:00-03')::timestamptz
        GROUP BY model`,
      [mes]
    );
    const usd = (rows || []).reduce((t, r) => t + custoUsd({ model: r.model, promptTokens: r.entrada, completionTokens: r.saida }), 0);
    cache = { mes, usd, lidoEm: Date.now() };
    return usd;
  } catch (err) {
    console.error("[reserva-audio] não deu para ler o gasto do mês:", err.message);
    return null;
  }
}

export async function podeUsarReserva({ prioritario = false, pool = pgDatabasePool } = {}) {
  const usd = await gastoDoMes(pool);
  if (usd === null) return prioritario;
  return usd + FOLGA_USD <= (prioritario ? TETO_USD : TETO_USD - SO_DA_WANDINHA_USD);
}

/** Um aviso por marco e por mês, mesmo com reinício. Se o envio falhar, a próxima transcrição tenta de novo. */
async function avisarUmaVez(marco, texto, { pool, enviar }) {
  const chave = `reserva_audio_aviso:${mesAtual()}:${marco}`;
  const { rows } = await pool.query(
    "INSERT INTO public.heloisa_config (chave, valor, updated_by) VALUES ($1, $2::jsonb, 'reserva-audio') ON CONFLICT (chave) DO NOTHING RETURNING chave",
    [chave, JSON.stringify({ avisado_em: new Date().toISOString() })]
  );
  if (!rows?.length) return false;
  try {
    await enviar({ texto });
    return true;
  } catch (err) {
    console.error("[reserva-audio] aviso não saiu:", err.message);
    await pool.query("DELETE FROM public.heloisa_config WHERE chave = $1", [chave]).catch(() => {});
    return false;
  }
}

/** Registra o uso por empresa e avisa nos marcos. Nunca lança: o áudio já foi transcrito. */
export async function registrarReserva(uso, { pool = pgDatabasePool, enviar = enviarAvisoWhatsApp } = {}) {
  try {
    if (!pool) return;
    await gravarUsoLlm({ ...uso, origem: "transcricao", provider: "gemini", tentativas: 1 }, { pool });
    cache.lidoEm = 0; // relê com a linha que acabou de entrar
    const usd = await gastoDoMes(pool);
    if (usd === null) return;
    const reais = (v) => `US$ ${v.toFixed(2).replace(".", ",")}`;
    const limiteDasEmpresas = TETO_USD - SO_DA_WANDINHA_USD;
    if (usd >= TETO_USD * AVISO_EM) {
      await avisarUmaVez("80", `⚠️ Vexo: a transcrição de reserva de áudio já usou ${reais(usd)} dos ${reais(TETO_USD)} deste mês. Ao chegar em ${reais(limiteDasEmpresas)}, as empresas voltam a depender só da Groq; o resto fica para a Wandinha.`, { pool, enviar });
    }
    if (usd + FOLGA_USD > limiteDasEmpresas) {
      await avisarUmaVez("100", `⚠️ Vexo: a transcrição de reserva chegou ao limite das empresas neste mês (${reais(usd)}). Áudio que a Groq recusar fica sem transcrição até o dia 1º. A Wandinha continua até ${reais(TETO_USD)}.`, { pool, enviar });
    }
  } catch (err) {
    console.error("[reserva-audio] falha ao registrar:", err.message);
  }
}
