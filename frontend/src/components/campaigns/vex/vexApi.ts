// "Criar campanha com o Vex": a conversa e a criação dos rascunhos (06/12/2026).
//   - conversar: uma volta da conversa (POST /api/campaigns/vex/conversa). Vão o histórico e nome/tipo dos arquivos;
//     os arquivos mesmo ficam aqui na tela.
//   - criarRascunhosVex: separa o público (um lote por campanha quando são várias, para o teste A/B/C não mandar duas
//     campanhas para a mesma pessoa), põe os arquivos de verdade nos passos e cria cada campanha como RASCUNHO pelo
//     POST /api/campaigns de sempre. Nada dispara: quem dispara é a pessoa, na Jornada.
import { fetchApi } from "@/lib/api";
import type { Campaign, CampaignAnalyticsMeta, CreateCampaignPayload } from "@/hooks/useCampanhas";

type Token = () => Promise<string | null>;

export type TipoAnexo = "imagem" | "video" | "audio";
export interface AnexoVex {
  id: string;
  tipo: TipoAnexo;
  nome: string;
  tamanho: number;
  mime: string;
  dataUrl: string;
}
export interface CampanhaVex {
  nome: string;
  rotulo: string | null;
  ideia: string | null;
  analyticsMeta: CampaignAnalyticsMeta & { sequence: any[]; dispatchOptions?: any };
  anexosPorPasso: Record<string, string>;
  avisos: string[];
}
export interface MensagemVex {
  autor: "pessoa" | "vex";
  texto: string;
  anexos?: string[];
  proposta?: CampanhaVex[];
}
export type PublicoVex = { origem: "tag"; tag: string } | { origem: "planilha"; planilhaId: string };

export const LIMITE_MB: Record<TipoAnexo, number> = { imagem: 5, video: 10, audio: 5 };
// O POST /api/campaigns aceita até 15 MB de corpo: os arquivos entram dentro da campanha.
const LIMITE_CAMPANHA_CHARS = 13.5 * 1024 * 1024;

async function lerErro(res: Response, padrao: string) {
  try {
    const j = await res.json();
    return j?.error?.message || j?.message || padrao;
  } catch {
    return padrao;
  }
}

async function postar<T>(getIdToken: Token, caminho: string, corpo: unknown, padrao: string, timeoutMs = 60_000): Promise<T> {
  const token = await getIdToken();
  if (!token) throw new Error("Sua sessão expirou. Entre de novo.");
  const res = await fetchApi(caminho, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(corpo),
    timeoutMs,
  });
  if (!res.ok) throw new Error(await lerErro(res, padrao));
  return (await res.json().catch(() => ({}))) as T;
}

/** Só registra uso (abriu, criou, desistiu). Falha aqui nunca atrapalha a pessoa. */
export function registrarEventoVex(getIdToken: Token, clientId: string, evento: "aberto" | "rascunho_criado" | "desistiu", campanhaId?: string) {
  void postar(getIdToken, "/api/campaigns/vex/evento", { clientId, evento, campanhaId }, "").catch(() => {});
}

export async function lerTagsVex(getIdToken: Token, clientId: string): Promise<{ nome: string; leads: number }[]> {
  const token = await getIdToken();
  if (!token) return [];
  const res = await fetchApi(`/api/leads/facets?clientId=${encodeURIComponent(clientId)}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return [];
  const j = await res.json().catch(() => ({}));
  const tags: { tag: string; count: number }[] = Array.isArray(j?.tags) ? j.tags : [];
  return tags.filter((t) => t?.tag && Number(t.count) > 0).map((t) => ({ nome: t.tag, leads: Number(t.count) }));
}

export function tipoDoArquivo(file: { type: string; name: string }): TipoAnexo | null {
  const t = (file.type || "").toLowerCase();
  if (t.startsWith("image/")) return "imagem";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/") || /\.(ogg|opus|mp3|m4a|wav)$/i.test(file.name)) return "audio";
  return null;
}

export function lerArquivo(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(new Error(`Não consegui ler ${file.name}.`));
    r.readAsDataURL(file);
  });
}

export async function conversar({
  getIdToken,
  clientId,
  mensagens,
  anexos,
}: {
  getIdToken: Token;
  clientId: string;
  mensagens: MensagemVex[];
  anexos: AnexoVex[];
}): Promise<{ resposta: string; campanhas: CampanhaVex[] }> {
  const { item } = await postar<{ item: { resposta: string; campanhas: CampanhaVex[] } }>(
    getIdToken,
    "/api/campaigns/vex/conversa",
    {
      clientId,
      mensagens: mensagens.map((m) => ({ autor: m.autor, texto: m.texto, proposta: m.proposta?.map(resumoParaIa) })),
      anexos: anexos.map((a) => ({ id: a.id, tipo: a.tipo, nome: a.nome })),
    },
    "O Vex não respondeu agora. Tente de novo.",
    150_000
  );
  return { resposta: item?.resposta || "", campanhas: Array.isArray(item?.campanhas) ? item.campanhas : [] };
}

/** O que a IA precisa da proposta anterior para ajustar (sem arquivos). */
function resumoParaIa(c: CampanhaVex) {
  return {
    nome: c.nome,
    rotulo: c.rotulo,
    ideia: c.ideia,
    passos: c.analyticsMeta.sequence.map((s: any) => ({
      id: s.id,
      tipo: s.type === "image" && String(s.image?.type || "").startsWith("video/") ? "video" : s.type === "image" ? "imagem" : s.type === "audio" ? "audio" : s.type === "link" ? "link" : "texto",
      quando: s.triggerMode === "immediate" ? "inicio" : s.triggerMode === "after_reply" ? "apos_resposta" : "junto",
      texto: s.text || undefined,
      anexo: c.anexosPorPasso[s.id],
      link: s.linkUrl || undefined,
      opcoes: s.reply?.options?.map((o: any) => ({ numero: o.number, rotulo: o.label, vai_para: o.goTo || undefined, fim: o.end === "close" ? "encerra" : o.end === "handoff" ? "bastao" : undefined })),
      depois: s.then === "wait" ? "espera" : s.then === "handoff" ? "bastao" : s.then === "close" ? "encerra" : undefined,
    })),
    bastao: c.analyticsMeta.dispatchOptions?.handoffEnabled ? { chip_ids: c.analyticsMeta.dispatchOptions.handoffChipIds } : null,
  };
}

/** Põe os arquivos de verdade nos passos. Recusa campanha que passa do tamanho que o servidor aceita. */
export function comArquivos(c: CampanhaVex, anexos: AnexoVex[]): CampaignAnalyticsMeta {
  const porId = new Map(anexos.map((a) => [a.id, a]));
  const meta = JSON.parse(JSON.stringify(c.analyticsMeta));
  for (const s of meta.sequence) {
    const a = porId.get(c.anexosPorPasso[s.id]);
    if (!a) continue;
    if (s.type === "audio") s.audio = { name: a.nome, type: a.mime || "audio/ogg", size: a.tamanho, dataUrl: a.dataUrl };
    else s.image = { name: a.nome, type: a.mime || (a.tipo === "video" ? "video/mp4" : "image/jpeg"), size: a.tamanho, dataUrl: a.dataUrl };
  }
  const faltando = meta.sequence.find((s: any) => c.anexosPorPasso[s.id] && !porId.get(c.anexosPorPasso[s.id]));
  if (faltando) throw new Error(`O arquivo do passo "${faltando.id}" de "${c.nome}" foi tirado da conversa. Mande de novo ou peça para o Vex trocar.`);
  if (JSON.stringify(meta).length > LIMITE_CAMPANHA_CHARS) {
    throw new Error(`"${c.nome}" ficou com arquivos demais (mais de 13 MB). Peça para o Vex usar menos arquivos ou mande um vídeo menor.`);
  }
  return meta;
}

export async function criarRascunhosVex({
  getIdToken,
  clientId,
  campanhas,
  anexos,
  publico,
  porCampanha,
  planilhas,
  createCampaign,
}: {
  getIdToken: Token;
  clientId: string;
  campanhas: CampanhaVex[];
  anexos: AnexoVex[];
  publico: PublicoVex;
  porCampanha: number;
  planilhas: { id: string; nome: string; leads: number }[];
  createCampaign: (payload: CreateCampaignPayload) => Promise<Campaign>;
}): Promise<{ campaign: Campaign; nome: string; pessoas: number }[]> {
  if (!campanhas.length) throw new Error("Nenhuma campanha para criar.");
  // Arquivos primeiro: se algum não cabe, nada é criado.
  const metas = campanhas.map((c) => comArquivos(c, anexos));

  // Público: uma campanha com planilha usa a planilha inteira; o resto separa um lote por campanha.
  let lotes: { id: string; leads: number }[];
  if (publico.origem === "planilha" && campanhas.length === 1) {
    const p = planilhas.find((x) => x.id === publico.planilhaId);
    if (!p) throw new Error("Escolha a planilha.");
    lotes = [{ id: p.id, leads: p.leads }];
  } else {
    const origem = publico.origem === "tag" ? { tipo: "tag", tag: publico.tag } : { tipo: "planilha", importId: publico.planilhaId };
    const nomeBase = publico.origem === "tag" ? `Vex · ${publico.tag}` : `Vex · ${planilhas.find((x) => x.id === publico.planilhaId)?.nome || "planilha"}`;
    const r = await postar<{ planilhas?: { id: string; nome: string; leads: number }[] }>(
      getIdToken,
      "/api/leads/lotes",
      { clientId, origem, tamanho: Math.max(1, Math.floor(porCampanha)), quantidade: campanhas.length, nomeBase },
      "Não consegui separar as pessoas para as campanhas."
    );
    lotes = (r.planilhas || []).map((p) => ({ id: p.id, leads: Number(p.leads) || 0 }));
    if (lotes.length < campanhas.length) {
      throw new Error(`Só deu para separar ${lotes.length} grupo(s) para ${campanhas.length} campanhas. Diminua as pessoas por campanha.`);
    }
  }

  const dia = new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const criadas: { campaign: Campaign; nome: string; pessoas: number }[] = [];
  for (let i = 0; i < campanhas.length; i += 1) {
    const c = campanhas[i];
    const nome = `Vex${c.rotulo ? ` ${c.rotulo}` : ""} · ${c.nome} · ${dia}`.slice(0, 120);
    const campaign = await createCampaign({
      clientId,
      name: nome,
      importId: lotes[i].id,
      mode: "disparo",
      limitPerRun: 5,
      status: "draft",
      analyticsMeta: metas[i],
    });
    criadas.push({ campaign, nome, pessoas: lotes[i].leads });
  }
  return criadas;
}
