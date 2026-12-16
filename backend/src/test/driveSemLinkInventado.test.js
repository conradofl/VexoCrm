// 16/12/2026: sem permissão ou sem espaço no Drive, o sistema montava um link que não abre e dizia que deu certo
// (os 4 documentos da Ótica Visão Prime, 12/11). Fora do ambiente de teste, falha tem de aparecer como falha.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateDriveFolder, setupClientDriveFolders, uploadFileToDrive } from "../services/googleDriveClientSetup.js";
import { formatarMensagemWhatsAppCaio } from "../services/gdCommercialPresentationWorkflowService.js";

describe("Drive em produção nunca devolve link inventado", () => {
  const ambiente = { ...process.env };
  beforeEach(() => {
    process.env = { ...ambiente, NODE_ENV: "production" };
    for (const k of Object.keys(process.env)) if (/^VITEST|GOOGLE_|FIREBASE_/.test(k)) delete process.env[k];
  });
  afterEach(() => { process.env = { ...ambiente }; vi.unstubAllGlobals(); });

  it("sem credencial: erro em pasta, subpasta e arquivo, mesmo com allowMockFallback", async () => {
    await expect(setupClientDriveFolders({ clientName: "X", allowMockFallback: true })).rejects.toThrow(/credencial/);
    await expect(getOrCreateDriveFolder({ folderName: "X" })).rejects.toThrow(/credencial/);
    await expect(uploadFileToDrive({ fileName: "x", fileBuffer: Buffer.from("x") })).rejects.toThrow(/credencial/);
  });

  it("aviso ao Caio diz o que não foi para o Drive", () => {
    const t = formatarMensagemWhatsAppCaio({ prospectName: "X", nicho: "Y", paletaCores: { primaria: "#000", secundaria: "#111", destaque: "#222" }, pptxLink: null, pdfLink: null, logoLink: null, folderLink: null });
    expect(t).not.toMatch(/https?:|null|undefined/);
    expect(t.match(/não foi para o Drive/g)).toHaveLength(4);
  });
});
