// "Criar campanha com o Vex" dentro do Vexo (05/12/2026, aprovado pelo Conrado).
//
// A tela pergunta o que a empresa vende, o link, o público e o formato; esta rota só ESCREVE a campanha (textos e
// sequência) com o motor do Vex (services/vexCampanha.js). Quem cria o rascunho é a própria tela, pelas rotas de sempre
// (separar lote do Banco e POST /api/campaigns como rascunho), com as mesmas travas e o mesmo login. Nada aqui grava
// campanha, lote ou envio, e nada dispara.
//
// Uso medido: cada abertura do assistente e cada campanha escrita vão para o log como "[vex-crm]" (empresa, formato,
// quem); os rascunhos ficam marcados em analytics_meta.vex.origem = "crm", contáveis por SQL.
import { escreverCampanhaVex, VEX_FORMATOS } from "../../services/vexCampanha.js";

const EVENTOS = new Set(["aberto", "rascunho_criado", "desistiu"]);

export function registerVexCampaignRoutes(app, deps) {
  const { requireFirebaseAuth, requireCampaignDispatchAccess, resolveAuthorizedClientId, sendError, normalizeTenantKey, getClientName, llm } = deps;

  const empresaDo = (req, res, valor) => {
    const pedido = normalizeTenantKey ? normalizeTenantKey(valor) : String(valor ?? "").trim();
    if (!pedido) {
      sendError(res, 400, "MISSING_CLIENT_ID", "Informe a empresa (clientId).");
      return null;
    }
    return resolveAuthorizedClientId(req, res, pedido);
  };
  const quem = (req) => req.authAccess?.email || req.authAccess?.uid || null;

  app.post("/api/campaigns/vex/textos", requireFirebaseAuth, requireCampaignDispatchAccess, async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = empresaDo(req, res, body.clientId);
    if (!clientId) return;
    const formato = VEX_FORMATOS.includes(body.formato) ? body.formato : "conversa";
    let empresa = clientId;
    try {
      empresa = (getClientName && (await getClientName(clientId))) || clientId;
    } catch {
      // sem nome, o Vex escreve com o id da empresa
    }
    const r = await escreverCampanhaVex(
      { empresa, oferta: body.oferta, link: body.link, formato, publico: String(body.publico || "").slice(0, 300), pedidoPor: quem(req) },
      llm ? { llm } : {}
    );
    console.info("[vex-crm]", JSON.stringify({ evento: r.ok ? "escrito" : "recusado", clientId, formato, por: quem(req), motivo: r.ok ? null : r.erro }));
    if (!r.ok) {
      sendError(res, 422, "VEX_NAO_ESCREVEU", r.erro);
      return;
    }
    res.json({ item: r });
  });

  // Só registra uso (abriu o assistente, criou o rascunho, desistiu). Não grava nada no banco.
  app.post("/api/campaigns/vex/evento", requireFirebaseAuth, requireCampaignDispatchAccess, async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = empresaDo(req, res, body.clientId);
    if (!clientId) return;
    const evento = EVENTOS.has(body.evento) ? body.evento : null;
    if (!evento) {
      sendError(res, 400, "VEX_EVENTO_INVALIDO", "Evento desconhecido.");
      return;
    }
    const campanhaId = typeof body.campanhaId === "string" ? body.campanhaId.slice(0, 64) : null;
    console.info("[vex-crm]", JSON.stringify({ evento, clientId, campanhaId, por: quem(req) }));
    res.json({ ok: true });
  });
}
