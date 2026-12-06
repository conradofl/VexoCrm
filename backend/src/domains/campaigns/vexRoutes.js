// "Criar campanha com o Vex" dentro do Vexo: a conversa livre (06/12/2026, pedido do Conrado).
//
// A pessoa conversa com o Vex, joga fotos, vídeo, áudio e links, e o Vex propõe uma ou várias campanhas (teste A/B/C,
// pergunta com opções, bastão...). Esta rota só faz uma volta da conversa (services/vexCriador.js): devolve a resposta
// e as campanhas propostas, já conferidas com as regras do POST /api/campaigns. Quem cria o rascunho é a tela, pelas
// rotas de sempre (separar lote do Banco e POST /api/campaigns como rascunho). Nada aqui grava campanha, lote ou envio,
// e nada dispara. Os arquivos ficam na tela; aqui chegam só nome e tipo.
//
// Uso medido: cada volta e cada evento da tela vão para o log como "[vex-crm]"; os rascunhos ficam marcados em
// analytics_meta.vex.origem = "crm", contáveis por SQL.
import { conversarComVex } from "../../services/vexCriador.js";

const EVENTOS = new Set(["aberto", "rascunho_criado", "desistiu"]);

export function registerVexCampaignRoutes(app, deps) {
  const {
    requireFirebaseAuth,
    requireCampaignDispatchAccess,
    resolveAuthorizedClientId,
    sendError,
    normalizeTenantKey,
    getClientName,
    getLeadClientEvolutionInstances,
    llm,
  } = deps;

  const empresaDo = (req, res, valor) => {
    const pedido = normalizeTenantKey ? normalizeTenantKey(valor) : String(valor ?? "").trim();
    if (!pedido) {
      sendError(res, 400, "MISSING_CLIENT_ID", "Informe a empresa (clientId).");
      return null;
    }
    return resolveAuthorizedClientId(req, res, pedido);
  };
  const quem = (req) => req.authAccess?.email || req.authAccess?.uid || null;

  app.post("/api/campaigns/vex/conversa", requireFirebaseAuth, requireCampaignDispatchAccess, async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clientId = empresaDo(req, res, body.clientId);
    if (!clientId) return;
    let empresa = clientId;
    let chips = [];
    try {
      empresa = (getClientName && (await getClientName(clientId))) || clientId;
    } catch {
      // sem nome, o Vex conversa com o id da empresa
    }
    try {
      const instancias = getLeadClientEvolutionInstances ? (await getLeadClientEvolutionInstances(clientId)) || [] : [];
      chips = instancias.filter((i) => i?.id && i.active !== false).map((i) => ({ id: String(i.id), name: String(i.name || i.id) }));
    } catch {
      // sem chips, o Vex não propõe bastão com chip
    }
    const inicio = Date.now();
    const r = await conversarComVex({ empresa, mensagens: body.mensagens, anexos: body.anexos, chips }, llm ? { llm } : {});
    console.info(
      "[vex-crm]",
      JSON.stringify({
        evento: r.ok ? "conversa" : "conversa_falhou",
        clientId,
        por: quem(req),
        campanhas: r.ok ? r.campanhas.length : 0,
        anexos: Array.isArray(body.anexos) ? body.anexos.length : 0,
        ms: Date.now() - inicio,
        motivo: r.ok ? null : r.erro,
      })
    );
    if (!r.ok) {
      sendError(res, 422, "VEX_NAO_MONTOU", r.erro);
      return;
    }
    res.json({ item: { resposta: r.resposta, campanhas: r.campanhas } });
  });

  // Só registra uso (abriu, criou rascunho, desistiu). Não grava nada no banco.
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
