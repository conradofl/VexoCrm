// Harness do redesenho de Campanhas para abrir em Chromium de verdade.
// ?tela=criar  → a Jornada (JourneyBuilder) com os painéis REAIS do formulário (SchedulingStep por partes e
//               MessageSequenceStep de um passo), estado local no lugar do LeadImports.
// ?tela=gerenciar → CampaignHub com os hooks reais; o servidor é de mentira (o teste responde /api/**).
// Dados fictícios (nenhum lead real).
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import { JourneyBuilder } from "@/pages/LeadImports/JourneyBuilder";
import { SchedulingStep } from "@/pages/LeadImports/SchedulingStep";
import { MessageSequenceStep } from "@/pages/LeadImports/MessageSequenceStep";
import { CampaignHub } from "@/pages/LeadImports/CampaignHub";
import { createCampaignStep } from "@/lib/leadImports/spreadsheet";
import { makeOptionId, setOptionRoute, setReplyTimeout } from "@/lib/journey";
import type { CampaignSequenceStep } from "@/hooks/useCampanhas";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const nada = () => {};
const tela = new URLSearchParams(window.location.search).get("tela") || "criar";

type Passo = CampaignSequenceStep & { buttons?: { displayText: string; type: "url" | "reply"; url?: string; replyText?: string; id?: string }[] };

// ?tela=ramos: a jornada do protótipo B (1 Sim, 2 Não, 3 Mais tarde, e quem escreve outra coisa).
function passosComRamos(): Passo[] {
  let abertura: Passo = {
    ...createCampaignStep("text", 1),
    id: "s1",
    text: "Oi, {{primeiro_nome}}, tudo bem? Aqui é do escritório Exemplo Advogados. Quer que a gente confira o seu caso?",
    textVariants: Array.from({ length: 12 }, (_, i) => `variação ${i + 1}`),
    buttons: [
      { displayText: "Sim", type: "reply", replyText: "Sim", id: "o1" },
      { displayText: "Não", type: "reply", replyText: "Não", id: "o2" },
      { displayText: "Mais tarde", type: "reply", replyText: "Mais tarde", id: "o3" },
    ],
  };
  abertura = setOptionRoute(abertura, 0, { goTo: "s2" });
  abertura = setOptionRoute(abertura, 1, { end: "close" });
  abertura = setOptionRoute(abertura, 2, { goTo: "s4" });
  abertura = setReplyTimeout(abertura, { days: 3, route: { goTo: "s5" } });
  return [
    abertura,
    { ...createCampaignStep("text", 2), id: "s2", triggerMode: "after_reply", text: "Que bom, {{primeiro_nome}}! Para conferir, só preciso do seu órgão e do ano em que entrou.", then: "handoff" },
    { ...createCampaignStep("link", 3), id: "s3", triggerMode: "with_previous", linkUrl: "https://exemplo.com/agenda", text: "Agenda da Dra. Exemplo" },
    { ...createCampaignStep("audio", 4), id: "s3a", triggerMode: "with_previous", audio: { name: "recado-da-doutora.opus", type: "audio/ogg", size: 48213, dataUrl: "data:audio/ogg;base64,T2dnUwACAAAAAAAAAAA=" } },
    { ...createCampaignStep("text", 4), id: "s4", triggerMode: "after_reply", text: "Sem problema! Te procuro na semana que vem.", then: "close" },
    { ...createCampaignStep("text", 5), id: "s5", triggerMode: "after_reply", text: "{{primeiro_nome}}, conseguiu ver minha mensagem sobre o terço de férias?", then: "close" },
  ];
}

function Criar() {
  const ramos = tela === "ramos";
  const [steps, setSteps] = useState<Passo[]>(ramos ? passosComRamos() : [
    {
      ...createCampaignStep("text", 1),
      id: "s1",
      text: "Oi, {{primeiro_nome}}, tudo bem? Aqui é do escritório Exemplo Advogados.\n\nServidores públicos que tiraram férias nos últimos 5 anos podem ter direito à diferença do terço de férias. Quer que a gente confira o seu caso?",
      textVariants: Array.from({ length: 12 }, (_, i) => `variação ${i + 1}`),
      buttons: [
        { displayText: "Sim, quero saber", type: "reply", replyText: "Sim, quero saber" },
        { displayText: "Não tenho interesse", type: "reply", replyText: "Não tenho interesse" },
      ],
    },
    { ...createCampaignStep("text", 2), id: "s2", triggerMode: "after_reply", text: "Que bom, {{primeiro_nome}}! Para conferir, só preciso do seu órgão e do ano em que entrou." },
  ]);
  const [dispatchOptions, setDispatchOptions] = useState<any>({ evolutionInstanceId: "chip-1", dispatchChipIds: ["chip-1"], minWaitSeconds: 180, maxWaitSeconds: 480, handoffEnabled: false });
  const [replyAgent, setReplyAgent] = useState<"passos" | "campanha" | "atendimento">("campanha");
  const [trigger, setTrigger] = useState<"manual" | "scheduled" | "draft">("manual");
  const update = (id: string, patch: Partial<Passo>) => setSteps((cur) => cur.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const sched: any = {
    evolutionInstanceOptions: [
      { id: "chip-1", name: "Atendimento Exemplo", chipState: "cold" },
      { id: "chip-2", name: "Comercial 3", chipState: "warm" },
    ],
    dispatchOptions, setDispatchOptions,
    newTriggerType: trigger, setNewTriggerType: setTrigger, newScheduledAt: "", setNewScheduledAt: nada,
    batchingEnabled: false, setBatchingEnabled: nada, batchSize: "50", setBatchSize: nada, batchIntervalHours: "2", setBatchIntervalHours: nada,
    batchMaxPerDay: "", setBatchMaxPerDay: nada,
    isRecurring: false, setIsRecurring: nada, recurrencePattern: "monthly", setRecurrencePattern: nada,
    recurrenceDayOfMonth: 5, setRecurrenceDayOfMonth: nada, recurrenceDayOfWeek: 1, setRecurrenceDayOfWeek: nada,
    recurrenceTime: "09:00", setRecurrenceTime: nada, recurrenceEndType: null, setRecurrenceEndType: nada,
    recurrenceEndsOn: "", setRecurrenceEndsOn: nada, recurrenceMaxOccurrences: 12, setRecurrenceMaxOccurrences: nada,
    recurrenceNoEndConfirmed: false, setRecurrenceNoEndConfirmed: nada, recurrenceOverrunConfirmed: false, setRecurrenceOverrunConfirmed: nada,
    recurrencePreviewInput: null, replyAgent, setReplyAgent, campaignAgentPrompt: "", setCampaignAgentPrompt: nada,
    passosAposResposta: steps.filter((s) => s.triggerMode === "after_reply").length,
    multiAgendaEnabled: false, setMultiAgendaEnabled: nada, consultants: [], consultantsError: null, loadingConsultants: false,
    onRetryConsultants: nada, updateConsultant: {}, deleteConsultant: {}, activeClientId: "advocacia-exemplo",
    newConsultantName: "", setNewConsultantName: nada, newConsultantLink: "", setNewConsultantLink: nada, onCreateConsultant: nada, createConsultant: {},
    onSubmit: nada, onDispatchNow: nada, onSaveAndDispatchNow: nada, alreadyReceivedCount: 0, isWithoutSource: false,
    isSubmitting: false, editingCampaignId: null, onCancelEdit: nada, onNovaCampanha: nada, totalLeads: 2479,
  };
  return (
    <main className="p-3 sm:p-6">
      <JourneyBuilder
        campaignName="Terço de férias · Servidor Público 4"
        totalLeads={2479}
        hasSource
        sourceLabel="Relatório Integra.xls"
        steps={steps}
        live={
          ramos && new URLSearchParams(window.location.search).get("aovivo")
            ? {
                campaignId: "camp-ramos",
                enviadosPorPasso: { s1: 58, s2: 6, s3: 6, s4: 3, s5: 12 },
                esperando: 38,
                conversando: 2,
                comLembreteMarcado: 38,
                porRamo: { Sim: 6, "Não": 2, "Mais tarde": 3, "Sem resposta": 12 },
                porFim: { sem_interesse: 2 },
                total: 63,
                atualizadoEm: new Date().toISOString(),
              }
            : null
        }
        chipNames={["Atendimento Exemplo"]}
        dailyQuota={50}
        minWaitSeconds={180}
        maxWaitSeconds={480}
        batchingEnabled={false}
        batchSize={50}
        multiAgendaEnabled={false}
        replyAgent={replyAgent}
        handoffEnabled={ramos}
        handoffChipNames={ramos ? ["Comercial 3"] : []}
        triggerType={trigger}
        scheduledLabel={null}
        isRecurring={false}
        editingName={null}
        onAddStep={(type) => setSteps((cur) => [...cur, { ...createCampaignStep(type, cur.length + 1) }])}
        renderPanel={(node) => {
          if (node.kind === "publico") return <p data-testid="painel-publico">Base Relatório Integra.xls · 2.479 pessoas (no sistema, aqui fica o formulário de base).</p>;
          if (node.kind === "passo")
            return (
              <MessageSequenceStep
                onlyStepId={node.stepId}
                sequenceImageInputRef={{ current: null }}
                onSequenceImageChange={nada}
                campaignSequence={steps}
                updateCampaignStep={update}
                moveCampaignStep={nada}
                removeCampaignStep={(id) => setSteps((cur) => cur.filter((s) => s.id !== id))}
                addCampaignStep={nada}
                onSelectImageStep={nada}
                isGeneratingVariants={false}
                onGenerateVariants={nada}
                variantCount={12}
                onVariantCountChange={nada}
                suggestedVariantCount={12}
                dailyQuota={50}
                minVariantCount={2}
                maxVariantCount={30}
                onAddStepButton={nada}
                onRemoveStepButton={nada}
                onUpdateStepButton={nada}
                onSetOptionRoute={(id, i, r) => setSteps((cur) => cur.map((s) => (s.id === id ? setOptionRoute(s, i, r) : s)))}
                onCreateBranchStep={(id, i) =>
                  setSteps((cur) => {
                    const nova = { ...createCampaignStep("text", cur.length + 1, { triggerMode: "after_reply" }) };
                    return [...cur.map((s) => (s.id === id ? setOptionRoute(s, i, { goTo: nova.id }) : s)), nova];
                  })
                }
                onSetReplyTimeout={(id, t) => setSteps((cur) => cur.map((s) => (s.id === id ? setReplyTimeout(s, t) : s)))}
                onApplyYesNo={(id) =>
                  setSteps((cur) => {
                    const nova = { ...createCampaignStep("text", cur.length + 1, { triggerMode: "after_reply" }) };
                    return [
                      ...cur.map((s) => {
                        if (s.id !== id) return s;
                        let n: Passo = { ...s, buttons: [{ displayText: "Sim", type: "reply", id: makeOptionId() }, { displayText: "Não", type: "reply", id: makeOptionId() }] };
                        n = setOptionRoute(n, 0, { goTo: nova.id });
                        return setOptionRoute(n, 1, { end: "close" });
                      }),
                      nova,
                    ];
                  })
                }
              />
            );
          const secs = { ritmo: ["ritmo", "lotes", "agenda"], resposta: ["resposta"], bastao: ["bastao"], inicio: ["momento", "salvar"] } as const;
          return <SchedulingStep {...sched} sections={[...secs[node.kind]]} />;
        }}
      />
    </main>
  );
}

function Gerenciar() {
  const campaigns: any[] = [
    { id: "camp-t3", name: "Terço de férias · Servidor Público 3" },
    { id: "camp-inss", name: "Revisão de aposentadoria · INSS" },
  ];
  return (
    <main className="p-3 sm:p-6">
      <CampaignHub
        clientId="advocacia-exemplo"
        campaigns={campaigns}
        evolutionInstanceOptions={[{ id: "chip-1", name: "Atendimento Exemplo" }, { id: "chip-2", name: "Comercial 3" }]}
        onNewCampaign={nada}
        onEdit={(c) => ((window as any).__acao = `editar:${c.id}`)}
        onDuplicate={(c) => ((window as any).__acao = `duplicar:${c.id}`)}
        onDelete={nada}
        onStateAction={(c, a) => {
          (window as any).__acao = `${a}:${c.id}`;
        }}
        onChipChange={nada}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>{tela === "gerenciar" ? <Gerenciar /> : <Criar />}</QueryClientProvider>
);
