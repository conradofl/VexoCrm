/**
 * Criação dos grupos de WhatsApp do cliente GD, sempre com a confirmação de um diretor (Conrado, 17/12/2026).
 *
 * Regras:
 *  - nada sai sozinho: quem chama manda exatamente os grupos, as pessoas, os textos e o número que o diretor viu na tela;
 *  - chip desconectado é avisado antes; sem chip, nada é criado;
 *  - clique duplo, reenvio ou queda no meio não repete grupo: trava por cliente, número do grupo salvo assim que nasce e,
 *    antes de criar, procura no WhatsApp um grupo com o mesmo nome;
 *  - `grupo_cliente_jid` que não é endereço de grupo (ex.: AGUARDANDO_APROVACAO) segura o grupo do cliente.
 *
 * Convenção da GD (Conrado, 18/12/2026): o Caio costuma criar o grupo do cliente com o número dele. Por isso dá para
 * ligar à ficha um grupo que já existe, pelo link de convite, desde que a Wandinha esteja dentro. Quando o grupo nasce
 * pelo botão, o Caio e o Conrado viram admins. Comunidade é sempre à mão (grupo oculto só entra manualmente).
 */
import { isFixedAdminIdentity } from "../access/claims.js";
import { GD_CALENDAR_AGENCIA } from "./gdCalendarService.js";
import { GD_COLABORADORES } from "../domains/gdClientes/gdColaboradoresMemoria.js";
import {
  createEvolutionGroup, getEvolutionGroupInviteCode, sendTextMessageViaEvolution, updateEvolutionGroupPicture,
} from "./evolution.js";

/** Chip da Wandinha da GD. Os chips do Caio e do Gabriel são pessoais e não criam grupo. */
export const CHIP_DOS_GRUPOS = "vexo-adm-wandinha-gd";
const chipDosGrupos = () => String(process.env.GD_ONBOARDING_EVOLUTION_INSTANCE || "").trim() || CHIP_DOS_GRUPOS;

/** O que fica à mão depois que o grupo existe. Grupo oculto só entra na comunidade manualmente. */
export const A_MAO = {
  interno: "Coloque o grupo interno na comunidade GD Operação Interna.",
  cliente: "Coloque o grupo do cliente na comunidade Máquinas de Vendas GD, como grupo oculto.",
};
const ORDEM_GRUPOS_CRIADOS = 70;

export class ErroGrupos extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

/** Caio (login da agência) e Conrado. Administrador comum, gestor e robô não criam grupo com o cliente. */
export function ehDiretorGd(access) {
  if (!access) return false;
  return access.role === "superadmin" || isFixedAdminIdentity(access) || String(access.email || "").trim().toLowerCase() === GD_CALENDAR_AGENCIA;
}

export const grupoReal = (jid) => /^[\d-]+@g\.us$/.test(String(jid || ""));
const digitos = (v) => String(v || "").replace(/\D/g, "");
const telefoneOk = (v) => /^55\d{10,11}$/.test(digitos(v));
const nomeProprio = (nome) => {
  const p = String(nome || "").trim().split(/\s+/)[0] || "";
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
};

export const nomesDosGrupos = (cliente) => ({
  interno: `PASTA: ${cliente.nome.toUpperCase()}`.slice(0, 100),
  cliente: `MÁQUINA DE VENDAS: ${cliente.nome.toUpperCase()}`.slice(0, 100),
});

/** Textos da jornada nova. Só sugestão: o diretor lê e pode mudar antes de confirmar. */
export function textosPadrao(cliente) {
  const primeiro = nomeProprio(cliente.aprovador_nome);
  return {
    interno:
      `*${cliente.nome}: grupo da equipe*\n\n` +
      (cliente.aprovador_nome ? `Contato e aprovação: ${cliente.aprovador_nome}.\n` : "") +
      (cliente.drive_url ? `Pasta no Drive: ${cliente.drive_url}\n` : "") +
      `\nPróximo passo: reunião de briefing. A produção só começa depois do briefing, da confirmação do pagamento e da ficha aprovada.`,
    boas_vindas:
      `${primeiro ? `Oi, ${primeiro}!` : "Oi!"} Boas-vindas à Geração Digital.\n\n` +
      `Este grupo é o nosso canal com você. Dúvidas, pedidos e aprovações podem vir por aqui.\n\n` +
      `O próximo passo é a reunião de briefing. Nela a gente conversa sobre o seu negócio e tudo o que foi contratado. É uma reunião só, para você não ter que repetir as mesmas informações.\n\n` +
      `Em seguida a gente combina o melhor horário para você.`,
    horarios: "",
  };
}

async function equipe(db) {
  try {
    const { rows } = await db.query("SELECT nome, funcao, telefone FROM public.gd_colaboradores WHERE ativo = true ORDER BY nome");
    if (rows.length) return rows.map((r) => ({ ...r, telefone: digitos(r.telefone) })).filter((r) => telefoneOk(r.telefone));
  } catch (err) {
    console.warn("[gd-grupos] equipe do banco indisponível, usando a lista do código:", err.message);
  }
  return GD_COLABORADORES.map((c) => ({ nome: c.nome, funcao: c.cargo, telefone: c.telefone }));
}

// No grupo do cliente, a sugestão é só quem conversa com ele. Produção recebe o pedido pelo Trello.
const FALA_COM_CLIENTE = /propriet|^ti\b|gerente de opera/i;
// Caio (proprietário) e Conrado (TI) entram em todo grupo criado pelo botão e viram admins.
const ADMIN_DO_GRUPO = /propriet|^ti\b/i;

function evolution(caminho, init = {}) {
  const base = String(process.env.EVOLUTION_API_URL || "").replace(/\/+$/, "");
  if (!base) throw new Error("endereço do WhatsApp não configurado");
  const headers = { apikey: process.env.EVOLUTION_API_KEY || "", ...(init.body ? { "Content-Type": "application/json" } : {}) };
  return fetch(`${base}${caminho}`, { ...init, headers, signal: AbortSignal.timeout(30_000) });
}

/** Código do link https://chat.whatsapp.com/XXXX. Qualquer outra coisa é recusada. */
export function codigoDoConvite(link) {
  const m = String(link || "").trim().match(/^(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{10,40})\/?(?:\?.*)?$/);
  return m ? m[1] : null;
}

/** Grupo que o link abre, visto pelo chip. Lança erro se o link não existir ou tiver sido trocado. */
export async function grupoDoConvite(chip, codigo) {
  const res = await evolution(`/group/inviteInfo/${encodeURIComponent(chip)}?inviteCode=${encodeURIComponent(codigo)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const g = await res.json();
  if (!grupoReal(g?.id)) throw new Error("resposta sem endereço de grupo");
  return { jid: g.id, nome: String(g.subject || "").trim(), pessoas: Number(g.size) || (Array.isArray(g.participants) ? g.participants.length : null) };
}

/** Endereços dos grupos em que o chip está. Lança erro se não der para saber. */
export async function gruposDoChip(chip) {
  const res = await evolution(`/group/fetchAllGroups/${encodeURIComponent(chip)}?getParticipants=false`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const lista = await res.json();
  if (!Array.isArray(lista)) throw new Error("resposta inesperada");
  return lista.map((g) => g.id).filter(grupoReal);
}

/** Torna admins do grupo. Só funciona com quem já está no grupo e quando o chip é admin. */
export async function promoverAdmins({ instanceName, groupJid, participants }) {
  const res = await evolution(`/group/updateParticipant/${encodeURIComponent(instanceName)}?groupJid=${encodeURIComponent(groupJid)}`, {
    method: "POST",
    body: JSON.stringify({ action: "promote", participants }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return true;
}

export async function chipConectado(chip) {
  try {
    const res = await evolution(`/instance/connectionState/${encodeURIComponent(chip)}`);
    if (!res.ok) return false;
    const j = await res.json();
    return (j?.instance?.state || j?.state) === "open";
  } catch {
    return false;
  }
}

/** Grupo com este nome exato que o chip já enxerga. Lança erro se não der para saber. */
export async function acharGrupoPorNome(chip, nome) {
  const res = await evolution(`/group/fetchAllGroups/${encodeURIComponent(chip)}?getParticipants=false`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const lista = await res.json();
  if (!Array.isArray(lista)) throw new Error("resposta inesperada");
  return lista.find((g) => String(g.subject || "").trim() === nome && grupoReal(g.id))?.id || null;
}

const LER = `SELECT c.*, COALESCE(e.ordem, 0) AS ordem_da_etapa FROM public.gd_clientes c
  LEFT JOIN public.gd_estados e ON e.codigo = c.estado_atual WHERE c.id = $1 AND c.dono_client_id = 'geracao-digital'`;
async function lerCliente(db, id) {
  const { rows } = await db.query(LER, [id]);
  if (!rows[0]) throw new ErroGrupos(404, "CLIENTE_NAO_ENCONTRADO", "Cliente não encontrado.");
  return rows[0];
}

/** O que a tela mostra antes do clique. Só leitura. */
export async function previaDosGrupos({ db, clienteId, access, chipOk = chipConectado }) {
  const cliente = await lerCliente(db, clienteId);
  const [pessoas, conectado] = [await equipe(db), await chipOk(chipDosGrupos())];
  const nomes = nomesDosGrupos(cliente);
  const segurado = Boolean(cliente.grupo_cliente_jid) && !grupoReal(cliente.grupo_cliente_jid);
  return {
    cliente: { id: cliente.id, nome: cliente.nome, aprovador_nome: cliente.aprovador_nome, telefone: digitos(cliente.aprovador_telefone) || null, telefone_ok: telefoneOk(cliente.aprovador_telefone), tem_pasta: Boolean(cliente.drive_url) },
    pode_criar: ehDiretorGd(access),
    chip_conectado: conectado,
    segurado,
    grupos: {
      interno: { nome: nomes.interno, ja_existe: grupoReal(cliente.grupo_interno_jid), pessoas: pessoas.map((p) => ({ ...p, sugerida: true })) },
      cliente: { nome: nomes.cliente, ja_existe: grupoReal(cliente.grupo_cliente_jid), pessoas: pessoas.map((p) => ({ ...p, sugerida: FALA_COM_CLIENTE.test(p.funcao || "") })) },
    },
    textos: textosPadrao(cliente),
    a_mao: A_MAO,
  };
}

function lerTexto(valor, rotulo, obrigatorio = true) {
  const t = typeof valor === "string" ? valor.trim() : "";
  if (!t && obrigatorio) throw new ErroGrupos(422, "TEXTO_VAZIO", `Escreva o texto: ${rotulo}.`);
  if (t.length > 3000) throw new ErroGrupos(422, "TEXTO_LONGO", `O texto passou de 3.000 letras: ${rotulo}.`);
  const lacuna = t.match(/\[[^\]\n]{2,40}\]/);
  if (lacuna) throw new ErroGrupos(422, "TEXTO_INCOMPLETO", `Falta preencher ${lacuna[0]} no texto: ${rotulo}.`);
  return t;
}

function lerPessoas(valor, permitidas, rotulo) {
  const lista = [...new Set((Array.isArray(valor) ? valor : []).map(digitos))];
  if (!lista.length) throw new ErroGrupos(422, "SEM_PESSOAS", `Escolha ao menos uma pessoa para o ${rotulo}.`);
  if (lista.some((t) => !permitidas.has(t))) throw new ErroGrupos(422, "PESSOA_DESCONHECIDA", `Há um número fora da equipe no ${rotulo}. Atualize a tela.`);
  return lista;
}

const emAndamento = new Set();

/**
 * pedido: { confirmado: true, grupos: ["interno","cliente"], pessoas_interno, pessoas_cliente, cliente_telefone, textos, criar_pasta }
 * Devolve { criados, avisos, cliente }.
 */
export async function criarGruposConfirmados({ pool, clienteId, access, pedido, servicos = {} }) {
  if (!ehDiretorGd(access)) throw new ErroGrupos(403, "SO_DIRETOR", "Só o Caio ou o Conrado podem criar os grupos.");
  if (pedido?.confirmado !== true) throw new ErroGrupos(428, "FALTA_CONFIRMAR", "Confira os grupos e os textos na tela antes de criar.");
  if (emAndamento.has(clienteId)) throw new ErroGrupos(409, "EM_ANDAMENTO", "Os grupos deste cliente já estão sendo criados. Aguarde.");
  emAndamento.add(clienteId);
  let trava = null;
  try {
    trava = await pool.connect();
    const { rows } = await trava.query("SELECT pg_try_advisory_lock(hashtext('gd-grupos'), hashtext($1)) AS ok", [clienteId]);
    if (rows[0]?.ok !== true) throw new ErroGrupos(409, "EM_ANDAMENTO", "Os grupos deste cliente já estão sendo criados. Aguarde.");
    try {
      return await criar({ db: trava, clienteId, access, pedido, servicos });
    } finally {
      await trava.query("SELECT pg_advisory_unlock(hashtext('gd-grupos'), hashtext($1))", [clienteId]).catch(() => {});
    }
  } finally {
    trava?.release();
    emAndamento.delete(clienteId);
  }
}

async function criar({ db, clienteId, access, pedido, servicos }) {
  const s = {
    criarGrupo: createEvolutionGroup, convite: getEvolutionGroupInviteCode, enviar: sendTextMessageViaEvolution, promover: promoverAdmins,
    foto: null, trocarFoto: updateEvolutionGroupPicture, criarPasta: null, chipOk: chipConectado, acharGrupo: acharGrupoPorNome, ...servicos,
  };
  const chip = chipDosGrupos();
  let cliente = await lerCliente(db, clienteId);
  const nomes = nomesDosGrupos(cliente);
  const pedidos = ["interno", "cliente"].filter((g) => (pedido.grupos || []).includes(g));
  if (!pedidos.length) throw new ErroGrupos(422, "SEM_GRUPO", "Escolha ao menos um grupo.");
  const faltam = pedidos.filter((g) => !grupoReal(cliente[`grupo_${g}_jid`]));
  if (!faltam.length) return { status: "already_created", criados: [], avisos: [], cliente };

  // 1. Tudo que pode dar errado é conferido antes de criar qualquer coisa.
  const time = await equipe(db);
  const permitidas = new Set(time.map((p) => p.telefone));
  const admins = time.filter((p) => ADMIN_DO_GRUPO.test(p.funcao || "")).map((p) => p.telefone);
  const comAdmins = (lista) => [...new Set([...lista, ...admins])];
  const plano = {};
  if (faltam.includes("interno")) {
    plano.interno = { pessoas: comAdmins(lerPessoas(pedido.pessoas_interno, permitidas, "grupo interno")), textos: [lerTexto(pedido.textos?.interno, "grupo interno")], descricao: `Grupo interno da equipe Geração Digital. Cliente: ${cliente.nome}.` };
  }
  if (faltam.includes("cliente")) {
    if (cliente.grupo_cliente_jid) throw new ErroGrupos(409, "CLIENTE_SEGURADO", "O grupo deste cliente está segurado até a aprovação dos textos.");
    const tel = digitos(cliente.aprovador_telefone);
    if (!telefoneOk(tel)) throw new ErroGrupos(422, "TELEFONE_INVALIDO", "O telefone do cliente está vazio ou errado. Corrija na ficha.");
    if (digitos(pedido.cliente_telefone) !== tel) throw new ErroGrupos(409, "DADOS_MUDARAM", "O telefone do cliente mudou depois que você abriu a tela. Confira de novo.");
    const horarios = lerTexto(pedido.textos?.horarios, "horários", false);
    plano.cliente = {
      pessoas: [...comAdmins(lerPessoas(pedido.pessoas_cliente, permitidas, "grupo do cliente")), tel],
      textos: [lerTexto(pedido.textos?.boas_vindas, "boas-vindas"), ...(horarios ? [horarios] : [])],
      descricao: `Canal de atendimento da Geração Digital. Cliente: ${cliente.nome}.`,
    };
  }
  if (!(await s.chipOk(chip))) throw new ErroGrupos(409, "CHIP_DESCONECTADO", "O WhatsApp da Wandinha está desconectado. Reconecte em Conexões e tente de novo. Nada foi criado.");
  const existentes = {};
  try {
    for (const g of faltam) existentes[g] = await s.acharGrupo(chip, nomes[g]);
  } catch (err) {
    throw new ErroGrupos(502, "NAO_CONFERIU", `Não consegui conferir se os grupos já existem no WhatsApp (${err.message}). Nada foi criado.`);
  }

  // 2. Cria um por vez e salva na hora: se algo cair no meio, a próxima tentativa só faz o que falta.
  const avisos = [];
  const criados = [];
  const aMao = [];
  const tentar = async (rotulo, fn) => { try { return await fn(); } catch (err) { console.warn(`[gd-grupos] ${rotulo}:`, err.message); avisos.push(`${rotulo}.`); return null; } };
  let identidadeId = null;
  if (pedido.criar_pasta === true && !cliente.drive_url && s.criarPasta) {
    const pasta = await tentar("A pasta do Drive não foi criada. Crie à mão e cadastre o link", () => s.criarPasta({ clientName: cliente.nome, makePublic: true, allowMockFallback: true }));
    identidadeId = pasta?.subfolders?.identidade?.id || null;
    if (pasta?.driveLink) await db.query("UPDATE public.gd_clientes SET drive_url = $1 WHERE id = $2 AND drive_url IS NULL", [pasta.driveLink, clienteId]);
  }
  for (const g of faltam) {
    const rotulo = g === "interno" ? "grupo interno" : "grupo do cliente";
    let jid = existentes[g];
    if (!jid) {
      try {
        jid = (await s.criarGrupo({ instanceName: chip, subject: nomes[g], description: plano[g].descricao, participants: plano[g].pessoas }))?.groupJid;
        if (!grupoReal(jid)) throw new Error("o WhatsApp não devolveu o endereço do grupo");
      } catch (err) {
        const feito = criados.length ? "O grupo interno foi criado e está guardado. " : "";
        throw new ErroGrupos(502, "FALHOU", `${feito}O ${rotulo} não foi confirmado: ${err.message}. Pode tentar de novo: antes de criar, o sistema procura se ele já existe.`, { criados });
      }
    }
    // Nome da coluna vem da lista fixa acima, nunca do pedido.
    await db.query(`UPDATE public.gd_clientes SET grupo_${g}_jid = $1 WHERE id = $2`, [jid, clienteId]);
    const url = (await tentar(`O link de convite do ${rotulo} não foi gerado`, () => s.convite({ instanceName: chip, groupJid: jid })))?.inviteUrl;
    if (url) await db.query(`UPDATE public.gd_clientes SET grupo_${g}_url = $1 WHERE id = $2`, [url, clienteId]);
    criados.push({ grupo: g, jid, url: url || null, ja_existia: Boolean(existentes[g]) });
    aMao.push(A_MAO[g]);
    if (existentes[g]) {
      avisos.push(`O ${rotulo} já existia no WhatsApp e foi ligado à ficha. As mensagens não foram enviadas: confira e mande à mão se faltar.`);
      continue;
    }
    for (const [i, text] of plano[g].textos.entries()) {
      const ok = await tentar(`A mensagem ${i + 1} do ${rotulo} pode não ter saído. Confira no WhatsApp antes de reenviar`, async () => { await s.enviar({ instanceName: chip, number: jid, text }); return true; });
      if (!ok) break;
    }
    if (admins.length) {
      await tentar(`O Caio e o Conrado não viraram admins do ${rotulo}. Promova à mão no WhatsApp`, () => s.promover({ instanceName: chip, groupJid: jid, participants: admins }));
    }
    if (g === "cliente" && s.foto) {
      await tentar("A foto do grupo do cliente não foi aplicada", () => s.foto({ clientName: cliente.nome, groupJid: jid, instanceName: chip, identidadeFolderId: identidadeId, logoUrl: null, evolutionUpdater: s.trocarFoto, driveUploader: s.enviarArquivo }));
    }
  }

  cliente = await avancarEtapa({ db, clienteId, access, textos: pedido.textos || {}, tentar, motivo: "Grupos criados com a confirmação de um diretor." });
  console.log(`[gd-grupos] cliente ${clienteId}: ${criados.map((c) => c.grupo).join(" e ")} por ${access.uid || "diretor"}`);
  return { status: "created", criados, avisos, a_mao: aMao, cliente };
}

/** Etapa só anda com os dois grupos prontos, e nunca volta. */
async function avancarEtapa({ db, clienteId, access, textos, tentar, motivo }) {
  let cliente = await lerCliente(db, clienteId);
  if (grupoReal(cliente.grupo_interno_jid) && grupoReal(cliente.grupo_cliente_jid)) {
    await db.query("UPDATE public.gd_clientes SET onboarding_concluido_em = COALESCE(onboarding_concluido_em, now()) WHERE id = $1", [clienteId]);
    if (Number(cliente.ordem_da_etapa) < ORDEM_GRUPOS_CRIADOS) {
      await tentar("Os grupos foram criados, mas a etapa não mudou. Mude na ficha", () => db.query(
        "SELECT public.gd_registrar_evento($1, 'GRUPOS_CRIADOS', now(), false, 'fluxo', 'humano', $2, $3, $4::jsonb)",
        [clienteId, access.uid || access.email || "diretor", motivo,
          JSON.stringify({ grupo_interno: { jid: cliente.grupo_interno_jid }, grupo_cliente: { jid: cliente.grupo_cliente_jid }, textos })]
      ));
    }
    cliente = await lerCliente(db, clienteId);
  }
  return cliente;
}

/**
 * Liga à ficha um grupo que já existe (ex.: o Caio criou com o número dele), pelo link de convite.
 * Não envia nada. Exige a Wandinha dentro do grupo: sem ela, nenhum aviso chegaria lá.
 * pedido: { grupo: "interno"|"cliente", link, confirmado }. Sem `confirmado`, só mostra o que achou.
 */
export async function ligarGrupoExistente({ db, clienteId, access, pedido, servicos = {} }) {
  const s = { chipOk: chipConectado, doConvite: grupoDoConvite, doChip: gruposDoChip, ...servicos };
  if (!ehDiretorGd(access)) throw new ErroGrupos(403, "SO_DIRETOR", "Só o Caio ou o Conrado podem ligar um grupo à ficha.");
  const g = pedido?.grupo;
  if (g !== "interno" && g !== "cliente") throw new ErroGrupos(422, "SEM_GRUPO", "Diga se é o grupo interno ou o grupo do cliente.");
  const rotulo = g === "interno" ? "grupo interno" : "grupo do cliente";
  const codigo = codigoDoConvite(pedido.link);
  if (!codigo) throw new ErroGrupos(422, "LINK_INVALIDO", "Cole o link de convite do grupo (começa com https://chat.whatsapp.com/).");
  const cliente = await lerCliente(db, clienteId);
  const chip = chipDosGrupos();
  if (!(await s.chipOk(chip))) throw new ErroGrupos(409, "CHIP_DESCONECTADO", "O WhatsApp da Wandinha está desconectado. Reconecte em Conexões e tente de novo.");
  let grupo;
  try {
    grupo = await s.doConvite(chip, codigo);
  } catch (err) {
    throw new ErroGrupos(404, "LINK_NAO_ACHADO", `Este link não abre nenhum grupo (${err.message}). Ele pode ter sido trocado: copie o link de novo no WhatsApp.`);
  }
  let dentro;
  try {
    dentro = (await s.doChip(chip)).includes(grupo.jid);
  } catch (err) {
    throw new ErroGrupos(502, "NAO_CONFERIU", `Não consegui conferir se a Wandinha está no grupo (${err.message}). Nada foi gravado.`);
  }
  if (!dentro) throw new ErroGrupos(409, "WANDINHA_FORA", `A Wandinha não está no grupo "${grupo.nome}". Adicione o número dela e tente de novo. Nada foi gravado.`);
  const { rows: outros } = await db.query(
    "SELECT nome FROM public.gd_clientes WHERE id <> $1 AND (grupo_interno_jid = $2 OR grupo_cliente_jid = $2) LIMIT 1", [clienteId, grupo.jid]
  );
  if (outros[0]) throw new ErroGrupos(409, "GRUPO_DE_OUTRO", `Este grupo já está ligado a outro cliente (${outros[0].nome}). Nada foi gravado.`);
  const atual = cliente[`grupo_${g}_jid`];
  if (grupoReal(atual) && atual !== grupo.jid) throw new ErroGrupos(409, "JA_TEM_GRUPO", `Este cliente já tem outro ${rotulo} ligado. Nada foi gravado.`);
  const esperado = nomesDosGrupos(cliente)[g];
  const achado = { ...grupo, nome_esperado: esperado, nome_confere: grupo.nome.toUpperCase() === esperado };
  if (atual === grupo.jid) return { status: "already_linked", grupo: achado, a_mao: [A_MAO[g]], cliente };
  if (pedido.confirmado !== true) return { status: "previa", grupo: achado, a_mao: [A_MAO[g]], cliente };

  // Nome da coluna vem da lista fixa ("interno"/"cliente"), nunca do texto do pedido.
  // Só grava por cima de vazio ou de trava (ex.: AGUARDANDO_APROVACAO): um diretor ligar o grupo é a liberação.
  const { rowCount } = await db.query(
    `UPDATE public.gd_clientes SET grupo_${g}_jid = $1, grupo_${g}_url = $2
      WHERE id = $3 AND (grupo_${g}_jid IS NULL OR grupo_${g}_jid !~ '^[0-9-]+@g\\.us$')`,
    [grupo.jid, `https://chat.whatsapp.com/${codigo}`, clienteId]
  );
  if (!rowCount) throw new ErroGrupos(409, "DADOS_MUDARAM", "A ficha mudou enquanto você conferia. Atualize a tela.");
  const avisos = [];
  const tentar = async (r, fn) => { try { return await fn(); } catch (err) { console.warn(`[gd-grupos] ${r}:`, err.message); avisos.push(`${r}.`); return null; } };
  const depois = await avancarEtapa({ db, clienteId, access, textos: {}, tentar, motivo: "Grupo já existente ligado à ficha por um diretor." });
  console.log(`[gd-grupos] cliente ${clienteId}: ${g} ligado a grupo existente por ${access.uid || "diretor"}`);
  return { status: "linked", grupo: achado, avisos, a_mao: [A_MAO[g]], cliente: depois };
}

/** Cliente GD dono do contrato. Nunca por nome parecido: o erro seria falar com o cliente errado. */
export async function clienteDoContrato(db, contratoId) {
  const { rows } = await db.query(
    `SELECT c.id, c.nome, c.grupo_interno_jid, c.grupo_cliente_jid
       FROM public.gd_contracts k JOIN public.gd_clientes c ON c.dono_client_id = 'geracao-digital' AND (
            c.contract_id = k.id OR (k.proposal_id IS NOT NULL AND c.proposal_id = k.proposal_id)
            OR (length(regexp_replace(COALESCE(k.dados->>'cnpj', ''), '\\D', '', 'g')) = 14 AND c.cnpj = regexp_replace(k.dados->>'cnpj', '\\D', '', 'g')))
      WHERE k.id = $1 ORDER BY (c.contract_id = k.id) DESC NULLS LAST, (c.proposal_id = k.proposal_id) DESC NULLS LAST LIMIT 1`,
    [contratoId]
  );
  const c = rows[0];
  return c ? { id: c.id, nome: c.nome, falta_grupo: !(grupoReal(c.grupo_interno_jid) && grupoReal(c.grupo_cliente_jid)) } : null;
}
