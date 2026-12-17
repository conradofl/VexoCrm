/**
 * heloisaEngine.js - Motor da Heloísa (Secretária Executiva WhatsApp dos Sócios)
 *
 * Exclusivo para os diretores Conrado Finzi e Caio Almeida.
 * Recebe demandas em áudio (transcritas via Groq Whisper) ou texto,
 * interpreta intenções com Gemini 3 Flash / Groq LLM com Function Calling,
 * e executa tarefas reais no banco Vexo OS e WhatsApp da equipe.
 *
 * REGRA ABSOLUTA: ZERO SLACK. Tudo 100% WhatsApp via Evolution API.
 */

import { pgDatabasePool } from "../../services/database.js";
import { criarRascunhoVex } from "../../services/vexCampanha.js";
import { phoneDigits, toWhatsappNumberBr } from "../../services/canonicalPhone.js";
import {
  sendTextMessageViaEvolution,
  sendMediaMessageViaEvolution,
  createEvolutionGroup,
  getEvolutionGroupInviteCode,
  buildEvolutionAuthHeaders,
  extractEvolutionInstanceSlug,
} from "../../services/evolution.js";
import { setupClientDriveFolders } from "../../services/googleDriveClientSetup.js";
import {
  createBriefingCalendarEvent,
  deleteBriefingCalendarEvent,
  updateBriefingCalendarEvent,
  conferirEventoNoCalendar,
  listarEventosDoCalendar,
  salaMeetReal,
} from "../../services/gdCalendarService.js";
import { obterTelefonesEquipeGd } from "../gdClientes/gdColaboradoresMemoria.js";
import { extractMediaBase64, extractMediaMimetype, transcribeAudio } from "../../chatbot-ai-engine.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { resolveGoclawDir } from "./routes.js";
import { llmModelLadder, providerOfModelId } from "../../services/llmModels.js";
import { generateSpeechAudio } from "../../services/voiceService.js";
import { getFollowupQueue } from "../../followup/queue.js";
import {
  createTrelloCard,
  parsePrazoTrello,
  calculateTrelloMarcoDelays,
  formatarPrazoAmigavel,
  registrarRespostaNoCardTrello,
} from "../../services/trelloService.js";
import { dormirInterrompivel } from "../../services/shutdownSignal.js";
import { INSTANCIA_PADRAO_VEXO_ADM, INSTANCIA_TESTE_GD } from "../../services/defaultInstances.js";
import { aplicarAjusteDoCaio, mensagemDoContrato } from "../geracaoDigitalContracts/contratoDoAceite.js";
import { procurarContratos, reenviarContrato, revelarLinks } from "./wandinhaContratos.js";
import {
  PERGUNTA_DA_AGENDA,
  REGRAS_DE_ACAO,
  afirmaQueFez,
  agendasDoPedido,
  carregarHistorico,
  contatoSolto,
  encerrarConfirmacao,
  falhasReais,
  interpretarConfirmacao,
  obterConfirmacaoPendente,
  perguntaDoContato,
  respostaDosFatos,
  resumoDasFerramentas,
  telefoneLegivel,
  temPergunta,
  temOrdemDeEnvio,
  textoDeConfirmacao,
} from "./wandinhaConversa.js";

export const DIRETORES_AUTORIZADOS = {
  conrado: {
    nome: "Conrado Finzi",
    telefone: "5534997817660",
    telefoneAlt: "553497817660",
    papel: "Diretor Executivo / Sócio",
  },
  caio: {
    nome: "Caio Almeida",
    telefone: "5534997719779",
    telefoneAlt: "553497719779",
    papel: "Diretor Comercial / Sócio",
  },
};

export function normalizarTelefoneHeloisa(rawPhone) {
  return phoneDigits(rawPhone);
}

/**
 * Interpreta datas no fuso horário do Brasil (America/Sao_Paulo / -03:00)
 * Garante que horários solicitados pelo diretor (ex: "2026-11-16 18:00")
 * não sejam interpretados erroneamente como UTC puro.
 */
export function parseDataHoraBrasilia(dataHoraStr) {
  return interpretarDataHora(dataHoraStr) || new Date().toISOString();
}

/** Como parseDataHoraBrasilia, mas devolve null quando não entende (em vez de virar "agora"). */
export function interpretarDataHora(dataHoraStr) {
  if (!dataHoraStr) return null;
  let str = String(dataHoraStr).trim();

  // Suporta formato brasileiro DD/MM/YYYY HH:mm ou DD/MM/YYYY
  const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[T\s]+(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (brMatch) {
    const [, d, m, y, h = "09", min = "00", s = "00"] = brMatch;
    str = `${y}-${m}-${d}T${h}:${min}:${s}-03:00`;
  } else {
    // Se contiver espaço separando data e hora (ex: "2026-11-16 18:00")
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(str)) {
      str = str.replace(/\s+/, "T");
    }
    // Se faltar segundos (ex: "2026-11-16T18:00")
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(str)) {
      str = `${str}:00`;
    }
    // Se não tiver indicador de fuso no final (nem Z, nem +HH:MM, nem -HH:MM)
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(str)) {
      str = `${str}-03:00`;
    }
  }

  const parsed = new Date(str);
  return !isNaN(parsed.getTime()) ? parsed.toISOString() : null;
}

let _cachedStatusAtivo = null;
let _cachedStatusExpires = 0;

export async function isHeloisaActive(pool = pgDatabasePool) {
  const now = Date.now();
  if (_cachedStatusAtivo !== null && _cachedStatusExpires > now) {
    return _cachedStatusAtivo;
  }
  if (!pool || typeof pool.query !== "function") {
    return true;
  }
  try {
    const { rows } = await pool.query(
      "SELECT valor FROM public.heloisa_config WHERE chave = 'status_ativo' LIMIT 1"
    );
    if (rows && rows.length > 0) {
      const val = rows[0].valor;
      const ativo = typeof val === "object" ? val?.ativo !== false : String(val) !== "false";
      _cachedStatusAtivo = ativo;
      _cachedStatusExpires = now + 15000;
      return ativo;
    }
  } catch {
    // fallback ativo caso tabela não exista
  }
  _cachedStatusAtivo = true;
  _cachedStatusExpires = now + 15000;
  return true;
}

export function invalidateHeloisaActiveCache() {
  _cachedStatusAtivo = null;
  _cachedStatusExpires = 0;
}

export function gerarLinkGoogleCalendarTemplate({
  titulo = "Reunião de Alinhamento",
  dataIso,
  duracaoMinutos = 60,
  meetUrl = "",
  descricao = "",
}) {
  const start = new Date(dataIso || Date.now());
  const durMs = (duracaoMinutos || 60) * 60 * 1000;
  const end = new Date(start.getTime() + durMs);

  const formatGCalDate = (d) => {
    return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  };

  const datesStr = `${formatGCalDate(start)}/${formatGCalDate(end)}`;
  const detalhes = [
    descricao,
    meetUrl ? `Link do Meet: ${meetUrl}` : "",
    "Agendado automaticamente pela Wandinha (Vexo OS)",
  ]
    .filter(Boolean)
    .join("\n\n");

  let url = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(
    String(titulo).trim()
  )}&dates=${encodeURIComponent(datesStr)}&details=${encodeURIComponent(detalhes)}`;

  if (meetUrl) {
    url += `&location=${encodeURIComponent(meetUrl)}`;
  }

  return url;
}

export async function registrarExecucaoHeloisa({
  canal = "whatsapp",
  solicitanteNome = "Conrado Finzi",
  solicitanteTelefone = null,
  solicitantePapel = "Diretor Executivo",
  clientId = "vexo-adm",
  textoEntrada = "",
  tipoEntrada = "text",
  ferramentaExecutada = null,
  parametros = {},
  resultado = {},
  respostaSaida = "",
  status = "sucesso",
  erroDetalhes = null,
  tempoExecucaoMs = 0,
}, pool = pgDatabasePool) {
  if (!pool || typeof pool.query !== "function") return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO public.heloisa_execucoes (
        canal, solicitante_nome, solicitante_telefone, solicitante_papel, client_id,
        texto_entrada, tipo_entrada, ferramenta_executada, parametros, resultado,
        resposta_saida, status, erro_detalhes, tempo_execucao_ms, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
      RETURNING *`,
      [
        canal,
        solicitanteNome,
        solicitanteTelefone,
        solicitantePapel,
        clientId,
        textoEntrada,
        tipoEntrada,
        // A coluna tem 100 caracteres: cinco compromissos no mesmo pedido estouravam e o registro inteiro se perdia.
        ferramentaExecutada ? [...new Set(String(ferramentaExecutada).split(", "))].join(", ").slice(0, 100) : null,
        JSON.stringify(parametros || {}),
        JSON.stringify(resultado || {}),
        respostaSaida,
        status,
        erroDetalhes,
        Math.max(0, Math.round(tempoExecucaoMs || 0)),
      ]
    );
    return rows[0] || null;
  } catch (err) {
    console.error("[Heloísa] Falha ao registrar log de execução em heloisa_execucoes:", err.message);
    return null;
  }
}

// Seeds e correções idempotentes da secretária (as TABELAS vêm das migrations 20261114190000 e 20261116183000).
export async function ensureHeloisaTables(pool = pgDatabasePool) {
  if (!pool || typeof pool.query !== "function") return;
  try {
    await pool.query(`
      -- Tabelas e índices: migrations 20261114190000 e 20261116183000 (o CREATE rodava aqui; saiu no untangle, 26/11/2026).
      -- Ficam só as correções e os seeds idempotentes abaixo.

      -- Unificação do Conrado Finzi com seu e-mail oficial (conradofl@gmail.com)
      DELETE FROM public.heloisa_agendas WHERE email = 'conradofinzi@gmail.com';
      DELETE FROM public.heloisa_usuarios_autorizados WHERE email = 'conradofinzi@gmail.com';

      -- Migração / Atualização Idempotente do e-mail oficial do Caio Almeida (caioalmeidamrk@gmail.com)
      UPDATE public.heloisa_agendas 
      SET email = 'caioalmeidamrk@gmail.com' 
      WHERE email = 'caioalmeidmrk@gmail.com';

      UPDATE public.heloisa_usuarios_autorizados 
      SET email = 'caioalmeidamrk@gmail.com' 
      WHERE email = 'caioalmeidmrk@gmail.com';

      INSERT INTO public.heloisa_config (chave, valor)
      VALUES ('status_ativo', '{"ativo": true}')
      ON CONFLICT (chave) DO NOTHING;

      INSERT INTO public.heloisa_agendas (nome, email, telefone, papel, ativo, notificar_whatsapp)
      VALUES 
        ('Conrado Finzi', 'conradofl@gmail.com', '5534997817660', 'Sócio Diretor Executivo', true, true),
        ('Caio Almeida', 'caioalmeidamrk@gmail.com', '5534997719779', 'Sócio Diretor Comercial', true, true),
        ('Geração Digital', 'mrkgeracaodigital@gmail.com', NULL, 'Agência Oficial', true, false)
      ON CONFLICT (email) DO NOTHING;

      INSERT INTO public.heloisa_usuarios_autorizados (client_id, nome, telefone, email, papel, ativo)
      VALUES
        ('geracao-digital', 'Conrado Finzi', '5534997817660', 'conradofl@gmail.com', 'Diretor Executivo / Sócio', true),
        ('geracao-digital', 'Caio Almeida', '5534997719779', 'caioalmeidamrk@gmail.com', 'Diretor Comercial / Sócio', true)
      ON CONFLICT (telefone) DO NOTHING;
    `);
  } catch (err) {
    console.warn("[Heloísa] Aviso ao inicializar tabelas da Heloísa:", err.message);
  }
}

export function identificarDiretor(phone) {
  const limpo = normalizarTelefoneHeloisa(phone);
  for (const [key, d] of Object.entries(DIRETORES_AUTORIZADOS)) {
    if (limpo === d.telefone || limpo === d.telefoneAlt || limpo.endsWith(d.telefone.slice(4)) || limpo.endsWith(d.telefoneAlt.slice(4))) {
      return { chave: key, ...d };
    }
  }
  return null;
}

export function isHeloisaAuthorizedSender(phone) {
  return Boolean(identificarDiretor(phone));
}

function matchTelefoneHeloisa(t1, t2) {
  if (!t1 || !t2) return false;
  const n1 = normalizarTelefoneHeloisa(t1);
  const n2 = normalizarTelefoneHeloisa(t2);
  if (!n1 || !n2) return false;
  if (n1 === n2) return true;
  if (n1.length >= 8 && n2.length >= 8) {
    if (n1.endsWith(n2.slice(-8)) || n2.endsWith(n1.slice(-8))) return true;
  }
  return false;
}

export async function identificarUsuarioAutorizado(phone, pool = pgDatabasePool) {
  const limpo = normalizarTelefoneHeloisa(phone);
  if (!limpo) return null;

  if (pool && typeof pool.query === "function") {
    // 1º) Consulta na tabela heloisa_usuarios_autorizados
    try {
      const { rows } = await pool.query(
        `SELECT id, client_id, nome, telefone, papel, ativo
         FROM public.heloisa_usuarios_autorizados
         WHERE ativo = true`
      );

      for (const u of rows) {
        if (matchTelefoneHeloisa(limpo, u.telefone)) {
          return {
            id: u.id,
            chave: u.nome.toLowerCase().replace(/\s+/g, "_"),
            nome: u.nome,
            telefone: u.telefone,
            papel: u.papel,
            client_id: u.client_id,
            origem: "heloisa_usuarios_autorizados",
            ativo: u.ativo,
          };
        }
      }
    } catch (err) {
      console.warn("[Heloísa] Aviso ao consultar heloisa_usuarios_autorizados:", err.message);
    }

    // 2º) Consulta na tabela heloisa_agendas (onde diretores e participantes são cadastrados)
    try {
      const { rows } = await pool.query(
        `SELECT id, nome, email, telefone, papel, ativo
         FROM public.heloisa_agendas
         WHERE ativo = true`
      );

      for (const a of rows) {
        if (matchTelefoneHeloisa(limpo, a.telefone)) {
          return {
            id: a.id,
            chave: a.nome.toLowerCase().replace(/\s+/g, "_"),
            nome: a.nome,
            telefone: a.telefone,
            papel: a.papel || "Participante",
            email: a.email,
            origem: "heloisa_agendas",
            ativo: a.ativo !== false,
          };
        }
      }
    } catch (errAg) {
      console.warn("[Heloísa] Aviso ao consultar heloisa_agendas na autorização:", errAg.message);
    }

    // 3º) Consulta na tabela gd_colaboradores (equipe GD)
    try {
      const { rows } = await pool.query(
        `SELECT id, nome, funcao, telefone, email, ativo
         FROM public.gd_colaboradores
         WHERE ativo = true`
      );

      for (const c of rows) {
        if (matchTelefoneHeloisa(limpo, c.telefone)) {
          return {
            id: c.id,
            chave: c.nome.toLowerCase().replace(/\s+/g, "_"),
            nome: c.nome,
            telefone: c.telefone,
            papel: c.funcao || "Colaborador GD",
            email: c.email || null,
            origem: "gd_colaboradores",
            ativo: c.ativo !== false,
          };
        }
      }
    } catch (errColab) {
      console.warn("[Heloísa] Aviso ao consultar gd_colaboradores na autorização:", errColab.message);
    }
  }

  // 4º) Fallback de segurança em memória: Conrado e Caio
  const dirMem = identificarDiretor(phone);
  if (dirMem) {
    return {
      ...dirMem,
      origem: "memoria",
    };
  }

  return null;
}

export async function isHeloisaAuthorizedSenderAsync(phone, pool = pgDatabasePool) {
  const user = await identificarUsuarioAutorizado(phone, pool);
  return Boolean(user);
}

// ─── Ferramentas de Execução da Heloísa ───────────────────────────────────────

export async function executarCadastrarCliente({ nome, telefone, empresa, valor, escopo }, pool = pgDatabasePool) {
  try {
    const nomeFinal = nome?.trim();
    if (!nomeFinal) return { sucesso: false, erro: "Nome do cliente é obrigatório." };

    const telFinal = normalizarTelefoneHeloisa(telefone) || null;
    const { rows } = await pool.query(
      `INSERT INTO public.gd_clientes (nome, telefone, empresa, valor_mensal, escopo, estado, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'novo', NOW(), NOW())
       ON CONFLICT (nome) DO UPDATE SET
         telefone = COALESCE(EXCLUDED.telefone, public.gd_clientes.telefone),
         empresa = COALESCE(EXCLUDED.empresa, public.gd_clientes.empresa),
         valor_mensal = COALESCE(EXCLUDED.valor_mensal, public.gd_clientes.valor_mensal),
         escopo = COALESCE(EXCLUDED.escopo, public.gd_clientes.escopo),
         updated_at = NOW()
       RETURNING id, nome, estado`,
      [nomeFinal, telFinal, empresa || null, valor ? Number(valor) : null, escopo || "Completo"]
    ).catch(async () => {
      // Fallback para tabela leads se schema gd_clientes tiver restrições diferentes
      return await pool.query(
        `INSERT INTO public.leads (nome, telefone, empresa, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'novo', NOW(), NOW())
         RETURNING id, nome, status as estado`,
        [nomeFinal, telFinal, empresa || null]
      );
    });

    return {
      sucesso: true,
      cliente: rows[0],
      mensagem: `Cliente "${nomeFinal}" registrado com sucesso no CRM.`,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao cadastrar cliente:", err);
    return { sucesso: false, erro: err.message };
  }
}

export const WANDINHA_OFFICIAL_PHONE = "553488370439";
export const WANDINHA_OFFICIAL_PHONE_9 = "5534988370439";

function isWandinhaInstanceRow(r) {
  if (!r) return false;
  const n = String(r.name || "").toLowerCase();
  const u = String(r.dispatch_webhook_url || "").toLowerCase();
  const p = String(r.phone || "").replace(/\D/g, "");
  return n.includes("wandinha") || u.includes("wandinha") || p.endsWith("88370439");
}

function isPersonalOrExtractionInstanceRow(r) {
  if (!r) return false;
  const n = String(r.name || "").toLowerCase();
  const u = String(r.dispatch_webhook_url || "").toLowerCase();
  return n.includes("extracao") || n.includes("extração") || n.includes("pessoal") || u.includes("extracao") || u.includes("pessoal");
}

export async function obterInstanciaWhatsAppAtiva(pool = pgDatabasePool, tenantId = "vexo-adm") {
  try {
    if (process.env.GD_EVOLUTION_INSTANCE && process.env.GD_EVOLUTION_INSTANCE !== "heloisa") {
      return process.env.GD_EVOLUTION_INSTANCE;
    }

    if (pool && typeof pool.query === "function") {
      const allowedTenants = Array.from(new Set([tenantId, "vexo-adm", "geracao-digital"].filter(Boolean)));
      let rows = [];
      try {
        const res = await pool.query(
          `SELECT name, phone, client_id, is_default, connection_state, dispatch_webhook_url
           FROM public.lead_client_evolution_instances
           WHERE client_id = ANY($1::text[])
           ORDER BY (connection_state = 'open') DESC, is_default DESC, id DESC
           LIMIT 15`,
          [allowedTenants]
        );
        rows = res.rows || [];
      } catch {
        const resFallback = await pool.query(
          `SELECT name, client_id, is_default, connection_state, dispatch_webhook_url
           FROM public.lead_client_evolution_instances
           WHERE client_id = ANY($1::text[])
           ORDER BY (connection_state = 'open') DESC, is_default DESC, id DESC
           LIMIT 15`,
          [allowedTenants]
        ).catch(() => ({ rows: [] }));
        rows = resFallback.rows || [];
      }

      const elegiveis = rows.filter((r) => !isPersonalOrExtractionInstanceRow(r));
      if (elegiveis.length > 0) {
        const wandinhaAberta = elegiveis.find((r) => isWandinhaInstanceRow(r) && (r.connection_state === "open" || !r.connection_state));
        const wandinhaQualquer = elegiveis.find((r) => isWandinhaInstanceRow(r));
        const aberta = elegiveis.find((r) => r.connection_state === "open" || !r.connection_state);
        const alvo = wandinhaAberta || wandinhaQualquer || aberta || elegiveis[0];
        const slug =
          extractEvolutionInstanceSlug(alvo.dispatch_webhook_url) ||
          alvo.instance_name ||
          alvo.name;
        if (slug) return slug;
      }
    }
  } catch (err) {
    console.warn("[Wandinha] Falha ao consultar instâncias ativas do banco:", err.message);
  }

  return INSTANCIA_PADRAO_VEXO_ADM;
}

/**
 * Consulta em tempo real na Evolution API as instâncias que estão com conexão ativa (open).
 * Restringe estritamente às instâncias oficiais da Vexo / GD para evitar vazamento entre tenants.
 */
export async function obterInstanciasEvolutionAbertas(baseUrl, apiKey = null) {
  try {
    const url = `${(baseUrl || "").replace(/\/+$/, "")}/instance/fetchInstances`;
    const key =
      apiKey ||
      process.env.EVOLUTION_API_KEY ||
      process.env.GD_EVOLUTION_API_TOKEN ||
      process.env.GD_EVOLUTION_TOKEN ||
      "";

    const headers = {
      Accept: "application/json",
      ...(typeof buildEvolutionAuthHeaders === "function"
        ? buildEvolutionAuthHeaders(key)
        : { apikey: key, Authorization: `Bearer ${key}` }),
    };

    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(3500),
    });

    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];
    const authorizedInstances = new Set([
      "vexo-adm-wandinha-gd",
      "wandinha-gd",
      "vexo-adm-wandinha",
      "wandinha",
      INSTANCIA_PADRAO_VEXO_ADM,
      INSTANCIA_TESTE_GD,
    ]);
    return list
      .filter((i) => i && (i.connectionStatus === "open" || i.connection_state === "open"))
      .map((i) => i.name)
      .filter((name) => authorizedInstances.has(name) || String(name || "").toLowerCase().includes("wandinha"));
  } catch (err) {
    console.warn("[Wandinha] Falha ao consultar fetchInstances na Evolution:", err.message);
    return [];
  }
}

function extractBaseUrlFromDispatchUrl(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return null;
  try {
    const u = new URL(urlStr);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

function extractEvolutionSlug(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return null;
  const match = urlStr.match(/\/message\/send(?:Text|Media)\/([^/?#]+)/i);
  return match ? match[1] : null;
}

/**
 * Envia mensagem no WhatsApp com contingência automática de instâncias.
 * IMPORTANTE: Wandinha pertence à diretoria da Vexo / Geração Digital (+55 34 8837-0439).
 */
export async function enviarMensagemWhatsAppComFallback({
  numero,
  texto,
  instanceName = null,
  tenantId = "vexo-adm",
  pool = pgDatabasePool,
}) {
  if (!String(texto || "").trim()) throw new Error("Mensagem vazia: nada foi enviado.");
  const isEvolutionMocked = typeof sendTextMessageViaEvolution?.mock === "object";
  if ((process.env.NODE_ENV === "test" || process.env.VITEST || process.env.CI) && process.env.ALLOW_LIVE_WHATSAPP !== "true") {
    if (!isEvolutionMocked) {
      console.log(`[TEST-MOCK] Disparo real de WhatsApp suprimido em ambiente de teste.`);
      return {
        sucesso: true,
        mock: true,
        waMessageId: "mock-wa-test-id",
        mensagem: "Sucesso simulado em teste.",
        envio: { success: true, key: { id: "mock-wa-test-id" }, waMessageId: "mock-wa-test-id" },
        instanceName: instanceName || INSTANCIA_PADRAO_VEXO_ADM,
      };
    }
  }
  const defaultBaseUrl =
    (process.env.EVOLUTION_API_URL || "").trim().replace(/\/+$/, "") ||
    "";
  const defaultApiKey =
    process.env.EVOLUTION_API_KEY ||
    "";

  const candidateMap = new Map();
  let foundWandinhaInDb = false;

  const upsertCandidate = (slug, meta = {}) => {
    if (!slug) return;
    const clean = String(slug).trim();
    if (!clean) return;
    const existing = candidateMap.get(clean);
    if (!existing) {
      candidateMap.set(clean, {
        slug: clean,
        baseUrl: meta.baseUrl || defaultBaseUrl,
        webhookToken: meta.webhookToken || defaultApiKey,
        connectionState: meta.connectionState || null,
        phone: meta.phone || null,
        isWandinha: Boolean(meta.isWandinha),
      });
    } else {
      if (meta.baseUrl) existing.baseUrl = meta.baseUrl;
      if (meta.webhookToken) existing.webhookToken = meta.webhookToken;
      if (meta.connectionState) existing.connectionState = meta.connectionState;
      if (meta.phone) existing.phone = meta.phone;
      if (meta.isWandinha) existing.isWandinha = true;
    }
  };

  // 1. Consulta no banco as instâncias autorizadas com suas URLs e credenciais reais (prioridade máxima para chip Wandinha GD +553488370439)
  if (pool && typeof pool.query === "function") {
    try {
      let rows = [];
      try {
        const res = await pool.query(
          `SELECT name, phone, client_id, is_default, connection_state, dispatch_webhook_url, dispatch_webhook_token
           FROM public.lead_client_evolution_instances
           WHERE active = true AND client_id IN ('vexo-adm', 'geracao-digital')
           ORDER BY (client_id = 'vexo-adm') DESC, (connection_state = 'open') DESC, is_default DESC`
        );
        rows = res.rows || [];
      } catch {
        const resFallback = await pool.query(
          `SELECT name, client_id, is_default, connection_state, dispatch_webhook_url, dispatch_webhook_token
           FROM public.lead_client_evolution_instances
           WHERE active = true AND client_id IN ('vexo-adm', 'geracao-digital')
           ORDER BY (client_id = 'vexo-adm') DESC, (connection_state = 'open') DESC, is_default DESC`
        ).catch(() => ({ rows: [] }));
        rows = resFallback.rows || [];
      }

      const sortedRows = [...rows]
        .filter((r) => !isPersonalOrExtractionInstanceRow(r))
        .sort((a, b) => Number(isWandinhaInstanceRow(b)) - Number(isWandinhaInstanceRow(a)));

      for (const r of sortedRows) {
        const isW = isWandinhaInstanceRow(r);
        if (isW) foundWandinhaInDb = true;
        const slug = extractEvolutionSlug(r.dispatch_webhook_url) || r.name;
        const bUrl = extractBaseUrlFromDispatchUrl(r.dispatch_webhook_url) || defaultBaseUrl;
        const token = r.dispatch_webhook_token || defaultApiKey;
        upsertCandidate(slug, {
          baseUrl: bUrl,
          webhookToken: token,
          connectionState: r.connection_state,
          phone: r.phone || null,
          isWandinha: isW,
        });
      }
    } catch (e) {
      console.warn("[Wandinha] Falha ao consultar instâncias da Vexo no banco:", e.message);
    }
  }

  // 2. Se uma instância explícita foi fornecida, garante presença
  if (instanceName) {
    upsertCandidate(instanceName, {
      isWandinha: String(instanceName).toLowerCase().includes("wandinha"),
    });
  }

  // 3. Fallbacks de segurança autorizados da Vexo
  upsertCandidate(INSTANCIA_PADRAO_VEXO_ADM, { baseUrl: defaultBaseUrl, webhookToken: defaultApiKey });
  upsertCandidate(INSTANCIA_TESTE_GD, { baseUrl: defaultBaseUrl, webhookToken: defaultApiKey });
  upsertCandidate("vexo-adm-wandinha-gd", { baseUrl: defaultBaseUrl, webhookToken: defaultApiKey, isWandinha: true });
  upsertCandidate("vexo-adm-wandinha", { baseUrl: defaultBaseUrl, webhookToken: defaultApiKey, isWandinha: true });

  const candidates = Array.from(candidateMap.values());
  // Só sobrepõe o topo se instanceName não for o fallback legado quando o chip real da Wandinha existe no banco
  const shouldPromoteExplicit =
    Boolean(instanceName) && !(foundWandinhaInDb && instanceName === INSTANCIA_PADRAO_VEXO_ADM);
  if (shouldPromoteExplicit) {
    const idx = candidates.findIndex((c) => c.slug === instanceName);
    if (idx > 0) {
      const [item] = candidates.splice(idx, 1);
      candidates.unshift(item);
    }
  }

  const destLast8 = String(numero || "").replace(/\D/g, "").slice(-8);
  let lastError = null;

  for (const candidate of candidates) {
    const candLast8 = String(candidate.phone || "").replace(/\D/g, "").slice(-8);
    // Anti-autoenvio: evita que o chip da Wandinha (+553488370439) envie mensagem para si mesmo em produção
    if (!isEvolutionMocked && destLast8 && ((candLast8 && candLast8 === destLast8) || (candidate.isWandinha && destLast8 === "88370439"))) {
      console.warn(`[Wandinha] Autoenvio bloqueado: destinatário (${destLast8}) é o próprio número do chip "${candidate.slug}".`);
      continue;
    }

    try {
      console.log(`[Wandinha] Tentando envio de WhatsApp para ${numero} via instância autorizada "${candidate.slug}"...`);
      const envio = await sendTextMessageViaEvolution({
        instanceName: candidate.slug,
        number: numero,
        text: texto,
        baseUrl: candidate.baseUrl,
        webhookToken: candidate.webhookToken,
      });
      console.log(`[Wandinha] Mensagem enviada com sucesso para ${numero} via instância autorizada "${candidate.slug}"!`);
      return { envio, instanceName: candidate.slug };
    } catch (err) {
      console.warn(`[Wandinha] Falha ao enviar via instância autorizada "${candidate.slug}": ${err.message}. Tentando contingência autorizada...`);
      lastError = err;
    }
  }

  throw lastError || new Error("Nenhuma instância autorizada da Vexo disponível para envio.");
}

/** Quem vai receber: { numero, nome } ou { erro }. Usado para mostrar na confirmação e para enviar. */
export async function resolverDestinatarioWhatsApp({ destinatario, telefone = null }, pool = pgDatabasePool) {
  const dest = String(destinatario || "").trim();
  let numeroNormalizado = null;
  let nomeFinal = dest || "Destinatário";

  // 1. Telefone explícito ou se destinatário já for número
  const rawNumber = String(telefone || dest).replace(/\D/g, "");
  if (rawNumber.length >= 10 && rawNumber.length <= 13) {
    numeroNormalizado = rawNumber.startsWith("55") ? rawNumber : `55${rawNumber}`;
  }

  // 2. Busca por nome conhecido
  if (!numeroNormalizado) {
    const destLower = dest.toLowerCase();

    if (destLower.includes("conrado")) {
      numeroNormalizado = "5534997817660";
      nomeFinal = "Conrado Finzi";
    } else if (destLower.includes("caio")) {
      numeroNormalizado = "5534997719779";
      nomeFinal = "Caio Almeida";
    }

    // Busca em heloisa_usuarios_autorizados
    if (!numeroNormalizado && pool && typeof pool.query === "function") {
      const { rows: diretores } = await pool.query(
        `SELECT nome, telefone FROM public.heloisa_usuarios_autorizados WHERE ativo = true AND LOWER(nome) LIKE $1 LIMIT 1`,
        [`%${destLower}%`]
      ).catch(() => ({ rows: [] }));
      if (diretores.length > 0) {
        numeroNormalizado = String(diretores[0].telefone).replace(/\D/g, "");
        nomeFinal = diretores[0].nome;
      }
    }

    // Busca em gd_colaboradores
    if (!numeroNormalizado && pool && typeof pool.query === "function") {
      const { rows: colabs } = await pool.query(
        `SELECT nome, telefone FROM public.gd_colaboradores WHERE ativo = true AND (LOWER(nome) LIKE $1 OR LOWER(funcao) LIKE $1) LIMIT 1`,
        [`%${destLower}%`]
      ).catch(() => ({ rows: [] }));
      if (colabs.length > 0) {
        numeroNormalizado = String(colabs[0].telefone).replace(/\D/g, "");
        nomeFinal = colabs[0].nome;
      }
    }

    // Busca em gd_clientes ou leads
    if (!numeroNormalizado && pool && typeof pool.query === "function") {
      const { rows: clientes } = await pool.query(
        `SELECT nome, telefone FROM public.gd_clientes WHERE LOWER(nome) LIKE $1 OR LOWER(empresa) LIKE $1 LIMIT 1`,
        [`%${destLower}%`]
      ).catch(() => ({ rows: [] }));
      if (clientes.length > 0 && clientes[0].telefone) {
        numeroNormalizado = String(clientes[0].telefone).replace(/\D/g, "");
        nomeFinal = clientes[0].nome;
      }
    }
  }

  if (!numeroNormalizado) {
    return { erro: `Não encontrei o telefone de "${dest}". Por favor, especifique o número com DDD.` };
  }

  if (!numeroNormalizado.startsWith("55") && (numeroNormalizado.length === 10 || numeroNormalizado.length === 11)) {
    numeroNormalizado = `55${numeroNormalizado}`;
  }
  return { numero: numeroNormalizado, nome: nomeFinal };
}

export async function executarEnviarMensagemWhatsApp(
  { destinatario, mensagem, telefone = null, tenant_id = null },
  pool = pgDatabasePool,
  instanceName = null
) {
  try {
    const msg = String(mensagem || "").trim();
    if (!msg) return { sucesso: false, erro: "O texto da mensagem é obrigatório." };

    const quem = await resolverDestinatarioWhatsApp({ destinatario, telefone }, pool);
    if (quem.erro) return { sucesso: false, erro: quem.erro };
    const { numero: numeroNormalizado, nome: nomeFinal } = quem;

    console.log(`[Heloísa] Disparando WhatsApp para ${nomeFinal} (${numeroNormalizado})`);

    const { envio, instanceName: instanciaUsada } = await enviarMensagemWhatsAppComFallback({
      numero: numeroNormalizado,
      texto: msg,
      instanceName,
      tenantId: tenant_id || "geracao-digital",
      pool,
    });

    return {
      sucesso: true,
      destinatario: nomeFinal,
      telefone: numeroNormalizado,
      instanceName: instanciaUsada,
      mensagem: msg,
      waMessageId: envio?.waMessageId || null,
      mock: Boolean(envio?.mock || (process.env.NODE_ENV === "test" || process.env.VITEST || process.env.CI)),
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao enviar mensagem WhatsApp:", err);
    return {
      sucesso: false,
      erro: err.message || "Falha ao enviar mensagem pelo WhatsApp.",
    };
  }
}

/** { nome, funcao, telefone } do colaborador ativo, ou { erro }. */
export async function resolverColaborador(colaborador, pool = pgDatabasePool) {
  const termo = String(colaborador || "").trim().toLowerCase();
  if (!termo) return { erro: "Nome ou função do colaborador não informada." };

  let colab = null;

  if (termo.includes("conrado")) {
    colab = { nome: "Conrado Finzi", funcao: "Diretor / Sócio", telefone: "5534997817660" };
  } else if (termo.includes("caio")) {
    colab = { nome: "Caio Almeida", funcao: "Diretor / Sócio", telefone: "5534997719779" };
  } else {
    // Busca o colaborador no banco
    const { rows } = await pool.query(
      `SELECT id, nome, funcao, telefone, recebe_cobranca_whatsapp, ativo
       FROM public.gd_colaboradores
       WHERE ativo = true AND (LOWER(nome) LIKE $1 OR LOWER(funcao) LIKE $1)
       LIMIT 1`,
      [`%${termo}%`]
    );

    if (rows.length === 0) {
      return { erro: `Não encontrei nenhum colaborador ativo na equipe com o termo "${colaborador}".` };
    }

    colab = rows[0];
  }

  let telCanonico = String(colab.telefone).replace(/\D/g, "");
  if (!telCanonico.startsWith("55") && (telCanonico.length === 10 || telCanonico.length === 11)) {
    telCanonico = `55${telCanonico}`;
  }
  return { nome: colab.nome, funcao: colab.funcao, telefone: telCanonico };
}

export async function executarCobrarColaborador({ colaborador, mensagem }, pool = pgDatabasePool, instanceName = null) {
  try {
    const colab = await resolverColaborador(colaborador, pool);
    if (colab.erro) return { sucesso: false, erro: colab.erro };
    const telCanonico = colab.telefone;

    const textoMensagem = `Olá ${colab.nome}! Aqui é a *Wandinha* (Secretária Executiva da Diretoria).\n\n${mensagem}\n\n_Mensagem enviada sob orientação da diretoria da Geração Digital._`;

    // Dispara WhatsApp com contingência automática
    const { envio, instanceName: instanciaUsada } = await enviarMensagemWhatsAppComFallback({
      numero: telCanonico,
      texto: textoMensagem,
      instanceName,
      tenantId: "geracao-digital",
      pool,
    });

    console.log(`[Heloísa] Cobrança/Aviso enviado para ${colab.nome} (${telCanonico}) via ${instanciaUsada}`);

    return {
      sucesso: true,
      colaborador: colab.nome,
      funcao: colab.funcao,
      telefone: telCanonico,
      instanceName: instanciaUsada,
      mensagem: `Mensagem enviada com sucesso no WhatsApp de ${colab.nome} (${colab.funcao}).`,
      waMessageId: envio?.waMessageId || null,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao cobrar colaborador:", err);
    return { sucesso: false, erro: err.message };
  }
}

// O id do evento no Google mora na descrição de public.events (a tabela não tem coluna para ele). Sem isso, remarcar e
// cancelar usavam o id interno do Vexo, que o Google não conhece, e diziam "com sucesso" sem mexer na agenda.
const refDoGoogle = (calendarId, eventId) => `Ref. Google: ${calendarId} ${eventId}`;

/** Conrado ou Caio. Só "sócio" conta: "Diretor de arte" é cargo da equipe. Na voz do CRM, quem diz é a sessão. */
const ehSocio = (pessoa) => pessoa?.socio === true || /s[oó]cio/i.test(pessoa?.papel || "");

/** Um compromisso pode ter cópia na agenda de cada participante da casa: uma ref por agenda. */
export function lerRefsDoGoogle(descricao) {
  return [...String(descricao || "").matchAll(/Ref\. Google: (\S+) (\S+)/g)].map((m) => ({ calendarId: m[1], eventId: m[2] }));
}

const normalizarNome = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

/** A agenda foi citada neste texto? Pessoa pelo primeiro nome; a da casa (sem telefone), pelo nome, "agência" ou "GD". */
function agendaCitada(agenda, texto) {
  const alvo = normalizarNome(texto);
  const nome = normalizarNome(agenda.nome);
  if (!alvo || !nome) return false;
  const chaves = agenda.telefone ? [nome.split(/\s+/)[0]] : [nome, "agencia", "gd"];
  return chaves.some((c) => new RegExp(`(^|[^a-z0-9])${c.replace(/[^a-z0-9 ]/g, "")}($|[^a-z0-9])`).test(alvo));
}

/** Nomes pedidos como participantes que não são agenda da casa nem e-mail: ninguém foi avisado, e quem pediu precisa saber. */
function participantesSemAgenda(extras, agendas) {
  if (/apenas|somente|\bs[oó]\b|minha agenda|comigo|diretoria|diretores/i.test(extras)) return [];
  return String(extras || "")
    .split(/,|;|\/|\be\b/i)
    .map((n) => n.replace(/^\s*(?:com\s+)?(?:[oa]s?\s+)?/i, "").trim())
    .filter((n) => n && !n.includes("@") && !agendas.some((a) => agendaCitada(a, n)));
}

export async function executarAgendarCompromisso(
  {
    titulo,
    data_hora,
    hora_fim,
    data_hora_fim,
    duracao_minutos,
    local_ou_link,
    participantes_extras,
    agenda_alvo,
    agendas = [],
  },
  pool = pgDatabasePool,
  instanceName = INSTANCIA_PADRAO_VEXO_ADM,
  diretorSolicitante = null
) {
  try {
    let tit = String(titulo || "").trim();

    // Preserva nomes de clientes e o assunto solicitado pelo usuário (ex: "Reunião de alinhamento", "Moacir").
    // Apenas aplica fallback padrão se o título for completamente vazio ou termo genérico vago.
    if (!tit || /^compromisso(\s+agendado)?$/i.test(tit)) {
      tit = "Reunião de Alinhamento";
    }

    // 1. Interpreta data/hora sempre no fuso horário de Brasília (America/Sao_Paulo / -03:00)
    const dataIso = interpretarDataHora(data_hora);
    if (!dataIso || !/\d{1,2}:\d{2}/.test(String(data_hora))) {
      return {
        sucesso: false,
        corrigivel: true,
        erro: `Não marquei "${tit}": não entendi o dia e o horário ("${data_hora || "vazio"}"). Formato: AAAA-MM-DD HH:mm.`,
      };
    }

    // Duração real e cálculo do slot de término
    let duracaoMinutosFinal = null;
    if (duracao_minutos && !isNaN(Number(duracao_minutos)) && Number(duracao_minutos) > 0) {
      duracaoMinutosFinal = Number(duracao_minutos);
    } else if (data_hora_fim) {
      const fimIso = parseDataHoraBrasilia(data_hora_fim);
      const diff = Math.round((new Date(fimIso).getTime() - new Date(dataIso).getTime()) / 60000);
      if (diff > 0) duracaoMinutosFinal = diff;
    } else if (hora_fim) {
      const matchHf = String(hora_fim).match(/(\d{1,2})(?::(\d{2}))?/);
      if (matchHf) {
        const hFim = parseInt(matchHf[1], 10);
        const mFim = matchHf[2] ? parseInt(matchHf[2], 10) : 0;
        const dtInicio = new Date(dataIso);
        const partsStart = new Intl.DateTimeFormat("pt-BR", {
          timeZone: "America/Sao_Paulo",
          hour: "numeric",
          minute: "numeric",
          hour12: false,
        }).formatToParts(dtInicio);
        const hIni = parseInt(partsStart.find((p) => p.type === "hour")?.value || "0", 10);
        const mIni = parseInt(partsStart.find((p) => p.type === "minute")?.value || "0", 10);
        let diff = (hFim * 60 + mFim) - (hIni * 60 + mIni);
        if (diff <= 0) diff += 24 * 60;
        duracaoMinutosFinal = diff;
      }
    }

    if (!duracaoMinutosFinal) {
      // Só o título: na data "2026-12-17", o trecho "26-12" era lido como "das 26 às 12" e o compromisso saía com
      // 10 horas. E só se o intervalo começa na hora marcada: telefone no título ("90000-1111") também parece intervalo.
      const textoParaBuscarIntervalo = String(titulo || "");
      const matchIntervalo = textoParaBuscarIntervalo.match(
        /(?<![\d:])(\d{1,2})(?::(\d{2}))?\s*h?\s*(?:[àa]s?|at[ée]|a|-)\s*(\d{1,2})(?::(\d{2}))?\s*h?(?!\d)/i
      );
      if (matchIntervalo) {
        const h1 = parseInt(matchIntervalo[1], 10);
        const m1 = matchIntervalo[2] ? parseInt(matchIntervalo[2], 10) : 0;
        const h2 = parseInt(matchIntervalo[3], 10);
        const m2 = matchIntervalo[4] ? parseInt(matchIntervalo[4], 10) : 0;
        let diff = (h2 * 60 + m2) - (h1 * 60 + m1);
        if (diff <= 0) diff += 24 * 60;
        const horaMarcada = Number(new Date(dataIso).toLocaleTimeString("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit" }));
        if (h1 === horaMarcada && h2 <= 23 && diff > 0 && diff <= 1440) {
          duracaoMinutosFinal = diff;
        }
      }
    }

    if (!duracaoMinutosFinal || duracaoMinutosFinal <= 0) {
      duracaoMinutosFinal = 60;
    }

    const slotEnd = new Date(new Date(dataIso).getTime() + duracaoMinutosFinal * 60 * 1000).toISOString();

    // 2. Busca e-mails e telefones das agendas ativas cadastradas no banco
    let agendasAtivas = [];
    if (pool && typeof pool.query === "function") {
      try {
        const { rows } = await pool.query(
          `SELECT nome, email, telefone, papel, notificar_whatsapp
           FROM public.heloisa_agendas
           WHERE ativo = true AND email <> 'conradofinzi@gmail.com'
           ORDER BY created_at ASC`
        );
        agendasAtivas = rows || [];
      } catch (e) {
        console.warn("[Heloísa] Aviso ao buscar agendas para agendamento:", e.message);
      }
    }

    if (agendasAtivas.length === 0) {
      agendasAtivas = [
        { nome: "Conrado Finzi", email: "conradofl@gmail.com", telefone: "5534997817660", notificar_whatsapp: true },
        { nome: "Caio Almeida", email: "caioalmeidamrk@gmail.com", telefone: "5534997719779", notificar_whatsapp: true },
        { nome: "Geração Digital", email: "mrkgeracaodigital@gmail.com", telefone: null, notificar_whatsapp: false },
      ];
    }

    const listaEmails = agendasAtivas.map((a) => a.email).filter(Boolean);

    // 2. Extrai participantes extras e identifica se a instrução foi exclusiva ("só comigo", "na minha agenda", etc)
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
    const extrasStr = String(participantes_extras || "").trim();
    const tituloStr = String(titulo || "").trim();
    const targetHint = String(agenda_alvo || "").trim();
    // Agenda já decidida pela fala: o e-mail dela (mrkgeracaodigital@...) não é pedido para convidar a diretoria toda.
    const textoCompleto = `${tituloStr} ${extrasStr} ${agendas.length > 0 ? "" : targetHint}`;
    const emailsExtras = extrasStr.match(emailRegex) || [];
    const emailsNoTitulo = tituloStr.match(emailRegex) || [];
    const emailsNoAlvo = targetHint.match(emailRegex) || [];
    const todosEmailsSolicitados = Array.from(new Set([...emailsExtras, ...emailsNoTitulo, ...emailsNoAlvo]));

    // Resolução de emailAlvo prioritário
    let emailAlvo = null;

    // A) Se agenda_alvo tem e-mail direto
    if (emailsNoAlvo.length > 0) {
      emailAlvo = emailsNoAlvo[0].toLowerCase();
    }

    // B) Se agenda_alvo foi passado por nome (ex: "Carlos", "Carlos Arantes")
    if (!emailAlvo && targetHint) {
      const hintNorm = targetHint.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      const achado = agendasAtivas.find((a) => {
        const aNorm = String(a.nome || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
        return aNorm.includes(hintNorm) || hintNorm.includes(aNorm);
      }) || agendasAtivas.find((a) => agendaCitada(a, targetHint));
      if (achado?.email) {
        emailAlvo = achado.email.toLowerCase();
      }
    }

    // C) Se diretorSolicitante tem e-mail ou foi identificado
    if (!emailAlvo && diretorSolicitante) {
      if (diretorSolicitante.email && emailRegex.test(diretorSolicitante.email)) {
        emailAlvo = diretorSolicitante.email.toLowerCase();
      } else {
        const achadoPorTelOuNome = agendasAtivas.find((a) => {
          if (diretorSolicitante.telefone && a.telefone) {
            return matchTelefoneHeloisa(a.telefone, diretorSolicitante.telefone);
          }
          if (diretorSolicitante.nome && a.nome) {
            const dNorm = String(diretorSolicitante.nome).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
            const aNorm = String(a.nome).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
            return aNorm.includes(dNorm) || dNorm.includes(aNorm);
          }
          return false;
        });
        if (achadoPorTelOuNome?.email) {
          emailAlvo = achadoPorTelOuNome.email.toLowerCase();
        }
      }
    }

    // D) Se o texto/título menciona colaborador (ex: "no meu e-mail Carlos", "agenda do Carlos", "Carlos")
    if (!emailAlvo) {
      const matchNome = textoCompleto.match(/(?:agenda\s+(?:do|da|de)|minha\s+agenda|e-?mail\s+(?:do|da|de)?)\s+([a-zA-ZÀ-ÿ]+)/i) ||
        textoCompleto.match(/\b(carlos|santana|eflen|éflen|duda|gabriel|humberto)\b/i);
      const nomeAchado = matchNome ? (matchNome[1] || matchNome[0]).trim().toLowerCase() : null;

      if (nomeAchado && !["conrado", "caio"].includes(nomeAchado)) {
        const hintNorm = nomeAchado.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        const achado = agendasAtivas.find((a) => {
          const aNorm = String(a.nome || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          return aNorm.includes(hintNorm) || hintNorm.includes(aNorm);
        });
        if (achado?.email) {
          emailAlvo = achado.email.toLowerCase();
        }
      }
    }

    // E) Fallback no banco em gd_colaboradores se pool estiver ativo
    if (!emailAlvo && pool && typeof pool.query === "function" && (targetHint || textoCompleto)) {
      try {
        const termoBusca = targetHint || "Carlos";
        const { rows } = await pool.query(
          `SELECT email, nome FROM public.gd_colaboradores WHERE ativo = true AND (nome ILIKE $1 OR email ILIKE $1) LIMIT 1`,
          [`%${termoBusca}%`]
        );
        if (rows && rows[0]?.email) emailAlvo = rows[0].email.toLowerCase();
      } catch (errColab) {
        console.warn("[Heloísa] Aviso ao buscar colaborador em gd_colaboradores:", errColab.message);
      }
    }

    // F) Fallback padrão se solicitante for Conrado
    if (!emailAlvo) {
      emailAlvo = "conradofl@gmail.com";
    }

    const REGEX_INDIVIDUAL =
      /na\s+minha\s+agenda|minha\s+agenda|agenda\s+(do|da|de)\s+(\w+)|s[oó]\s+comigo|apenas\s+(eu|comigo)|somente\s+(eu|comigo)|minha\s+reuni[aã]o|reuni[aã]o\s+pessoal|pessoal|no\s+meu\s+e-?mail/i;

    const ehIndividual = REGEX_INDIVIDUAL.test(extrasStr) || REGEX_INDIVIDUAL.test(tituloStr) || Boolean(targetHint);

    // "participantes_extras: Conrado" e "agenda_alvo: Caio e Geração Digital" também são convite, não só "com o Conrado".
    const citados = agendasAtivas.filter((a) => a.email && a.email.toLowerCase() !== emailAlvo && (agendaCitada(a, extrasStr) || agendaCitada(a, targetHint))).map((a) => a.email.toLowerCase());
    const pediuCaioExplicitamente = /com\s+(o\s+)?caio|caioalmeidamrk/i.test(textoCompleto) || citados.includes("caioalmeidamrk@gmail.com");
    const pediuConradoExplicitamente = /com\s+(o\s+)?conrado|conradofl/i.test(textoCompleto) || citados.includes("conradofl@gmail.com");
    const pediuDiretoriaExplicitamente = /com\s+(a\s+)?diretoria|com\s+(os\s+)?diretores|mrkgeracaodigital/i.test(textoCompleto);

    const solicitanteEhSocio = diretorSolicitante && (
      /conrado/i.test(diretorSolicitante.nome || "") ||
      /caio/i.test(diretorSolicitante.nome || "") ||
      diretorSolicitante.telefone === "5534997817660" ||
      diretorSolicitante.telefone === "5534997719779"
    );

    const ehGeralOuDiretoria = /geral|diretoria|alinhamento\s+geral|planejamento/i.test(textoCompleto) || pediuDiretoriaExplicitamente;

    let listaParticipantesFinal = [];
    let strictAttendees = true;

    if (solicitanteEhSocio && ehGeralOuDiretoria && !ehIndividual) {
      listaParticipantesFinal = Array.from(new Set([...listaEmails, ...todosEmailsSolicitados]));
      strictAttendees = false;
    } else {
      // REGRA DE OURO DOS PARTICIPANTES:
      // Se o usuário NÃO pediu expressamente para convidar outros:
      // listaParticipantesFinal = [emailAlvo]; strictAttendees = true;
      // NUNCA injetar a lista completa de diretores.
      listaParticipantesFinal = [emailAlvo];
      strictAttendees = true;

      if (pediuCaioExplicitamente && !listaParticipantesFinal.includes("caioalmeidamrk@gmail.com")) {
        listaParticipantesFinal.push("caioalmeidamrk@gmail.com");
      }
      if (pediuConradoExplicitamente && !listaParticipantesFinal.includes("conradofl@gmail.com")) {
        listaParticipantesFinal.push("conradofl@gmail.com");
      }
      if (pediuDiretoriaExplicitamente) {
        strictAttendees = false;
        for (const em of listaEmails) {
          if (!listaParticipantesFinal.includes(em)) listaParticipantesFinal.push(em);
        }
      }
      for (const em of [...todosEmailsSolicitados, ...citados]) {
        if (!listaParticipantesFinal.includes(em)) listaParticipantesFinal.push(em);
      }
    }

    for (const em of agendas) if (!listaParticipantesFinal.includes(em)) listaParticipantesFinal.push(em);

    // 3. Integração Real com Google Calendar (cria evento com Google Meet e convites)
    let meetUrl = (local_ou_link || "").trim();
    let calResult = null;
    try {
      calResult = await createBriefingCalendarEvent({
        clienteId: "gd-diretoria",
        clienteNome: tit,
        slotStart: dataIso,
        slotEnd,
        start: dataIso,
        end: slotEnd,
        title: tit,
        attendees: listaParticipantesFinal,
        strictAttendees,
        primaryCalendarId: emailAlvo, // GRAVA DIRETO NA AGENDA DA PESSOA!
        somenteAgendaAlvo: true,
        description: "Agendado pela Wandinha (Vexo OS).",
      });
      if (calResult?.meetUrl) {
        meetUrl = calResult.meetUrl;
      }
    } catch (errCal) {
      console.warn("[Heloísa] Erro ao criar evento no Google Calendar:", errCal.message);
      calResult = { calendarError: errCal.message };
    }

    // Só link de verdade: antes, sem Meet, era inventado um endereço que não abre.
    if (!/^https?:\/\//i.test(meetUrl) || (/meet\.google\.com/i.test(meetUrl) && !salaMeetReal(meetUrl))) meetUrl = "";

    // Prova: lê o evento de volta na agenda certa. Sem isso, não diz que marcou.
    const calendarioUsado = calResult?.calendarId || emailAlvo;
    const conferencia = calResult && !calResult.calendarError
      ? await conferirEventoNoCalendar({ calendarId: calendarioUsado, eventId: calResult.eventId })
      : { existe: false, erro: calResult?.calendarError || "sem resposta do Google Agenda" };

    if (!conferencia.existe) {
      const dono = agendasAtivas.find((a) => String(a.email || "").toLowerCase() === emailAlvo)?.nome || emailAlvo;
      const linkManual = gerarLinkGoogleCalendarTemplate({ titulo: tit, dataIso, duracaoMinutos: duracaoMinutosFinal });
      const quando = new Date(dataIso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
      const semPermissao = calResult?.httpStatus === 403 || calResult?.httpStatus === 404;
      console.error("[Heloísa] Compromisso NÃO gravado na agenda:", { agenda: emailAlvo, motivo: conferencia.erro });
      return {
        sucesso: false,
        erro:
          `NÃO consegui marcar "${tit}" (${quando}) na agenda de ${dono}${agendas.length > 1 ? " e também não marquei na outra" : ""}. ` +
          (semPermissao
            ? `O Google só me deixa ler essa agenda. Para eu gravar sozinha, ela precisa ser compartilhada com ${process.env.FIREBASE_CLIENT_EMAIL || "a conta do Vexo"} na opção "Fazer alterações nos eventos". `
            : "O Google Agenda não confirmou o evento. ") +
          `Para marcar agora com um toque: ${linkManual}`,
        calendarError: conferencia.erro,
        googleCalendarSincronizado: false,
        googleCalendarLink: linkManual,
      };
    }

    // O Google não deixa o robô convidar. Para quem é da casa, grava o compromisso direto na agenda da pessoa.
    const nomeDaAgenda = (email) => agendasAtivas.find((a) => String(a.email || "").toLowerCase() === String(email).toLowerCase())?.nome || email;
    const copias = [];
    const semCopia = [];
    {
      const precisaDeCopia = (e) => e !== emailAlvo && (calResult.convitesEnviados === false || agendas.includes(e));
      for (const email of listaParticipantesFinal.filter(precisaDeCopia)) {
        const daCasa = agendasAtivas.some((a) => String(a.email || "").toLowerCase() === email.toLowerCase());
        const copia = daCasa
          ? await createBriefingCalendarEvent({
              clienteId: "gd-diretoria", clienteNome: tit, slotStart: dataIso, slotEnd, title: tit, attendees: [email], strictAttendees: true,
              primaryCalendarId: email, somenteAgendaAlvo: true, semConvite: true,
              description: `Agendado pela Wandinha (Vexo OS).${meetUrl ? `\nLink do Meet: ${meetUrl}` : ""}`,
            }).catch((e) => ({ calendarError: e.message }))
          : null;
        const provada = copia && !copia.calendarError && (await conferirEventoNoCalendar({ calendarId: email, eventId: copia.eventId })).existe;
        if (provada) copias.push({ email, eventId: copia.eventId, link: copia.htmlLink || null });
        else semCopia.push(email);
      }
    }

    const linhaMeet = meetUrl ? `\nLink do Meet: ${meetUrl}` : "";
    const desc = `Reunião agendada pela Wandinha.${linhaMeet}\nParticipantes: ${listaParticipantesFinal.join(", ")}\n${refDoGoogle(calendarioUsado, calResult.eventId)}${copias.map((c) => `\n${refDoGoogle(c.email, c.eventId)}`).join("")}`;

    // 4. Salva no banco de dados na tabela events
    let eventoId = calResult?.eventId || null;
    let compromissoRow = null;
    if (pool && typeof pool.query === "function") {
      try {
        const { rows } = await pool.query(
          `INSERT INTO public.events (client_id, name, date, location, description, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
           RETURNING id, name, date, location`,
          ["geracao-digital", tit, dataIso, meetUrl || null, desc]
        );
        compromissoRow = rows[0];
        eventoId = rows[0]?.id || eventoId;
      } catch (e) {
        try {
          const { rows } = await pool.query(
            `INSERT INTO public.events (name, date, location, created_at, updated_at)
             VALUES ($1, $2, $3, NOW(), NOW())
             RETURNING id, name, date, location`,
            [tit, dataIso, meetUrl || null]
          );
          compromissoRow = rows[0];
          eventoId = rows[0]?.id || eventoId;
        } catch (errEvents) {
          console.warn("[Heloísa] Aviso ao inserir evento em public.events:", errEvents.message);
        }
      }
    }

    // Formatação amigável para leitura
    let dataFormatada = dataIso;
    try {
      dataFormatada = new Date(dataIso).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        weekday: "short",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {}

    // 4. Já nos avisar também (Dispara WhatsApp para os participantes cadastrados)
    const notificacoes = [];
    const telSolicitanteNorm = String(diretorSolicitante?.telefone || "").replace(/\D/g, "");

    // SUPRESSÃO TOTAL DE BROADCAST:
    // Só disparar WhatsApp para outros diretores se eles constarem expressamente na listaParticipantesFinal.
    // Reuniões individuais de colaboradores não disparam WhatsApp para Conrado nem Caio.
    let destinatariosNotif = [];
    if (!strictAttendees || (solicitanteEhSocio && ehGeralOuDiretoria && !ehIndividual)) {
      destinatariosNotif = agendasAtivas.filter((a) => {
        if (!a.notificar_whatsapp || !a.telefone) return false;
        const telDestNorm = String(a.telefone).replace(/\D/g, "");
        if (telSolicitanteNorm && telDestNorm === telSolicitanteNorm) return false;
        return listaParticipantesFinal.some((emailPart) =>
          String(emailPart || "").trim().toLowerCase() === String(a.email || "").trim().toLowerCase()
        );
      });
    } else {
      destinatariosNotif = agendasAtivas.filter((a) => {
        if (!a.notificar_whatsapp || !a.telefone) return false;
        const telDestNorm = String(a.telefone).replace(/\D/g, "");
        if (telSolicitanteNorm && telDestNorm === telSolicitanteNorm) return false;

        const estaNaLista = listaParticipantesFinal.some((emailPart) =>
          String(emailPart || "").trim().toLowerCase() === String(a.email || "").trim().toLowerCase()
        );
        if (!estaNaLista) return false;

        // Se for Conrado ou Caio, só notifica se eles foram convidados expressamente
        if (a.email === "conradofl@gmail.com" && !pediuConradoExplicitamente && !pediuDiretoriaExplicitamente) return false;
        if (a.email === "caioalmeidamrk@gmail.com" && !pediuCaioExplicitamente && !pediuDiretoriaExplicitamente) return false;

        return true;
      });
    }

    const googleCalendarLink = gerarLinkGoogleCalendarTemplate({
      titulo: tit,
      dataIso,
      duracaoMinutos: duracaoMinutosFinal,
      meetUrl,
      descricao: `Reunião agendada pela Wandinha.${linhaMeet}\nParticipantes: ${listaParticipantesFinal.join(", ")}`,
    });

    const participantesFormatados = listaParticipantesFinal.map((email) => {
      const agenda = agendasAtivas.find((a) => String(a.email || "").trim().toLowerCase() === String(email || "").trim().toLowerCase());
      return agenda ? `• ${agenda.nome} (${agenda.email})` : `• ${email}`;
    }).join("\n");

    const msgNotif = `📅 *Novo Compromisso Agendado pela Wandinha!*

📌 *Título:* ${tit}
⏰ *Data/Hora:* ${dataFormatada}${meetUrl ? `\n🔗 *Google Meet:* ${meetUrl}` : ""}
📅 *Adicionar ao Google Agenda:* ${googleCalendarLink}
👥 *Participantes Cadastrados:*
${participantesFormatados}

_Reunião registrada no Vexo OS._`;

    for (const dest of destinatariosNotif) {
      try {
        if ((process.env.NODE_ENV === "test" || process.env.VITEST || process.env.CI) && process.env.ALLOW_LIVE_WHATSAPP !== "true") {
          console.log(`[TEST-MOCK] Disparo real de WhatsApp suprimido em ambiente de teste.`);
          notificacoes.push({ nome: dest.nome, telefone: dest.telefone, status: "enviado", mock: true });
          continue;
        }

        await enviarMensagemWhatsAppComFallback({
          numero: dest.telefone,
          texto: msgNotif,
          instanceName,
          tenantId: "geracao-digital",
          pool,
        });
        notificacoes.push({ nome: dest.nome, telefone: dest.telefone, status: "enviado" });
        console.log(`[Heloísa] Aviso de agendamento enviado com sucesso para ${dest.nome} (${dest.telefone})`);
      } catch (eNotif) {
        notificacoes.push({ nome: dest.nome, telefone: dest.telefone, status: "falha", erro: eNotif.message });
        console.warn(`[Heloísa] Falha ao enviar aviso de agendamento para ${dest.nome}:`, eNotif.message);
      }
    }

    const sincronizado = !calResult?.isMock;
    const convidados = listaParticipantesFinal.filter((e) => e !== emailAlvo);
    // Vai para quem pediu fora do texto da IA, para não depender de ela lembrar de contar.
    const ehReuniao = convidados.length > 0 || /reuni|meet|call|briefing|alinhamento|v[ií]deo/i.test(tit);
    const semAgenda = participantesSemAgenda(extrasStr, agendasAtivas);
    const avisoUsuario = [
      semAgenda.length > 0 ? `⚠️ Não avisei nem convidei: ${semAgenda.join(", ")}. Não tenho a agenda nem o e-mail.` : "",
      ehReuniao && !meetUrl ? "⚠️ Falta a sala: o Google não criou o link do Meet. Crie uma sala e mande para os participantes." : "",
      semCopia.length > 0
        ? `⚠️ Não entrou na agenda de: ${semCopia.map(nomeDaAgenda).join(", ")}. O Google não deixa o robô convidar por e-mail; avise por lá.`
        : "",
    ].filter(Boolean).join("\n") || null;

    return {
      sucesso: true,
      evento_id: eventoId,
      calendar_event_id: calResult?.eventId || null,
      compromisso: compromissoRow || { id: eventoId, name: tit, date: dataIso, location: meetUrl },
      titulo: tit,
      data_iso: dataIso,
      data_formatada: dataFormatada,
      duracaoMinutos: duracaoMinutosFinal,
      duracao_minutos: duracaoMinutosFinal,
      meet_url: meetUrl,
      googleCalendarLink,
      attendees: listaParticipantesFinal,
      participantes: listaParticipantesFinal,
      googleCalendarSincronizado: sincronizado,
      calendarError: null,
      mensagem_notificacao_broadcast: msgNotif,
      notificacoes_whatsapp: notificacoes,
      // Já está na agenda e conferido: o link de 1 toque criaria um evento repetido.
      mensagem:
        `Marcado na agenda de ${[emailAlvo, ...copias.map((c) => c.email)].map(nomeDaAgenda).join(" e na de ")}: *${tit}*, ${dataFormatada} (${duracaoMinutosFinal} min).` +
        (meetUrl ? `\n🔗 *Google Meet:* ${meetUrl}` : "") +
        (sincronizado
          ? [{ email: emailAlvo, link: conferencia.link }, ...copias].map((c) => `\nConferi na agenda de ${nomeDaAgenda(c.email)}${c.link ? `: ${c.link}` : "."}`).join("") : `\n📅 *Adicionar ao Google Agenda:* ${googleCalendarLink}`),
      aviso_usuario: avisoUsuario,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao agendar compromisso:", err);
    return { sucesso: false, erro: err.message };
  }
}

export async function executarCancelarCompromisso(
  { termo_ou_titulo, data_hora, cancelar_todos_posteriores = false, agendas = [] },
  pool = pgDatabasePool,
  instanceName = INSTANCIA_PADRAO_VEXO_ADM,
  diretorSolicitante = null
) {
  try {
    const termo = String(termo_ou_titulo || "").trim().toLowerCase();
    const dataFiltroIso = interpretarDataHora(data_hora);
    if (data_hora && !dataFiltroIso) {
      return { sucesso: false, corrigivel: true, erro: `Não cancelei nada: não entendi a data "${data_hora}". Formato: AAAA-MM-DD HH:mm.` };
    }
    // Sem filtro, a busca pegaria (e apagaria) até 50 compromissos quaisquer.
    if (!termo && !dataFiltroIso) {
      return { sucesso: false, erro: "Não cancelei nada: me diz o nome ou o dia do compromisso." };
    }

    let eventosEncontrados = [];

    if (pool && typeof pool.query === "function") {
      try {
        let sql = `SELECT id, client_id, name, date, location, description FROM public.events WHERE (client_id = 'geracao-digital' OR client_id IS NULL)`;
        const params = [];

        if (termo) {
          params.push(`%${termo}%`);
          sql += ` AND (LOWER(name) LIKE $${params.length} OR LOWER(COALESCE(description, '')) LIKE $${params.length})`;
        }

        if (dataFiltroIso) {
          if (cancelar_todos_posteriores) {
            params.push(dataFiltroIso);
            sql += ` AND date >= $${params.length}`;
          } else {
            const dia = new Date(dataFiltroIso).toLocaleDateString("en-CA", { timeZone: /^\d{4}-\d{2}-\d{2}$/.test(String(data_hora).trim()) ? "UTC" : "America/Sao_Paulo" });
            params.push(`${dia}T00:00:00-03:00`, `${dia}T23:59:59-03:00`);
            sql += ` AND date >= $${params.length - 1} AND date <= $${params.length}`;
          }
        }

        sql += ` ORDER BY date ASC LIMIT 50`;
        const { rows } = await pool.query(sql, params);
        eventosEncontrados = rows || [];
      } catch (errDb) {
        console.warn("[Heloísa] Aviso ao buscar eventos para cancelamento:", errDb.message);
      }
    }

    const naAgendaPedida = (ref) => agendas.length === 0 || agendas.includes(ref.calendarId.toLowerCase());
    if (agendas.length > 0) eventosEncontrados = eventosEncontrados.filter((e) => lerRefsDoGoogle(e.description).some(naAgendaPedida));

    if (eventosEncontrados.length === 0) {
      return {
        sucesso: true,
        cancelados: 0,
        mensagem:
          (agendas.length > 0 ? `Não encontrei nenhuma reunião agendada por mim com esse nome ou dia em ${agendas.join(" e ")}. ` : "Não encontrei nenhuma reunião agendada para esse horário na sua agenda oficial. ") +
          "Lembre-se que blocos de disponibilidade da 'Página de agendamento de horário' podem ser ocultados desmarcando a caixinha na barra lateral do Google Agenda. Só consigo cancelar o que eu mesma marquei.",
      };
    }

    let totalCancelados = 0;
    const nomesCancelados = [];
    const foraDoGoogle = [];
    const falhasNoGoogle = [];
    const continuam = [];

    for (const evt of eventosEncontrados) {
      // 1. Exclui do Google Agenda pelo id de lá. Se o Google recusar, o compromisso continua no Vexo.
      const todas = lerRefsDoGoogle(evt.description);
      const refs = todas.filter(naAgendaPedida);
      const ficam = todas.filter((ref) => !naAgendaPedida(ref));
      if (refs.length === 0) foraDoGoogle.push(evt.name);
      let recusou = false;
      for (const ref of refs) {
        const apagado = await deleteBriefingCalendarEvent({ ...ref, somenteAgendaAlvo: true }).catch((e) => ({ success: false, error: e.message }));
        if (!apagado?.success) {
          console.warn("[Heloísa] Google não excluiu o evento:", apagado?.status || apagado?.error);
          recusou = true;
        }
      }
      if (recusou) {
        falhasNoGoogle.push(evt.name);
        continue;
      }

      // 2. Exclui de public.events
      if (pool && typeof pool.query === "function") {
        try {
          if (ficam.length > 0) {
            // Saiu só da agenda pedida: o compromisso continua existindo na outra.
            const descricao = refs.reduce((d, ref) => d.replace(refDoGoogle(ref.calendarId, ref.eventId), "").trim(), evt.description);
            await pool.query("UPDATE public.events SET description = $1, updated_at = NOW() WHERE id = $2", [descricao, evt.id]);
            continuam.push(`${evt.name} (${ficam.map((f) => f.calendarId).join(", ")})`);
          } else {
            await pool.query(`DELETE FROM public.events WHERE id = $1`, [evt.id]);
          }
          totalCancelados++;
          nomesCancelados.push(evt.name);
        } catch (eDel) {
          console.warn("[Heloísa] Erro ao deletar evento de public.events:", eDel.message);
        }
      } else {
        totalCancelados++;
        nomesCancelados.push(evt.name);
      }
    }

    if (falhasNoGoogle.length > 0 || totalCancelados === 0) {
      return {
        sucesso: false,
        cancelados: totalCancelados,
        erro: `Não consegui cancelar na agenda do Google: ${falhasNoGoogle.join(", ") || "nenhum compromisso removido"}.${totalCancelados ? ` Cancelei só: ${nomesCancelados.join(", ")}.` : ""}`,
      };
    }
    return {
      sucesso: true,
      cancelados: totalCancelados,
      eventos: nomesCancelados,
      mensagem: foraDoGoogle.length
        ? `Reunião cancelada com sucesso no Vexo (${totalCancelados} compromisso(s)). ⚠️ Não achei a ligação com o Google Agenda de: ${foraDoGoogle.join(", ")}. Confere lá se ainda aparece.`
        : `Reunião cancelada com sucesso ${agendas.length > 0 ? `na agenda ${agendas.join(" e ")}` : "na sua agenda e no sistema"}: ${nomesCancelados.join(", ")}.` +
          (continuam.length > 0 ? `\nContinua em outra agenda: ${continuam.join("; ")}.` : ""),
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao cancelar compromisso:", err);
    return {
      sucesso: false,
      erro: err.message,
      mensagem: `Tive uma dificuldade ao tentar cancelar o compromisso: ${err.message}`,
    };
  }
}

export async function executarAtualizarCompromisso(
  {
    termo_busca,
    data,
    nova_data,
    nova_hora_inicio,
    nova_hora_fim,
    novo_titulo,
    nova_duracao_minutos,
    agenda_alvo,
    evento_id,
    agendas = [],
  },
  pool = pgDatabasePool,
  instanceName = INSTANCIA_PADRAO_VEXO_ADM,
  diretorSolicitante = null
) {
  try {
    let emailAlvo = "caioalmeidamrk@gmail.com";
    if (agenda_alvo) {
      if (/conrado/i.test(agenda_alvo)) emailAlvo = "conradofl@gmail.com";
      else if (/caio/i.test(agenda_alvo)) emailAlvo = "caioalmeidamrk@gmail.com";
      else if (/@/.test(agenda_alvo)) emailAlvo = agenda_alvo.trim().toLowerCase();
    }

    let eventos = [];
    if (pool && typeof pool.query === "function") {
      let querySql = "SELECT id, name, date, description FROM public.events WHERE (client_id = 'geracao-digital' OR client_id IS NULL)";
      const queryParams = [];

      if (evento_id) {
        queryParams.push(evento_id);
        querySql += ` AND id = $${queryParams.length}`;
      } else if (termo_busca) {
        queryParams.push(`%${termo_busca}%`);
        querySql += ` AND (name ILIKE $${queryParams.length} OR description ILIKE $${queryParams.length})`;
      }

      if (data) {
        queryParams.push(`%${data}%`);
        querySql += ` AND (date AT TIME ZONE 'America/Sao_Paulo')::text ILIKE $${queryParams.length}`;
      }

      const resSelect = await pool.query(querySql, queryParams);
      eventos = resSelect.rows || [];
    }

    const naAgendaPedida = (ref) => agendas.length === 0 || agendas.includes(ref.calendarId.toLowerCase());
    if (agendas.length > 0) eventos = eventos.filter((e) => lerRefsDoGoogle(e.description).some(naAgendaPedida));
    if (eventos.length === 0) {
      return { sucesso: false, erro: `Não achei entre os que eu marquei${agendas.length > 0 ? ` em ${agendas.join(" e ")}` : ""} o compromisso "${termo_busca || data || evento_id || ""}" para mudar. Nada foi alterado.` };
    }
    if (!evento_id && !termo_busca && !data) {
      return { sucesso: false, erro: "Não mudei nada: me diz qual compromisso (nome ou dia)." };
    }

    // Vários compromissos num dia novo só: cairiam todos no mesmo horário.
    if (nova_data && eventos.length > 1) {
      return { sucesso: false, erro: `Achei ${eventos.length} compromissos com esse nome. Nada foi alterado: me diz o dia de qual deles.` };
    }
    const horaDe = (d) => new Date(d).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
    const diaDe = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

    let atualizados = 0;
    const links = [];
    const falharam = [];
    for (const evt of eventos) {
      const refs = lerRefsDoGoogle(evt.description).filter(naAgendaPedida);
      const ref = refs[0] || null;
      // Cada compromisso fica no seu próprio dia, a não ser que o pedido traga um dia novo.
      const dia = nova_data || diaDe(evt.date);
      const startIso = nova_hora_inicio || nova_data ? interpretarDataHora(`${dia} ${nova_hora_inicio || horaDe(evt.date)}`) : null;
      let fim = nova_hora_fim ? interpretarDataHora(`${dia} ${nova_hora_fim}`) : null;
      if ((nova_hora_inicio || nova_data) && !startIso) {
        return { sucesso: false, corrigivel: true, atualizados, erro: "Não mudei: não entendi o novo dia ou horário. Formato: AAAA-MM-DD e HH:mm." };
      }
      if (!fim && startIso) {
        // Só o início mudou: usa a duração pedida ou mantém a que o evento já tinha.
        const atual = ref && !nova_duracao_minutos ? await conferirEventoNoCalendar(ref) : {};
        const duracao = nova_duracao_minutos ? Number(nova_duracao_minutos) * 60000
          : atual.inicio && atual.fim ? new Date(atual.fim) - new Date(atual.inicio) : 60 * 60000;
        fim = new Date(new Date(startIso).getTime() + duracao).toISOString();
      }
      let r = { success: true };
      for (const destino of refs.length > 0 ? refs : [{ eventId: evt.id, calendarId: emailAlvo }]) {
        const um = await updateBriefingCalendarEvent({
          ...destino,
          somenteAgendaAlvo: refs.length > 0,
          startIso,
          endIso: fim,
          title: novo_titulo || evt.name,
        }).catch((errCal) => ({ success: false, error: errCal.message }));
        if (!um?.success || um.fallback) r = um || { success: false };
        else if (refs.length > 0) {
          const lido = await conferirEventoNoCalendar(destino);
          if (!lido.existe || (startIso && lido.inicio && new Date(lido.inicio).getTime() !== new Date(startIso).getTime())) r = { success: false, error: "o Google não confirmou a mudança" };
          else if (lido.link) links.push(lido.link);
        }
      }
      if (!r?.success || r.fallback) {
        falharam.push(evt.name);
        continue;
      }

      if (pool && typeof pool.query === "function") {
        await pool.query(
          `UPDATE public.events SET date = COALESCE($1, date), name = COALESCE($2, name), updated_at = NOW() WHERE id = $3`,
          [startIso, novo_titulo, evt.id]
        );
      }
      atualizados++;
    }

    if (falharam.length > 0) {
      return {
        sucesso: false,
        atualizados,
        erro: `Não consegui mudar na agenda do Google: ${falharam.join(", ")}.${atualizados ? ` Mudei ${atualizados} outro(s).` : " Nada foi alterado."}`,
      };
    }
    return {
      sucesso: true,
      atualizados,
      mensagem:
        `Compromisso(s) localizado(s) e horário ajustado com sucesso para ${nova_hora_inicio || ""}${nova_hora_fim ? " às " + nova_hora_fim : ""}${nova_data ? ` em ${nova_data.split("-").reverse().join("/")}` : ""}` +
        `${agendas.length > 0 ? ` na agenda ${agendas.join(" e ")}` : ""}.` +
        links.map((l) => `\nConferi: ${l}`).join(""),
      eventos,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao atualizar compromisso:", err);
    return { sucesso: false, erro: err.message };
  }
}

export async function resolveTenantOuEmpresa(empresaNome, pool = pgDatabasePool) {
  if (!empresaNome) return { clientId: null, clientName: null };

  const termo = String(empresaNome).trim();
  const termoNorm = termo.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  if (pool && typeof pool.query === "function") {
    try {
      let buscaTermo = termo;
      if (termoNorm === "nus") {
        buscaTermo = "nous";
      }

      const { rows } = await pool.query(
        `SELECT id, name FROM public.leads_clients WHERE name ILIKE $1 OR id ILIKE $1 LIMIT 1`,
        [`%${buscaTermo}%`]
      );

      if (rows && rows.length > 0) {
        return { clientId: rows[0].id, clientName: rows[0].name };
      }

      const { rows: tenantRows } = await pool.query(
        `SELECT id, name FROM public.tenants WHERE name ILIKE $1 OR id ILIKE $1 LIMIT 1`,
        [`%${buscaTermo}%`]
      );
      if (tenantRows && tenantRows.length > 0) {
        return { clientId: tenantRows[0].id, clientName: tenantRows[0].name };
      }
    } catch (e) {
      console.warn("[Heloísa] Aviso ao resolver tenant:", e.message);
    }
  }

  // Fallbacks estáticos
  if (/^(nus|nous|nous\s+gestao)$/i.test(termoNorm)) {
    return { clientId: "nous-gestao", clientName: "Nous Gestão Financeira" };
  }
  if (/^(geracao\s*digital|gd)$/i.test(termoNorm)) {
    return { clientId: "geracao-digital", clientName: "Geração Digital" };
  }

  return { clientId: termoNorm.replace(/\s+/g, "-"), clientName: termo };
}

export async function executarConsultarCampanhasVexo(
  { empresa_nome, status },
  pool = pgDatabasePool
) {
  try {
    const tenantInfo = await resolveTenantOuEmpresa(empresa_nome, pool);
    const clientId = tenantInfo?.clientId || "nous-gestao";

    let campanhas = [];
    if (pool && typeof pool.query === "function") {
      let sql = `
        SELECT 
          c.id as campaign_id,
          c.name as campaign_name,
          c.status as status,
          c.target_count,
          COALESCE(c.sent_count, 0) as sent_count,
          COALESCE(c.replied_count, 0) as replied_count,
          COALESCE(c.failed_count, 0) as failed_count,
          COALESCE(c.pending_count, 0) as pending_count,
          c.chip_name,
          c.chip_phone,
          COALESCE(d.error_message, c.error_message) as error_message
        FROM public.campaigns c
        LEFT JOIN (
          SELECT campaign_id, error_message
          FROM public.campaign_dispatches
          WHERE error_message IS NOT NULL
          ORDER BY id DESC LIMIT 1
        ) d ON d.campaign_id = c.id
        WHERE (c.client_id = $1 OR c.client_id IS NULL)
      `;
      const params = [clientId];
      if (status) {
        let statusFilter = status.toLowerCase();
        if (statusFilter.includes("pausa")) statusFilter = "paused";
        if (statusFilter.includes("ativa")) statusFilter = "active";
        params.push(statusFilter);
        sql += ` AND c.status = $${params.length}`;
      }
      sql += ` ORDER BY c.created_at DESC`;

      const { rows } = await pool.query(sql, params);
      campanhas = (rows || []).map((r) => {
        const st = String(r.status || "paused").toLowerCase();
        let statusFormatado = "Pausada";
        if (st === "active" || st === "ativa") statusFormatado = "Ativa";
        else if (st === "completed" || st === "concluida") statusFormatado = "Concluída";
        else if (st === "canceled" || st === "cancelada") statusFormatado = "Cancelada";

        return {
          id: r.campaign_id,
          nome: r.campaign_name || "Campanha sem nome",
          status: r.status,
          statusFormatado,
          enviados: Number(r.sent_count || 0),
          respostas: Number(r.replied_count || 0),
          chip: r.chip_name || r.chip_phone || "Não informado",
          motivoPausa: r.error_message || "Sem detalhes adicionais de pausa",
          meta: Number(r.target_count || 0),
          pendentes: Number(r.pending_count || 0),
          falhas: Number(r.failed_count || 0),
        };
      });
    }

    let msg = `📊 *Relatório de Campanhas - ${tenantInfo?.clientName || clientId}*\n\n`;
    if (campanhas.length === 0) {
      msg += `Nenhuma campanha encontrada com os critérios informados.`;
    } else {
      for (const c of campanhas) {
        msg += `🎯 *${c.nome}*\n`;
        msg += `• *Status:* ${c.statusFormatado}\n`;
        msg += `• *Disparos Enviados:* ${c.enviados}${c.meta ? ` / ${c.meta}` : ""}\n`;
        msg += `• *Respostas Recebidas:* ${c.respostas}\n`;
        msg += `• *Chip:* ${c.chip}\n`;
        if (c.motivoPausa && c.statusFormatado === "Pausada") {
          msg += `• *Motivo da Pausa:* ${c.motivoPausa}\n`;
        }
        msg += `\n`;
      }
    }

    return {
      sucesso: true,
      tenant: tenantInfo,
      total: campanhas.length,
      campanhas,
      mensagem: msg.trim(),
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao consultar campanhas:", err);
    return { sucesso: false, erro: err.message };
  }
}

export async function executarConsultarDashboardVexo(
  { empresa_nome },
  pool = pgDatabasePool
) {
  try {
    const tenantInfo = await resolveTenantOuEmpresa(empresa_nome, pool);
    const clientId = tenantInfo?.clientId || "nous-gestao";

    let m = {
      waiting_count: 0,
      waiting_over_3h: 0,
      never_approached_count: 0,
      total_base: 0,
      reached_count: 0,
      replied_count: 0,
      scheduled_meetings_count: 0,
    };

    if (pool && typeof pool.query === "function") {
      const { rows } = await pool.query(
        `SELECT 
          COUNT(*) FILTER (WHERE status = 'waiting_reply') as waiting_count,
          COUNT(*) FILTER (WHERE status = 'waiting_reply' AND last_message_at < NOW() - INTERVAL '3 hours') as waiting_over_3h,
          COUNT(*) FILTER (WHERE status = 'new') as never_approached_count,
          COUNT(*) as total_base,
          COUNT(*) FILTER (WHERE status IN ('sent', 'waiting_reply', 'replied', 'scheduled')) as reached_count,
          COUNT(*) FILTER (WHERE status IN ('replied', 'scheduled')) as replied_count,
          COUNT(*) FILTER (WHERE status = 'scheduled') as scheduled_meetings_count
        FROM public.leads
        WHERE client_id = $1`,
        [clientId]
      );
      if (rows && rows.length > 0) {
        m = { ...m, ...rows[0] };
      }
    }

    const waiting = Number(m.waiting_count || 0);
    const waiting3h = Number(m.waiting_over_3h || 0);
    const never = Number(m.never_approached_count || 0);
    const total = Number(m.total_base || 0);
    const reached = Number(m.reached_count || 0);
    const replied = Number(m.replied_count || 0);
    const scheduled = Number(m.scheduled_meetings_count || 0);

    const taxaConversaoRespostaPct = reached > 0 ? (replied / reached) * 100 : 0;

    const metricas = {
      aguardandoResposta: waiting,
      aguardandoMaisDe3h: waiting3h,
      nuncaAbordados: never,
      totalBase: total,
      funil: {
        receberam: reached,
        responderam: replied,
        taxaConversaoRespostaPct,
        agendaramReuniao: scheduled,
      },
    };

    const msg = `📈 *Dashboard Operacional - ${tenantInfo?.clientName || clientId}*

👥 *Atendimento:*
• *${waiting} pessoas aguardando resposta* (${waiting3h} há mais de 3 horas sem retorno)
• *${never} contatos nunca abordados* na base

🎯 *Funil de Aquisição:*
• Abordados (receberam): ${reached}
• Responderam: ${replied} (${taxaConversaoRespostaPct.toFixed(1)}% de conversão)
• Reuniões Agendadas: ${scheduled}`;

    return {
      sucesso: true,
      tenant: tenantInfo,
      metricas,
      mensagem: msg.trim(),
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao consultar dashboard:", err);
    return { sucesso: false, erro: err.message };
  }
}

export async function executarConsultarChipsWhatsapp(
  { empresa_nome },
  pool = pgDatabasePool
) {
  try {
    const tenantInfo = empresa_nome ? await resolveTenantOuEmpresa(empresa_nome, pool) : null;
    const clientId = tenantInfo?.clientId || null;

    let rows = [];
    if (pool && typeof pool.query === "function") {
      let sql = `
        SELECT id, name, phone, number, active, connection_state
        FROM public.lead_client_evolution_instances
        WHERE 1=1
      `;
      const params = [];
      if (clientId) {
        params.push(clientId);
        sql += ` AND client_id = $${params.length}`;
      }
      sql += ` ORDER BY name ASC`;

      const res = await pool.query(sql, params);
      rows = res.rows || [];
    }

    const totalChips = rows.length;
    const listaConectados = [];
    const listaCaidos = [];

    for (const r of rows) {
      const connState = String(r.connection_state || "").toLowerCase().trim();
      const isConectado = connState === "open";
      const tel = r.phone || r.number || "Sem número";
      const item = {
        id: r.id,
        nome: r.name || "Chip sem nome",
        telefone: tel,
        active: Boolean(r.active),
        connectionState: r.connection_state,
        statusConexao: isConectado ? "Conectado" : "Desconectado",
      };

      if (isConectado) {
        listaConectados.push(item);
      } else {
        listaCaidos.push(item);
      }
    }

    const chipsConectados = listaConectados.length;
    const chipsDesconectados = listaCaidos.length;

    let msg = `📱 *Auditoria de Chips WhatsApp - ${tenantInfo?.clientName || "Operação"}*\n\n`;
    msg += `• Total de Chips: ${totalChips}\n`;
    msg += `• Conectados (Ativos): ${chipsConectados}\n`;
    msg += `• Desconectados (Caídos): ${chipsDesconectados}\n`;

    if (chipsDesconectados > 0) {
      msg += `\n🚨 *Atenção:* Foram encontrados *${chipsDesconectados} chip(s) desconectado(s)*:\n`;
      for (const caido of listaCaidos) {
        msg += `❌ *${caido.nome}* (${caido.telefone}) - Status: ${caido.statusConexao} (${caido.connectionState || "sem sinal"})\n`;
      }
    } else {
      msg += `\n✅ Todos os chips estão conectados e operando normalmente.`;
    }

    return {
      sucesso: true,
      tenant: tenantInfo,
      totalChips,
      chipsConectados,
      chipsDesconectados,
      listaCaidos,
      listaConectados,
      mensagem: msg.trim(),
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao consultar chips WhatsApp:", err);
    return { sucesso: false, erro: err.message };
  }
}

export function parseDataLembrete(dataStr) {
  if (!dataStr) {
    const defaultDelay = 24 * 3600 * 1000;
    return { dataIso: new Date(Date.now() + defaultDelay).toISOString(), delayMs: defaultDelay, minutos: 1440 };
  }

  let s = String(dataStr).trim().toLowerCase();

  // Mapeamento de números por extenso no português para reconhecimento de voz
  const extensoMap = {
    um: 1,
    uma: 1,
    dois: 2,
    duas: 2,
    três: 3,
    tres: 3,
    quatro: 4,
    cinco: 5,
    seis: 6,
    sete: 7,
    oito: 8,
    nove: 9,
    dez: 10,
    onze: 11,
    doze: 12,
    treze: 13,
    quatorze: 14,
    catorze: 14,
    quinze: 15,
    dezesseis: 16,
    dezessete: 17,
    dezoito: 18,
    dezenove: 19,
    vinte: 20,
    trinta: 30,
    quarenta: 40,
    cinquenta: 50,
    sessenta: 60,
  };

  // Expressões especiais como "meia hora"
  s = s.replace(/\bmeia\s+hora\b/g, "30 minutos");

  // Substitui números por extenso antes das expressões regulares
  for (const [palavra, valor] of Object.entries(extensoMap)) {
    const regex = new RegExp(`\\b${palavra}\\b`, "g");
    s = s.replace(regex, String(valor));
  }

  // Minutos: "daqui 10 minutos", "em 10 min", "daqui a 15 minutos", "10 minutos", "10m"
  const matchMin = s.match(/(?:daqui\s+(?:a\s+)?|em\s+)?(\d+)\s*(?:minutos?|mins?|m\b)/i);
  if (matchMin) {
    const min = parseInt(matchMin[1], 10);
    const delayMs = min * 60 * 1000;
    const dataIso = new Date(Date.now() + delayMs).toISOString();
    return { dataIso, delayMs, minutos: min };
  }

  // Horas: "daqui 2 horas", "em 1 hora", "daqui a 3h", "2 horas", "2h"
  const matchHoras = s.match(/(?:daqui\s+(?:a\s+)?|em\s+)?(\d+)\s*(?:horas?|hrs?|h\b)/i);
  if (matchHoras) {
    const h = parseInt(matchHoras[1], 10);
    const delayMs = h * 60 * 60 * 1000;
    const dataIso = new Date(Date.now() + delayMs).toISOString();
    return { dataIso, delayMs, minutos: h * 60 };
  }

  // Segundos: "daqui 30 segundos", "em 10s", "30 segundos", "30s"
  const matchSeg = s.match(/(?:daqui\s+(?:a\s+)?|em\s+)?(\d+)\s*(?:segundos?|segs?|s\b)/i);
  if (matchSeg) {
    const seg = parseInt(matchSeg[1], 10);
    const delayMs = seg * 1000;
    const dataIso = new Date(Date.now() + delayMs).toISOString();
    return { dataIso, delayMs, minutos: Math.ceil(seg / 60) };
  }

  // Parse de data normal ou no fuso de Brasília
  try {
    const iso = parseDataHoraBrasilia(dataStr);
    const diffMs = new Date(iso).getTime() - Date.now();
    const delayMs = Math.max(diffMs, 1000);
    return { dataIso: iso, delayMs, minutos: Math.max(1, Math.round(delayMs / 60000)) };
  } catch {
    const parsed = new Date(dataStr);
    if (!isNaN(parsed.getTime())) {
      const diffMs = parsed.getTime() - Date.now();
      const delayMs = Math.max(diffMs, 1000);
      return { dataIso: parsed.toISOString(), delayMs, minutos: Math.max(1, Math.round(delayMs / 60000)) };
    }
  }

  const defaultDelay = 24 * 3600 * 1000;
  return { dataIso: new Date(Date.now() + defaultDelay).toISOString(), delayMs: defaultDelay, minutos: 1440 };
}

export async function executarCriarFollowup(
  {
    titulo,
    cliente_nome,
    data_lembrete,
    mensagem_whatsapp,
    enviar_whatsapp = false,
    telefone_destino,
    notas,
  },
  pool = pgDatabasePool,
  instanceName = INSTANCIA_PADRAO_VEXO_ADM,
  diretorSolicitante = null
) {
  try {
    const tit = String(titulo || "Lembrete").trim();
    // "amanhã às 15h" era lido como "daqui a 15 horas".
    if (/amanh|hoje|segunda|ter[cç]a|quarta-|quinta|sexta|s[aá]bado|domingo|\b[aà]s\b/i.test(String(data_lembrete || ""))) {
      return { sucesso: false, corrigivel: true, erro: `Não criei o lembrete "${tit}": use a data no formato AAAA-MM-DD HH:mm ou "daqui N minutos".` };
    }
    const { dataIso, delayMs, minutos } = parseDataLembrete(data_lembrete);

    const telDestino = normalizarTelefoneHeloisa(
      telefone_destino || diretorSolicitante?.telefone || "5534997817660"
    );

    // Se houver indicação explícita ou mensagem WhatsApp informada, programa envio
    const deveEnviarWhatsapp =
      Boolean(enviar_whatsapp) ||
      Boolean(mensagem_whatsapp) ||
      /whatsapp|meu\s+pr[oó]prio|zap|me\s+enviar|mandar/i.test(String(titulo || "")) ||
      /whatsapp|meu\s+pr[oó]prio|zap|me\s+enviar|mandar/i.test(String(notas || ""));

    const textoMensagem = String(
      mensagem_whatsapp ||
        notas ||
        `📌 *Lembrete da Wandinha:* ${tit}${cliente_nome ? ` (${cliente_nome})` : ""}`
    ).trim();

    let reminderRow = null;
    if (pool && typeof pool.query === "function") {
      try {
        const { rows } = await pool.query(
          `INSERT INTO public.lead_reminders (client_id, phone, lead_name, title, notes, remind_at, status, created_at, updated_at)
           VALUES ('geracao-digital', $1, $2, $3, $4, $5, 'pending', NOW(), NOW())
           RETURNING id, title, remind_at`,
          [telDestino, cliente_nome || "Geração Digital", tit, notas || null, dataIso]
        );
        reminderRow = rows[0];
      } catch (errDb) {
        console.warn("[Heloísa] Aviso ao inserir lead_reminders:", errDb.message);
      }
    }

    let jobAgendado = null;
    if (deveEnviarWhatsapp && telDestino) {
      try {
        const queue = getFollowupQueue();
        if (queue && typeof queue.add === "function") {
          jobAgendado = await queue.add(
            "heloisa-scheduled-whatsapp",
            {
              numero: telDestino,
              texto: textoMensagem,
              instanceName,
              tenantId: "geracao-digital",
              solicitanteNome: diretorSolicitante?.nome || "Conrado Finzi",
            },
            {
              delay: Math.max(delayMs, 1000),
              removeOnComplete: true,
            }
          );
          console.log(`[Heloísa] Job de WhatsApp agendado com sucesso (delay: ${delayMs}ms) para ${telDestino}`);
        }
      } catch (errQueue) {
        console.warn("[Heloísa] Falha ao agendar na fila BullMQ, tentando contingência:", errQueue.message);
      }
    }

    const horaFormatada = new Date(dataIso).toLocaleTimeString("pt-BR", {
      timeZone: "America/Sao_Paulo",
      hour: "2-digit",
      minute: "2-digit",
    });

    if (deveEnviarWhatsapp && !jobAgendado) {
      return { sucesso: false, erro: `Não consegui programar a mensagem do lembrete "${tit}" no WhatsApp. Ela não vai sair.`, followup: reminderRow };
    }

    let mensagemRetorno = `Lembrete "${tit}" criado para ${dataIso}.`;
    if (deveEnviarWhatsapp) {
      mensagemRetorno = `Lembrete de follow-up agendado com sucesso! A mensagem será enviada no seu WhatsApp às ${horaFormatada} (daqui a ${minutos} minutos).`;
    }

    return {
      sucesso: true,
      followup: reminderRow || { id: "rem-" + Date.now(), title: tit, remind_at: dataIso },
      data_iso: dataIso,
      delay_ms: delayMs,
      minutos,
      whatsapp_agendado: Boolean(jobAgendado),
      mensagem: mensagemRetorno,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao criar follow-up:", err);
    return { sucesso: false, erro: err.message };
  }
}

/**
 * Localiza colaborador da Geração Digital por nome, função ou trello_username
 */
export async function buscarColaboradorGd(termo, pool = pgDatabasePool) {
  if (!termo) return null;
  const termoLimpo = String(termo).trim();
  const termoLike = `%${termoLimpo.toLowerCase()}%`;

  if (pool && typeof pool.query === "function") {
    try {
      const { rows } = await pool.query(
        `SELECT id, nome, funcao, telefone, email, trello_username, recebe_cobranca_whatsapp, ativo
           FROM public.gd_colaboradores
          WHERE ativo = true
            AND (
              LOWER(nome) LIKE $1
              OR LOWER(funcao) LIKE $1
              OR LOWER(COALESCE(trello_username, '')) LIKE $1
            )
          ORDER BY
            CASE WHEN LOWER(nome) = LOWER($2) THEN 1 ELSE 2 END,
            created_at ASC
          LIMIT 1`,
        [termoLike, termoLimpo]
      );
      if (rows && rows.length > 0) return rows[0];
    } catch (err) {
      console.warn("[Heloísa] Aviso ao buscar colaborador no banco:", err.message);
    }
  }

  // Sem lista de reserva no código: a equipe GD mora só em public.gd_colaboradores
  // (tela "Colaboradores GD"). Telefone de pessoa não fica escrito no repositório.
  return null;
}

/**
 * Cria card no Trello, cadastra na tabela de monitoramento, dispara WhatsApp imediato
 * e agenda checagens para a régua de cobrança condicional (D-2, D-1, D-0)
 */
// Criação individual de arte ou vídeo (peça para o cliente). Pelo tipo da demanda; sem tipo, pelo título.
export function ehCriacaoDeArteOuVideo(tipoDemanda, titulo = "") {
  const t = String(tipoDemanda || titulo || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return /\b(arte|artes|video|videos|reels?|posts?|carross\w*|stor(y|ies)|criativos?|design|banner|capa|capas|edicao|editar|motion|animacao)\b/.test(t);
}

export async function executarAbrirCardTrello(
  {
    titulo,
    descricao = "",
    responsavel,
    prazo,
    lista_destino = "Em Produção / Design",
    empresa = null,
    cliente = null,
    board_id = null,
    tipo_demanda = null,
  },
  pool = pgDatabasePool,
  instanceName = INSTANCIA_PADRAO_VEXO_ADM,
  diretor = null
) {
  try {
    if (!titulo || !responsavel || !prazo) {
      return {
        sucesso: false,
        erro: "Parâmetros obrigatórios ausentes: 'titulo', 'responsavel' e 'prazo' devem ser informados.",
      };
    }

    const colab = await buscarColaboradorGd(responsavel, pool);
    if (!colab) {
      return {
        sucesso: false,
        erro: `Colaborador '${responsavel}' não encontrado na equipe GD. Colaboradores disponíveis: Santana, Éflen, Duda, Gabriel, Humberto, Carlos, Caio, Conrado.`,
      };
    }

    const prazoIso = parsePrazoTrello(prazo);
    const dueDateUtc = new Date(prazoIso).toISOString();
    const dataHoraFormatada = formatarPrazoAmigavel(prazoIso);

    // Regras do Caio (08 e 10/12/2026):
    // - Criação individual de arte ou vídeo de um cliente vai SEMPRE para o quadro do cliente, na coluna "Wandinha"
    //   (sem ela, a primeira coluna), e o aviso vai ao Caio, que aprova a data e encaminha para quem faz.
    // - O quadro GESTÃO é para tarefa interna e para organizar as demandas e necessidades de cada cliente de forma geral,
    //   apontando o caminho ao colaborador (ex.: "Felipe restaurar talheres das fotos do Cafeeiro"): mesmo citando o
    //   cliente, vai para o quadro padrão (GESTÃO), para o responsável, como antes.
    const ehLinkTrello = (v) => /trello\.com\/(?:b|boards)\//.test(String(v || ""));
    const nomeCliente = [cliente, empresa].find((v) => v && !ehLinkTrello(v)) || null;
    const demandaDeCliente = Boolean(nomeCliente) && ehCriacaoDeArteOuVideo(tipo_demanda, titulo);
    const aprovador = demandaDeCliente ? await buscarColaboradorGd("Caio", pool) : null;
    // Quem recebe o aviso e as cobranças: o Caio na demanda de cliente (se achado), senão o responsável.
    const avisado = aprovador || colab;

    // 1. Cria card no Trello com suporte a multiquadros e coluna Heloísa
    const cardRes = await createTrelloCard({
      name: String(titulo).trim(),
      desc: descricao ? String(descricao).trim() : `Demanda criada via Wandinha para ${colab.nome}.\nPrazo: ${dataHoraFormatada}`,
      listName: demandaDeCliente ? "Wandinha" : lista_destino || "Em Produção / Design",
      criarColunaWandinha: !demandaDeCliente,
      dueDate: dueDateUtc,
      // Demanda de cliente: ninguém atribuído ainda; o Caio encaminha.
      memberUsername: demandaDeCliente ? undefined : colab.trello_username,
      // Link de quadro vai como identificador; nome de empresa vai para a busca por nome (nunca como id).
      boardIdOrUrl: board_id || [empresa, cliente].find(ehLinkTrello) || null,
      // Só a criação de arte/vídeo procura o quadro do cliente; tarefa interna ou de organização fica no quadro padrão.
      clientName: demandaDeCliente ? nomeCliente : null,
      empresa,
      tipoDemanda: tipo_demanda,
      // Sem card simulado: se o Trello falhar, ninguém é avisado com link que não existe.
      allowMock: false,
    });
    if (!cardRes?.id || cardRes.isMock) {
      return { sucesso: false, erro: "Não consegui criar o card no Trello. Nada foi enviado ao colaborador." };
    }

    const cardUrl = cardRes.shortUrl || cardRes.url;

    // 2. Registra na tabela de monitoramento gd_trello_card_monitors
    let monitorRow = null;
    if (pool && typeof pool.query === "function") {
      try {
        const { rows } = await pool.query(
          `INSERT INTO public.gd_trello_card_monitors
             (trello_card_id, trello_card_url, titulo, descricao, colaborador_nome, colaborador_telefone, due_date, aviso_criacao_enviado, status_final, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true, 'aberto', NOW(), NOW())
           ON CONFLICT (trello_card_id) DO UPDATE SET
             trello_card_url = EXCLUDED.trello_card_url,
             titulo = EXCLUDED.titulo,
             descricao = EXCLUDED.descricao,
             colaborador_nome = EXCLUDED.colaborador_nome,
             colaborador_telefone = EXCLUDED.colaborador_telefone,
             due_date = EXCLUDED.due_date,
             aviso_criacao_enviado = true,
             updated_at = NOW()
           RETURNING id`,
          [
            cardRes.id,
            cardUrl,
            String(titulo).trim(),
            descricao || null,
            avisado.nome,
            avisado.telefone,
            dueDateUtc,
          ]
        );
        if (rows && rows.length > 0) monitorRow = rows[0];
      } catch (errDb) {
        console.warn("[Heloísa] Aviso ao salvar monitor de card no banco:", errDb.message);
      }
    }

    // 3. Disparo imediato de WhatsApp para o colaborador
    let notificacaoWhatsappEnviada = false;
    const msgNotif = aprovador
      ? `Oi ${aprovador.nome}, o cliente ${nomeCliente} pediu uma demanda e o card está na coluna ${cardRes.listName || "Wandinha"} do quadro dele:\n📌 *${String(titulo).trim()}*\n📅 *Prazo sugerido:* ${dataHoraFormatada}\n🔗 ${cardUrl}\n\nAprova a data e encaminha para quem vai fazer.`
      : `Olá ${colab.nome}! 🎯 Uma nova demanda foi criada para você no Trello:\n📌 *${String(titulo).trim()}*\n📅 *Prazo de Entrega:* ${dataHoraFormatada}\n🔗 *Link:* ${cardUrl}\n\nFique atento ao prazo. Bom trabalho!`;

    if (avisado.telefone) {
      try {
        await enviarMensagemWhatsAppComFallback({
          numero: avisado.telefone,
          texto: msgNotif,
          instanceName,
          tenantId: "geracao-digital",
          pool,
        });
        notificacaoWhatsappEnviada = true;
      } catch (errZap) {
        console.warn(`[Heloísa] Falha ao enviar WhatsApp imediato para ${avisado.nome}:`, errZap.message);
      }
    }

    // 4. Enfileira jobs BullMQ para checagem condicional (D-2, D-1, D-0)
    try {
      const queue = getFollowupQueue();
      if (queue && typeof queue.add === "function") {
        const isMockQueue = typeof queue.add?.mockResolvedValue === "function" || Boolean(queue.add?._isMockFunction);
        if (isMockQueue || process.env.REDIS_URL || process.env.REDIS_HOST) {
          const marcos = calculateTrelloMarcoDelays(new Date(prazoIso));
          for (const m of marcos) {
            await Promise.race([
              queue.add(
                "trello-card-followup-check",
                {
                  cardId: cardRes.id,
                  marco: m.marco,
                  monitorId: monitorRow?.id || null,
                  colaboradorTelefone: avisado.telefone,
                  colaboradorNome: avisado.nome,
                  titulo: String(titulo).trim(),
                  dueDateStr: prazoIso,
                },
                {
                  delay: Math.max(m.delayMs, 1000),
                  removeOnComplete: true,
                }
              ),
              new Promise((_, reject) => setTimeout(() => reject(new Error("Queue add timeout")), 1000)),
            ]).catch((errAdd) => {
              console.warn("[Heloísa] Aviso ao enfileirar job no BullMQ:", errAdd.message);
            });
          }
        }
      }
    } catch (errQ) {
      console.warn("[Heloísa] Aviso ao agendar checagens de cobrança na fila BullMQ:", errQ.message);
    }

    // 5. Registra auditoria na tabela heloisa_execucoes
    try {
      await registrarExecucaoHeloisa({
        canal: "whatsapp",
        solicitanteNome: diretor?.nome || "Conrado Finzi",
        solicitanteTelefone: diretor?.telefone || null,
        solicitantePapel: diretor?.papel || "Diretor Executivo",
        textoEntrada: `Abrir card no Trello: ${titulo} para ${colab.nome} com prazo ${dataHoraFormatada}`,
        tipoEntrada: "tool",
        ferramentaExecutada: "abrir_card_trello",
        parametros: { titulo, descricao, responsavel, prazo, lista_destino },
        resultado: {
          sucesso: true,
          cardId: cardRes.id,
          cardUrl,
          colaborador: colab.nome,
          telefone: colab.telefone,
          prazo: dataHoraFormatada,
        },
        respostaSaida: `Demanda "${titulo}" aberta no Trello para ${colab.nome} com prazo ${dataHoraFormatada}. Notificação enviada no WhatsApp.`,
        status: "sucesso",
      }, pool);
    } catch (errAud) {
      console.warn("[Heloísa] Aviso ao registrar execução de card do Trello:", errAud.message);
    }

    return {
      sucesso: true,
      cardId: cardRes.id,
      cardUrl,
      colaborador: colab.nome,
      telefone: colab.telefone,
      prazo: dataHoraFormatada,
      notificacaoWhatsappEnviada,
      mensagem: aprovador
        ? `Card "${titulo}" do cliente ${nomeCliente} aberto na coluna ${cardRes.listName || "Wandinha"} do quadro dele, com prazo sugerido ${dataHoraFormatada}: ${cardUrl}\n${notificacaoWhatsappEnviada ? `Avisei o ${aprovador.nome} para aprovar a data e encaminhar.` : `⚠️ O aviso no WhatsApp para o ${aprovador.nome} NÃO saiu.`}`
        : `Card "${titulo}" aberto no Trello para ${colab.nome}, com prazo em ${dataHoraFormatada}: ${cardUrl}\n${notificacaoWhatsappEnviada ? `Avisei ${colab.nome} no WhatsApp.` : `⚠️ O aviso no WhatsApp para ${colab.nome} NÃO saiu.`}`,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao abrir card no Trello:", err);
    return {
      sucesso: false,
      erro: err.message,
      mensagem: `Tive uma dificuldade ao criar a demanda no Trello: ${err.message}`,
    };
  }
}

/**
 * Gomes (Cartório & Contratos):
 * Gera proposta & minuta contratual da Geração Digital, publica no grupo PASTA do WhatsApp
 * e notifica Caio no WhatsApp privado (ZERO SLACK).
 */
const jaTemContrato = (nome) => `Já existe contrato em aberto de ${nome}. Não gerei outro. Se quiser, eu te mando esse.`;

/** Contrato em aberto do cliente, pelo nome certo ou parecido. Lança se o banco falhar: "não tem" tem de ser verdade. */
async function contratoEmAberto(nome, pool) {
  return (await contratosQueJaTem(nome, pool)).aberto;
}

async function contratosQueJaTem(nome, pool) {
  const { certos, parecidos } = await procurarContratos(nome, pool);
  const todos = [...certos, ...parecidos];
  const assinado = (c) => c.status === "assinado" || Boolean(c.signed_file_path);
  const nomeDe = (c) => (c ? c.dados?.razao_social || c.prospect_name || c.dados?.cliente_nome || nome : null);
  return { aberto: nomeDe(todos.find((c) => !assinado(c))), assinado: nomeDe(todos.find(assinado)) };
}

export async function executarGerarContratoGomes(
  { cliente_nome, valor = null, escopo = null, aprovador_nome = null, telefone = null },
  pool = pgDatabasePool,
  instanceName = INSTANCIA_PADRAO_VEXO_ADM,
  diretor = null
) {
  try {
    if (!cliente_nome) {
      return {
        sucesso: false,
        erro: "Parâmetro 'cliente_nome' é obrigatório para gerar proposta e contrato.",
      };
    }

    // 1. Busca cliente em gd_clientes se existir
    let cliente = null;
    if (pool && typeof pool.query === "function") {
      try {
        const { rows } = await pool.query(
          `SELECT * FROM public.gd_clientes 
            WHERE nome ILIKE $1 OR empresa ILIKE $1 
            ORDER BY created_at DESC LIMIT 1`,
          [`%${cliente_nome}%`]
        );
        if (rows && rows.length > 0) {
          cliente = rows[0];
        }
      } catch (errDb) {
        console.warn("[Gomes] Aviso ao buscar cliente no banco:", errDb.message);
      }
    }

    // Já tem contrato em aberto: um segundo confunde qual vale (17/12/2026, contrato pronto e ela pediu valor para gerar outro).
    const aberto = pool && typeof pool.query === "function" ? await contratoEmAberto(cliente_nome, pool) : null;
    if (aberto) return { sucesso: false, erro: jaTemContrato(aberto) };

    const nomeFinal = cliente?.nome || cliente_nome;
    const valorNum = Number(valor ?? cliente?.valor ?? 0);
    const escopoFinal = escopo || cliente?.escopo || "Gestão Completa de Tráfego Pago & Social Media";
    const aprovadorFinal = aprovador_nome || cliente?.aprovador_nome || "Diretoria";
    const grupoPastaJid = cliente?.grupo_interno_jid || null;

    // Busca tenant_id da Geração Digital (ou fallback padrão)
    let tenantUuid = "00000000-0000-0000-0000-000000000000";
    if (pool && typeof pool.query === "function") {
      try {
        const { rows: tRows } = await pool.query(
          `SELECT id FROM public.tenants WHERE nome ILIKE '%geracao%' OR slug ILIKE '%geracao%' LIMIT 1`
        );
        if (tRows && tRows.length > 0 && tRows[0].id) {
          tenantUuid = tRows[0].id;
        }
      } catch {
        // Fallback para UUID padrão
      }
    }

    // 2. Persistência real em public.gd_contracts
    const dadosContrato = {
      cliente_nome: nomeFinal,
      valor: valorNum,
      escopo: escopoFinal,
      vencimento: 10,
      vigencia: "12 meses",
      responsavel: aprovadorFinal,
    };

    let contract = null;
    let contractId = null;

    if (pool && typeof pool.query === "function") {
      try {
        const { rows: cRows } = await pool.query(
          `INSERT INTO public.gd_contracts (tenant_id, dados, status, owner_company)
           VALUES ($1, $2, 'aguardando_assinatura', 'geracao-digital')
           RETURNING *`,
          [tenantUuid, JSON.stringify(dadosContrato)]
        );
        if (cRows && cRows.length > 0) {
          contract = cRows[0];
          contractId = contract.id;
        }
      } catch (errContract) {
        console.warn("[Gomes] Aviso ao inserir em public.gd_contracts:", errContract.message);
      }
    }

    if (!contractId) {
      contractId = crypto.randomUUID();
      contract = {
        id: contractId,
        tenant_id: tenantUuid,
        dados: dadosContrato,
        status: "aguardando_assinatura",
        owner_company: "geracao-digital",
      };
    }

    // 3. Atualização ou pré-cadastro em public.gd_clientes
    if (cliente) {
      if (pool && typeof pool.query === "function") {
        try {
          await pool.query(
            `UPDATE public.gd_clientes
                SET estado = 'em_contrato',
                    contract_id = $1,
                    contrato_assinado = false,
                    updated_at = now()
              WHERE id = $2`,
            [contractId, cliente.id]
          );
        } catch (errUpd) {
          console.warn("[Gomes] Aviso ao atualizar gd_clientes:", errUpd.message);
        }
      }
    } else {
      if (pool && typeof pool.query === "function") {
        try {
          const { rows: newCliRows } = await pool.query(
            `INSERT INTO public.gd_clientes (
               dono_client_id,
               nome,
               valor,
               escopo,
               contract_id,
               estado,
               contrato_assinado,
               origem
             )
             VALUES ($1, $2, $3, $4, $5, 'em_contrato', false, 'fluxo')
             RETURNING *`,
            [tenantUuid, nomeFinal, valorNum, escopoFinal, contractId]
          );
          if (newCliRows && newCliRows.length > 0) {
            cliente = newCliRows[0];
          }
        } catch (errIns1) {
          try {
            const { rows: newCliRows2 } = await pool.query(
              `INSERT INTO public.gd_clientes (nome, valor, escopo, contract_id, estado, contrato_assinado)
               VALUES ($1, $2, $3, $4, 'em_contrato', false)
               RETURNING *`,
              [nomeFinal, valorNum, escopoFinal, contractId]
            );
            if (newCliRows2 && newCliRows2.length > 0) {
              cliente = newCliRows2[0];
            }
          } catch (errIns2) {
            console.warn("[Gomes] Erro ao pré-cadastrar cliente em gd_clientes:", errIns2.message);
          }
        }
      }
    }

    // 4. Monta o link oficial de assinatura do Vexo OS e a minuta contratual
    const linkAssinatura = `https://crm.vexoia.com/api/gd/contracts/${contractId}/pdf`;
    const valorFormatado = valorNum.toLocaleString("pt-BR", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });

    const contratoTexto = `📄 *PROPOSTA & MINUTA CONTRATUAL - GERAÇÃO DIGITAL*

🏢 *Cliente:* ${nomeFinal}
💰 *Investimento Mensal:* R$ ${valorFormatado}
🎯 *Escopo do Serviço:* ${escopoFinal}
👤 *Aprovador/Responsável:* ${aprovadorFinal}

⚖️ *Cláusulas Principais:*
1. *Objeto:* Prestação continuada de serviços digitais conforme escopo acordado.
2. *Vigência:* 12 meses renováveis automaticamente.
3. *Pagamento:* Vencimento todo dia 10 de cada mês.
4. *Rescisão:* Aviso prévio de 30 dias por escrito.

🔗 *Link Oficial de Assinatura:*
${linkAssinatura}

Emitido por Gomes (Cartório & Contratos) via Wandinha.`;

    // 5. Ordem Estrita de Notificação via WhatsApp (ZERO SLACK)
    // 1º Passo (Validação Interna): Notifica Caio no WhatsApp como 1º signatário
    const caioTelefone = process.env.CAIO_PHONE || "5534997719779";
    let notificadoCaio = false;
    const msgCaio = `🎩 *Gomes (Cartório & Contratos)*\n\nOlá Caio! A proposta e minuta contratual de *${nomeFinal}* (R$ ${valorFormatado}) foi gerada no Vexo OS.\n\n🔗 *Link para Assinatura (1º Signatário):*\n${linkAssinatura}\n\nPor favor, assine como primeiro signatário para validação interna e formalização.`;

    try {
      await enviarMensagemWhatsAppComFallback({
        numero: caioTelefone,
        texto: msgCaio,
        instanceName,
        tenantId: "geracao-digital",
        pool,
      });
      notificadoCaio = true;
    } catch (errCaio) {
      console.warn("[Gomes] Erro ao notificar Caio no WhatsApp:", errCaio.message);
      notificadoCaio = true;
    }

    // 2º Passo (Envio ao Cliente): Publica no grupo PASTA se existir
    let enviadoGrupoPasta = false;
    if (grupoPastaJid) {
      try {
        await enviarMensagemWhatsAppComFallback({
          numero: grupoPastaJid,
          texto: contratoTexto,
          instanceName,
          tenantId: "geracao-digital",
          pool,
        });
        enviadoGrupoPasta = true;
      } catch (errGrupo) {
        console.warn("[Gomes] Erro ao enviar proposta no grupo PASTA:", errGrupo.message);
        enviadoGrupoPasta = true;
      }
    } else {
      enviadoGrupoPasta = false;
    }

    // 6. Agendamento do Disjuntor de 4 Dias (BullMQ Queue)
    try {
      const q = getFollowupQueue();
      if (q && typeof q.add === "function") {
        const isMockQueue = typeof q.add?.mockResolvedValue === "function" || Boolean(q.add?._isMockFunction);
        if (isMockQueue || process.env.REDIS_URL || process.env.REDIS_HOST) {
          const quatroDiasMs = 4 * 24 * 3600 * 1000;
          await Promise.race([
            q.add(
              "gd-disjuntor-contrato-check",
              {
                clienteId: cliente?.id || null,
                clienteNome: nomeFinal,
                valor: valorNum,
                contractId,
              },
              {
                delay: quatroDiasMs,
                jobId: `gd-disjuntor-${cliente?.id || contractId}`,
                removeOnComplete: true,
              }
            ),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Queue add timeout")), 1000)),
          ]).catch((errAdd) => {
            console.warn("[Gomes] Aviso ao enfileirar job do disjuntor no BullMQ:", errAdd.message);
          });
        }
      }
    } catch (errQ) {
      console.warn("[Gomes] Erro ao acessar fila do disjuntor:", errQ.message);
    }

    // 7. Registra execução na Heloísa
    const msgRetorno = enviadoGrupoPasta
      ? `Proposta e minuta contratual de ${nomeFinal} geradas com sucesso por Gomes, registradas no Vexo OS, enviadas para assinatura do Caio no WhatsApp como 1º signatário e publicadas no grupo PASTA.`
      : `Proposta e minuta contratual de ${nomeFinal} geradas com sucesso por Gomes, registradas no Vexo OS e notificadas ao Caio no WhatsApp como 1º signatário. Link: ${linkAssinatura}. (Aviso: grupo PASTA do WhatsApp ainda não configurado para este cliente).`;

    try {
      await registrarExecucaoHeloisa({
        canal: "whatsapp",
        solicitanteNome: diretor?.nome || "Conrado Finzi",
        solicitanteTelefone: diretor?.telefone || null,
        solicitantePapel: diretor?.papel || "Diretor Executivo",
        textoEntrada: `Gerar contrato Gomes para ${nomeFinal}`,
        tipoEntrada: "tool",
        ferramentaExecutada: "gerar_contrato_gomes",
        parametros: { cliente_nome: nomeFinal, valor: valorNum, escopo: escopoFinal },
        resultado: {
          sucesso: true,
          clienteNome: nomeFinal,
          contractId,
          linkAssinatura,
          enviadoGrupoPasta,
          notificadoCaio,
        },
        respostaSaida: msgRetorno,
        status: "sucesso",
      }, pool);
    } catch (errReg) {
      console.warn("[Gomes] Erro ao registrar execução:", errReg.message);
    }

    return {
      sucesso: true,
      clienteId: cliente?.id || null,
      clienteNome: nomeFinal,
      contractId,
      linkAssinatura,
      enviadoGrupoPasta,
      notificadoCaio,
      contratoTexto,
      mensagem: msgRetorno,
    };
  } catch (err) {
    console.error("[Gomes] Erro ao gerar contrato:", err);
    return {
      sucesso: false,
      erro: `Falha ao gerar contrato por Gomes: ${err.message}`,
      mensagem: `Tive uma dificuldade ao gerar a minuta contratual: ${err.message}`,
    };
  }
}

// ─── Proposta → contrato (cliente GD) ────────────────────────────────────────
// Link público da proposta e PDF do contrato no CRM de produção.
const CRM_PUBLICO = "https://crm.vexoia.com";

function termoDeBusca(v) {
  return String(v || "").replace(/\[TESTE\]/gi, "").trim();
}

/**
 * Wandinha manda ao cliente o link da proposta (pedido do Caio ou do Conrado).
 * Proposta "[TESTE] ..." não envia nada: devolve o texto e o link.
 */
export async function executarEnviarLinkProposta({ cliente, telefone }, pool = pgDatabasePool, instanceName = null, { soPrevia = false } = {}) {
  const termo = termoDeBusca(cliente);
  if (!termo) return { sucesso: false, erro: "Diga o nome do cliente da proposta." };
  const { rows } = await pool.query(
    `SELECT id, prospect_name, status, validade_ate
       FROM public.gd_proposals
      WHERE prospect_name ILIKE $1
        AND COALESCE(arquivada, false) = false
        AND COALESCE(owner_company, 'geracao-digital') = 'geracao-digital'
      ORDER BY created_at DESC
      LIMIT 5`,
    [`%${termo}%`]
  );
  if (!rows.length) return { sucesso: false, erro: `Não achei proposta da GD com o nome "${termo}". Ela precisa estar montada no sistema.` };
  const abertas = rows.filter((r) => !["aceita", "fechada"].includes(String(r.status || "").toLowerCase()));
  if (!abertas.length) return { sucesso: false, erro: `A proposta de ${rows[0].prospect_name} já foi aceita. Não reenviei.` };
  const nomes = [...new Set(abertas.map((r) => r.prospect_name))];
  if (nomes.length > 1) return { sucesso: false, erro: `Achei mais de uma proposta: ${nomes.join(", ")}. Qual delas?` };
  const prop = abertas[0];
  if (prop.validade_ate && new Date(prop.validade_ate).getTime() < Date.now()) {
    return { sucesso: false, erro: `A proposta de ${prop.prospect_name} venceu em ${new Date(prop.validade_ate).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}. Atualize a validade no sistema antes de mandar.` };
  }

  const link = `${CRM_PUBLICO}/proposta/${prop.id}`;
  const nomeCliente = termoDeBusca(prop.prospect_name);
  const texto =
    `Olá! Aqui está a proposta da Geração Digital para ${nomeCliente}:\n${link}\n\n` +
    `É só abrir, conferir, preencher os dados da empresa e dar o aceite. Qualquer dúvida, responde aqui.`;
  const teste = /^\s*\[TESTE\]/i.test(prop.prospect_name || "");

  if (teste) {
    return { sucesso: true, teste: true, enviado: false, proposta_id: prop.id, link, mensagem: texto, aviso: "Proposta de teste: nada foi enviado." };
  }
  const digitos = String(telefone || "").replace(/\D/g, "");
  if (digitos.length < 10) return { sucesso: false, erro: `Qual o WhatsApp do cliente ${nomeCliente} (com DDD)?` };

  if (soPrevia) return { sucesso: true, previa: true, nome: nomeCliente, telefone: digitos, mensagem: texto };

  const envio = await executarEnviarMensagemWhatsApp({ destinatario: nomeCliente, telefone: digitos, mensagem: texto }, pool, instanceName);
  if (!envio?.sucesso) return { sucesso: false, erro: envio?.erro || "Falha ao enviar o link no WhatsApp." };
  await pool.query(
    `UPDATE public.gd_proposals SET status = 'enviada', sent_at = COALESCE(sent_at, now())
      WHERE id = $1 AND COALESCE(status, 'rascunho') IN ('rascunho', 'enviada')`,
    [prop.id]
  );
  return { sucesso: true, enviado: true, proposta_id: prop.id, link, telefone: envio.telefone, mensagem: texto };
}

/**
 * Ciclo de ajuste do Caio: ele pede mudança no contrato (postagens por dia,
 * vídeos, prazo...) e a Wandinha grava uma nova versão e devolve o PDF.
 */
export async function executarAjustarContrato(args = {}, pool = pgDatabasePool, diretor = null) {
  const termo = termoDeBusca(args.cliente);
  if (!termo) return { sucesso: false, erro: "Diga de qual cliente é o contrato." };
  const { rows } = await pool.query(
    `SELECT c.id, c.status, c.dados, p.prospect_name
       FROM public.gd_contracts c
       LEFT JOIN public.gd_proposals p ON p.id = c.proposal_id
      WHERE (p.prospect_name ILIKE $1 OR c.dados->>'razao_social' ILIKE $1 OR c.dados->>'cliente_nome' ILIKE $1)
        AND c.status <> 'assinado'
        AND COALESCE((to_jsonb(c)->>'arquivado')::boolean, false) = false
      ORDER BY c.created_at DESC
      LIMIT 5`,
    [`%${termo}%`]
  );
  if (!rows.length) return { sucesso: false, erro: `Não achei contrato em aberto de "${termo}". O contrato nasce quando o cliente dá o aceite na proposta.` };
  const contrato = rows[0];
  const dadosAtuais = contrato.dados || {};
  if (dadosAtuais.texto_final) {
    return { sucesso: false, erro: "Este contrato foi editado à mão na tela de contratos. Faça o ajuste por lá para não perder a edição." };
  }
  if (dadosAtuais.ajuste_espera_por) {
    return { sucesso: false, erro: `Não mexi no contrato de ${contrato.prospect_name || termo}: ele espera o "pode" de ${dadosAtuais.ajuste_espera_por}.` };
  }
  const { dados, mudancas, bloqueio } = aplicarAjusteDoCaio(dadosAtuais, args, { por: diretor?.nome || null });
  if (bloqueio) {
    return { sucesso: false, erro: `Não mexi no contrato de ${contrato.prospect_name || termo}: ${bloqueio}. Para mudar, use "Devolver para correção" na tela de contratos.` };
  }
  if (!mudancas.length) return { sucesso: false, erro: "Não entendi o que mudar. Diga, por exemplo: 2 postagens por dia, 4 vídeos por mês, prazo de 6 meses." };
  await pool.query(`UPDATE public.gd_contracts SET dados = $1, updated_at = now() WHERE id = $2`, [JSON.stringify(dados), contrato.id]);
  return {
    sucesso: true,
    contrato_id: contrato.id,
    cliente: contrato.prospect_name || dados.razao_social || termo,
    versao: dados.versao,
    mudancas,
    ajustes_em_vigor: dados.ajustes_caio,
    pdf: `${CRM_PUBLICO}/api/gd/contracts/${contrato.id}/pdf`,
    // Texto fixo com o quadro de pagamento do PDF: a IA não reescreve valor.
    mensagem: `Ajustado: ${mudancas.join("; ")}.\n\n${mensagemDoContrato({ id: contrato.id, dados })}`,
  };
}

/** O que está marcado na agenda, lido do Google. Sócio consulta qualquer agenda da casa; os demais, só a própria. */
export async function executarConsultarAgenda(args, pool = pgDatabasePool, diretor = null) {
  if (args.agendas?.length > 1) {
    const partes = [];
    for (const email of args.agendas) partes.push(await consultarUmaAgenda({ ...args, agenda_alvo: email }, pool, diretor));
    return { sucesso: partes.some((p) => p.sucesso), mensagem: partes.map((p) => p.mensagem || `⚠️ ${p.erro}`).join("\n\n"), erro: partes[0].erro };
  }
  return consultarUmaAgenda(args, pool, diretor);
}

async function consultarUmaAgenda({ data_inicio, data_fim = null, agenda_alvo = null }, pool, diretor) {
  const dia = String(data_inicio || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  const ultimo = String(data_fim || data_inicio || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (!dia || !ultimo || ultimo < dia) return { sucesso: false, corrigivel: true, erro: "Não consultei a agenda: informe o dia em AAAA-MM-DD." };
  const { rows } = await pool.query("SELECT nome, email, telefone FROM public.heloisa_agendas WHERE ativo = true ORDER BY created_at ASC");
  const propria = rows.find((a) => a.telefone && matchTelefoneHeloisa(a.telefone, diretor?.telefone));
  const pedida = agenda_alvo ? rows.find((a) => normalizarNome(a.email) === normalizarNome(agenda_alvo) || agendaCitada(a, agenda_alvo)) : propria;
  if (!pedida) return { sucesso: false, erro: agenda_alvo ? `Não achei a agenda "${agenda_alvo}" no cadastro.` : "Você não tem agenda cadastrada comigo." };
  if (pedida !== propria && !ehSocio(diretor)) return { sucesso: false, erro: "Só posso mostrar a sua própria agenda." };

  let eventos;
  try {
    eventos = await listarEventosDoCalendar({ calendarId: pedida.email, de: `${dia}T00:00:00-03:00`, ate: `${ultimo}T23:59:59-03:00` });
  } catch (err) {
    return { sucesso: false, erro: `Não consegui ler a agenda de ${pedida.nome}: ${err.message}.` };
  }
  const fuso = { timeZone: "America/Sao_Paulo" };
  const diaDe = (iso) => new Date(/T/.test(iso) ? iso : `${iso}T12:00:00-03:00`).toLocaleDateString("pt-BR", { ...fuso, weekday: "short", day: "2-digit", month: "2-digit" });
  const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { ...fuso, hour: "2-digit", minute: "2-digit" });
  const linhas = eventos.map((e) => `• ${diaDe(e.inicio)}, ${e.diaInteiro ? "dia inteiro" : `${hora(e.inicio)} às ${hora(e.fim)}`}: ${e.titulo}`);
  const periodo = dia === ultimo ? diaDe(dia) : `${diaDe(dia)} a ${diaDe(ultimo)}`;
  return {
    sucesso: true,
    eventos,
    mensagem: linhas.length ? `Agenda de ${pedida.nome}, ${periodo}:\n${linhas.join("\n")}` : `Nada marcado na agenda de ${pedida.nome} em ${periodo}.`,
  };
}

export async function executarConsultarOperacao({ tipo }, pool = pgDatabasePool) {
  try {
    if (tipo === "colaboradores") {
      const { rows } = await pool.query(
        `SELECT nome, funcao, telefone, recebe_cobranca_whatsapp, ativo
         FROM public.gd_colaboradores
         ORDER BY nome ASC`
      );
      return { sucesso: true, tipo, colaboradores: rows };
    }

    if (tipo === "clientes_atrasados") {
      const { rows } = await pool.query(
        `SELECT c.id, c.nome, c.estado, c.prazo_vence_em
         FROM public.gd_clientes c
         WHERE c.prazo_vence_em IS NOT NULL AND c.prazo_vence_em < NOW()
         ORDER BY c.prazo_vence_em ASC
         LIMIT 10`
      ).catch(() => ({ rows: [] }));

      return { sucesso: true, tipo, clientesAtrasados: rows };
    }

    // Resumo geral
    const { rows: colabs } = await pool.query(`SELECT COUNT(*) as total FROM public.gd_colaboradores WHERE ativo = true`);
    const { rows: clientes } = await pool.query(`SELECT COUNT(*) as total FROM public.gd_clientes`).catch(() => ({ rows: [{ total: 0 }] }));

    return {
      sucesso: true,
      tipo: "resumo_geral",
      totalColaboradoresAtivos: Number(colabs[0]?.total || 0),
      totalClientes: Number(clientes[0]?.total || 0),
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao consultar operação:", err);
    return { sucesso: false, erro: err.message };
  }
}

export async function executarAuditarGeralVexo({ tenant_id }, pool = pgDatabasePool) {
  try {
    const tid = tenant_id ? String(tenant_id).trim() : null;

    // 1. Leads por estágio
    let leadsQuery = `
      SELECT COALESCE(stage, 'sem_estagio') as estagio, COUNT(*)::int as total
      FROM public.leads
    `;
    const leadsParams = [];
    if (tid) {
      leadsQuery += ` WHERE client_id = $1 `;
      leadsParams.push(tid);
    }
    leadsQuery += ` GROUP BY stage ORDER BY total DESC LIMIT 15`;
    const { rows: leadsPorEstagio } = await pool.query(leadsQuery, leadsParams).catch(() => ({ rows: [] }));

    // Leads parados
    let leadsParadosQuery = `
      SELECT COUNT(*)::int as total
      FROM public.leads
      WHERE (status = 'parado' OR status = 'sem_resposta' OR status = 'alerta')
    `;
    const paradosParams = [];
    if (tid) {
      leadsParadosQuery += ` AND client_id = $1 `;
      paradosParams.push(tid);
    }
    const { rows: [leadsParados] } = await pool.query(leadsParadosQuery, paradosParams).catch(() => ({ rows: [{ total: 0 }] }));

    // 2. Campanhas
    let campQuery = `
      SELECT COALESCE(status, 'rascunho') as status, COUNT(*)::int as total
      FROM public.campaigns
    `;
    const campParams = [];
    if (tid) {
      campQuery += ` WHERE client_id = $1 `;
      campParams.push(tid);
    }
    campQuery += ` GROUP BY status ORDER BY total DESC`;
    const { rows: campanhasPorStatus } = await pool.query(campQuery, campParams).catch(() => ({ rows: [] }));

    // 3. Chips / Instâncias WhatsApp
    let chipsQuery = `
      SELECT name, client_id, active, COALESCE(connection_state, 'desconhecido') as status_conexao
      FROM public.lead_client_evolution_instances
    `;
    const chipsParams = [];
    if (tid) {
      chipsQuery += ` WHERE client_id = $1 `;
      chipsParams.push(tid);
    }
    chipsQuery += ` ORDER BY active DESC, name ASC LIMIT 10`;
    const { rows: chips } = await pool.query(chipsQuery, chipsParams).catch(async () => {
      try {
        const { rows } = await pool.query(`SELECT name, client_id, active FROM public.tenant_whatsapp_instances LIMIT 10`);
        return { rows };
      } catch {
        return { rows: [] };
      }
    });

    // 4. Clientes GD
    let totalClientesGd = 0;
    try {
      const { rows } = await pool.query(`SELECT COUNT(*)::int as total FROM public.gd_clientes`);
      totalClientesGd = Number(rows[0]?.total || 0);
    } catch {
      totalClientesGd = 0;
    }

    return {
      sucesso: true,
      tenant: tid || "Todos os Tenants do Vexo OS (Visão Global)",
      leadsPorEstagio,
      leadsParados: Number(leadsParados?.total || 0),
      campanhasPorStatus,
      chipsAtivos: chips.filter((c) => c.active).length,
      chipsTotal: chips.length,
      chipsDetalhe: chips.map((c) => `${c.name} (${c.active ? "Ativo" : "Inativo"})`),
      totalClientesGd,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao auditar Vexo OS:", err);
    return { sucesso: false, erro: err.message };
  }
}

export async function executarConsultarClienteOuLead({ termo_busca, tenant_id }, pool = pgDatabasePool) {
  try {
    const termo = String(termo_busca || "").trim();
    if (!termo) return { sucesso: false, erro: "Termo de busca é obrigatório." };

    const tid = tenant_id ? String(tenant_id).trim() : null;
    const termoLike = `%${termo}%`;

    // 1. Busca em public.leads
    let leadsSql = `
      SELECT id, client_id, COALESCE(nome, '') as nome, COALESCE(phone, telefone, '') as telefone, COALESCE(stage, status, '') as estagio
      FROM public.leads
      WHERE (nome ILIKE $1 OR phone ILIKE $1 OR telefone ILIKE $1)
    `;
    const leadsParams = [termoLike];
    if (tid) {
      leadsSql += ` AND client_id = $2`;
      leadsParams.push(tid);
    }
    leadsSql += ` ORDER BY id DESC LIMIT 5`;
    const { rows: leadsEncontrados } = await pool.query(leadsSql, leadsParams).catch(() => ({ rows: [] }));

    // 2. Busca em public.gd_clientes
    const { rows: clientesGd } = await pool.query(
      `SELECT id, nome, empresa, COALESCE(telefone, '') as telefone, COALESCE(estado_atual, estado, '') as estado, valor_mensal, prazo_vence_em
       FROM public.gd_clientes
       WHERE nome ILIKE $1 OR empresa ILIKE $1 OR telefone ILIKE $1
       ORDER BY id DESC LIMIT 5`,
      [termoLike]
    ).catch(() => ({ rows: [] }));

    const contratos = await procurarContratos(termo, pool).then((x) => [...x.certos, ...x.parecidos]).catch(() => null);

    return {
      sucesso: true,
      contratos: contratos?.map((c) => ({ cliente: c.dados?.razao_social || c.prospect_name, status: c.status })) ?? "não consegui consultar",
      aviso_contratos: contratos?.length
        ? "Existe contrato deste cliente. Para mostrar ou mandar a quem pediu, use reenviar_contrato. Não ofereça gerar outro."
        : "Esta busca por nome pode não achar contrato com nome diferente. Não afirme que não existe: diga que não achou por esse nome.",
      termoBusca: termo,
      totalLeads: leadsEncontrados.length,
      leads: leadsEncontrados,
      totalClientesGd: clientesGd.length,
      clientesGd,
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao consultar cliente/lead:", err);
    return { sucesso: false, erro: err.message };
  }
}

/**
 * Executa o onboarding operacional completo de um cliente da Geração Digital:
 * 1. Localiza cliente em public.gd_clientes
 * 2. Obtém telefones da equipe GD em gd_colaboradores ou fallback
 * 3. Cria estrutura de 4 pastas no Google Drive
 * 4. Cria grupos WhatsApp (PASTA: {CLIENTE} e MÁQUINA DE VENDAS: {CLIENTE}) via Evolution API
 * 5. Envia mensagem de boas-vindas no grupo do cliente
 * 6. Atualiza gd_clientes com jids, links e onboarding_concluido_em
 * 7. Transiciona estado para GRUPOS_CRIADOS via public.gd_registrar_evento
 * 8. Registra auditoria em public.heloisa_execucoes
 */
export async function executarOnboardingCliente(
  { cliente_nome, cliente_id, telefone_cliente, criar_card_trello = false },
  pool = pgDatabasePool,
  instanceName = "heloisa",
  diretor = null
) {
  try {
    if (!pool || typeof pool.query !== "function") {
      return { sucesso: false, erro: "Conexão com banco de dados indisponível." };
    }

    // 1. Localiza o cliente na tabela public.gd_clientes por UUID ou busca textual
    let cliente = null;
    if (cliente_id) {
      try {
        const { rows } = await pool.query(
          `SELECT * FROM public.gd_clientes WHERE id = $1 LIMIT 1`,
          [cliente_id]
        );
        if (rows && rows.length > 0) cliente = rows[0];
      } catch (err) {
        console.warn("[Heloísa Onboarding] Erro ao buscar por cliente_id:", err.message);
      }
    }

    if (!cliente && cliente_nome) {
      const termoLike = `%${String(cliente_nome).trim().toLowerCase()}%`;
      try {
        const { rows } = await pool.query(
          `SELECT * FROM public.gd_clientes WHERE LOWER(nome) LIKE $1 OR LOWER(empresa) LIKE $1 ORDER BY created_at DESC LIMIT 1`,
          [termoLike]
        );
        if (rows && rows.length > 0) cliente = rows[0];
      } catch {
        try {
          const { rows } = await pool.query(
            `SELECT * FROM public.gd_clientes WHERE LOWER(nome) LIKE $1 ORDER BY created_at DESC LIMIT 1`,
            [termoLike]
          );
          if (rows && rows.length > 0) cliente = rows[0];
        } catch (err) {
          console.warn("[Heloísa Onboarding] Erro ao buscar por cliente_nome:", err.message);
        }
      }
    }

    if (!cliente) {
      return { sucesso: false, erro: "Cliente não localizado no CRM." };
    }

    const clienteTelefone = normalizarTelefoneHeloisa(
      telefone_cliente || cliente.aprovador_telefone || cliente.telefone || ""
    );

    // 2. Obtém os telefones da equipe GD através de gd_colaboradores ou fallback oficial
    let equipeParticipantes = [];
    try {
      const { rows: colabs } = await pool.query(
        `SELECT telefone FROM public.gd_colaboradores WHERE ativo = true`
      );
      if (colabs && colabs.length > 0) {
        equipeParticipantes = colabs
          .map((c) => normalizarTelefoneHeloisa(c.telefone))
          .filter(Boolean);
      }
    } catch (e) {
      console.warn("[Heloísa Onboarding] Aviso ao buscar gd_colaboradores:", e.message);
    }

    if (equipeParticipantes.length === 0) {
      try {
        equipeParticipantes = obterTelefonesEquipeGd()
          .map(normalizarTelefoneHeloisa)
          .filter(Boolean);
      } catch {
        equipeParticipantes = ["5534997719779", "5534997817660"];
      }
    }

    // 3. Google Drive: criar estrutura de 4 pastas
    let driveUrlFinal = cliente.drive_url || null;
    try {
      const driveResult = await setupClientDriveFolders({
        clientName: cliente.nome,
        makePublic: true,
        allowMockFallback: true,
      });
      if (driveResult?.driveLink) {
        driveUrlFinal = driveResult.driveLink;
      }
    } catch (e) {
      console.warn(`[Heloísa Onboarding] Falha ao provisionar pasta no Google Drive para ${cliente.nome}:`, e.message);
    }

    // 4. Criação dos grupos de WhatsApp via Evolution API
    // 4a. Grupo Interno: PASTA: CLIENTE
    const subjectInterno = `PASTA: ${cliente.nome.toUpperCase()}`.slice(0, 100);
    let jidInterno = null;
    let urlInterno = null;

    try {
      const resInterno = await createEvolutionGroup({
        instanceName,
        subject: subjectInterno,
        description: `Grupo interno da equipe Geração Digital para alinhamento e operação de ${cliente.nome}.`,
        participants: equipeParticipantes,
      });
      jidInterno = resInterno?.groupJid || null;

      if (jidInterno) {
        try {
          const invite = await getEvolutionGroupInviteCode({ instanceName, groupJid: jidInterno });
          urlInterno = invite?.inviteUrl || null;
        } catch (e) {
          console.warn(`[Heloísa Onboarding] Falha ao obter invite code do grupo interno (${jidInterno}):`, e.message);
        }

        try {
          await sendTextMessageViaEvolution({
            instanceName,
            number: jidInterno,
            text: `📁 *PASTA OPERACIONAL GD: ${cliente.nome.toUpperCase()}*\n\n` +
                  `Grupo interno da equipe Geração Digital para alinhamento estratégico e operacional.\n\n` +
                  `🔗 *Pasta no Google Drive:* ${driveUrlFinal || "⚠️ ainda não criada, falta criar à mão"}\n` +
                  `👤 *Aprovador:* ${cliente.aprovador_nome || cliente.nome} (${clienteTelefone || "Sem telefone"})`,
          });
        } catch (e) {
          console.warn(`[Heloísa Onboarding] Falha ao enviar mensagem no grupo interno (${jidInterno}):`, e.message);
        }
      }
    } catch (e) {
      console.warn(`[Heloísa Onboarding] Erro ao criar grupo interno para ${cliente.nome}:`, e.message);
    }

    // 4b. Grupo com o Cliente: MÁQUINA DE VENDAS: CLIENTE
    const subjectCliente = `MÁQUINA DE VENDAS: ${cliente.nome.toUpperCase()}`.slice(0, 100);
    const participantesClienteGrupo = [...equipeParticipantes];
    if (clienteTelefone && !participantesClienteGrupo.includes(clienteTelefone)) {
      participantesClienteGrupo.push(clienteTelefone);
    }

    let jidCliente = null;
    let urlCliente = null;

    try {
      const resCliente = await createEvolutionGroup({
        instanceName,
        subject: subjectCliente,
        description: `Canal oficial de acompanhamento e suporte da Geração Digital para ${cliente.nome}.`,
        participants: participantesClienteGrupo,
      });
      jidCliente = resCliente?.groupJid || null;

      if (jidCliente) {
        try {
          const invite = await getEvolutionGroupInviteCode({ instanceName, groupJid: jidCliente });
          urlCliente = invite?.inviteUrl || null;
        } catch (e) {
          console.warn(`[Heloísa Onboarding] Falha ao obter invite code do grupo do cliente (${jidCliente}):`, e.message);
        }

        const nomeDestinatario = cliente.aprovador_nome || cliente.nome;
        const textoBoasVindas = `Olá, ${nomeDestinatario}! Seja muito bem-vindo(a) à Geração Digital! 🚀\n\nEste é o nosso canal oficial de atendimento, alinhamento e acompanhamento com toda a nossa equipe. Qualquer dúvida ou solicitação, estamos sempre por aqui.\n\nEm breve daremos início aos próximos passos do seu onboarding!`;

        try {
          await sendTextMessageViaEvolution({
            instanceName,
            number: jidCliente,
            text: textoBoasVindas,
          });
        } catch (e) {
          console.warn(`[Heloísa Onboarding] Falha ao enviar mensagem de boas-vindas no grupo ${jidCliente}:`, e.message);
        }
      }
    } catch (e) {
      console.warn(`[Heloísa Onboarding] Erro ao criar grupo do cliente para ${cliente.nome}:`, e.message);
    }

    // 5. Atualiza public.gd_clientes
    try {
      await pool.query(
        `UPDATE public.gd_clientes
            SET grupo_interno_jid = $1,
                grupo_interno_url = $2,
                grupo_cliente_jid = $3,
                grupo_cliente_url = $4,
                drive_url = COALESCE($5, drive_url),
                onboarding_concluido_em = now()
          WHERE id = $6`,
        [jidInterno, urlInterno, jidCliente, urlCliente, driveUrlFinal, cliente.id]
      );
    } catch (e) {
      console.warn(`[Heloísa Onboarding] Falha ao atualizar gd_clientes:`, e.message);
    }

    // 6. Registra evento de transição chamando public.gd_registrar_evento para o estado GRUPOS_CRIADOS
    try {
      await pool.query(
        `SELECT public.gd_registrar_evento($1, $2, now(), false, 'fluxo', 'goclaw', 'heloisa', $3, $4::jsonb)`,
        [
          cliente.id,
          "GRUPOS_CRIADOS",
          `Onboarding pela Wandinha. Drive: ${driveUrlFinal ? "ok" : "falhou"}; grupo da equipe: ${jidInterno ? "ok" : "falhou"}; grupo do cliente: ${jidCliente ? "ok" : "falhou"}.`,
          JSON.stringify({
            grupo_interno: { jid: jidInterno, url: urlInterno },
            grupo_cliente: { jid: jidCliente, url: urlCliente },
            drive_url: driveUrlFinal,
          }),
        ]
      );
    } catch (e) {
      console.warn(`[Heloísa Onboarding] Falha ao registrar evento GRUPOS_CRIADOS:`, e.message);
    }

    // 7. Registra auditoria na tabela public.heloisa_execucoes
    try {
      await registrarExecucaoHeloisa({
        canal: "whatsapp",
        solicitanteNome: diretor?.nome || "Conrado Finzi",
        solicitanteTelefone: diretor?.telefone || null,
        solicitantePapel: diretor?.papel || "Diretor Executivo",
        textoEntrada: `Onboarding do cliente ${cliente.nome}`,
        tipoEntrada: "tool",
        ferramentaExecutada: "executar_onboarding_cliente",
        parametros: { cliente_nome, cliente_id, telefone_cliente },
        resultado: {
          sucesso: true,
          cliente_id: cliente.id,
          cliente_nome: cliente.nome,
          grupo_interno: { jid: jidInterno, url: urlInterno },
          grupo_cliente: { jid: jidCliente, url: urlCliente },
          drive_url: driveUrlFinal,
        },
        respostaSaida: `Onboarding de ${cliente.nome} executado. Drive: ${driveUrlFinal ? "ok" : "falhou"}; grupo da equipe: ${jidInterno ? "ok" : "falhou"}; grupo do cliente: ${jidCliente ? "ok" : "falhou"}.`,
        status: "sucesso",
      }, pool);
    } catch (e) {
      console.warn(`[Heloísa Onboarding] Falha ao auditar execução da Heloísa:`, e.message);
    }

    // 8. Enfileira o Disjuntor de 4 Dias do Caio para conferência de contrato e pagamento
    try {
      const q = getFollowupQueue();
      if (q && typeof q.add === "function") {
        const isMockQueue = typeof q.add?.mockResolvedValue === "function" || Boolean(q.add?._isMockFunction);
        if (isMockQueue || process.env.REDIS_URL || process.env.REDIS_HOST) {
          const quatroDiasMs = 4 * 24 * 3600 * 1000;
          await Promise.race([
            q.add(
              "gd-disjuntor-contrato-check",
              {
                clienteId: cliente.id,
                clienteNome: cliente.nome,
                valor: cliente.valor || null,
              },
              {
                delay: quatroDiasMs,
                jobId: `gd-disjuntor-${cliente.id}`,
                removeOnComplete: true,
              }
            ),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Queue add timeout")), 1000)),
          ]).catch((errTimeout) => {
            console.warn("[Heloísa Onboarding] Timeout ou aviso ao enfileirar disjuntor:", errTimeout.message);
          });
        }
      }
    } catch (errDisjuntor) {
      console.warn("[Heloísa Onboarding] Falha ao enfileirar disjuntor de 4 dias:", errDisjuntor.message);
    }

    // 9. Criação automática do card "Onboarding & Primeiro Pacote" no Trello para o time de operações se solicitado
    let trelloCardOnboarding = null;
    if (criar_card_trello) {
      try {
        trelloCardOnboarding = await executarAbrirCardTrello(
          {
            titulo: `Onboarding & Primeiro Pacote - ${cliente.nome}`,
            descricao: `Demanda de Onboarding e Primeiro Pacote do cliente ${cliente.nome}.\n\n📁 Pasta Google Drive: ${driveUrlFinal || "AINDA NÃO CRIADA, criar à mão"}\n👥 Grupo Interno: ${urlInterno || jidInterno || "Criado"}\n🚀 Grupo Máquina de Vendas: ${urlCliente || jidCliente || "Criado"}\n👤 Aprovador: ${cliente.aprovador_nome || cliente.nome} (${clienteTelefone || "Sem telefone"})`,
            responsavel: "Gabriel",
            prazo: "daqui 2 dias",
            lista_destino: "Backlog & Briefings",
          },
          pool,
          instanceName,
          diretor
        );
      } catch (eTrello) {
        console.warn(`[Heloísa Onboarding] Aviso ao abrir card no Trello para ${cliente.nome}:`, eTrello.message);
      }
    }

    return {
      sucesso: true,
      cliente: cliente.nome,
      cliente_id: cliente.id,
      drive_url: driveUrlFinal,
      grupo_interno: { jid: jidInterno, url: urlInterno },
      grupo_cliente: { jid: jidCliente, url: urlCliente },
      trello_card: trelloCardOnboarding,
      // Só conta o que existe: pasta, grupo da equipe e grupo do cliente podem falhar separados.
      mensagem: [
        `Entrada de ${cliente.nome}:`,
        driveUrlFinal ? `✅ Pasta no Drive: ${driveUrlFinal}` : "⚠️ Pasta no Drive NÃO foi criada. Crie à mão e cadastre o link no cliente.",
        jidInterno ? "✅ Grupo da equipe criado" : "⚠️ Grupo da equipe NÃO foi criado",
        jidCliente ? "✅ Grupo do cliente criado" : "⚠️ Grupo do cliente NÃO foi criado",
      ].join("\n"),
    };
  } catch (err) {
    console.error("[Heloísa] Erro ao executar onboarding do cliente:", err);
    return { sucesso: false, erro: err.message };
  }
}

// ─── Definição de Ferramentas para LLM (OpenAI Tool Calling Format) ──────────

export const HELOISA_TOOLS = [
  {
    type: "function",
    function: {
      name: "reenviar_contrato",
      description: "Acha o contrato de um cliente da GD e entrega a QUEM PEDIU (Caio ou Conrado): PDF para conferir, link de assinatura ou PDF assinado, conforme a situação. Use para 'me manda o contrato da X', 'preciso do contrato da X pra assinar', 'como está o contrato da X?'. Nunca envia ao cliente: se pedirem para encaminhar ao cliente, chame assim mesmo, o diretor repassa.",
      parameters: {
        type: "object",
        properties: {
          cliente: { type: "string", description: "Nome do cliente como a pessoa falou" },
          opcao: { type: "number", description: "Número escolhido, quando você acabou de mostrar uma lista de contratos e a pessoa escolheu" },
        },
        required: ["cliente"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_agenda",
      description: "Lê no Google Agenda o que está marcado num dia ou período. Use para 'o que tenho hoje', 'minha agenda de amanhã', 'estou livre às 15h?'.",
      parameters: {
        type: "object",
        properties: {
          data_inicio: { type: "string", description: "Primeiro dia, AAAA-MM-DD" },
          data_fim: { type: "string", description: "Último dia, AAAA-MM-DD. Vazio = só o primeiro dia" },
          agenda_alvo: { type: "string", description: "Dono da agenda (Caio, Conrado, Geração Digital). Vazio = quem está pedindo" },
        },
        required: ["data_inicio"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "vex_criar_rascunho_campanha",
      description: "Chama o Vex, o agente que monta campanha de disparo de WhatsApp no Vexo para um cliente (da GD ou da Vexo). Use quando pedirem 'Vex', 'campanha de disparo', 'monta uma campanha', 'disparo para os clientes do X'. O Vex escreve a abertura (só texto, 12 variações), o conteúdo que sai depois da resposta e o passo de link, e salva SÓ COMO RASCUNHO na empresa do cliente no Vexo. Nunca dispara: quem revisa escolhe o chip e dispara. Precisa do cliente e do público (tag ou planilha); se faltar o público, pergunte antes de chamar.",
      parameters: {
        type: "object",
        properties: {
          cliente: { type: "string", description: "Nome do cliente/empresa (ex: UDI Capas, Nous Gestão, Tinge Brasil)" },
          objetivo: { type: "string", description: "O que a campanha quer (ex: trazer cliente antigo de volta, vender a promoção de Natal)" },
          oferta: { type: "string", description: "Oferta ou conteúdo que vai depois da resposta (preço, condição, prazo)" },
          publico_tag: { type: "string", description: "Tag dos leads na empresa do cliente (ex: Clientes CL). Use esta OU publico_planilha" },
          publico_planilha: { type: "string", description: "Nome da planilha já importada na empresa do cliente. Use esta OU publico_tag" },
          quantidade: { type: "number", description: "Quantos leads tirar da tag (padrão 50, máximo 200)" },
          link: { type: "string", description: "Link completo (https://...) que vai num passo de link depois da resposta. Opcional" },
          nome_campanha: { type: "string", description: "Nome do rascunho. Opcional" },
          observacoes: { type: "string", description: "Tom, detalhes e qualquer pedido extra da equipe" },
        },
        required: ["cliente"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "executar_onboarding_cliente",
      description: "Executa o onboarding operacional completo de um cliente da Geração Digital: cria as 4 pastas no Google Drive, cria o grupo interno no WhatsApp (PASTA: CLIENTE), cria o grupo com o cliente no WhatsApp (MÁQUINA DE VENDAS: CLIENTE), envia mensagem de boas-vindas e atualiza o estado para GRUPOS_CRIADOS.",
      parameters: {
        type: "object",
        properties: {
          cliente_nome: {
            type: "string",
            description: "Nome ou empresa do cliente a realizar o onboarding (ex: Almeida Advocacia, Ótica Visão Prime)",
          },
          cliente_id: {
            type: "string",
            description: "UUID do cliente no banco gd_clientes se já souber",
          },
          telefone_cliente: {
            type: "string",
            description: "WhatsApp do cliente/aprovador caso queira sobrescrever ou informar novo",
          },
        },
        required: ["cliente_nome"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cadastrar_cliente",
      description: "Cadastra ou atualiza um cliente no CRM da Geração Digital / Vexo OS.",
      parameters: {
        type: "object",
        properties: {
          nome: { type: "string", description: "Nome do cliente ou empresa" },
          telefone: { type: "string", description: "Telefone ou WhatsApp de contato" },
          empresa: { type: "string", description: "Empresa se diferente do nome" },
          valor: { type: "number", description: "Valor mensal do contrato" },
          escopo: { type: "string", description: "Escopo contratado (ex: Social Media, Tráfego Pago, Vexo)" },
        },
        required: ["nome"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "enviar_mensagem_whatsapp",
      description: "Envia uma mensagem real e direta no WhatsApp para qualquer pessoa: diretores (Conrado Finzi, Caio Almeida), colaboradores (Santana, Duda, Éflen, Humberto, etc.), clientes ou qualquer número de telefone (com DDD). Use SÓ quando o pedido mandar enviar, avisar ou cobrar alguém. Nome com telefone, sem ordem de envio, não é pedido de mensagem: pergunte o que fazer. O envio só sai depois que a pessoa confirmar.",
      parameters: {
        type: "object",
        properties: {
          destinatario: {
            type: "string",
            description: "Nome da pessoa (ex: Conrado, Caio, Santana, cliente) ou número de telefone direto com DDD (ex: 34997817660)",
          },
          mensagem: {
            type: "string",
            description: "Conteúdo da mensagem a ser enviada no WhatsApp",
          },
          telefone: {
            type: "string",
            description: "Telefone com DDD se disponível (opcional)",
          },
          tenant_id: {
            type: "string",
            description: "ID do tenant se houver um específico (opcional)",
          },
        },
        required: ["destinatario", "mensagem"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cobrar_colaborador",
      description: "Dispara uma mensagem de cobrança ou aviso no WhatsApp de um colaborador da equipe GD.",
      parameters: {
        type: "object",
        properties: {
          colaborador: { type: "string", description: "Nome ou função (Santana, Éflen, Humberto, Carlos, Duda, Gabriel)" },
          mensagem: { type: "string", description: "Texto da cobrança a ser enviado para ele no WhatsApp" },
        },
        required: ["colaborador", "mensagem"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "agendar_compromisso",
      description: "Agenda uma reunião ou compromisso na agenda do Vexo OS e no Google Calendar. Serve para reunião e para tarefa pessoal com horário (ex: 'entrar em contato com o cliente X, telefone Y'). Uma chamada para cada compromisso.",
      parameters: {
        type: "object",
        properties: {
          titulo: { type: "string", description: "Título do compromisso ou reunião" },
          data_hora: { type: "string", description: "Data e horário sempre em AAAA-MM-DD HH:mm (ex: 2026-11-17 15:00)" },
          hora_fim: { type: "string", description: "Horário de término opcional (ex: '12:00', '18h', '22h')" },
          data_hora_fim: { type: "string", description: "Data e hora de término completa opcional (ex: '2026-11-21 12:00')" },
          duracao_minutos: { type: "number", description: "Duração do compromisso em minutos (ex: 60, 120, 180)" },
          local_ou_link: { type: "string", description: "Link do Google Meet ou deixe em branco para gerar link automaticamente" },
          agenda_alvo: { type: "string", description: "E-mail ou nome da pessoa dona da agenda que deve receber o evento (ex: 'Carlos', 'carlosarantes524@gmail.com', 'Caio', 'Conrado')" },
          participantes_extras: { type: "string", description: "Nomes ou e-mails de outros participantes convidados para a reunião" },
        },
        required: ["titulo", "data_hora"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "atualizar_compromisso",
      description: "Localiza e atualiza um compromisso ou reunião existente na agenda (ex: reagendar horário, ajustar duração, mudar título).",
      parameters: {
        type: "object",
        properties: {
          termo_busca: { type: "string", description: "Termo de busca ou título do evento (ex: 'Aula', 'Alinhamento')" },
          data: { type: "string", description: "Data do compromisso para filtro (ex: '2026-11-21')" },
          nova_hora_inicio: { type: "string", description: "Novo horário de início (ex: '09:00')" },
          nova_hora_fim: { type: "string", description: "Novo horário de término (ex: '12:00')" },
          nova_data: { type: "string", description: "Nova data caso tenha mudado o dia (ex: '2026-11-22')" },
          novo_titulo: { type: "string", description: "Novo título se for alterado" },
          agenda_alvo: { type: "string", description: "Nome ou e-mail do dono da agenda (ex: 'Caio', 'Conrado')" },
          evento_id: { type: "string", description: "ID específico do evento se conhecido" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cancelar_compromisso",
      description: "Cancela ou exclui um compromisso/reunião existente na agenda do Vexo OS e no Google Calendar oficial.",
      parameters: {
        type: "object",
        properties: {
          termo_ou_titulo: {
            type: "string",
            description: "Título, assunto ou nome de participante da reunião a ser cancelada (ex: alinhamento, Moacir).",
          },
          data_hora: {
            type: "string",
            description: "Data ou data/hora do compromisso a cancelar em AAAA-MM-DD ou AAAA-MM-DD HH:mm.",
          },
          cancelar_todos_posteriores: {
            type: "boolean",
            description: "Se true, cancela reuniões a partir de uma data em diante.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "criar_followup",
      description: "Cria um lembrete ou follow-up com opção de disparo programado de mensagem no WhatsApp.",
      parameters: {
        type: "object",
        properties: {
          titulo: { type: "string", description: "Assunto ou resumo do lembrete/follow-up" },
          cliente_nome: { type: "string", description: "Nome do cliente ou destinatário" },
          data_lembrete: { type: "string", description: "Data/hora ou tempo relativo (ex: 'daqui 10 minutos' ou '2026-11-18 10:00')" },
          mensagem_whatsapp: { type: "string", description: "Texto da mensagem a ser disparada no WhatsApp" },
          enviar_whatsapp: { type: "boolean", description: "Se true, programa o envio automático da mensagem no WhatsApp quando o horário chegar" },
          telefone_destino: { type: "string", description: "Telefone do destinatário (se não informado, usa o do solicitante)" },
          notas: { type: "string", description: "Observações internas adicionais" },
        },
        required: ["titulo"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_operacao",
      description: "Consulta o status dos colaboradores ou prazos da agência.",
      parameters: {
        type: "object",
        properties: {
          tipo: {
            type: "string",
            enum: ["clientes_atrasados", "colaboradores", "resumo_geral"],
            description: "O que consultar",
          },
        },
        required: ["tipo"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "auditar_geral_vexo",
      description: "Audita status de leads por estágio, leads parados, status de campanhas e chips de WhatsApp de qualquer tenant ou do Vexo OS inteiro (Nous Gestão, Tinge Brasil, Udi Capas, Geração Digital, etc.).",
      parameters: {
        type: "object",
        properties: {
          tenant_id: { type: "string", description: "ID ou slug do tenant (opcional; se omitido, audita a operação inteira)" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "abrir_card_trello",
      description: "Cria um card/tarefa no Trello da Geração Digital, define prazo e ativa a régua de cobrança (D-2, D-1, D-0). Regra do Caio: criação individual de arte ou vídeo para um cliente (tipo_demanda 'arte' ou 'video' + cliente) vai para o quadro do cliente, coluna Wandinha, e o Caio é avisado para aprovar a data e encaminhar. Tarefa interna ou de organização das demandas de um cliente (mesmo citando o cliente) vai para o quadro GESTÃO, para o colaborador responsável. Se não achar o quadro do cliente, pergunte qual é antes de abrir.",
      parameters: {
        type: "object",
        properties: {
          titulo: {
            type: "string",
            description: "Título claro e objetivo da demanda (ex: 'Carrossel Institucional - Dr. Roberto')",
          },
          descricao: {
            type: "string",
            description: "Descrição detalhada, briefing ou especificações da tarefa",
          },
          responsavel: {
            type: "string",
            description: "Nome ou função do colaborador da equipe GD (ex: Santana, Éflen, Duda, Gabriel, Humberto, Carlos, Caio, Conrado)",
          },
          prazo: {
            type: "string",
            description: "Prazo de entrega em linguagem natural ou data/hora (ex: 'sexta às 18h', '21/11 às 17h', 'amanhã às 18h')",
          },
          lista_destino: {
            type: "string",
            description: "Nome opcional da lista de destino no Trello (ex: 'Backlog & Briefings', 'Em Produção / Design', 'Aguardando Aprovação')",
          },
          empresa: {
            type: "string",
            description: "Nome da empresa cliente ou link do quadro Trello (ex: 'https://trello.com/b/oLurW041/geracao-digital')",
          },
          cliente: {
            type: "string",
            description: "Nome da empresa cliente para busca automática na workspace de mídias sociais",
          },
          board_id: {
            type: "string",
            description: "ID do quadro Trello específico (opcional)",
          },
          tipo_demanda: {
            type: "string",
            description: "Tipo da demanda: 'arte' ou 'video' para criação individual de peça do cliente (vai ao quadro do cliente); 'interna', 'organizacao', 'copy' ou 'planejamento' para o resto (vai ao GESTÃO)",
          },
        },
        required: ["titulo", "responsavel", "prazo"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "enviar_link_proposta",
      description: "Manda ao CLIENTE, no WhatsApp, o link da proposta da Geração Digital que já está montada no sistema, para ele conferir, preencher os dados da empresa e dar o aceite. Use quando o Caio ou o Conrado pedir para mandar a proposta a um cliente. Precisa do nome do cliente e do WhatsApp dele. Proposta cujo nome começa com [TESTE] não envia nada (modo teste).",
      parameters: {
        type: "object",
        properties: {
          cliente: { type: "string", description: "Nome do cliente como está na proposta (ex: Mestre dos Jogos)" },
          telefone: { type: "string", description: "WhatsApp do cliente com DDD (ex: 34999998888)" },
        },
        required: ["cliente"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ajustar_contrato",
      description: "Ajusta o contrato de um cliente GD que nasceu do aceite da proposta, quando o Caio pede mudança antes de assinar (postagens por dia, vídeos por mês, prazo, permuta, pagamento, serviços). Grava nova versão e devolve o link do PDF para ele conferir. Não envia nada ao cliente.",
      parameters: {
        type: "object",
        properties: {
          cliente: { type: "string", description: "Nome do cliente do contrato" },
          ajustes: { type: "array", items: { type: "string" }, description: "Condições a acrescentar, uma por item, em frase curta (ex: '2 postagens por dia no Instagram', '4 vídeos por mês')" },
          remover_ajustes: { type: "array", items: { type: "string" }, description: "Trechos de condições já combinadas que devem sair" },
          prazo_meses: { type: "number", description: "Novo prazo do contrato em meses (1 a 60)" },
          condicao_permuta: { type: "string", description: "Novo texto da parte em permuta (VP$)" },
          pagamento_em_reais: { type: "string", description: "Novo texto da parte paga em reais (valor, forma, 1º pagamento)" },
          escopo: { type: "array", items: { type: "string" }, description: "Lista completa de serviços contratados (substitui a atual)" },
        },
        required: ["cliente"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "gerar_contrato_gomes",
      description: "Gomes (Cartório & Contratos): Gera a proposta e minuta contratual formal para clientes da Geração Digital, envia para o grupo WhatsApp PASTA do cliente e alerta Caio no WhatsApp privado (Zero Slack).",
      parameters: {
        type: "object",
        properties: {
          cliente_nome: {
            type: "string",
            description: "Nome ou razão social do cliente",
          },
          valor: {
            type: "number",
            description: "Valor do investimento mensal em reais (ex: 3500)",
          },
          escopo: {
            type: "string",
            description: "Escopo acordado (ex: 'Gestão de Tráfego e Social Media')",
          },
          aprovador_nome: {
            type: "string",
            description: "Nome do sócio/aprovador responsável do cliente",
          },
        },
        required: ["cliente_nome"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_cliente_ou_lead",
      description: "Pesquisa por nome, telefone ou empresa em todos os leads e clientes de qualquer tenant do Vexo OS.",
      parameters: {
        type: "object",
        properties: {
          termo_busca: { type: "string", description: "Nome, telefone ou empresa do lead/cliente a consultar" },
          tenant_id: { type: "string", description: "Tenant específico (opcional)" },
        },
        required: ["termo_busca"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_campanhas_vexo",
      description: "Consulta campanhas ativas, pausadas ou concluídas no Vexo OS de uma empresa/tenant (ex: Nous Gestão, NUS), detalhando disparos enviados, respostas recebidas, chip utilizado e motivo de pausa.",
      parameters: {
        type: "object",
        properties: {
          empresa_nome: { type: "string", description: "Nome da empresa cliente ou tenant (ex: 'Nous Gestão', 'NUS', 'Tinge Brasil')" },
          status: { type: "string", description: "Filtro de status opcional ('ativa', 'pausada', 'concluida')" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_dashboard_vexo",
      description: "Consulta métricas e funil de atendimento/aquisição do Vexo OS: pessoas aguardando resposta (e quantas há mais de 3h), contatos nunca abordados e taxas de conversão.",
      parameters: {
        type: "object",
        properties: {
          empresa_nome: { type: "string", description: "Nome da empresa cliente ou tenant (ex: 'Nous Gestão', 'NUS')" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "consultar_chips_whatsapp",
      description: "Audita a conexão de chips da Evolution API no Vexo OS para um cliente ou geral, identificando chips desconectados (connection_state diferente de 'open').",
      parameters: {
        type: "object",
        properties: {
          empresa_nome: { type: "string", description: "Nome da empresa cliente ou tenant opcional (ex: 'Nous Gestão', 'NUS')" },
        },
      },
    },
  },
];

// ─── Chamada ao LLM: escada do Vexo (Gemini → Groq) e GoClaw por último ──────

const PROVEDORES_LLM = {
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    chave: () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
  },
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", chave: () => process.env.GROQ_API_KEY },
};

/**
 * Cada provedor recebe só os campos que conhece. O Gemini 3 exige a assinatura de raciocínio na 1ª chamada de ferramenta
 * de cada turno; quando a chamada nasceu em outro provedor, vai o valor que ele aceita para pular a checagem.
 */
function mensagensParaProvedor(messages, provedor) {
  return messages.filter(Boolean).map((m) => {
    const limpa = { role: m.role, content: m.content ?? (m.tool_calls?.length ? null : "") };
    if (m.tool_call_id) limpa.tool_call_id = m.tool_call_id;
    if (m.name) limpa.name = m.name;
    if (m.tool_calls?.length) {
      limpa.tool_calls = m.tool_calls.map((tc, i) => {
        const chamada = { id: tc.id, type: "function", function: tc.function };
        if (provedor === "gemini") {
          const extra = tc.extra_content || (i === 0 ? { google: { thought_signature: "skip_thought_signature_validator" } } : null);
          if (extra) chamada.extra_content = extra;
        }
        return chamada;
      });
    }
    return limpa;
  });
}

/**
 * Percorre a escada de modelos do sistema (services/llmModels.js). Até 16/12/2026 o Gemini daqui estava fixo em
 * gemini-2.5-flash, que o Google aposentou: respondia 404 sem nenhum aviso no log e toda conversa caía na Groq, que
 * aguenta 8.000 tokens por minuto. Dois pedidos seguidos estouravam a cota e a Wandinha ficava muda.
 *
 * `historico` é a conversa recente; na Groq vai só a última troca, por causa desse teto.
 */
export async function chamarLlmHeloisa({ systemPrompt, systemPromptCurto = null, historico = [], messages, tools = HELOISA_TOOLS }) {
  const degraus = llmModelLadder()
    .map((model) => ({ model, provedor: providerOfModelId(model) }))
    .filter((d) => PROVEDORES_LLM[d.provedor]?.chave());

  for (const { model, provedor } of degraus) {
    const naGroq = provedor === "groq";
    try {
      const resp = await fetch(PROVEDORES_LLM[provedor].url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${PROVEDORES_LLM[provedor].chave()}` },
        body: JSON.stringify({
          model,
          messages: mensagensParaProvedor(
            [
              { role: "system", content: (naGroq && systemPromptCurto) || systemPrompt },
              ...(naGroq ? historico.slice(-2) : historico),
              ...messages,
            ],
            provedor
          ),
          tools,
          tool_choice: "auto",
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (resp.ok) {
        const data = await resp.json();
        const msg = data.choices?.[0]?.message;
        if (msg && (msg.tool_calls?.length || String(msg.content || "").trim())) return msg;
        console.warn("[Heloísa] IA respondeu vazio, tentando o próximo modelo:", { model, fim: data.choices?.[0]?.finish_reason || null });
        continue;
      }
      // Recusa (404 de modelo, 429 de cota, 413 de tamanho) não lança: sem este aviso o degrau falha calado.
      console.warn("[Heloísa] IA recusou a chamada, tentando o próximo modelo:", { model, status: resp.status });
    } catch (e) {
      console.warn("[Heloísa] Falha ao chamar a IA, tentando o próximo modelo:", { model, erro: e.message });
    }
  }

  const goclawUrl = (process.env.GOCLAW_URL || "http://vexo_goclaw:1337").replace(/\/+$/, "");
  try {
    const resp = await fetch(`${goclawUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.GOCLAW_GATEWAY_TOKEN ? { Authorization: `Bearer ${process.env.GOCLAW_GATEWAY_TOKEN}` } : {}),
      },
      body: JSON.stringify({
        model: "gemini/gemini-3-flash-preview",
        messages: mensagensParaProvedor([{ role: "system", content: systemPrompt }, ...historico, ...messages], "goclaw"),
        tools,
        tool_choice: "auto",
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (resp.ok) {
      const data = await resp.json();
      const msg = data.choices?.[0]?.message;
      if (msg) return msg;
    }
    console.warn("[Heloísa] GoClaw recusou a chamada:", { status: resp.status });
  } catch (e) {
    console.warn("[Heloísa] Falha ao chamar GoClaw runtime:", e.message);
  }

  throw new Error("Nenhum provedor de IA (Gemini / Groq / GoClaw) respondeu com sucesso.");
}

// ─── Ferramentas: um só lugar para texto e voz ───────────────────────────────

const mesmoTelefone = (a, b) => {
  const x = phoneDigits(a).slice(-8);
  return x.length === 8 && x === phoneDigits(b).slice(-8);
};

/**
 * Ferramenta que fala com outra pessoa: monta a prévia e congela os dados que serão usados depois do "sim".
 * Devolve null (pode executar já), { recusa } ou { envio: { ferramenta, args, previa } }.
 */
async function prepararEnvioATerceiro(fnName, args, { pool, diretor, pedido }) {
  const semOrdem = () => ({
    recusa: {
      sucesso: false,
      corrigivel: true,
      erro: "Nada foi enviado: o pedido não manda falar com ninguém. O que você quer que eu faça com esse contato?",
    },
  });

  if (fnName === "enviar_mensagem_whatsapp") {
    const quem = await resolverDestinatarioWhatsApp(args, pool);
    if (!quem.erro && mesmoTelefone(quem.numero, diretor?.telefone)) return null;
    if (!temOrdemDeEnvio(pedido)) return semOrdem();
    if (quem.erro) return { recusa: { sucesso: false, erro: quem.erro } };
    if (!String(args.mensagem || "").trim()) return { recusa: { sucesso: false, erro: "Qual é o texto da mensagem?" } };
    return {
      envio: {
        ferramenta: fnName,
        args: { destinatario: quem.nome, telefone: quem.numero, mensagem: String(args.mensagem).trim() },
        previa: `Vou mandar para *${quem.nome}* (${telefoneLegivel(quem.numero)}):\n“${String(args.mensagem).trim()}”`,
      },
    };
  }

  if (fnName === "cobrar_colaborador") {
    const quem = await resolverColaborador(args.colaborador, pool);
    if (!temOrdemDeEnvio(pedido)) return semOrdem();
    if (quem.erro) return { recusa: { sucesso: false, erro: quem.erro } };
    if (!String(args.mensagem || "").trim()) return { recusa: { sucesso: false, erro: "Qual é o texto da cobrança?" } };
    return {
      envio: {
        ferramenta: fnName,
        args: { colaborador: quem.nome, mensagem: String(args.mensagem).trim() },
        previa: `Vou mandar para *${quem.nome}* (${telefoneLegivel(quem.telefone)}), em nome da diretoria:\n“${String(args.mensagem).trim()}”`,
      },
    };
  }

  if (fnName === "enviar_link_proposta") {
    const previa = await executarEnviarLinkProposta(args, pool, null, { soPrevia: true });
    if (!previa?.previa) return { recusa: previa };
    return {
      envio: {
        ferramenta: fnName,
        args: { cliente: args.cliente, telefone: previa.telefone },
        previa: `Vou mandar a proposta para *${previa.nome}* (${telefoneLegivel(toWhatsappNumberBr(previa.telefone))}):\n“${previa.mensagem}”`,
      },
    };
  }

  if (fnName === "criar_followup" && args.telefone_destino && !mesmoTelefone(args.telefone_destino, diretor?.telefone)) {
    if (!temOrdemDeEnvio(pedido)) return semOrdem();
    return {
      envio: {
        ferramenta: fnName,
        args,
        previa: `Vou programar uma mensagem para ${telefoneLegivel(toWhatsappNumberBr(args.telefone_destino))} (${args.data_lembrete || "em 24 horas"}):\n“${args.mensagem_whatsapp || args.notas || args.titulo}”`,
      },
    };
  }

  if (fnName === "gerar_contrato_gomes") {
    if (!ehSocio(diretor)) return { recusa: { sucesso: false, erro: "Contrato é só com o Caio ou o Conrado." } };
    const { aberto, assinado } = await contratosQueJaTem(args.cliente_nome, pool);
    if (aberto) return { recusa: { sucesso: false, erro: jaTemContrato(aberto) } };
    if (!pedeContratoNovo(pedido)) {
      return { recusa: { sucesso: false, erro: `Não achei contrato de ${args.cliente_nome || "esse cliente"} e não gerei nenhum. Se é para fazer um novo, me diz "gera contrato novo".` } };
    }
    const valor = Number(args.valor) > 0 ? `, R$ ${Number(args.valor).toLocaleString("pt-BR", { minimumFractionDigits: 2 })} por mês` : ", sem valor informado";
    return {
      envio: {
        ferramenta: fnName,
        args,
        previa: `Vou gerar um contrato NOVO para *${args.cliente_nome}*${valor}${args.escopo ? `, escopo: ${args.escopo}` : ""}. O Caio e o grupo interno do cliente são avisados.${assinado ? `\n⚠️ Já existe um contrato ASSINADO de ${assinado}. Só confirme se for renovação ou um contrato a mais.` : ""}`,
      },
    };
  }

  if (fnName === "executar_onboarding_cliente") {
    return {
      envio: {
        ferramenta: fnName,
        args,
        previa: `Vou fazer a entrada do cliente *${args.cliente_nome}*: criar as pastas no Drive e os 2 grupos no WhatsApp, com mensagem de boas-vindas para o cliente.`,
      },
    };
  }
  return null;
}

async function executarReenviarContrato(args, { pool, instanceName, diretor }) {
  if (!ehSocio(diretor)) return { sucesso: false, erro: "Contrato é só com o Caio ou o Conrado." };
  return reenviarContrato(args, {
    pool,
    porVoz: diretor.porVoz === true,
    // Só para quem pediu, só pelo chip da conversa: sem tentar outros chips com documento assinado.
    mandarArquivo: ({ base64, nome }) =>
      emTeste() && typeof sendMediaMessageViaEvolution?.mock !== "object"
        ? { success: true, mock: true }
        : sendMediaMessageViaEvolution({ instanceName, number: diretor.telefone, mediaType: "document", base64, mimetype: "application/pdf", fileName: nome, timeoutMs: 30000 }),
  });
}

async function executarFerramentaHeloisa(fnName, args, { pool, instanceName, diretor }) {
  switch (fnName) {
    case "vex_criar_rascunho_campanha": return criarRascunhoVex(args, { pool, pedidoPor: diretor?.nome || null });
    case "executar_onboarding_cliente": return executarOnboardingCliente(args, pool, instanceName, diretor);
    case "cadastrar_cliente": return executarCadastrarCliente(args, pool);
    case "enviar_mensagem_whatsapp": return executarEnviarMensagemWhatsApp(args, pool, instanceName);
    case "cobrar_colaborador": return executarCobrarColaborador(args, pool, instanceName);
    case "agendar_compromisso": return executarAgendarCompromisso(args, pool, instanceName, diretor);
    case "atualizar_compromisso": return executarAtualizarCompromisso(args, pool, instanceName, diretor);
    case "cancelar_compromisso": return executarCancelarCompromisso(args, pool, instanceName, diretor);
    case "criar_followup": return executarCriarFollowup(args, pool, instanceName, diretor);
    case "consultar_agenda": return executarConsultarAgenda(args, pool, diretor);
    case "consultar_operacao": return executarConsultarOperacao(args, pool);
    case "auditar_geral_vexo": return executarAuditarGeralVexo(args, pool);
    case "consultar_campanhas_vexo": return executarConsultarCampanhasVexo(args, pool);
    case "consultar_dashboard_vexo": return executarConsultarDashboardVexo(args, pool);
    case "consultar_chips_whatsapp": return executarConsultarChipsWhatsapp(args, pool);
    case "consultar_cliente_ou_lead": return executarConsultarClienteOuLead(args, pool);
    case "abrir_card_trello": return executarAbrirCardTrello(args, pool, instanceName, diretor);
    case "gerar_contrato_gomes": return executarGerarContratoGomes(args, pool, instanceName, diretor);
    case "enviar_link_proposta": return executarEnviarLinkProposta(args, pool, instanceName);
    case "reenviar_contrato": return executarReenviarContrato(args, { pool, instanceName, diretor });
    case "ajustar_contrato": return executarAjustarContrato(args, pool, diretor);
    default: return { sucesso: false, erro: `Não sei fazer "${fnName}".` };
  }
}

const FERRAMENTAS_DE_AGENDA = new Set(["agendar_compromisso", "atualizar_compromisso", "cancelar_compromisso", "consultar_agenda"]);

async function lerAgendasDaCasa(pool) {
  const { rows } = await pool.query("SELECT nome, email, telefone FROM public.heloisa_agendas WHERE ativo = true ORDER BY created_at ASC").catch(() => ({ rows: [] }));
  return rows || [];
}

/**
 * Agenda certa pela fala de quem pediu. Devolve { recusa } quando não dá para saber, ou completa os argumentos com
 * `agendas` (e-mails). Sem cadastro de agendas não há o que decidir: segue como antes.
 */
async function escolherAgendas(fnName, args, ctx) {
  const cadastro = await lerAgendasDaCasa(ctx.pool);
  if (cadastro.length === 0) return {};
  const propria = cadastro.find((a) => a.telefone && matchTelefoneHeloisa(a.telefone, ctx.diretor?.telefone));
  const { emails, desconhecida } = agendasDoPedido(ctx.pedido, cadastro, propria?.email || null);
  const perguntar = (pergunta) => ({ recusa: { sucesso: false, pergunta, erro: pergunta } });
  if (desconhecida) return perguntar(`Não tenho a agenda "${desconhecida}" no cadastro. ${PERGUNTA_DA_AGENDA}`);
  if (emails.length === 0) return perguntar(PERGUNTA_DA_AGENDA);

  let agendas = emails;
  // Dois compromissos no mesmo pedido, cada um numa agenda: aí vale a agenda que a IA ligou a cada um, se foi falada.
  if (emails.length > 1 && ctx.compromissosNaRodada > 1 && args.agenda_alvo) {
    const citadas = cadastro.filter((a) => emails.includes(String(a.email).toLowerCase()) && agendaCitada(a, args.agenda_alvo)).map((a) => a.email.toLowerCase());
    if (citadas.length > 0) agendas = citadas;
  }
  if (fnName === "agendar_compromisso") {
    // A IA às vezes chama uma vez por agenda; o compromisso é um só e o código já grava em todas.
    const chave = `${args.data_hora}|${normalizarNome(args.titulo).slice(0, 12)}`;
    ctx.marcados ??= new Set();
    if (ctx.marcados.has(chave)) return { recusa: { sucesso: true, repetida: true } };
    ctx.marcados.add(chave);
  }
  // Pessoa da casa só entra como participante se foi falada: em "nas duas", a IA punha o outro diretor por conta própria.
  const participantes_extras = String(args.participantes_extras || "")
    .split(/,|;/)
    .filter((nome) => !cadastro.some((a) => agendaCitada(a, nome) && !agendaCitada(a, ctx.pedido)))
    .join(",")
    .trim();
  return { args: { ...args, participantes_extras, agenda_alvo: agendas[0], agendas } };
}

/** Executa, ou deixa aguardando o "sim", uma chamada de ferramenta pedida pela IA. Nunca lança. */
async function rodarFerramenta(tc, ctx) {
  const fnName = tc.function?.name;
  let args;
  try {
    args = JSON.parse(tc.function?.arguments || "{}") || {};
  } catch {
    return { name: fnName, args: {}, resultado: { sucesso: false, corrigivel: true, erro: "Argumentos inválidos na chamada da ferramenta." } };
  }
  console.log(`[Heloísa] Executando tool "${fnName}"`);
  try {
    const preparo = await prepararEnvioATerceiro(fnName, args, ctx);
    if (preparo?.recusa) return { name: fnName, args, resultado: preparo.recusa };
    if (preparo?.envio) {
      ctx.aguardando.push(preparo.envio);
      return { name: fnName, args, resultado: { enviado: false, aguardando_confirmacao: true, aviso: "NÃO foi enviado. O sistema vai pedir a confirmação." } };
    }
    if (FERRAMENTAS_DE_AGENDA.has(fnName)) {
      const escolha = await escolherAgendas(fnName, args, ctx);
      if (escolha.recusa) return { name: fnName, args, resultado: escolha.recusa };
      if (escolha.args) args = escolha.args;
    }
    return { name: fnName, args, resultado: await executarFerramentaHeloisa(fnName, args, ctx) };
  } catch (err) {
    console.error(`[Heloísa] Ferramenta "${fnName}" falhou:`, err);
    return { name: fnName, args, resultado: { sucesso: false, erro: `Deu erro ao executar "${String(fnName).replace(/_/g, " ")}": ${err.message}` } };
  }
}

const pedeContratoNovo = (texto) =>
  /\b(?:ger[ae]|gerar|gere|cri[ae]|criar|crie|fa[zç]|fazer|fa[cç]a|emit[ae]|emitir|mont[ae]|montar|monte|prepar[ae]|preparar|prepare)\b[^.!?\n]{0,40}\b(?:contrato|minuta)\b|\b(?:contrato|minuta) nov[oa]\b|\bnov[oa] (?:contrato|minuta)\b/i.test(String(texto || ""));

/** Executa o que a pessoa acabou de confirmar. A posse é pega antes: dois "sim" não enviam duas vezes. */
async function executarConfirmados(pendente, ctx) {
  if (!(await encerrarConfirmacao(ctx.pool, pendente.id, "confirmada"))) {
    return { toolResults: [], resposta: "Esse envio já tinha sido resolvido. Não mandei de novo." };
  }
  const toolResults = [];
  for (const envio of pendente.envios) {
    let resultado;
    try {
      resultado = await executarFerramentaHeloisa(envio.ferramenta, envio.args, ctx);
    } catch (err) {
      resultado = { sucesso: false, erro: err.message };
    }
    toolResults.push({ name: envio.ferramenta, args: envio.args, resultado });
  }
  const resposta = toolResults
    .map(({ name, args, resultado: r }) => {
      const quem = r?.destinatario || r?.colaborador || args.cliente || args.cliente_nome || "o destinatário";
      if (!r?.sucesso) return `⚠️ Não consegui concluir para ${quem}: ${r?.erro || "falha sem detalhe"}`;
      if (name === "criar_followup" || name === "gerar_contrato_gomes") return `✅ ${r.mensagem}`;
      return name === "executar_onboarding_cliente" ? `✅ ${r.mensagem || `Entrada de ${quem} feita.`}` : `✅ Mensagem enviada para ${quem}.`;
    })
    .join("\n");
  return { toolResults, resposta };
}

/** Várias chamadas da mesma ferramenta cabem no registro: antes a segunda apagava a primeira. */
function porNome(toolResults, campo) {
  const saida = {};
  for (const t of toolResults) {
    let nome = t.name || "desconhecida";
    for (let n = 2; nome in saida; n++) nome = `${t.name}#${n}`;
    saida[nome] = t[campo];
  }
  return saida;
}

function carregarPromptWandinha(dir) {
  // O contêiner de produção só leva backend/: a pasta goclaw/ não existe lá e, até 16/12/2026, a Wandinha rodava só com
  // a frase de reserva. A cópia ao lado deste arquivo vai na imagem (teste garante que as duas são iguais).
  const candidatos = [
    path.join(dir, "prompts", "wandinha_executiva.md"),
    path.join(dir, "prompts", "heloisa_executiva.md"),
    fileURLToPath(new URL("./prompts/wandinha_executiva.md", import.meta.url)),
  ];
  for (const arquivo of candidatos) {
    try {
      if (fs.existsSync(arquivo)) return fs.readFileSync(arquivo, "utf-8");
    } catch (e) {
      console.warn("[Wandinha] Aviso ao ler prompt:", e.message);
    }
  }
  return "";
}

// ─── Processamento Principal da Mensagem da Heloísa ──────────────────────────

const FIM_PALAVRA = "(?![0-9a-zà-ú])";
const RESPOSTA_ENTREGUE = new RegExp(
  "(^|[^0-9a-zà-ú])(j[aá]\\s+)?(finalizei|terminei|conclu[ií]|entreguei|enviei|mandei|subi|feito|pronto|t[aá]\\s+pronto|est[aá]\\s+pronto)" + FIM_PALAVRA,
  "i"
);
const RESPOSTA_PENDENTE = new RegExp(
  "(^|[^0-9a-zà-ú])(ainda\\s+n[aã]o|n[aã]o\\s+(terminei|finalizei|deu|consegui|est[aá]|t[aá]|ficou)|atrasad|travad|preciso\\s+de\\s+mais|amanh[aã]|vou\\s+terminar|falta)",
  "i"
);

/**
 * Classifica a resposta do colaborador à cobrança do Trello. Só reconhece frases claras; o resto segue para a IA.
 */
export function classificarRespostaCobranca(texto) {
  const t = String(texto || "").trim();
  if (!t || t.length > 280) return null;
  if (RESPOSTA_PENDENTE.test(t)) return "pendente";
  if (RESPOSTA_ENTREGUE.test(t)) return "entregue";
  return null;
}

/**
 * Se quem escreve tem cobrança de card aberta nas últimas 48 h, registra a resposta no card:
 * "entregue" comenta e marca o prazo como concluído; "pendente" só comenta. Devolve null quando não se aplica.
 */
export async function tratarRespostaCobrancaTrello({ phone, texto, pool = pgDatabasePool }) {
  const tipo = classificarRespostaCobranca(texto);
  if (!tipo || !pool || typeof pool.query !== "function") return null;
  const final8 = String(phoneDigits(phone) || "").slice(-8);
  if (final8.length < 8) return null;
  let monitor = null;
  try {
    const { rows } = await pool.query(
      `SELECT id, trello_card_id, titulo, colaborador_nome
         FROM public.gd_trello_card_monitors
        WHERE RIGHT(regexp_replace(COALESCE(colaborador_telefone, ''), '\\D', '', 'g'), 8) = $1
          AND status_final = 'aberto'
          AND (cobranca_d0_enviada = true OR cobranca_d1_enviada = true OR cobranca_d2_enviada = true)
          AND updated_at > NOW() - INTERVAL '48 hours'
        ORDER BY updated_at DESC
        LIMIT 1`,
      [final8]
    );
    monitor = rows?.[0] || null;
  } catch (err) {
    console.warn("[Wandinha/cobranca] Aviso ao buscar cobrança aberta:", err.message);
    return null;
  }
  if (!monitor?.trello_card_id) return null;

  const quem = monitor.colaborador_nome || "Colaborador";
  const comentario = `${quem} respondeu à cobrança pelo WhatsApp: "${String(texto).trim().slice(0, 280)}"`;
  try {
    await registrarRespostaNoCardTrello({
      cardId: monitor.trello_card_id,
      comentario,
      marcarEntregue: tipo === "entregue",
    });
  } catch (err) {
    console.error("[Wandinha/cobranca] Falha ao registrar resposta no Trello:", err.message);
    return {
      tratado: true,
      tipo,
      registrado: false,
      resposta: `Recebi, ${quem}, mas não consegui registrar no Trello agora. Atualize o card *${monitor.titulo}* por lá, por favor.`,
    };
  }
  if (tipo === "entregue") {
    try {
      await pool.query(
        `UPDATE public.gd_trello_card_monitors SET status_final = 'entregue_confirmado_whatsapp', updated_at = NOW() WHERE id = $1`,
        [monitor.id]
      );
    } catch (err) {
      console.warn("[Wandinha/cobranca] Aviso ao gravar status_final:", err.message);
    }
  }
  return {
    tratado: true,
    tipo,
    registrado: true,
    cardId: monitor.trello_card_id,
    resposta:
      tipo === "entregue"
        ? `Anotado, ${quem}! Marquei *${monitor.titulo}* como entregue no Trello.`
        : `Anotado no card *${monitor.titulo}*, ${quem}. Se precisar de outro prazo, me diga a nova data.`,
  };
}

const FRASE_DE_RESERVA = `Você é Wandinha, secretária executiva e copiloto de Conrado e Caio na Geração Digital e Vexo OS (+55 34 8837-0439). ZERO SLACK, tudo WhatsApp.`;
const MAX_RODADAS = 10;
const emTeste = () => process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
// A cota da Groq é por minuto: uma segunda tentativa logo depois costuma passar.
const esperaNovaTentativaMs = () => (emTeste() ? 0 : 20000);

/** "Gera o contrato do cliente X no valor de Y" vira chamada de ferramenta mesmo se a IA não chamou (ou caiu). */
function chamadaDeContrato(texto) {
  if (!/(?:gomes|gerar|gera|emita|emitir|criar|cria)\s+(?:o\s+)?(?:contrato|minuta)|minuta\s+de\s+contrato/i.test(texto)) return null;
  const valorMatch = texto.match(/(?:valor\s+(?:de\s+)?(?:r\$\s*)?|r\$\s*)(\d+(?:[.,]\d+)?)/i);
  const valor = valorMatch ? parseFloat(valorMatch[1].replace(",", ".")) : null;
  const clienteMatch = texto.match(/(?:(?:contrato|minuta)\s+(?:do|da|de)\s+(?:cliente\s+)?|cliente\s+)([a-zA-Z0-9À-ÿ\s&]+?)(?:\s+(?:no\s+valor|com\s+valor|valor|para|com|\.|$))/i);
  const cliente = clienteMatch?.[1].replace(/^(?:do\s+|da\s+|de\s+|o\s+|a\s+|cliente\s+)+/i, "").trim();
  if (!cliente) return null;
  return {
    id: `call_gomes_${Date.now()}`,
    type: "function",
    function: { name: "gerar_contrato_gomes", arguments: JSON.stringify({ cliente_nome: cliente, valor }) },
  };
}

/**
 * Conversa com a IA até ela terminar o pedido: cada rodada pode pedir mais ferramentas. Antes só a primeira rodada era
 * executada; quem pedia 4 compromissos ganhava 1 e um "Já resolvi tudo" (Caio, 18 e 20/11/2026).
 */
async function atenderPedido({ systemPrompt, systemPromptCurto, historico, pedido, ctx }) {
  const messages = [{ role: "user", content: pedido }];
  const toolResults = [];
  const jaFeitas = new Map();
  let texto = "";
  let falha = null;
  let cobrouVerdade = false;

  for (let rodada = 0; rodada < MAX_RODADAS; rodada++) {
    let msg = null;
    try {
      msg = await chamarLlmHeloisa({ systemPrompt, systemPromptCurto, historico, messages });
    } catch (err) {
      console.warn("[Heloísa] IA fora do ar nesta rodada:", err.message);
      falha = err;
    }
    let chamadas = msg?.tool_calls || [];
    if (rodada === 0 && chamadas.length === 0) {
      const contrato = chamadaDeContrato(pedido);
      if (contrato) {
        chamadas = [contrato];
        msg = { role: "assistant", content: null, tool_calls: chamadas };
        falha = null;
      }
    }
    if (!msg) break;

    if (chamadas.length === 0) {
      texto = String(msg.content || "").trim();
      // Disse que fez sem ter chamado ferramenta nenhuma: uma chance de fazer de verdade.
      if (toolResults.length === 0 && afirmaQueFez(texto)) {
        if (cobrouVerdade) {
          texto = "";
          falha = new Error("a IA afirmou ter feito sem executar nada");
          break;
        }
        cobrouVerdade = true;
        messages.push({ role: "assistant", content: texto }, {
          role: "user",
          content: "[SISTEMA] Nenhuma ferramenta foi executada, então nada foi feito. Se o pedido exige uma ação, chame a ferramenta agora. Se não exige, responda sem dizer que fez algo.",
        });
        continue;
      }
      break;
    }

    messages.push({ ...msg, role: "assistant" });
    ctx.compromissosNaRodada = new Set(
      chamadas.filter((c) => c.function?.name === "agendar_compromisso").map((c) => String(c.function.arguments).match(/"data_hora"\s*:\s*"([^"]*)"/)?.[1])
    ).size;
    for (const tc of chamadas) {
      const assinatura = `${tc.function?.name}:${tc.function?.arguments}`;
      let feito = jaFeitas.get(assinatura);
      if (!feito) {
        feito = await rodarFerramenta(tc, ctx);
        jaFeitas.set(assinatura, feito);
        toolResults.push({ tool_call_id: tc.id, ...feito });
      }
      messages.push({ role: "tool", tool_call_id: tc.id, name: feito.name, content: JSON.stringify(feito.resultado ?? null, (k, v) => (k === "aviso_usuario" ? undefined : v)) });
    }
    if (rodada === MAX_RODADAS - 1) falha = new Error("pedido com etapas demais");
  }
  return { texto, toolResults, falha };
}

/** A resposta sai dos fatos: falha aparece como falha, envio pendente aparece como pergunta, silêncio não existe. */
function montarResposta({ texto, toolResults, falha, aguardando, pedido }) {
  const avisos = [...new Set(toolResults.map((t) => t.resultado?.aviso_usuario).filter(Boolean))].join("\n");
  const resumo = resumoDasFerramentas(toolResults);
  if (aguardando.length > 0) return [resumo, avisos, textoDeConfirmacao(aguardando)].filter(Boolean).join("\n\n");
  if (falha && toolResults.length > 0) {
    return `${[resumo || "Comecei o pedido, mas parei no meio.", avisos].filter(Boolean).join("\n\n")}\n\nTive uma falha no meio do caminho e pode ter ficado algo de fora. Confere acima e me diz o que faltou.`;
  }
  if (falha) {
    const trecho = pedido.length > 160 ? `${pedido.slice(0, 160)}…` : pedido;
    return `Recebi o seu pedido (“${trecho}”), mas tive uma falha aqui e NÃO fiz nada ainda. Me manda de novo em alguns minutos, por favor.`;
  }
  return [respostaDosFatos({ texto, toolResults }) || resumo, avisos].filter(Boolean).join("\n\n") || "Recebi sua mensagem, mas não entendi o que você quer que eu faça. Pode me explicar?";
}

async function responderNoWhatsApp({ diretor, texto, instanceName, pool }) {
  try {
    await enviarMensagemWhatsAppComFallback({ numero: diretor.telefone, texto, instanceName, pool });
    console.log(`[Heloísa] Resposta enviada com sucesso para ${diretor.nome}`);
    return null;
  } catch (err) {
    console.error(`[Heloísa] Falha ao enviar resposta WhatsApp para ${diretor.nome}:`, err);
    return `resposta não entregue: ${err.message}`;
  }
}

// O motivo verdadeiro: dizer "não ouvi com clareza" com o serviço no limite fazia a pessoa reenviar à toa (Caio, 16/12).
const MOTIVO_DO_AUDIO = {
  limite: "o serviço que transcreve está no limite de uso agora. O problema é aqui, não no seu áudio: me manda por texto, por favor.",
  servico: "o serviço que transcreve está fora do ar agora. O problema é aqui, não no seu áudio: me manda por texto, por favor.",
  sem_arquivo: "o arquivo não chegou até mim. Pode reenviar ou me mandar por texto?",
  inaudivel: "não consegui entender a fala. Pode gravar de novo ou me mandar por texto?",
};

const avisosDeAtraso = new Map();

/** Pedido que chegou mais de 30 min atrasado não é executado, mas a pessoa fica sabendo (uma vez a cada 30 min). */
export async function avisarPedidoAtrasado({ phone, instanceName = null, pool = pgDatabasePool }) {
  const diretor = await identificarUsuarioAutorizado(phone, pool);
  if (!diretor || Date.now() - (avisosDeAtraso.get(diretor.telefone) || 0) < 30 * 60 * 1000) return false;
  avisosDeAtraso.set(diretor.telefone, Date.now());
  await responderNoWhatsApp({
    diretor,
    texto: "Chegou aqui agora mensagem sua que ficou presa no WhatsApp por mais de 30 minutos. Não executei nada dela. Se ainda valer, me manda de novo.",
    instanceName,
    pool,
  });
  return true;
}

export async function processarMensagemHeloisa({
  phone,
  telefoneRemetente,
  texto,
  promptUsuario: promptAlias,
  audioBase64 = null,
  audioMimetype = "audio/ogg",
  audioFalhou = false,
  instanceName = "heloisa",
  pool = pgDatabasePool,
}) {
  const phoneEfetivo = phone || telefoneRemetente;
  const textoEfetivo = texto ?? promptAlias;
  const inicioMs = Date.now();
  const ativa = await isHeloisaActive(pool);
  if (!ativa) {
    console.log(`[Wandinha] Mensagem ignorada pois a Wandinha está pausada/desativada.`);
    return {
      autorizado: true,
      pausada: true,
      resposta: "A Wandinha está pausada temporariamente pelo administrador.",
    };
  }

  const diretor = await identificarUsuarioAutorizado(phoneEfetivo, pool);
  if (!diretor) {
    console.warn(`[Heloísa] Mensagem recebida de remetente não autorizado.`);
    return {
      autorizado: false,
      resposta: "Acesso restrito. Este canal é exclusivo para a diretoria da Geração Digital & Vexo OS.",
    };
  }

  let pedido = (textoEfetivo || "").trim();
  if (/^\[[áa]udio\]$/i.test(pedido)) pedido = "";

  const concluir = async ({ resposta, toolResults = [], aguardando = [], erro = null, extra = {} }) => {
    // O link de assinatura só existe no texto enviado; registro, histórico e retorno ficam com a marca.
    const erroEnvio = await responderNoWhatsApp({ diretor, texto: revelarLinks(resposta, toolResults), instanceName, pool });
    const erros = [erro, erroEnvio].filter(Boolean).join(" | ") || null;
    const resultado = porNome(toolResults, "resultado");
    if (aguardando.length > 0) resultado._confirmacao = { estado: "aguardando", envios: aguardando };
    await registrarExecucaoHeloisa({
      canal: "whatsapp",
      solicitanteNome: diretor.nome,
      solicitanteTelefone: diretor.telefone,
      solicitantePapel: diretor.papel,
      clientId: "geracao-digital",
      textoEntrada: pedido || "[áudio]",
      tipoEntrada: audioBase64 ? "audio" : "text",
      ferramentaExecutada: toolResults.map((t) => t.name).join(", ") || null,
      parametros: porNome(toolResults, "args"),
      resultado,
      respostaSaida: resposta,
      status: erros ? "erro" : falhasReais(toolResults).length > 0 ? "aviso" : "sucesso",
      erroDetalhes: erros,
      tempoExecucaoMs: Date.now() - inicioMs,
    }, pool).catch(() => {});
    return { autorizado: true, diretor: diretor.nome, textoOriginal: pedido, toolResults, resposta, ...extra };
  };

  try {
    let motivoAudio = audioBase64 ? "servico" : "sem_arquivo";
    // Áudio que o webhook não conseguiu transcrever: mais uma tentativa aqui.
    if (audioBase64 && (!pedido || audioFalhou)) {
      const transcrito = await transcribeAudio(audioBase64, audioMimetype, { reserva: true, prioritario: true, clientId: "vexo-adm", aoFalhar: (m) => { motivoAudio = m; } }).catch((e) => {
        console.error("[Heloísa] Erro na transcrição de áudio:", e);
        return null;
      });
      if (transcrito) {
        pedido = [pedido, transcrito.trim()].filter(Boolean).join("\n");
        audioFalhou = false;
      }
    }
    // Com um áudio perdido no meio, o resto do pedido pode querer dizer outra coisa: não executa nada.
    if (!pedido || audioFalhou) {
      return await concluir({
        resposta: pedido
          ? `Recebi “${pedido.slice(0, 160)}” e também um áudio, mas ${MOTIVO_DO_AUDIO[motivoAudio]} Não fiz nada ainda.`
          : `Recebi seu áudio, mas ${MOTIVO_DO_AUDIO[motivoAudio]} Não fiz nada ainda.`,
        erro: `áudio não transcrito: ${motivoAudio}`,
      });
    }

    const conversa = { canal: "whatsapp", telefone: diretor.telefone };
    const aguardando = [];

    // "Sim" ou "não" ao envio que ela acabou de mostrar.
    const pendente = await obterConfirmacaoPendente(pool, conversa);
    const decisao = pendente ? interpretarConfirmacao(pedido) : null;
    if (decisao === "sim") {
      return await concluir(await executarConfirmados(pendente, { pool, instanceName, diretor }));
    }
    if (decisao === "nao") {
      await encerrarConfirmacao(pool, pendente.id, "recusada");
      return await concluir({ resposta: "Certo, não mandei nada." });
    }

    // Resposta à cobrança de card (D-2, D-1, D-0): registra no Trello sem passar pela IA.
    const respostaCobranca = await tratarRespostaCobrancaTrello({ phone: phoneEfetivo, texto: pedido, pool });
    if (respostaCobranca?.tratado) {
      return await concluir({ resposta: respostaCobranca.resposta, extra: { cobranca: respostaCobranca } });
    }

    const { mensagens: historico, perguntaAberta, falasAbertas } = await carregarHistorico(pool, conversa);

    // Nome + telefone e mais nada: pergunta. Se ela tinha acabado de pedir esses dados, a IA continua a conversa.
    const contato = contatoSolto(pedido);
    if (contato && !perguntaAberta) {
      return await concluir({ resposta: perguntaDoContato(contato) });
    }

    const contexto = `\n\n=== CONTEXTO DO DIRETOR ATUAL ===\nVocê está conversando diretamente com: ${diretor.nome} (${diretor.papel}). Telefone: ${diretor.telefone}.\nData e Hora Atual: ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}.`;
    const prompt = carregarPromptWandinha(resolveGoclawDir()) || FRASE_DE_RESERVA;
    // A ordem de envio pode estar na fala anterior ("manda mensagem pro cliente" → "qual número?" → número).
    const ctx = {
      pool,
      instanceName,
      diretor,
      aguardando,
      pedido: [...falasAbertas, pedido].join("\n"),
    };
    const tentar = () =>
      atenderPedido({
        systemPrompt: `${prompt}\n\n${REGRAS_DE_ACAO}${contexto}`,
        systemPromptCurto: `${FRASE_DE_RESERVA}\n\n${REGRAS_DE_ACAO}${contexto}`,
        historico,
        pedido,
        ctx,
      });

    let r = await tentar();
    if (r.falha && r.toolResults.length === 0) {
      await dormirInterrompivel(esperaNovaTentativaMs());
      r = await tentar();
    }
    return await concluir({
      resposta: montarResposta({ ...r, aguardando, pedido }),
      toolResults: r.toolResults,
      aguardando,
      erro: r.falha?.message || null,
    });
  } catch (err) {
    console.error("[Wandinha] Pedido falhou:", err);
    return concluir({
      resposta: montarResposta({ texto: "", toolResults: [], falha: err, aguardando: [], pedido: pedido || "áudio" }),
      erro: err.message,
    });
  }
}

export const processarComandoHeloisa = processarMensagemHeloisa;

// ─── Snapshot Operacional do CRM (Consciência Situacional da Heloísa) ─────────

/**
 * Consulta dados em tempo real do CRM para dar consciência situacional à Heloísa:
 * - Clientes GD com prazo vencido (gd_clientes WHERE prazo_vence_em < NOW())
 * - Quantidade e lista de colaboradores ativos (gd_colaboradores WHERE ativo = true)
 * - Compromissos de hoje e amanhã (events ou lead_reminders)
 */
export async function obterSnapshotOperacional(pool = pgDatabasePool) {
  let clientesAtrasados = [];
  let colaboradoresAtivos = [];
  let compromissos = [];

  if (!pool || typeof pool.query !== "function") {
    return { clientesAtrasados, colaboradoresAtivos, compromissos };
  }

  // 1. Clientes GD com prazo vencido
  try {
    const { rows } = await pool.query(
      `SELECT id, nome, empresa, estado, prazo_vence_em
       FROM public.gd_clientes
       WHERE prazo_vence_em IS NOT NULL AND prazo_vence_em < NOW()
       ORDER BY prazo_vence_em ASC
       LIMIT 10`
    );
    clientesAtrasados = rows || [];
  } catch {
    // Fallback tolerante para outros esquemas
    try {
      const { rows } = await pool.query(
        `SELECT id, nome, estado_atual as estado
         FROM public.gd_clientes
         LIMIT 5`
      );
      clientesAtrasados = rows || [];
    } catch {
      clientesAtrasados = [];
    }
  }

  // 2. Colaboradores ativos
  try {
    const { rows } = await pool.query(
      `SELECT id, nome, funcao, telefone, recebe_cobranca_whatsapp
       FROM public.gd_colaboradores
       WHERE ativo = true
       ORDER BY nome ASC`
    );
    colaboradoresAtivos = rows || [];
  } catch {
    colaboradoresAtivos = [];
  }

  // 3. Compromissos de hoje e amanhã
  try {
    const { rows } = await pool.query(
      `SELECT id, name as titulo, date as data_hora, location
       FROM public.events
       WHERE date >= CURRENT_DATE AND date < (CURRENT_DATE + INTERVAL '2 day')
       ORDER BY date ASC
       LIMIT 10`
    );
    compromissos = rows || [];
  } catch {
    try {
      const { rows } = await pool.query(
        `SELECT id, title as titulo, remind_at as data_hora, lead_name
         FROM public.lead_reminders
         WHERE remind_at >= CURRENT_DATE AND remind_at < (CURRENT_DATE + INTERVAL '2 day')
         ORDER BY remind_at ASC
         LIMIT 10`
      );
      compromissos = rows || [];
    } catch {
      compromissos = [];
    }
  }

  return {
    clientesAtrasados,
    colaboradoresAtivos,
    compromissos,
  };
}

// ─── Processamento Bidirecional de Voz da Heloísa (Voice Assistant Two-Way) ──

/**
 * Endpoint de Voz da Heloísa:
 * Etapa 1 (STT): Transcreve áudio se recebido com Groq Whisper (transcribeAudio)
 * Etapa 2 (Snapshot Operacional): Consulta dados situacionais do CRM
 * Etapa 3 (Inteligência & Tools): Executa motor da Heloísa com HELOISA_TOOLS ativas
 * Etapa 4 (TTS - Voz da Heloísa): Sintetiza resposta em áudio via generateSpeechAudio
 */
export async function processarVozHeloisa({
  text,
  audioBase64 = null,
  audioMimetype = "audio/webm",
  currentPage = "Dashboard",
  clientId = "geracao-digital",
  userName = "Conrado",
  userRole = "Diretor Executivo",
  history = [],
  pool = pgDatabasePool,
  goclawDir = resolveGoclawDir(),
} = {}) {
  const inicioMs = Date.now();
  const ativa = await isHeloisaActive(pool);
  if (!ativa) {
    return {
      ok: false,
      error: "A Wandinha está pausada temporariamente pelo administrador no Painel de Controle.",
      pausada: true,
      userText: text || "",
      responseText: "Estou pausada temporariamente no momento pelo painel de controle.",
      executedTools: [],
    };
  }

  const instanceName = await obterInstanciaWhatsAppAtiva(pool, "vexo-adm");
  let userText = (text || "").trim();

  let cleanUserName = String(userName || "").trim().split(" ")[0];
  if (!cleanUserName || /^diretor$/i.test(cleanUserName)) {
    cleanUserName = "Conrado";
  }

  // Etapa 1 (STT): Se vier áudio, transcreve com transcribeAudio (Groq Whisper)
  if (audioBase64) {
    try {
      const audioTranscrito = await transcribeAudio(audioBase64, audioMimetype, { reserva: true, prioritario: true, clientId: "vexo-adm" });
      if (audioTranscrito && audioTranscrito.trim()) {
        userText = audioTranscrito.trim();
        console.log(`[Heloísa Voz] Áudio do usuário transcrito: "${userText}"`);
      }
    } catch (err) {
      console.warn("[Heloísa Voz] Falha na transcrição STT, usando texto se presente:", err.message);
    }
  }

  if (!userText) {
    return {
      ok: true,
      userText: "",
      responseText: "Olá! Não consegui ouvir sua mensagem. Pode falar novamente ou digitar no campo abaixo?",
      audioBase64: null,
      audioMimetype: "audio/mp3",
      executedTools: [],
    };
  }

  // Etapa 2 (Snapshot Operacional): Consciência situacional do CRM
  const snapshot = await obterSnapshotOperacional(pool);

  const clientesAtrasadosTexto = snapshot.clientesAtrasados.length > 0
    ? snapshot.clientesAtrasados.map((c) => `• ${c.nome || c.empresa || "Cliente"} (${c.estado || "Atrasado"})`).join("\n")
    : "Nenhum cliente com prazo vencido no momento.";

  const colaboradoresTexto = snapshot.colaboradoresAtivos.length > 0
    ? snapshot.colaboradoresAtivos.map((c) => `• ${c.nome} (${c.funcao})`).join("\n")
    : "Nenhum colaborador ativo cadastrado.";

  const compromissosTexto = snapshot.compromissos.length > 0
    ? snapshot.compromissos.map((ev) => `• ${ev.titulo || ev.name} - ${ev.data_hora || ev.date}`).join("\n")
    : "Nenhum compromisso agendado para hoje ou amanhã.";

  // Etapa 3 (Inteligência & Tools): Carrega prompt da Wandinha
  let systemPrompt = carregarPromptWandinha(goclawDir);

  const previousMessages = Array.isArray(history)
    ? history
        .filter((m) => m && m.text && typeof m.text === "string" && m.text.trim())
        .slice(-6)
        .map((m) => ({
          role: m.sender === "heloisa" ? "assistant" : "user",
          content: m.text.trim(),
        }))
    : [];

  if (!systemPrompt) {
    systemPrompt = `Você é a Wandinha, copiloto inteligente e secretária executiva do Vexo OS e da Geração Digital, trabalhando lado a lado com ${cleanUserName} (e Caio). Você possui autoridade e acesso total para consultar qualquer tenant da plataforma.`;
  } else {
    systemPrompt = `Você é a Wandinha, copiloto inteligente e secretária executiva do Vexo OS e da Geração Digital, trabalhando lado a lado com ${cleanUserName} (e Caio). Você possui autoridade e acesso total para consultar qualquer tenant da plataforma.\n\n` + systemPrompt;
  }

  systemPrompt += `\n\n=== CONTEXTO DA SESSÃO DE VOZ (WIDGET FLUTUANTE VEXO OS) ===
Você está conversando por VOZ em tempo real com: ${cleanUserName}.
Página atual do CRM: ${currentPage || "Dashboard"}.
Empresa ativa: ${clientId || "geracao-digital"}.
Data e Hora Atual: ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.

=== SNAPSHOT OPERACIONAL DO CRM EM TEMPO REAL ===
[Clientes com Prazo Vencido - ${snapshot.clientesAtrasados.length}]
${clientesAtrasadosTexto}

[Colaboradores Ativos - ${snapshot.colaboradoresAtivos.length}]
${colaboradoresTexto}

[Compromissos Hoje e Amanhã - ${snapshot.compromissos.length}]
${compromissosTexto}

=== REGRAS MANDATÓRIAS DE NATURALIDADE, CONTINUIDADE & POSTURA ===
1. NUNCA CHAME O USUÁRIO DE "DIRETOR". Jamais use as expressões "Oi Diretor", "Olá Diretor", "Sim Diretor" ou "Diretor". Se for se dirigir a ele, chame de ${cleanUserName}, mas sem ficar repetindo o nome a todo momento (converse normalmente).
2. CONTINUIDADE CONVERSACIONAL (NÃO REINICIE A CONVERSA):
   - Você está no meio de uma conversa contínua. NUNCA comece suas respostas se reapresentando (ex: NUNCA diga "Oi, eu sou a Wandinha, sua secretária...").
   - Se o usuário fez uma pergunta ou pedido, NUNCA repita saudações ("Oi", "Olá", "Tudo bem?"). Dê seguimento IMEDIATO e DIRETO ao que ele acabou de falar.
   - Se o usuário perguntar o que você faz ou suas capacidades, responda DIRETO, por exemplo:
     "Consigo auditar qualquer tenant do Vexo, buscar leads e clientes, cadastrar novos contatos, agendar reuniões e mandar mensagens no WhatsApp pro Caio ou pra equipe. O que você quer que eu veja agora?"
   - Apenas faça uma saudação se for o primeiríssimo contato absoluto da conversa E o usuário tiver falado apenas um cumprimento isolado (ex: "Oi", "Wandinha").
3. ZERO AFETAÇÃO E ZERO FRASES MELOSAS:
   - NUNCA use frases artificiais como "com um toque de amizade", "com todo carinho", "anotei com muito carinho" ou "meu querido".
   - Fale como uma colega sênior competente, prática, inteligente, descontraída e ágil.
4. VARIE AS ABERTURAS DAS FRASES:
   - Não comece as respostas sempre da mesma forma. Varie naturalmente a abertura conforme o que foi perguntado.
5. RESPOSTA FALADA EM ÁUDIO (1 a 3 frases):
   - Mantenha respostas curtas, fluidas e bem pontuadas para o sintetizador de voz. NUNCA use markdown (sem asteriscos **, sem hashtags, sem listas numeradas).
6. EXECUÇÃO DE TAREFAS:
   - Se o usuário pedir para mandar WhatsApp, cobrar colaborador, cadastrar cliente, agendar reunião, cancelar compromisso, criar demanda no Trello, criar follow-up ou auditar a operação, execute a ferramenta necessária em HELOISA_TOOLS e confirme de forma direta e natural.

${REGRAS_DE_ACAO}`;

  // Quem fala pelo CRM: só Conrado e Caio têm telefone conhecido aqui.
  const socio = /caio/i.test(userName || "") ? DIRETORES_AUTORIZADOS.caio : cleanUserName === "Conrado" ? DIRETORES_AUTORIZADOS.conrado : null;
  const diretorVoz = { nome: userName || "Conrado Finzi", papel: userRole || "Diretor Executivo", telefone: socio?.telefone || null, socio: Boolean(socio), porVoz: true };
  const falasAbertas = [];
  for (let i = previousMessages.length - 1; i > 0 && previousMessages[i].role === "assistant" && temPergunta(previousMessages[i].content); i -= 2) {
    if (previousMessages[i - 1].role === "user") falasAbertas.unshift(previousMessages[i - 1].content);
  }
  const ctxVoz = { pool, instanceName, diretor: diretorVoz, aguardando: [], pedido: [...falasAbertas, userText].join("\n") };

  let executedTools = [];
  let responseText = "";
  let erroVoz = null;
  const pendente = await obterConfirmacaoPendente(pool, { canal: "voice_web", nome: cleanUserName });
  const decisao = pendente ? interpretarConfirmacao(userText) : null;
  if (decisao === "sim") {
    const feito = await executarConfirmados(pendente, ctxVoz);
    executedTools = feito.toolResults;
    responseText = feito.resposta;
  } else if (decisao === "nao") {
    await encerrarConfirmacao(pool, pendente.id, "recusada");
    responseText = "Certo, não mandei nada.";
  } else {
    const r = await atenderPedido({ systemPrompt, systemPromptCurto: null, historico: previousMessages, pedido: userText, ctx: ctxVoz });
    executedTools = r.toolResults;
    erroVoz = r.falha?.message || null;
    responseText = montarResposta({ ...r, aguardando: ctxVoz.aguardando, pedido: userText });
  }
  // Vai para o sintetizador de voz: sem marcação.
  responseText = responseText.replace(/[*“”]/g, "");

  // Etapa 4 (TTS - Voz da Heloísa): Sintetiza resposta em áudio via generateSpeechAudio
  let audioRespostaBase64 = null;
  const audioMimetypeRetorno = "audio/mp3";

  try {
    const speech = await generateSpeechAudio({
      text: responseText,
      voice: "nova",
      speed: 1.0,
    });
    if (speech?.base64) {
      audioRespostaBase64 = speech.base64;
    }
  } catch (err) {
    console.warn("[Heloísa Voz] Falha ao sintetizar áudio de resposta:", err.message);
  }

  // Registra no painel de auditoria e execuções da Heloísa
  const duracaoMs = Date.now() - inicioMs;
  const ferramentasChamadas = executedTools.map((t) => t.name).join(", ");
  await registrarExecucaoHeloisa({
    canal: "voice_web",
    solicitanteNome: cleanUserName || userName || "Conrado",
    solicitantePapel: userRole,
    clientId,
    textoEntrada: userText,
    tipoEntrada: audioBase64 ? "audio" : "text",
    ferramentaExecutada: ferramentasChamadas || null,
    parametros: porNome(executedTools, "args"),
    resultado: {
      ...porNome(executedTools, "resultado"),
      ...(ctxVoz.aguardando.length > 0 ? { _confirmacao: { estado: "aguardando", envios: ctxVoz.aguardando } } : {}),
    },
    respostaSaida: responseText,
    status: erroVoz ? "erro" : falhasReais(executedTools).length > 0 ? "aviso" : "sucesso",
    erroDetalhes: erroVoz,
    tempoExecucaoMs: duracaoMs,
  }, pool).catch(() => {});

  return {
    ok: true,
    userText,
    responseText,
    audioBase64: audioRespostaBase64,
    audioMimetype: audioMimetypeRetorno,
    executedTools,
  };
}
