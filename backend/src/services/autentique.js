/**
 * autentique.js: cliente da API v2 do Autentique (assinatura eletrônica).
 * Documentação: https://docs.autentique.com.br/api
 *
 * O token é da conta de uma pessoa: signDocument assina em nome do dono dele. Nunca sai em log nem em erro.
 */
const URL_API = "https://api.autentique.com.br/v2/graphql";
const TEMPO_MAX_MS = 30_000;

const temToken = () => Boolean(String(process.env.AUTENTIQUE_API_TOKEN || "").trim());
const token = () => String(process.env.AUTENTIQUE_API_TOKEN || "").trim();

const MENSAGENS = {
  unauthorized: "a chave do Autentique não foi aceita",
  unauthenticated: "a chave do Autentique não foi aceita",
  unavailable_credits: "a conta do Autentique está sem créditos ou passou do limite de documentos do mês",
  document_not_found: "o documento não existe mais no Autentique",
  signature_not_found: "o dono da chave não está entre os signatários do documento",
  not_your_turn: "ainda não é a vez deste signatário",
};

/**
 * `incerto`: não dá para saber se o Autentique executou (queda de rede, tempo esgotado, erro 5xx).
 * Quem cria documento NÃO pode repetir às cegas nesse caso.
 */
export class ErroAutentique extends Error {
  constructor(mensagem, { codigo = "AUTENTIQUE_ERRO", incerto = false } = {}) {
    super(mensagem);
    this.name = "ErroAutentique";
    this.codigo = codigo;
    this.incerto = incerto;
  }
}

async function chamar(corpo, headers = {}) {
  if (!temToken()) throw new ErroAutentique("falta a chave do Autentique no servidor", { codigo: "SEM_CHAVE" });
  let res;
  try {
    res = await fetch(URL_API, {
      method: "POST",
      headers: { Authorization: `Bearer ${token()}`, ...headers },
      body: corpo,
      signal: AbortSignal.timeout(TEMPO_MAX_MS),
    });
  } catch {
    throw new ErroAutentique("o Autentique não respondeu", { codigo: "SEM_RESPOSTA", incerto: true });
  }
  if (res.status === 429) throw new ErroAutentique("muitas consultas seguidas ao Autentique; tente em 1 minuto", { codigo: "LIMITE" });
  if (res.status === 401 || res.status === 403) throw new ErroAutentique(MENSAGENS.unauthorized, { codigo: "unauthorized" });
  const json = await res.json().catch(() => null);
  if (res.status >= 500 || !json) throw new ErroAutentique("o Autentique está com problema agora", { codigo: `HTTP_${res.status}`, incerto: true });
  const erro = (Array.isArray(json.errors) ? json.errors : json.errors ? [json.errors] : [])[0];
  if (erro) {
    const codigo = String(erro.message || "erro");
    const campos = Object.keys(erro.extensions?.validation || {});
    throw new ErroAutentique(
      campos.length ? `o Autentique recusou os dados: ${campos.join(", ")}` : MENSAGENS[codigo] || `o Autentique recusou: ${codigo}`,
      { codigo }
    );
  }
  if (!res.ok) throw new ErroAutentique(`o Autentique recusou (HTTP ${res.status})`, { codigo: `HTTP_${res.status}` });
  return json.data || {};
}

const consultar = (query, variables = {}) =>
  chamar(JSON.stringify({ query, variables }), { "Content-Type": "application/json" });

// O Autentique acrescenta sozinho o dono da conta em `signatures`, com action vazio: ele não assina nada e não pode
// contar em "todos assinaram". Visto em sandbox em 16/12/2026; a documentação não diz.
const soSignatarios = (doc) => ({ ...doc, signatures: (doc.signatures || []).filter((s) => s.action?.name) });

const ASSINATURAS = `signatures { public_id name email action { name } link { short_link } user { id name email }
  viewed { created_at } signed { ip created_at } rejected { reason created_at } }`;

/** Dono da chave: é o nome que aparece na assinatura automática. */
export async function donoDaChave() {
  const { me } = await consultar(`query { me { id name email cpf organization { name cnpj } subscription { has_premium_features documents credits } } }`);
  if (!me?.email) throw new ErroAutentique("não consegui saber de quem é a chave do Autentique", { codigo: "SEM_DONO" });
  return me;
}

/** signatarios: [{ email? , name?, cpf?, posicoes: [{x,y,z}] }]. Só `name` = sem e-mail, com link. */
export async function criarDocumento({ nome, mensagem, pdf, signatarios, sandbox }) {
  const signers = signatarios.map((s) => ({
    ...(s.email ? { email: s.email } : { name: s.name }),
    action: "SIGN",
    ...(s.cpf ? { configs: { cpf: s.cpf } } : {}),
    positions: (s.posicoes || []).map((p) => ({ x: String(p.x), y: String(p.y), z: p.z, element: "SIGNATURE" })),
  }));
  const form = new FormData();
  form.set(
    "operations",
    JSON.stringify({
      query: `mutation Criar($document: DocumentInput!, $signers: [SignerInput!]!, $file: Upload!) {
        createDocument(sandbox: ${sandbox ? "true" : "false"}, document: $document, signers: $signers, file: $file) {
          id name created_at ${ASSINATURAS} } }`,
      // Em ordem: a GD assina primeiro e só então o Autentique chama o cliente.
      variables: { document: { name: nome, ...(mensagem ? { message: mensagem } : {}), sortable: true, refusable: true }, signers, file: null },
    })
  );
  form.set("map", JSON.stringify({ file: ["variables.file"] }));
  form.set("file", new Blob([pdf], { type: "application/pdf" }), "contrato.pdf");
  const { createDocument } = await chamar(form);
  if (!createDocument?.id) throw new ErroAutentique("o Autentique não confirmou a criação do documento", { codigo: "SEM_ID", incerto: true });
  return soSignatarios(createDocument);
}

/** Assina em nome do dono da chave, que precisa ser signatário do documento. */
export async function assinarComoDono(documentoId) {
  const { signDocument } = await consultar(`mutation Assinar($id: UUID!) { signDocument(id: $id) }`, { id: documentoId });
  if (signDocument !== true) throw new ErroAutentique("o Autentique não confirmou a assinatura da GD", { codigo: "NAO_ASSINOU" });
}

export async function consultarDocumento(documentoId) {
  const { document } = await consultar(
    `query Ver($id: UUID!) { document(id: $id) { id name created_at files { original signed pades } ${ASSINATURAS} } }`,
    { id: documentoId }
  );
  if (!document?.id) throw new ErroAutentique(MENSAGENS.document_not_found, { codigo: "document_not_found" });
  return soSignatarios(document);
}

export async function linkDaAssinatura(publicId) {
  const { createLinkToSignature } = await consultar(
    `mutation Link($id: UUID!) { createLinkToSignature(public_id: $id) { short_link } }`,
    { id: publicId }
  );
  return createLinkToSignature?.short_link || null;
}

/** Documento já criado com esta marca no nome. Serve para não duplicar quando a criação ficou incerta. */
export async function procurarPorMarca(marca) {
  for (let page = 1; page <= 3; page++) {
    const { documents } = await consultar(
      `query Lista($page: Int!) { documents(limit: 60, page: $page, showSandbox: true) { total data { id name ${ASSINATURAS} } } }`,
      { page }
    );
    const lista = documents?.data || [];
    const achado = lista.find((d) => String(d.name || "").includes(marca));
    if (achado) return soSignatarios(achado);
    if (lista.length < 60) return null;
  }
  return null;
}

/** Trava o link na hora: com o prazo vencido, ninguém mais assina. (deleteDocument não trava, só manda para a lixeira.) */
export async function cancelarDocumento(documentoId) {
  const { updateDocument } = await consultar(
    `mutation Cancelar($id: UUID!, $document: UpdateDocumentInput!) { updateDocument(id: $id, document: $document) { id deadline_at } }`,
    { id: documentoId, document: { deadline_at: new Date().toISOString() } }
  );
  if (!updateDocument?.deadline_at || new Date(updateDocument.deadline_at).getTime() > Date.now() + 5 * 60_000) {
    throw new ErroAutentique("o Autentique não confirmou o cancelamento", { codigo: "NAO_CANCELOU" });
  }
}

const DOMINIO = /(^|\.)autentique\.com\.br$/;

/** Baixa o PDF assinado. A chave só vai para endereço do próprio Autentique. */
export async function baixarPdf(endereco) {
  let url;
  try { url = new URL(endereco); } catch { throw new ErroAutentique("o Autentique não devolveu o PDF assinado", { codigo: "SEM_PDF" }); }
  if (url.protocol !== "https:" || !DOMINIO.test(url.hostname)) {
    throw new ErroAutentique("o endereço do PDF assinado não é do Autentique", { codigo: "PDF_ENDERECO" });
  }
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(TEMPO_MAX_MS) });
  } catch {
    throw new ErroAutentique("não consegui baixar o PDF assinado", { codigo: "PDF_REDE", incerto: true });
  }
  const pdf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || pdf.subarray(0, 4).toString("latin1") !== "%PDF") {
    throw new ErroAutentique("o PDF assinado ainda não está pronto no Autentique", { codigo: "PDF_INVALIDO" });
  }
  return pdf;
}
