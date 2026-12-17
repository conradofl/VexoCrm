import express from "express";
import { requireFirebaseAuth } from "../../access/middlewares.js";
import {
  requireVexoCommercialAccess,
  makeVexoCommercialRowGuard,
} from "../../access/vexoCommercialGate.js";
import { pgDatabasePool } from "../../services/database.js";
import {
  listContractTemplates,
  getContractTemplate,
  createContractTemplate,
  updateContractTemplate,
  deleteContractTemplate,
  createContract,
  listContracts,
  getContract,
  updateContract,
  generateContractPdf,
  uploadSignedContract,
  downloadSignedContract,
  notificarDiretoriaWhatsapp,
} from "./contractHandlers.js";
import { extractContractData } from "./contractExtract.js";
import {
  getJuridicoSettings,
  saveJuridicoSettings,
  listEvolutionInstances,
  sendContractToJuridico,
} from "./juridicoHandlers.js";
import { aprovarEEnviarParaAssinatura, conferirAssinaturaDoContrato, contratoCorrigido, devolverContrato, verConfigAssinatura } from "./assinaturaHandlers.js";

export function registerContractRoutes(app) {
  // Assinatura eletrônica (Autentique). Desligada por padrão: ver assinaturaConfig.js.
  app.get("/api/gd/assinatura/config", requireFirebaseAuth, verConfigAssinatura);
  // Contratos do Comercial Vexo moram na mesma tabela dos da Geração Digital,
  // separados só por owner_company. Nas rotas por :id o dono não vem na
  // requisição, vem na linha — daí o row guard.
  // Getter, não o pool: pgDatabasePool só é atribuído no initDatabase, e o
  // registro das rotas acontece antes — passar o valor capturaria null.
  const guardContratoVexo = makeVexoCommercialRowGuard(() => pgDatabasePool, "gd_contracts");

  // Jurídico: configuração (canal do Slack + WhatsApp + instância) e envio.
  app.get("/api/gd/juridico-settings", requireFirebaseAuth, getJuridicoSettings);
  app.put("/api/gd/juridico-settings", requireFirebaseAuth, saveJuridicoSettings);
  app.get("/api/gd/evolution-instances", requireFirebaseAuth, listEvolutionInstances);
  app.post("/api/gd/contracts/:id/enviar-juridico", requireFirebaseAuth, guardContratoVexo, sendContractToJuridico);
  app.post("/api/gd/contracts/:id/notificar-diretoria", requireFirebaseAuth, guardContratoVexo, notificarDiretoriaWhatsapp);
  app.get("/api/gd/contract-templates", requireFirebaseAuth, listContractTemplates);
  app.get("/api/gd/contract-templates/:id", requireFirebaseAuth, getContractTemplate);
  app.post("/api/gd/contract-templates", requireFirebaseAuth, createContractTemplate);
  app.put("/api/gd/contract-templates/:id", requireFirebaseAuth, updateContractTemplate);
  app.delete("/api/gd/contract-templates/:id", requireFirebaseAuth, deleteContractTemplate);
  
  // Preenchimento assistido por IA: recebe texto colado, devolve campos.
  app.post("/api/gd/contracts/extract", requireFirebaseAuth, extractContractData);

  app.post("/api/gd/contracts", requireFirebaseAuth, requireVexoCommercialAccess, createContract);
  app.get("/api/gd/contracts", requireFirebaseAuth, requireVexoCommercialAccess, listContracts);
  app.get("/api/gd/contracts/:id", requireFirebaseAuth, guardContratoVexo, getContract);
  app.put("/api/gd/contracts/:id", requireFirebaseAuth, requireVexoCommercialAccess, guardContratoVexo, updateContract);
  
  // Acesso ao PDF do contrato: aceita autenticação via header (CRM web) ou acesso direto via link (WhatsApp da diretoria/cliente).
  // O guardContratoVexo garante que contratos restritos (owner_company = 'vexo') continuem bloqueados.
  const optionalAuthForPdf = (req, res, next) => {
    if (req.headers.authorization) {
      return requireFirebaseAuth(req, res, next);
    }
    next();
  };

  app.get("/api/gd/contracts/:id/pdf", optionalAuthForPdf, guardContratoVexo, generateContractPdf);

  // Contrato assinado externamente (ex: gov.br): upload e download byte a byte com trava de tenant
  app.post(
    "/api/gd/contracts/:id/signed",
    requireFirebaseAuth,
    guardContratoVexo,
    express.raw({ type: ["application/pdf", "application/octet-stream"], limit: "25mb" }),
    uploadSignedContract
  );
  app.get("/api/gd/contracts/:id/signed", requireFirebaseAuth, guardContratoVexo, downloadSignedContract);
  app.post("/api/gd/contracts/:id/assinatura", requireFirebaseAuth, guardContratoVexo, aprovarEEnviarParaAssinatura);
  app.post("/api/gd/contracts/:id/assinatura/devolver", requireFirebaseAuth, guardContratoVexo, devolverContrato);
  app.post("/api/gd/contracts/:id/assinatura/corrigido", requireFirebaseAuth, guardContratoVexo, contratoCorrigido);
  app.post("/api/gd/contracts/:id/assinatura/conferir", requireFirebaseAuth, guardContratoVexo, conferirAssinaturaDoContrato);
}
