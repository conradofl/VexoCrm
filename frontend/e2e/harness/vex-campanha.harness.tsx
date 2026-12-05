// Harness de desenho do "Criar campanha com o Vex" (05/12/2026), para o Conrado aprovar antes do código de verdade.
// ?tela=topo mostra o topo de Campanhas com o botão novo; ?passo=0..3 abre o assistente num passo; ?passo=pronto
// mostra o rascunho montado. ?tela=fluxo é a fase 1 de verdade: sem materiais, e o "Montar rascunho" chama as rotas
// reais pelo vexApi (o teste responde /api/**). Empresa, tags e textos fictícios.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "@/index.css";
import { Megaphone, History } from "lucide-react";
import { VexCampaignButton, VexCampaignWizard, type VexPedido, type VexRascunho } from "@/components/campaigns/vex/VexCampaignWizard";
import { montarRascunhoVex } from "@/components/campaigns/vex/vexApi";
import { fetchApi } from "@/lib/api";
import type { Campaign, CreateCampaignPayload } from "@/hooks/useCampanhas";

const q = new URLSearchParams(location.search);
const tela = q.get("tela");
const passoQ = q.get("passo");

const TAGS = [
  { nome: "Clientes antigos", leads: 412 },
  { nome: "Pediram orçamento", leads: 138 },
  { nome: "Lojistas", leads: 96 },
];
const PLANILHAS = [{ id: "p1", nome: "Feira de novembro", leads: 220 }];

const PEDIDO: Partial<VexPedido> = {
  oferta: "Fitas de LED para loja e casa. Esta semana 15% de desconto e frete grátis acima de R$ 300.",
  link: "https://lojaexemplo.com.br/led",
  materiais: [
    { tipo: "imagem", nome: "vitrine-led.jpg", tamanho: 1_400_000 },
    { tipo: "audio", nome: "recado-do-dono.ogg", tamanho: 380_000 },
  ],
  publico: { origem: "tag", tag: "Clientes antigos", quantidade: 50 },
  formato: "conversa",
};
const RASCUNHO: VexRascunho = {
  id: "r1",
  nome: "Vex · LED 15% · 05/12",
  abertura: "Oi, tudo bem? Chegou uma novidade aqui na loja que acho que você vai gostar 😊",
  variacoes: 11,
  depoisDaResposta: [
    "Estamos com 15% de desconto nas fitas de LED esta semana, e o frete é grátis acima de R$ 300.",
    "[foto: vitrine-led.jpg]",
    "[áudio: recado-do-dono.ogg]",
    "Dá uma olhada aqui: https://lojaexemplo.com.br/led",
  ],
  pessoas: 50,
};

const getIdToken = async () => "token-harness";
async function criarCampanha(payload: CreateCampaignPayload): Promise<Campaign> {
  const res = await fetchApi("/api/campaigns", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const j = await res.json();
  return j.item as Campaign;
}

function Fluxo() {
  const [aberto, setAberto] = useState(true);
  const [aberta, setAberta] = useState<string | null>(null);
  return (
    <div className="min-h-screen bg-background p-3 sm:p-6">
      <VexCampaignButton onClick={() => setAberto(true)} />
      {aberta && <p data-testid="jornada-aberta" className="mt-4 text-sm">Jornada aberta: {aberta}</p>}
      <VexCampaignWizard
        open={aberto}
        onOpenChange={setAberto}
        comMateriais={false}
        tags={TAGS}
        planilhas={PLANILHAS}
        onMontar={async (pedido) => (await montarRascunhoVex({ getIdToken, clientId: "loja-exemplo", pedido, planilhas: PLANILHAS, createCampaign: criarCampanha })).rascunho}
        onAbrirNaJornada={(id) => { setAberto(false); setAberta(id); }}
      />
    </div>
  );
}

function App() {
  const [aberto, setAberto] = useState(tela !== "topo");
  const passo = passoQ === "pronto" ? 3 : Number(passoQ || 0);
  return (
    <div className="min-h-screen bg-background p-3 sm:p-6">
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold sm:text-2xl">Campanhas</h1>
            <p className="text-sm text-muted-foreground">Monte, acompanhe e dispare as campanhas da empresa.</p>
          </div>
          <VexCampaignButton onClick={() => setAberto(true)} />
        </div>
        <div className="mt-5 flex w-full gap-1 rounded-xl border border-border bg-muted/30 p-1">
          <span className="flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-xs font-semibold shadow dark:bg-slate-700"><Megaphone className="h-3.5 w-3.5" />Novo Disparo</span>
          <span className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-500"><History className="h-3.5 w-3.5" />Campanhas</span>
        </div>
      </div>
      <VexCampaignWizard
        open={aberto}
        onOpenChange={setAberto}
        tags={TAGS}
        planilhas={PLANILHAS}
        onMontar={async () => RASCUNHO}
        onAbrirNaJornada={() => setAberto(false)}
        inicial={{ passo, pedido: passo === 0 && passoQ !== "cheio" ? { oferta: PEDIDO.oferta, link: PEDIDO.link } : PEDIDO, rascunho: passoQ === "pronto" ? RASCUNHO : null }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(tela === "fluxo" ? <Fluxo /> : <App />);
