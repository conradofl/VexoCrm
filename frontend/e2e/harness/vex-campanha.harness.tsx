// Harness do "Criar campanha com o Vex" (06/12/2026): o chat de verdade (VexCriador + vexApi), com o servidor de
// mentira respondendo /api/** pelo Playwright. Empresa, tags, planilhas, arquivos e textos fictícios.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "@/index.css";
import { VexCampaignButton, VexCriador } from "@/components/campaigns/vex/VexCriador";
import { conversar, criarRascunhosVex } from "@/components/campaigns/vex/vexApi";
import { fetchApi } from "@/lib/api";
import type { Campaign, CreateCampaignPayload } from "@/hooks/useCampanhas";

const TAGS = [
  { nome: "Clientes antigos", leads: 412 },
  { nome: "Pediram orçamento", leads: 138 },
];
const PLANILHAS = [{ id: "p1", nome: "Feira de novembro", leads: 220 }];
const CHIPS = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Chip Ana" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Chip Bruno" },
];
const getIdToken = async () => "token-harness";
async function criarCampanha(payload: CreateCampaignPayload): Promise<Campaign> {
  const res = await fetchApi("/api/campaigns", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return (await res.json()).item as Campaign;
}

function App() {
  const [aberto, setAberto] = useState(true);
  const [aberta, setAberta] = useState<string | null>(null);
  return (
    <div className="min-h-screen bg-background p-3 sm:p-6">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-4">
        <h1 className="flex-1 text-xl font-bold">Campanhas</h1>
        <VexCampaignButton onClick={() => setAberto(true)} />
      </div>
      {aberta && <p data-testid="jornada-aberta" className="mt-4 text-sm">Jornada aberta: {aberta}</p>}
      <VexCriador
        open={aberto}
        onOpenChange={setAberto}
        tags={TAGS}
        planilhas={PLANILHAS}
        chips={CHIPS}
        onConversar={(mensagens, anexos) => conversar({ getIdToken, clientId: "loja-exemplo", mensagens, anexos })}
        onCriar={async ({ campanhas, anexos, publico, porCampanha }) =>
          (await criarRascunhosVex({ getIdToken, clientId: "loja-exemplo", campanhas, anexos, publico, porCampanha, planilhas: PLANILHAS, createCampaign: criarCampanha })).map((c) => ({
            id: c.campaign.id,
            nome: c.nome,
            pessoas: c.pessoas,
          }))
        }
        onAbrirNaJornada={(id) => {
          setAberto(false);
          setAberta(id);
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
