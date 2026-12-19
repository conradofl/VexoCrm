// Envio do contrato para o setor jurídico.
//
// Fluxo: gera o PDF (mesma fonte do download) e avisa o jurídico no WhatsApp com
// o link do contrato. O jurídico revisa e assina com a ferramenta própria dele;
// o sistema não assina nada.
//
// Config por tenant fica em tenant_modules.config.gd.juridico:
//   { whatsapp_number, evolution_instance }
// (uma chave antiga slack_channel_id pode existir no banco: fica guardada, ninguém lê.)
import { pgDatabasePool as db } from "../../services/database.js";
import { resolveTenantUuid } from "./tenantResolver.js";
import { sendError } from "../../services/httpInfra.js";
import { extractEvolutionInstanceSlug, sendTextMessageViaEvolution, sendTextViaEvolutionUrl } from "../../services/evolution.js";
// ATENÇÃO (import circular): funciona porque buildContractPdfBuffer é function declaration (tem hoisting).
// NÃO converter para const/arrow function, sob risco de quebra em tempo de execução por TDZ.
import { buildContractPdfBuffer } from "./contractHandlers.js";
import { resolveCandidateEvolutionInstances } from "./contractEvolutionResolver.js";
import { INSTANCIA_JURIDICO_SEM_ENV, instanciaGdDoEnv } from "../../services/defaultInstances.js";

export async function getTenantContratadaConfig(tenantId) {
  const { contratada } = await readGdConfig(tenantId);
  return contratada;
}

async function readGdConfig(tenantId) {
  const { rows } = await db.query(
    `SELECT config FROM public.tenant_modules 
     WHERE tenant_id = $1 OR tenant_id = '00000000-0000-0000-0000-000000000000' 
     ORDER BY (CASE WHEN tenant_id = $1 THEN 0 ELSE 1 END) LIMIT 1`,
    [tenantId]
  );
  const config = rows[0]?.config || {};
  const rawContratada = config.contratada || config?.gd?.contratada || {};
  const contratada = {
    razao_social: String(rawContratada.razao_social || "").trim(),
    cnpj: String(rawContratada.cnpj || "").trim(),
    representante: String(rawContratada.representante || "").trim(),
    endereco: String(rawContratada.endereco || "").trim(),
    telefone: String(rawContratada.telefone || "").trim(),
    email: String(rawContratada.email || "").trim(),
    comarca: String(rawContratada.comarca || "").trim(),
    assinatura: String(rawContratada.assinatura || "").trim(),
  };
  return {
    config,
    juridico: config?.gd?.juridico || {},
    contratada,
  };
}

export async function getJuridicoSettings(req, res) {
  try {
    const tenantId = await resolveTenantUuid(req, res);
    if (!tenantId) return;
    const { juridico, contratada } = await readGdConfig(tenantId);
    res.json({
      success: true,
      data: {
        whatsapp_number: juridico.whatsapp_number || "",
        evolution_instance: juridico.evolution_instance || "",
        contratada,
      },
    });
  } catch (error) {
    console.error("[getJuridicoSettings] Error:", error);
    sendError(res, 500, "INTERNAL_ERROR", "Erro ao carregar as configurações do jurídico.");
  }
}

export async function saveJuridicoSettings(req, res) {
  try {
    const tenantId = await resolveTenantUuid(req, res);
    if (!tenantId) return;
    const {
      whatsapp_number,
      evolution_instance,
      contratada: reqContratada,
    } = req.body || {};

    const { config, contratada: currentContratada } = await readGdConfig(tenantId);

    const mergedContratada = reqContratada ? {
      razao_social: String(reqContratada.razao_social ?? currentContratada.razao_social ?? "").trim(),
      cnpj: String(reqContratada.cnpj ?? currentContratada.cnpj ?? "").trim(),
      representante: String(reqContratada.representante ?? currentContratada.representante ?? "").trim(),
      endereco: String(reqContratada.endereco ?? currentContratada.endereco ?? "").trim(),
      telefone: String(reqContratada.telefone ?? currentContratada.telefone ?? "").trim(),
      email: String(reqContratada.email ?? currentContratada.email ?? "").trim(),
      comarca: String(reqContratada.comarca ?? currentContratada.comarca ?? "").trim(),
      assinatura: String(reqContratada.assinatura ?? currentContratada.assinatura ?? "").trim(),
    } : currentContratada;

    const currentJuridico = config?.gd?.juridico || {};
    const novo = {
      ...config,
      contratada: mergedContratada,
      gd: {
        ...(config.gd || {}),
        juridico: {
          ...currentJuridico,
          whatsapp_number: String(whatsapp_number ?? currentJuridico.whatsapp_number ?? "").trim(),
          evolution_instance: String(evolution_instance ?? currentJuridico.evolution_instance ?? "").trim(),
        },
      },
    };

    await db.query(
      `INSERT INTO public.tenant_modules (tenant_id, config)
       VALUES ($1, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET config = $2`,
      [tenantId, JSON.stringify(novo)]
    );

    res.json({
      success: true,
      data: {
        ...novo.gd.juridico,
        contratada: novo.contratada,
      },
    });
  } catch (error) {
    console.error("[saveJuridicoSettings] Error:", error);
    sendError(res, 500, "INTERNAL_ERROR", "Erro ao salvar as configurações do jurídico.");
  }
}

// Instâncias de WhatsApp da Geração Digital — alimenta o dropdown do painel jurídico.
export async function listEvolutionInstances(req, res) {
  try {
    const tenantId = await resolveTenantUuid(req, res);
    if (!tenantId) return;

    // Apenas instâncias pertencentes à Geração Digital devem aparecer no box de seleção
    const queryStr = `SELECT name, client_id, dispatch_webhook_url, connection_state, chip_state 
   FROM public.lead_client_evolution_instances 
   WHERE active = true AND client_id = 'geracao-digital' 
   ORDER BY (CASE WHEN connection_state IN ('open', 'connected', 'online') OR chip_state = 'connected' THEN 0 ELSE 1 END), is_default DESC, name ASC`;

    const { rows } = await db.query(queryStr);
    res.json({
      success: true,
      data: (rows || []).map((r) => {
        const isConnected =
          ["open", "connected", "online"].includes(String(r.connection_state || "").toLowerCase()) ||
          r.chip_state === "connected";
        return {
          name: r.name,
          technical_name: extractEvolutionInstanceSlug(r.dispatch_webhook_url) || r.name,
          client_id: r.client_id,
          connected: isConnected,
        };
      }),
    });
  } catch (error) {
    console.error("[listEvolutionInstances] Error:", error);
    sendError(res, 500, "INTERNAL_ERROR", "Erro ao listar as instâncias de WhatsApp.");
  }
}

async function sendWhatsapp({ number, text, instance }) {
  const status = await sendTextViaEvolutionUrl({
    url: process.env.GD_EVOLUTION_URL,
    apiKey: process.env.GD_EVOLUTION_TOKEN,
    instance: instance || instanciaGdDoEnv(INSTANCIA_JURIDICO_SEM_ENV),
    number,
    text,
  });
  if (status === "not_configured") return status;
  return status === "sent" ? "sent" : "error";
}

export async function sendContractToJuridico(req, res) {
  try {
    const tenantId = await resolveTenantUuid(req, res);
    if (!tenantId) return;
    const { id } = req.params;

    const { juridico } = await readGdConfig(tenantId);

    let built;
    try {
      built = await buildContractPdfBuffer(tenantId, id);
    } catch (e) {
      if (e.code === "CONTRACT_NOT_FOUND" || e.code === "TEMPLATE_NOT_FOUND") {
        return sendError(res, 404, "NOT_FOUND", e.message);
      }
      throw e;
    }

    const { dados, pdfData } = built;
    const empresa = dados.razao_social || "Cliente";
    const resumo =
      `*Contrato para revisão do jurídico*\n` +
      `• Empresa: ${empresa}\n` +
      `• CNPJ: ${dados.cnpj || "-"}\n` +
      `• Representante: ${dados.representante || "-"}\n` +
      `• Prazo: ${dados.prazo_dias || "-"} dias\n` +
      `Revisar e enviar ao cliente para assinatura.`;

    const pdfUrl = `https://crm.vexoia.com/api/gd/contracts/${id}/pdf`;
    // Os dados de contato do cliente iam numa mensagem à parte no Slack; agora vão no mesmo aviso do WhatsApp
    // (Conrado, 19/12/2026: "as mensagens sempre por whats"). Só jurídico e diretoria recebem; nunca o cliente.
    const whatsappCliente = (dados.telefone || dados.telefone2 || dados.whatsapp || "").trim() || "não informado";
    const mensagemWhatsApp =
      `${resumo}\n` +
      `• WhatsApp do cliente: ${whatsappCliente}\n\n` +
      `👉 *Visualizar / Baixar Contrato para Revisão:*\n` +
      `${pdfUrl}`;

    const candidateInstances = await resolveCandidateEvolutionInstances(db, juridico.evolution_instance);

    // Notificação do WhatsApp configurado do jurídico (se houver)
    if (juridico.whatsapp_number) {
      let waJuridicoEnviado = false;
      const attemptedJuridico = new Set();
      for (const inst of candidateInstances) {
        const slug = typeof inst === "string" ? inst : (inst.slug || String(inst));
        const baseUrl = typeof inst === "object" ? inst.baseUrl : null;
        const webhookToken = typeof inst === "object" ? inst.webhookToken : null;

        if (!slug || attemptedJuridico.has(slug)) continue;
        attemptedJuridico.add(slug);
        try {
          await sendTextMessageViaEvolution({
            instanceName: slug,
            baseUrl: baseUrl || undefined,
            webhookToken: webhookToken || undefined,
            number: juridico.whatsapp_number,
            text: mensagemWhatsApp,
          });
          waJuridicoEnviado = true;
          break;
        } catch (waErr) {
          console.warn(`[sendContractToJuridico] WhatsApp do jurídico via Evolution ("${slug}") falhou:`, waErr?.message || waErr);
        }
      }

      if (!waJuridicoEnviado) {
        try {
          const fallbackSlug = candidateInstances[0]?.slug || candidateInstances[0] || juridico.evolution_instance;
          await sendWhatsapp({
            number: juridico.whatsapp_number,
            instance: typeof fallbackSlug === "string" ? fallbackSlug : String(fallbackSlug),
            text: mensagemWhatsApp,
          });
        } catch (waFallbackErr) {
          console.warn("[sendContractToJuridico] Fallback sendWhatsapp do jurídico falhou:", waFallbackErr?.message || waFallbackErr);
        }
      }
    }

    // Aviso no WhatsApp da diretoria: só o Caio (Conrado, 16/12/2026). O segundo número era o chip de vendas.
    const diretoriaWhatsAppNumeros = [process.env.GD_CAIO_WHATSAPP || "5534997719779"];

    for (const numero of diretoriaWhatsAppNumeros) {
      let enviado = false;
      const attempted = new Set();

      for (const inst of candidateInstances) {
        const slug = typeof inst === "string" ? inst : (inst.slug || String(inst));
        const baseUrl = typeof inst === "object" ? inst.baseUrl : null;
        const webhookToken = typeof inst === "object" ? inst.webhookToken : null;

        if (!slug || attempted.has(slug)) continue;
        attempted.add(slug);

        try {
          await sendTextMessageViaEvolution({
            instanceName: slug,
            baseUrl: baseUrl || undefined,
            webhookToken: webhookToken || undefined,
            number: numero,
            text: mensagemWhatsApp,
          });
          enviado = true;
          break;
        } catch (err) {
          console.warn(`[sendContractToJuridico] Falha no envio para ${numero} via "${slug}":`, err?.message || err);
        }
      }

      if (!enviado) {
        try {
          const fallbackSlug = candidateInstances[0]?.slug || candidateInstances[0] || juridico.evolution_instance;
          await sendWhatsapp({
            number: numero,
            text: mensagemWhatsApp,
            instance: typeof fallbackSlug === "string" ? fallbackSlug : String(fallbackSlug),
          });
        } catch (errSw) {
          console.warn(`[sendContractToJuridico] Fallback sendWhatsapp falhou para ${numero}:`, errSw?.message || errSw);
        }
      }
    }

    await db.query(
      `UPDATE gd_contracts SET status = 'em_revisao_juridico', updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId]
    );

    res.json({ success: true, whatsapp: "sent" });
  } catch (error) {
    console.error("[sendContractToJuridico] Error:", error);
    if (!res.headersSent) {
      sendError(res, 500, "INTERNAL_ERROR", error.message || "Erro ao enviar o contrato ao jurídico.");
    }
  }
}
