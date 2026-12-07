// backend/src/test/leadCaptureWhatsappAnuncio.test.js
// Formulário "whatsapp-anuncio": conversa que chegou no WhatsApp por anúncio vira lead com a origem,
// sem mensagem nenhuma (quem já conversa é o atendente do Zap), sem boas-vindas e sem aviso de diagnóstico.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { registerLeadCaptureRoutes } from "../domains/leads/captureRoutes.js";
import { resetCaptureRateLimit, resolveCaptureForm } from "../services/leadCapture.js";
import * as evolutionModule from "../services/evolution.js";
import * as leadUpsertModule from "../services/leadUpsert.js";

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(s) { this.statusCode = s; return this; },
    json(b) { this.body = b; return this; },
  };
}

function getHandler(deps) {
  const routes = {};
  registerLeadCaptureRoutes({ post: (p, ...h) => { routes[p] = h[h.length - 1]; } }, deps);
  return routes["/api/public/leads/capture"];
}

describe("formulario=whatsapp-anuncio", () => {
  let pool;
  let deps;

  beforeEach(() => {
    resetCaptureRateLimit();
    vi.restoreAllMocks();
    pool = { query: vi.fn(async () => ({ rows: [], rowCount: 1 })) };
    deps = { pgDatabasePool: pool, sendError: (res, status, code, message) => res.status(status).json({ error: code, message }) };
  });

  it("é reconhecido, sem auto-resposta, sem aviso e sem boas-vindas", () => {
    const f = resolveCaptureForm("whatsapp-anuncio");
    expect(f).toMatchObject({ key: "whatsapp-anuncio", tag: "whatsapp-anuncio", autoReply: false, ownerAlert: false });
    expect(f.boasVindas).toBeUndefined();
  });

  it("grava o lead com a etiqueta e a origem do anúncio e não manda nada", async () => {
    const upsertSpy = vi.spyOn(leadUpsertModule, "upsertLeadByPhone").mockResolvedValue("inserted");
    const sendSpy = vi.spyOn(evolutionModule, "sendTextMessageViaEvolution").mockResolvedValue({ success: true });

    const res = fakeRes();
    await getHandler(deps)(
      {
        headers: { "x-forwarded-for": "200.1.2.4" },
        body: {
          formulario: "whatsapp-anuncio",
          fullName: "Contato WhatsApp",
          phone: "(34) 99999-0001",
          attribution: { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "whatsapp-anuncio", utm_content: "Posso ter mais informações sobre isso?" },
        },
      },
      res
    );
    await new Promise((r) => setTimeout(r, 20));

    expect(res.statusCode).toBe(200);
    expect(upsertSpy).toHaveBeenCalledWith(
      pool,
      "vexo-adm",
      "5534999990001",
      expect.objectContaining({ tags: ["whatsapp-anuncio"], lead_origin: "whatsapp-anuncio" }),
      expect.anything()
    );
    expect(sendSpy).not.toHaveBeenCalled();
    const sqls = pool.query.mock.calls.map(([sql]) => String(sql));
    expect(sqls.some((s) => /campaign_dispatches|Boas-vindas|public\.campaigns/i.test(s))).toBe(false);
  });
});
