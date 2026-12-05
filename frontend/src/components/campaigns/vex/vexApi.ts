// "Criar campanha com o Vex": o caminho do rascunho (05/12/2026). Três chamadas, todas pelas rotas de sempre:
//   1. público por tag: separa um lote no Banco (POST /api/leads/lotes), que vira uma planilha da empresa;
//   2. o Vex escreve a campanha (POST /api/campaigns/vex/textos), sem gravar nada;
//   3. a tela cria o rascunho (POST /api/campaigns com status "draft"), com as mesmas travas de um rascunho feito à mão.
// Nada dispara: quem dispara é a pessoa, na Jornada.
import { fetchApi } from "@/lib/api";
import type { CreateCampaignPayload, Campaign, CampaignAnalyticsMeta } from "@/hooks/useCampanhas";
import type { VexPedido, VexRascunho } from "./VexCampaignWizard";

type Token = () => Promise<string | null>;

async function lerErro(res: Response, padrao: string) {
  try {
    const j = await res.json();
    return j?.error?.message || j?.message || padrao;
  } catch {
    return padrao;
  }
}

async function chamar<T>(getIdToken: Token, caminho: string, corpo: unknown, padrao: string): Promise<T> {
  const token = await getIdToken();
  if (!token) throw new Error("Sua sessão expirou. Entre de novo.");
  const res = await fetchApi(caminho, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(corpo),
    timeoutMs: 120_000,
  });
  if (!res.ok) throw new Error(await lerErro(res, padrao));
  return (await res.json().catch(() => ({}))) as T;
}

/** Só registra uso (abriu, criou, desistiu). Falha aqui nunca atrapalha a pessoa. */
export function registrarEventoVex(getIdToken: Token, clientId: string, evento: "aberto" | "rascunho_criado" | "desistiu", campanhaId?: string) {
  void chamar(getIdToken, "/api/campaigns/vex/evento", { clientId, evento, campanhaId }, "").catch(() => {});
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

interface TextosVex {
  analyticsMeta: CampaignAnalyticsMeta;
  abertura: string;
  variacoes: number;
  porta: string[];
  link: string | null;
}

export async function montarRascunhoVex({
  getIdToken,
  clientId,
  pedido,
  planilhas,
  createCampaign,
}: {
  getIdToken: Token;
  clientId: string;
  pedido: VexPedido;
  planilhas: { id: string; nome: string; leads: number }[];
  createCampaign: (payload: CreateCampaignPayload) => Promise<Campaign>;
}): Promise<{ campaign: Campaign; rascunho: VexRascunho }> {
  const pub = pedido.publico;
  if (!pub) throw new Error("Escolha o público.");

  // 1. Público
  let importId: string;
  let pessoas: number;
  let publicoTexto: string;
  if (pub.origem === "tag") {
    const lote = await chamar<{ planilhas?: { id: string; nome: string; leads: number }[] }>(
      getIdToken,
      "/api/leads/lotes",
      { clientId, origem: { tipo: "tag", tag: pub.tag }, tamanho: pub.quantidade, quantidade: 1, nomeBase: `Vex · ${pub.tag}` },
      "Não consegui separar as pessoas dessa tag."
    );
    const planilha = lote.planilhas?.[0];
    if (!planilha?.id) throw new Error(`A tag "${pub.tag}" não tem pessoas disponíveis agora.`);
    importId = planilha.id;
    pessoas = Number(planilha.leads) || pub.quantidade;
    publicoTexto = `pessoas da tag "${pub.tag}"`;
  } else {
    const planilha = planilhas.find((p) => p.id === pub.planilhaId);
    if (!planilha) throw new Error("Escolha a planilha.");
    importId = planilha.id;
    pessoas = planilha.leads;
    publicoTexto = `planilha "${planilha.nome}"`;
  }

  // 2. Textos
  const { item } = await chamar<{ item: TextosVex }>(
    getIdToken,
    "/api/campaigns/vex/textos",
    { clientId, oferta: pedido.oferta, link: pedido.link || null, formato: pedido.formato, publico: publicoTexto },
    "O Vex não conseguiu escrever agora. Tente de novo."
  );

  // 3. Rascunho
  const dia = new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const assunto = pedido.oferta.trim().split(/[.!?\n]/)[0].slice(0, 40).trim();
  const nome = `Vex · ${assunto} · ${dia}`;
  const campaign = await createCampaign({
    clientId,
    name: nome,
    importId,
    mode: "disparo",
    limitPerRun: 5,
    status: "draft",
    analyticsMeta: item.analyticsMeta,
  });

  return {
    campaign,
    rascunho: {
      id: campaign.id,
      nome,
      abertura: item.abertura,
      variacoes: item.variacoes,
      depoisDaResposta: [...item.porta, ...(item.link ? [item.link] : [])],
      pessoas,
    },
  };
}
