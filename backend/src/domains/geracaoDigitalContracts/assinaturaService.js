/**
 * Assinatura do contrato GD pelo Autentique.
 *
 * Regras:
 * - contrato só vira "assinado" depois de o SISTEMA consultar o Autentique, ver todas as assinaturas e guardar o PDF;
 *   webhook, botão e varredura só disparam essa consulta;
 * - um contrato tem no máximo um documento: a vaga é reservada no banco antes de chamar o Autentique, e criação
 *   incerta é procurada lá pela marca no nome antes de qualquer nova tentativa;
 * - revisar e assinar é uma etapa só, do Caio (Conrado, 16/12/2026): "Aprovar e assinar" ou "Devolver para correção".
 *   O contrato SÓ vai ao cliente depois da assinatura da GD. Por isso o
 *   cliente entra no Autentique sem e-mail (só com link) e o link só é guardado e enviado depois da assinatura da GD;
 * - a GD assina com a conta da chave. Se a chave não for do representante legal do contrato, nada é enviado;
 * - erro fica em dados.assinatura.erro, visível na tela de contratos.
 *
 * Sem migration: provider_name, provider_id e sign_url já existem em gd_contracts.
 */
import crypto from "crypto";
import { pgDatabasePool } from "../../services/database.js";
import { saveContractBuffer } from "../../services/storage.js";
import * as autentiqueReal from "../../services/autentique.js";
import { configAssinatura } from "./assinaturaConfig.js";

export const PROVEDOR = "autentique";
export const STATUS_AGUARDANDO = "aguardando_assinatura";
export const STATUS_CORRECAO = "em_correcao";
const RESERVA = "reservado:";
const RESERVA_VENCE_MIN = 10;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class ErroAssinatura extends Error {
  constructor(mensagem, http = 409) {
    super(mensagem);
    this.name = "ErroAssinatura";
    this.http = http;
  }
}

// Uma marca por ENVIO (não por contrato): a versão cancelada numa devolução nunca é confundida com a nova.
const marcaDo = (reserva) => `[ref ${String(reserva).slice(RESERVA.length)}]`;
const palavras = (v) =>
  String(v || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z]+/).filter((p) => p.length > 2);

/** A assinatura da GD sai no nome do dono da chave: tem de ser o representante do contrato ou a própria GD. */
export function donoEhDaGd(dono, { contratada_representante: representante, contratada_razao_social: razao } = {}) {
  const empresa = palavras(razao).filter((p) => p !== "ltda");
  if (empresa.length >= 2 && palavras(dono).filter((p) => p !== "ltda").join(" ") === empresa.join(" ")) return true;
  const d = palavras(dono);
  const r = palavras(representante);
  if (d.length < 2 || r.length < 2) return false;
  return d[0] === r[0] && d.slice(1).every((p) => r.includes(p));
}

async function anotar(pool, id, campos) {
  await pool.query(
    `UPDATE public.gd_contracts
        SET dados = jsonb_set(COALESCE(dados, '{}'::jsonb), '{assinatura}', COALESCE(dados->'assinatura', '{}'::jsonb) || $2::jsonb)
      WHERE id = $1`,
    [id, JSON.stringify({ ...campos, atualizado_em: new Date().toISOString() })]
  );
}

async function lerContrato(pool, id) {
  const { rows } = await pool.query(`SELECT * FROM public.gd_contracts WHERE id = $1`, [id]);
  if (!rows[0]) throw new ErroAssinatura("Contrato não encontrado.", 404);
  return rows[0];
}

/** O que falta no contrato para poder ser assinado. */
export function faltasParaAssinar(dados = {}) {
  const faltas = [];
  if (!EMAIL.test(String(dados.email_contratante || dados.email || "").trim())) faltas.push("e-mail do cliente");
  if (!String(dados.representante_nome || dados.responsavel_nome || "").trim()) faltas.push("nome do responsável do cliente");
  if (!String(dados.razao_social || "").trim()) faltas.push("razão social do cliente");
  if (!String(dados.cnpj || "").trim()) faltas.push("CNPJ do cliente");
  if (!String(dados.contratada_representante || "").trim()) faltas.push("representante da GD");
  return faltas;
}

/** Garante a vaga única do contrato. Devolve o documento já existente, se houver. */
async function reservar(pool, contrato, autentique) {
  const atual = String(contrato.provider_id || "");
  if (atual && contrato.provider_name !== PROVEDOR) throw new ErroAssinatura("Este contrato já está em outro serviço de assinatura.");
  if (atual && !atual.startsWith(RESERVA)) return { documentoId: atual };

  if (atual) {
    // Tentativa anterior ficou sem resposta: pode ter criado. Procura antes de criar outro.
    const achado = await autentique.procurarPorMarca(marcaDo(atual));
    if (achado) return { documentoId: achado.id, adotado: true, anterior: atual };
    const idade = (Date.now() - new Date(contrato.updated_at).getTime()) / 60000;
    if (idade < RESERVA_VENCE_MIN) throw new ErroAssinatura("O envio deste contrato já está em andamento. Espere alguns minutos e tente de novo.");
  }
  const reserva = `${RESERVA}${crypto.randomUUID()}`;
  const { rowCount, rows } = await pool.query(
    `UPDATE public.gd_contracts SET provider_name = $2, provider_id = $3, updated_at = now()
      WHERE id = $1 AND status NOT IN ('assinado') AND provider_id IS NOT DISTINCT FROM $4 RETURNING id`,
    [contrato.id, PROVEDOR, reserva, contrato.provider_id ?? null]
  );
  if (!(rowCount ?? rows.length)) throw new ErroAssinatura("Outra pessoa acabou de enviar este contrato para assinatura.");
  return { reserva };
}

/**
 * Envia o contrato e assina pela GD. Pode ser chamada de novo: continua de onde parou, sem criar outro documento.
 * `montarPdf(contrato)` devolve o Buffer com `.assinaturas` (onde ficam as linhas no PDF).
 */
export async function enviarParaAssinatura(contratoId, { por, clique = null, montarPdf, enviarEmail = enviarEmailPadrao, pool = pgDatabasePool, autentique = autentiqueReal, config = configAssinatura() } = {}) {
  if (config.modo === "desligada") throw new ErroAssinatura("A assinatura pelo Autentique está desligada.", 503);
  let contrato = await lerContrato(pool, contratoId);
  const dados = contrato.dados || {};
  const sandbox = dados.teste === true;
  if (config.modo === "teste" && !sandbox) throw new ErroAssinatura("A assinatura está em modo de teste: só contrato [TESTE] pode ser enviado.");
  if (config.modo === "liberados" && !sandbox && !dados.aprovacao?.sha256_pdf) throw new ErroAssinatura("Este contrato ainda não foi liberado para assinatura.");
  if (contrato.status === "assinado" || contrato.signed_file_path) throw new ErroAssinatura("Este contrato já está assinado.");
  if (contrato.status === STATUS_CORRECAO) throw new ErroAssinatura("Este contrato foi devolvido para correção. Corrija e devolva ao Caio antes de assinar.");
  if (contrato.arquivado) throw new ErroAssinatura("Este contrato está arquivado.");
  const faltas = faltasParaAssinar(dados);
  if (faltas.length) throw new ErroAssinatura(`Falta preencher no contrato: ${faltas.join(", ")}.`, 422);

  try {
    const dono = await autentique.donoDaChave();
    if (!donoEhDaGd(dono.name, dados)) {
      throw new ErroAssinatura(
        `A chave do Autentique é de "${dono.name}", e não do Caio nem da GD. Nada foi enviado.`
      );
    }

    const vaga = await reservar(pool, contrato, autentique);
    let documentoId = vaga.documentoId;
    if (!documentoId) {
      let pdf;
      try {
        pdf = await montarPdf(contrato);
      } catch (err) {
        await liberarReserva(pool, contratoId, vaga.reserva); // nada foi criado no Autentique
        throw err;
      }
      const pos = pdf.assinaturas;
      if (!pos?.contratada || !pos?.contratante) {
        await liberarReserva(pool, contratoId, vaga.reserva);
        throw new ErroAssinatura("O modelo do contrato não tem o bloco de assinaturas. Nada foi enviado.", 422);
      }
      let doc;
      try {
        doc = await autentique.criarDocumento({
          nome: `${sandbox ? "[TESTE] " : ""}Contrato ${String(dados.razao_social).replace(/^\[TESTE\]\s*/i, "").slice(0, 80)} ${marcaDo(vaga.reserva)}`,
          pdf,
          sandbox,
          signatarios: [
            { email: dono.email, posicoes: [pos.contratada] },
            // Sem e-mail de propósito: com e-mail, o Autentique poderia chamar o cliente antes da hora.
            {
              name: String(dados.representante_nome || dados.responsavel_nome).trim(),
              cpf: sandbox ? undefined : String(dados.responsavel_cpf || "").replace(/\D/g, "") || undefined,
              posicoes: [pos.contratante],
            },
          ],
        });
      } catch (err) {
        // Recusa clara libera a vaga. Sem resposta, a vaga fica: pode ter criado.
        if (!err.incerto) await liberarReserva(pool, contratoId, vaga.reserva);
        throw err;
      }
      documentoId = doc.id;
      await pool.query(
        `UPDATE public.gd_contracts SET provider_id = $2, status = $3, updated_at = now() WHERE id = $1 AND provider_id = $4`,
        [contratoId, documentoId, STATUS_AGUARDANDO, vaga.reserva]
      );
      await anotar(pool, contratoId, {
        situacao: "enviado", sandbox, aprovado_por: por || null, aprovado_em: new Date().toISOString(), clique,
        sha256_enviado: crypto.createHash("sha256").update(pdf).digest("hex"), gd_assina_como: dono.name, gd_email: dono.email, erro: null,
      });
    } else if (vaga.adotado) {
      await pool.query(
        `UPDATE public.gd_contracts SET provider_id = $2, status = $3, updated_at = now() WHERE id = $1 AND provider_id = $4`,
        [contratoId, documentoId, STATUS_AGUARDANDO, vaga.anterior]
      );
      await anotar(pool, contratoId, { situacao: "enviado", sandbox, aprovado_por: por || null, gd_assina_como: dono.name, gd_email: dono.email, erro: null });
    }

    let doc = await autentique.consultarDocumento(documentoId);
    const daGd = (d) => d.signatures.find((s) => [s.email, s.user?.email].some((e) => e && e.toLowerCase() === dono.email.toLowerCase()));
    if (!daGd(doc)?.signed) {
      // Dois cliques juntos: o segundo pode encontrar o documento já assinado. Vale o que o Autentique diz depois.
      const falha = await autentique.assinarComoDono(documentoId).then(() => null, (err) => err);
      doc = await autentique.consultarDocumento(documentoId);
      if (falha && !daGd(doc)?.signed) throw falha;
    }
    const gd = daGd(doc);
    if (!gd?.signed) throw new ErroAssinatura("A GD ainda não assinou no Autentique. Nada foi enviado ao cliente.", 502);

    // GD assinou: agora, e só agora, o contrato pode ir ao cliente.
    const doCliente = doc.signatures.find((s) => s.public_id && s.public_id !== gd.public_id);
    const link = doCliente?.link?.short_link || (doCliente ? await autentique.linkDaAssinatura(doCliente.public_id) : null);
    if (!link) throw new ErroAssinatura("A GD assinou, mas o Autentique não devolveu o link do cliente. Tente de novo.", 502);
    await pool.query(`UPDATE public.gd_contracts SET sign_url = $2, updated_at = now() WHERE id = $1`, [contratoId, link]);
    await anotar(pool, contratoId, { situacao: "aguardando_cliente", gd_assinou_em: gd.signed.created_at, erro: null });
    await avisarCliente(pool, contratoId, { dados, link, sandbox, enviarEmail });
    contrato = await lerContrato(pool, contratoId);
    return { contrato, documentoId, link };
  } catch (err) {
    console.warn(`[assinatura] contrato ${contratoId}: ${err.message}`);
    await anotar(pool, contratoId, { erro: err.message }).catch(() => {});
    if (err instanceof ErroAssinatura) throw err;
    throw new ErroAssinatura(`Não foi possível assinar: ${err.message}.`, 502);
  }
}

async function enviarEmailPadrao(para, assunto, html) {
  const { ResendProvider } = await import("../../providers/ResendProvider.js");
  return ResendProvider.sendEmail(para, assunto, html, "Geração Digital");
}

const seguro = (v) => String(v || "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Manda o link ao cliente uma única vez. Contrato de teste não manda nada. Falha não desfaz a assinatura. */
async function avisarCliente(pool, contratoId, { dados, link, sandbox, enviarEmail }) {
  const { rows } = await pool.query(`SELECT dados->'assinatura'->>'link_enviado_em' AS enviado FROM public.gd_contracts WHERE id = $1`, [contratoId]);
  if (sandbox || rows[0]?.enviado) return;
  // Contrato com o envio segurado: o link fica guardado e só sai por mão de alguém, depois do "pode".
  if (dados.aprovacao?.segurar_cliente === true) return anotar(pool, contratoId, { cliente_segurado: true });
  const para = String(dados.email_contratante || dados.email).trim();
  const html =
    `<p>Olá, ${seguro(dados.representante_nome || dados.responsavel_nome)}!</p>` +
    `<p>O contrato da <b>${seguro(dados.razao_social)}</b> com a Geração Digital está pronto e já foi assinado por nós. Falta a sua assinatura.</p>` +
    `<p><a href="${seguro(link)}">Ler e assinar o contrato</a></p><p>Se o botão não abrir, copie este link: ${seguro(link)}</p>`;
  const ok = await Promise.resolve().then(() => enviarEmail(para, "Seu contrato com a Geração Digital para assinar", html)).catch(() => false);
  await anotar(pool, contratoId, ok
    ? { link_enviado_em: new Date().toISOString() }
    : { erro: "A GD já assinou, mas o e-mail ao cliente não saiu. Copie o link do cliente e mande por outro canal." });
}

/**
 * Contrato com versão aprovada vai para assinatura com o ARQUIVO aprovado, nunca com uma geração nova. O PDF montado
 * agora só empresta a posição das linhas de assinatura. Arquivo sumido ou diferente do hash: nada é enviado.
 */
export async function usarPdfAprovado(contrato, montado, lerArquivo) {
  const aprovacao = contrato.dados?.aprovacao;
  if (!aprovacao?.sha256_pdf) return montado;
  const arquivo = aprovacao.arquivo_chave ? await lerArquivo(aprovacao.arquivo_chave) : null;
  const hash = arquivo?.buffer ? crypto.createHash("sha256").update(arquivo.buffer).digest("hex") : null;
  if (hash !== aprovacao.sha256_pdf) throw new ErroAssinatura("O PDF aprovado não foi encontrado ou não é o mesmo. Nada foi enviado.");
  return Object.assign(Buffer.from(arquivo.buffer), { assinaturas: montado.assinaturas });
}

async function liberarReserva(pool, id, reserva) {
  await pool.query(`UPDATE public.gd_contracts SET provider_id = NULL, provider_name = NULL WHERE id = $1 AND provider_id = $2`, [id, reserva]);
}

/**
 * "Devolver para correção": nada vai ao cliente. Se já existia documento no Autentique, ele é travado antes; sem a
 * confirmação de que travou, a devolução não acontece (nunca duas versões válidas).
 */
export async function devolverParaCorrecao(contratoId, { por, motivo, avisar = async () => {}, pool = pgDatabasePool, autentique = autentiqueReal } = {}) {
  const texto = String(motivo || "").trim();
  if (texto.length < 5) throw new ErroAssinatura("Escreva o que precisa ser corrigido.", 422);
  const contrato = await lerContrato(pool, contratoId);
  if (contrato.status === "assinado" || contrato.signed_file_path) throw new ErroAssinatura("Este contrato já está assinado por todos.");
  if (contrato.status === STATUS_CORRECAO) throw new ErroAssinatura("Este contrato já está em correção.");

  let cancelado = null;
  try {
    let documentoId = contrato.provider_name === PROVEDOR ? contrato.provider_id : null;
    if (documentoId?.startsWith(RESERVA)) documentoId = (await autentique.procurarPorMarca(marcaDo(documentoId)))?.id || null;
    if (documentoId) {
      const doc = await autentique.consultarDocumento(documentoId);
      if (doc.signatures.length >= 2 && doc.signatures.every((s) => s.signed)) {
        throw new ErroAssinatura("Todos já assinaram este contrato. Use Conferir agora.");
      }
      await autentique.cancelarDocumento(documentoId);
      cancelado = documentoId;
    }
  } catch (err) {
    if (err instanceof ErroAssinatura) throw err;
    throw new ErroAssinatura(`Não consegui cancelar o documento antigo, então nada mudou: ${err.message}.`, 502);
  }

  const anterior = contrato.dados?.assinatura || {};
  const registro = { em: new Date().toISOString(), por: por || null, motivo: texto, documento_cancelado: cancelado };
  const { rows } = await pool.query(
    `UPDATE public.gd_contracts
        SET status = $2, provider_name = NULL, provider_id = NULL, sign_url = NULL, updated_at = now(),
            -- A aprovação e o texto congelado valem só para a versão devolvida: a próxima é conferida de novo.
            dados = jsonb_set(CASE WHEN dados ? 'aprovacao' THEN dados - 'aprovacao' - 'texto_final' ELSE COALESCE(dados, '{}'::jsonb) END, '{assinatura}', $3::jsonb)
      WHERE id = $1 AND status <> 'assinado' AND provider_id IS NOT DISTINCT FROM $4 RETURNING *`,
    [contratoId, STATUS_CORRECAO, JSON.stringify({ situacao: "em_correcao", motivo: texto, devolvido_por: por || null, erro: null, devolucoes: [...(anterior.devolucoes || []), registro] }), contrato.provider_id ?? null]
  );
  if (!rows[0]) throw new ErroAssinatura("O contrato mudou enquanto você devolvia. Atualize a tela.");
  if (contrato.dados?.teste !== true) {
    await avisar({ contrato: rows[0], motivo: texto, por }).catch(() => anotar(pool, contratoId, { erro: "Devolvido, mas o aviso no WhatsApp não saiu. Avise quem corrige." }));
  }
  return rows[0];
}

/** Corrigido: a versão nova volta para o Caio revisar. */
export async function voltarParaOCaio(contratoId, { por, avisar = async () => {}, pool = pgDatabasePool } = {}) {
  const contrato = await lerContrato(pool, contratoId);
  if (contrato.status !== STATUS_CORRECAO) throw new ErroAssinatura("Este contrato não está em correção.");
  await pool.query(`UPDATE public.gd_contracts SET status = 'gerado', updated_at = now() WHERE id = $1 AND status = $2`, [contratoId, STATUS_CORRECAO]);
  await anotar(pool, contratoId, { situacao: "com_o_caio", corrigido_por: por || null, corrigido_em: new Date().toISOString(), erro: null });
  const novo = await lerContrato(pool, contratoId);
  if (contrato.dados?.teste !== true) {
    await avisar({ contrato: novo }).catch(() => anotar(pool, contratoId, { erro: "Voltou para o Caio, mas o aviso no WhatsApp não saiu. Avise o Caio." }));
  }
  return novo;
}

/** Pergunta ao Autentique e, só com TODAS as assinaturas e o PDF guardado, marca assinado. */
export async function conferirAssinatura(contratoId, { pool = pgDatabasePool, autentique = autentiqueReal, salvarPdf = saveContractBuffer } = {}) {
  const contrato = await lerContrato(pool, contratoId);
  if (contrato.provider_name !== PROVEDOR || !contrato.provider_id) throw new ErroAssinatura("Este contrato não foi enviado pelo Autentique.");
  if (contrato.status === "assinado" && contrato.signed_file_path) return { situacao: "assinado", contrato };
  if (String(contrato.provider_id).startsWith(RESERVA)) throw new ErroAssinatura("O envio deste contrato não terminou. Use o botão de enviar de novo.");

  try {
    const doc = await autentique.consultarDocumento(contrato.provider_id);
    const assinaturas = (doc.signatures || []).filter((s) => s.public_id);
    const recusa = assinaturas.find((s) => s.rejected?.created_at);
    if (recusa) {
      await anotar(pool, contratoId, { situacao: "recusado", erro: `${recusa.name || recusa.email || "Um signatário"} recusou${recusa.rejected.reason ? `: ${recusa.rejected.reason}` : "."}` });
      return { situacao: "recusado", contrato: await lerContrato(pool, contratoId) };
    }
    const todas = assinaturas.length >= 2 && assinaturas.every((s) => s.signed?.created_at);
    if (!todas) {
      const visto = assinaturas.some((s) => !s.signed && s.viewed?.created_at);
      await anotar(pool, contratoId, { situacao: "aguardando_cliente", cliente_abriu: visto, erro: null });
      return { situacao: "aguardando_cliente", contrato: await lerContrato(pool, contratoId) };
    }

    // Só `signed`: o Autentique também devolve um endereço em `pades`, mas ele dá 404 (visto em sandbox, 17/12/2026).
    const pdf = await autentique.baixarPdf(doc.files?.signed);
    const salvo = await salvarPdf({ clientId: contrato.tenant_id, contractId: contratoId, buffer: pdf, timestamp: Date.now() });
    const prova = {
      provedor: PROVEDOR, documento_id: doc.id, sandbox: contrato.dados?.teste === true,
      sha256_assinado: crypto.createHash("sha256").update(pdf).digest("hex"),
      assinaturas: assinaturas.map((s) => ({ id: s.public_id, nome: s.name || s.user?.name || null, email: s.email || s.user?.email || null, assinou_em: s.signed.created_at, ip: s.signed.ip || null })),
      conferido_em: new Date().toISOString(),
    };
    const nome = `contrato-${contratoId}-assinado.pdf`;
    const { rows } = await pool.query(
      `UPDATE public.gd_contracts
          SET status = 'assinado', signed_file_path = $2, signed_file_name = $3, signed_uploaded_at = now(), signed_uploaded_by = $4, updated_at = now()
        WHERE id = $1 AND status <> 'assinado' RETURNING id`,
      [contratoId, salvo.storageKey, nome, "autentique"]
    );
    await anotar(pool, contratoId, { situacao: "assinado", erro: null, prova });
    if (rows.length) await registrarAssinado(pool, contratoId, prova);
    return { situacao: "assinado", contrato: await lerContrato(pool, contratoId) };
  } catch (err) {
    console.warn(`[assinatura] conferência do contrato ${contratoId}: ${err.message}`);
    await anotar(pool, contratoId, { erro: err.message }).catch(() => {});
    if (err instanceof ErroAssinatura) throw err;
    throw new ErroAssinatura(`Não foi possível conferir a assinatura: ${err.message}.`, 502);
  }
}

/** Prova no histórico do cliente (só insere, nunca altera). Cliente que já passou dessa etapa não volta. */
async function registrarAssinado(pool, contratoId, prova) {
  try {
    const { rows } = await pool.query(
      `SELECT c.id FROM public.gd_clientes c LEFT JOIN public.gd_estados e ON e.codigo = c.estado_atual
        WHERE c.contract_id = $1 AND COALESCE(e.ordem, 0) < 60`,
      [contratoId]
    );
    if (!rows[0]) return;
    await pool.query(
      `SELECT public.gd_registrar_evento($1, 'ASSINADO', now(), false, 'fluxo', 'sistema', 'autentique', $2, $3::jsonb)`,
      [rows[0].id, "Contrato assinado por todos, conferido no Autentique", JSON.stringify({ contract_id: contratoId, ...prova })]
    );
  } catch (err) {
    console.warn(`[assinatura] contrato ${contratoId} assinado, mas o evento do cliente falhou: ${err.message}`);
    await anotar(pool, contratoId, { erro: "Contrato assinado e guardado, mas a etapa do cliente não mudou. Mude na tela do cliente." }).catch(() => {});
  }
}

/** Varredura: confirma sozinha, com ou sem webhook. Poucos por vez (o plano grátis aceita 10 chamadas por minuto). */
export async function conferirPendentes({ pool = pgDatabasePool, limite = 5, ...resto } = {}) {
  const { rows } = await pool.query(
    `SELECT id FROM public.gd_contracts
      WHERE provider_name = $1 AND status = $2 AND provider_id NOT LIKE $3 AND COALESCE(arquivado, false) = false
        AND COALESCE(dados->'assinatura'->>'situacao', '') <> 'recusado'
      ORDER BY dados->'assinatura'->>'atualizado_em' NULLS FIRST LIMIT $4`,
    [PROVEDOR, STATUS_AGUARDANDO, `${RESERVA}%`, limite]
  );
  for (const r of rows) await conferirAssinatura(r.id, { pool, ...resto }).catch(() => {});
  return rows.length;
}

let relogio = null;
export function startAssinaturaScheduler({ intervaloMs = 15 * 60_000 } = {}) {
  if (relogio || configAssinatura().modo === "desligada") return;
  let rodando = false;
  relogio = setInterval(async () => {
    if (rodando) return;
    rodando = true;
    try { await conferirPendentes(); } catch (err) { console.warn("[assinatura] varredura:", err.message); } finally { rodando = false; }
  }, intervaloMs);
  relogio.unref?.();
  console.log("[assinatura] conferência automática no Autentique ligada.");
}
export function stopAssinaturaScheduler() {
  if (relogio) clearInterval(relogio);
  relogio = null;
}
