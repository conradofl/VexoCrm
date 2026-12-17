import { pgDatabasePool } from "../../services/database.js";
import { sendError } from "../../services/httpInfra.js";
import { resolveTenantUuid } from "./tenantResolver.js";
import { getContractBuffer } from "../../services/storage.js";
import { buildContractPdfBuffer } from "./contractHandlers.js";
import { configAssinatura, podeAprovarContrato } from "./assinaturaConfig.js";
import { instanciaGdDoEnv } from "../../services/defaultInstances.js";
import { sendTextMessageViaEvolution } from "../../services/evolution.js";
import { conferirAssinatura, devolverParaCorrecao, enviarParaAssinatura, usarPdfAprovado, voltarParaOCaio } from "./assinaturaService.js";

export const montarPdfDoContrato = async (contrato) =>
  usarPdfAprovado(contrato, (await buildContractPdfBuffer(contrato.tenant_id, contrato.id)).pdfData, getContractBuffer);

/** Prova do clique: quem (login), de onde e em que aparelho. */
const provaDoClique = (req) => ({
  login: req.authAccess?.email || null,
  ip: String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim() || null,
  aparelho: String(req.headers["user-agent"] || "").slice(0, 200) || null,
});

async function contratoDoTenant(req, res) {
  const tenantId = await resolveTenantUuid(req, res);
  if (!tenantId) return null;
  const { rows } = await pgDatabasePool.query(`SELECT id FROM public.gd_contracts WHERE id = $1 AND tenant_id = $2`, [req.params.id, tenantId]);
  if (!rows[0]) { sendError(res, 404, "NOT_FOUND", "Contrato não encontrado"); return null; }
  return rows[0].id;
}

const responderErro = (res, err) =>
  err?.http ? sendError(res, err.http, "ASSINATURA", err.message) : (console.error("[assinatura]", err?.message), sendError(res, 500, "INTERNAL_ERROR", "Erro na assinatura do contrato."));

export function verConfigAssinatura(req, res) {
  const c = configAssinatura();
  res.json({ modo: c.modo, pode_aprovar: podeAprovarContrato(req.authAccess, c) });
}

/** "Aprovar e assinar": revisão e assinatura da GD são a mesma etapa. */
export async function aprovarEEnviarParaAssinatura(req, res) {
  try {
    if (!podeAprovarContrato(req.authAccess)) return sendError(res, 403, "FORBIDDEN", "Só o Caio pode aprovar e assinar.");
    const id = await contratoDoTenant(req, res);
    if (!id) return;
    const r = await enviarParaAssinatura(id, { por: req.authAccess?.email || req.authAccess?.uid, clique: provaDoClique(req), montarPdf: montarPdfDoContrato });
    res.json({ success: true, link: r.link, contrato: r.contrato });
  } catch (err) { responderErro(res, err); }
}

export async function conferirAssinaturaDoContrato(req, res) {
  try {
    const id = await contratoDoTenant(req, res);
    if (!id) return;
    const r = await conferirAssinatura(id);
    res.json({ success: true, situacao: r.situacao, contrato: r.contrato });
  } catch (err) { responderErro(res, err); }
}

const TELA = "https://crm.vexoia.com/crm/contratos-gd";
const avisarNoWhatsApp = (number, texto) => sendTextMessageViaEvolution({ instanceName: instanciaGdDoEnv() || "vexo-adm", number, text: texto });

/** "Devolver para correção": o motivo é obrigatório e chega a quem corrige. */
export async function devolverContrato(req, res) {
  try {
    if (configAssinatura().modo === "desligada") return sendError(res, 503, "ASSINATURA", "A assinatura pelo Autentique está desligada.");
    if (!podeAprovarContrato(req.authAccess)) return sendError(res, 403, "FORBIDDEN", "Só o Caio pode devolver o contrato.");
    const id = await contratoDoTenant(req, res);
    if (!id) return;
    const contrato = await devolverParaCorrecao(id, {
      por: req.authAccess?.email || req.authAccess?.uid,
      motivo: req.body?.motivo,
      avisar: ({ contrato: c, motivo }) =>
        avisarNoWhatsApp(process.env.GD_CORRECAO_WHATSAPP || "5534997817660", `↩️ *Contrato devolvido para correção*\n\n*Cliente:* ${c.dados?.razao_social}\n*O que corrigir:* ${motivo}\n\nCorrija e devolva ao Caio: ${TELA}`),
    });
    res.json({ success: true, contrato });
  } catch (err) { responderErro(res, err); }
}

export async function contratoCorrigido(req, res) {
  try {
    if (configAssinatura().modo === "desligada") return sendError(res, 503, "ASSINATURA", "A assinatura pelo Autentique está desligada.");
    const id = await contratoDoTenant(req, res);
    if (!id) return;
    const contrato = await voltarParaOCaio(id, {
      por: req.authAccess?.email || req.authAccess?.uid,
      avisar: ({ contrato: c }) =>
        avisarNoWhatsApp(process.env.GD_CAIO_WHATSAPP || "5534997719779", `📄 *Contrato corrigido*\n\n*Cliente:* ${c.dados?.razao_social}\n\nConfira e escolha *Aprovar e assinar* ou *Devolver para correção*: ${TELA}`),
    });
    res.json({ success: true, contrato });
  } catch (err) { responderErro(res, err); }
}
