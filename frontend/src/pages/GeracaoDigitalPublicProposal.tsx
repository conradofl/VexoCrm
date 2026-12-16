import { useState, useEffect, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { toast } from "@/components/ui/use-toast";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { API_BASE_URL, fetchApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  FileText,
  CheckCircle,
  PenTool,
  Clock,
  Briefcase,
  DollarSign,
  Zap,
  Info,
  ExternalLink,
  Check,
  X,
  Share2,
  Lock,
  ChevronDown,
  Sparkles,
  Building2,
} from "lucide-react";
import { validarCnpjMatematico } from "@/lib/geracaoDigital/contractMerge";
import {
  apagarRascunho, CAMPOS_ACEITE, lerRascunho, salvarRascunho, validarAceite,
  type CampoAceite, type ErrosAceite,
} from "@/lib/geracaoDigital/aceiteProposta";
import { Badge } from "@/components/ui/badge";
import {
  type ProposalPaymentTerms,
  termAplicaA,
  APLICA_A_LABELS,
  computePaymentBreakdown,
  SETUP_LABEL,
  SETUP_JUSTIFICATION
} from "@/lib/geracaoDigital/paymentTerms";
import { calculateProposalValues } from "@/lib/geracaoDigital/proposalCalculator";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/contexts/AuthContext";
import { ShareProposalDialog } from "@/pages/GeracaoDigitalProposals/ShareProposalDialog";

interface ProposalItem {
  product_id?: string | null;
  descricao: string;
  categoria: "gd" | "vexo";
  valor: number;
  /** "mensal" | "unico" | "pontual" — usar isCobrancaUnica, nunca comparar string. */
  recorrencia: string;
  periodo?: string | null;
  meses?: number | null;
  total_periodo?: number | null;
  valor_tabela?: number | null;
}

interface Proposal {
  id: string;
  prospect_name: string;
  itens: ProposalItem[];
  valor_total: number;
  valor_vp?: number | null;
  valor_setup: number;
  valor_recorrente: number;
  condicoes: string;
  status: "rascunho" | "enviada" | "aceita" | "recusada";
  payment_link?: string;
  assinatura?: string;
  signer_name?: string;
  signed_at?: string;
  signer_ip?: string;
  created_at?: string;
  cobrar_setup?: boolean;
  valor_setup_vexo?: number | null;
  condicoes_pagamento?: ProposalPaymentTerms | null;
  periodo_plano?: string | null;
  validade_ate?: string | null;
  valor_apos_validade?: number | null;
  observacao_validade?: string | null;
  meio_pagamento?: { setup?: string | string[]; mensalidade?: string | string[] } | null;
  carencia_dias?: number | null;
  package_vexo_id?: string | null;
  assinatura_metodo?: string | null;
  package_id?: string | null;
  packages?: any[];
  owner_company?: string | null;
  desconto_setup_pct?: number | null;
  desconto_mensal_pct?: number | null;
  descontos_por_periodo?: Record<string, any> | string | null;
  vp_percent?: number | null;
  esconder_valores?: boolean | null;
  condicoes_especiais?: string | null;
}

export function isVexoProposal(prop: Proposal | null | undefined): boolean {
  if (!prop) return false;
  if (prop.owner_company === "vexo") return true;
  if (prop.owner_company === "geracao_digital" || prop.owner_company === "gd") return false;
  if (Boolean(prop.package_vexo_id)) return true;
  return false;
}

const PERIODO_LABELS: Record<string, string> = {
  mensal: "Mensal",
  trimestral: "Trimestral",
  semestral: "Semestral",
  anual: "Anual",
};

import { resolveTermNomeExibicao } from "@/lib/geracaoDigital/formasPagamento";
import {
  baseCobrancaMensal,
  condicoesVisiveis,
  destaqueMensalidade,
  meiosDaTrilha,
  primeiroVencimento,
  textoPrimeiroVencimento,
} from "@/lib/geracaoDigital/publicPaymentView";
export { resolveTermNomeExibicao };

function ErroCampo({ campo, erros }: { campo: CampoAceite; erros: ErrosAceite }) {
  if (!erros[campo]) return null;
  return (
    <p id={`aceite-${campo}-erro`} role="alert" className="text-[11px] font-semibold text-red-400 leading-snug [overflow-wrap:anywhere]">
      {erros[campo]}
    </p>
  );
}

export default function GeracaoDigitalPublicProposal() {
  const { id } = useParams<{ id: string }>();
  // ?embed=1: a proposta está dentro do preview da tela interna. Esconde as
  // ações do vendedor para o preview mostrar exatamente o que o cliente vê.
  const embed = new URLSearchParams(window.location.search).get("embed") === "1";
  // ?previa=1: link para a equipe conferir a proposta como o cliente vê, sem poder
  // trocar o plano nem registrar o aceite (que gera contrato e avisa a diretoria).
  const previa = new URLSearchParams(window.location.search).get("previa") === "1";
  const navigate = useNavigate();
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [chosenTermId, setChosenTermId] = useState<string | null>(null);

  // Signature state
  // null = ainda não mexeu: acompanha o responsável legal. Mexeu, vale o que está escrito, inclusive vazio.
  const [assinante, setAssinante] = useState<string | null>(null);
  const [signMethod, setSignMethod] = useState<'desenho' | 'digitado'>('desenho');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [desenhou, setDesenhou] = useState(false);
  const [isSubmittingSign, setIsSubmittingSign] = useState<boolean>(false);

  // Dados cadastrais da empresa para emissão do contrato
  const [razaoSocial, setRazaoSocial] = useState<string>("");
  const [cnpj, setCnpj] = useState<string>("");
  const [responsavelNome, setResponsavelNome] = useState<string>("");
  const signerName = assinante ?? responsavelNome;
  const [responsavelCpf, setResponsavelCpf] = useState<string>("");
  const [telefone, setTelefone] = useState<string>("");
  const [emailContratante, setEmailContratante] = useState<string>("");
  const [emailAgendaGoogle, setEmailAgendaGoogle] = useState<string>("");
  const [cep, setCep] = useState<string>("");
  const [logradouro, setLogradouro] = useState<string>("");
  const [numero, setNumero] = useState<string>("");
  const [complemento, setComplemento] = useState<string>("");
  const [bairro, setBairro] = useState<string>("");
  const [cidade, setCidade] = useState<string>("");
  const [uf, setUf] = useState<string>("");

  // Erros do aceite: os daqui somem enquanto a pessoa corrige; os do servidor, na próxima tentativa.
  const [tentouAceitar, setTentouAceitar] = useState(false);
  const [errosServidor, setErrosServidor] = useState<ErrosAceite>({});
  const [erroAceite, setErroAceite] = useState<string | null>(null);
  const [recusadaPorValidade, setRecusadaPorValidade] = useState(false);
  const dadosAceite = {
    razao_social: razaoSocial,
    cnpj,
    telefone,
    responsavel_nome: responsavelNome,
    email_contratante: emailContratante,
    email_agenda_google: emailAgendaGoogle,
    signer_name: signerName,
    assinatura_feita: signMethod === "digitado" || desenhou,
  };
  const errosAceite: ErrosAceite = tentouAceitar ? { ...errosServidor, ...validarAceite(dadosAceite) } : {};
  const marcaErro = (campo: CampoAceite) => ({
    id: `aceite-${campo}`,
    "aria-invalid": Boolean(errosAceite[campo]),
    "aria-describedby": errosAceite[campo] ? `aceite-${campo}-erro` : undefined,
  });

  const { isAuthenticated, clientId, getIdToken } = useAuth();
  const [showShare, setShowShare] = useState<boolean>(false);

  useEffect(() => {
    if (id) {
      loadPublicProposal();
    }
  }, [id]);

  // Salvamento automático do cadastro, só neste navegador (ver aceiteProposta.ts). Assinatura não entra.
  const rascunhoLido = useRef(false);
  const [salvoAqui, setSalvoAqui] = useState(false);
  const [recuperado, setRecuperado] = useState(false);
  const camposRascunho: Record<string, [string, (v: string) => void]> = {
    razaoSocial: [razaoSocial, setRazaoSocial], cnpj: [cnpj, setCnpj], telefone: [telefone, setTelefone],
    responsavelNome: [responsavelNome, setResponsavelNome], responsavelCpf: [responsavelCpf, setResponsavelCpf],
    emailContratante: [emailContratante, setEmailContratante], emailAgendaGoogle: [emailAgendaGoogle, setEmailAgendaGoogle],
    cep: [cep, setCep], logradouro: [logradouro, setLogradouro], numero: [numero, setNumero], complemento: [complemento, setComplemento],
    bairro: [bairro, setBairro], cidade: [cidade, setCidade], uf: [uf, setUf],
  };
  const dadosRascunho = Object.fromEntries(Object.entries(camposRascunho).map(([k, [v]]) => [k, v]));
  const retratoRascunho = JSON.stringify(dadosRascunho);

  useEffect(() => {
    if (!id || previa || embed || rascunhoLido.current) return;
    const salvo = lerRascunho(id);
    if (salvo) {
      for (const [campo, [, definir]] of Object.entries(camposRascunho)) if (salvo[campo]) definir(salvo[campo]);
      setRecuperado(true);
    }
    rascunhoLido.current = true;
  }, [id]);

  useEffect(() => {
    if (!id || !rascunhoLido.current || !proposal) return;
    if (proposal.status === "aceita") {
      apagarRascunho(id);
      setSalvoAqui(false);
      return;
    }
    // Só a razão social que já vem da proposta não é digitação: não guarda nem mostra "salvo".
    const digitou = Object.entries(dadosRascunho).some(([k, v]) => v.trim() && !(k === "razaoSocial" && v === proposal.prospect_name));
    if (digitou) setSalvoAqui(salvarRascunho(id, dadosRascunho));
    else {
      apagarRascunho(id);
      setSalvoAqui(false);
    }
  }, [id, proposal?.status, proposal?.prospect_name, retratoRascunho]);

  const limparCadastro = () => {
    if (!id || !window.confirm("Apagar os dados digitados neste aparelho?")) return;
    for (const [, definir] of Object.values(camposRascunho)) definir("");
    setRazaoSocial(proposal?.prospect_name || "");
    setAssinante(null);
    setTentouAceitar(false);
    setErroAceite(null);
    setRecuperado(false);
    apagarRascunho(id);
  };

  useEffect(() => {
    if (proposal?.prospect_name && !razaoSocial) {
      setRazaoSocial(proposal.prospect_name);
    }
  }, [proposal?.prospect_name]);

  const handleCepChange = async (val: string) => {
    setCep(val);
    const clean = val.replace(/\D/g, "");
    if (clean.length === 8) {
      try {
        const resp = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
        const cepData = await resp.json();
        if (!cepData.erro) {
          if (cepData.logradouro) setLogradouro(cepData.logradouro);
          if (cepData.bairro) setBairro(cepData.bairro);
          if (cepData.localidade) setCidade(cepData.localidade);
          if (cepData.uf) setUf(cepData.uf);
        }
      } catch (_) {}
    }
  };

  useEffect(() => {
    if (!id || !supabase) return;

    const channel = supabase
      .channel(`public_proposal_${id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "gd_proposals",
          filter: `id=eq.${id}`
        },
        (payload: any) => {
          if (payload.new) {
            setProposal((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                ...payload.new,
                itens: Array.isArray(payload.new.itens) ? payload.new.itens : prev.itens,
                condicoes_pagamento: payload.new.condicoes_pagamento !== undefined
                  ? payload.new.condicoes_pagamento
                  : prev.condicoes_pagamento,
                meio_pagamento: payload.new.meio_pagamento !== undefined
                  ? payload.new.meio_pagamento
                  : prev.meio_pagamento,
                status: payload.new.status || prev.status,
                assinatura: payload.new.assinatura !== undefined ? payload.new.assinatura : prev.assinatura,
                signer_name: payload.new.signer_name !== undefined ? payload.new.signer_name : prev.signer_name,
                signed_at: payload.new.signed_at !== undefined ? payload.new.signed_at : prev.signed_at,
                carencia_dias: payload.new.carencia_dias !== undefined ? payload.new.carencia_dias : prev.carencia_dias,
                pacotes_ofertados: payload.new.pacotes_ofertados !== undefined ? payload.new.pacotes_ofertados : (prev as any).pacotes_ofertados,
                owner_company: payload.new.owner_company !== undefined ? payload.new.owner_company : prev.owner_company
              };
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [id]);

  async function loadPublicProposal() {
    try {
      setIsLoading(true);
      setErrorMsg(null);
      const res = await fetchApi(`/api/gd/public/proposals/${id}`);
      if (!res.ok) {
        if (res.status === 404) {
          throw new Error("Proposta comercial não encontrada.");
        }
        throw new Error("Erro ao carregar proposta do servidor.");
      }
      const data = await res.json();
      if (data.success) {
        setProposal(data.data);
      }
    } catch (err: any) {
      console.error(err);
      setErrorMsg(err.message || "Erro desconhecido ao carregar proposta.");
    } finally {
      setIsLoading(false);
    }
  }

  const handleSelectPackage = async (packageId: string) => {
    if (!id || !proposal || proposal.status === "aceita") return;
    if (previa) {
      toast({ title: "Pré-visualização", description: "Aqui a troca de plano fica desligada." });
      return;
    }
    try {
      const res = await fetchApi(`/api/gd/public/proposals/${id}/select-package`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ package_id: packageId })
      });
      if (!res.ok) {
        throw new Error("Erro ao alterar o pacote.");
      }
      toast({
        title: "Plano Alterado",
        description: "Os valores e itens da proposta foram atualizados com sucesso."
      });
      loadPublicProposal();
    } catch (err: any) {
      console.error(err);
      toast({
        title: "Erro ao Alterar Plano",
        description: err.message || "Não foi possível selecionar o plano.",
        variant: "destructive"
      });
    }
  };

  // Canvas drawing handlers
  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.strokeStyle = "#000000"; // Always black stroke since bg is white
    ctx.lineWidth = 3;
    ctx.lineCap = "round";

    const rect = canvas.getBoundingClientRect();
    // O quadro é desenhado em 320x120 e esticado na tela: sem a escala, o traço sai longe do dedo.
    const ponto = ('touches' in e) ? e.touches[0] : e;
    const x = (ponto.clientX - rect.left) * (canvas.width / rect.width);
    const y = (ponto.clientY - rect.top) * (canvas.height / rect.height);

    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawing(true);
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    // O quadro é desenhado em 320x120 e esticado na tela: sem a escala, o traço sai longe do dedo.
    const ponto = ('touches' in e) ? e.touches[0] : e;
    const x = (ponto.clientX - rect.left) * (canvas.width / rect.width);
    const y = (ponto.clientY - rect.top) * (canvas.height / rect.height);

    ctx.lineTo(x, y);
    ctx.stroke();
    if (!desenhou) setDesenhou(true);
  };

  const stopDrawing = () => {
    setIsDrawing(false);
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setDesenhou(false);
  };

  const irParaCampo = (campo: CampoAceite) => {
    const el = document.getElementById(`aceite-${campo}`);
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    el?.focus({ preventScroll: true });
  };

  // Submit Signature/Aceite com dados cadastrais completos
  const handleSignProposal = async () => {
    if (!id || !proposal) return;
    if (previa) {
      toast({ title: "Pré-visualização", description: "O aceite fica desligado neste link." });
      return;
    }

    setTentouAceitar(true);
    setErrosServidor({});
    setErroAceite(null);
    const faltas = validarAceite(dadosAceite);
    const primeiro = CAMPOS_ACEITE.find((c) => faltas[c]);
    if (primeiro) {
      setErroAceite("Confira os campos marcados em vermelho. O que você digitou continua aqui.");
      irParaCampo(primeiro);
      return;
    }
    const nomeAssinante = signerName.trim();
    const cleanCnpj = cnpj.replace(/\D/g, "");

    let signatureValue = "";
    if (signMethod === 'desenho') {
      const canvas = canvasRef.current;
      if (canvas) {
        signatureValue = canvas.toDataURL("image/png");
      }
    } else {
      signatureValue = nomeAssinante;
    }

    try {
      setIsSubmittingSign(true);
      const body = {
        assinatura: signatureValue,
        signer_name: nomeAssinante,
        condicao_escolhida_id: chosenTermId,
        assinatura_metodo: signMethod,
        razao_social: razaoSocial.trim(),
        cnpj: cleanCnpj,
        endereco: {
          cep: cep.trim(),
          logradouro: logradouro.trim(),
          numero: numero.trim(),
          complemento: complemento.trim(),
          bairro: bairro.trim(),
          cidade: cidade.trim(),
          uf: uf.trim().toUpperCase(),
        },
        responsavel_nome: responsavelNome.trim(),
        responsavel_cpf: responsavelCpf.replace(/\D/g, "") || undefined,
        telefone: telefone.trim() || undefined,
        email_contratante: emailContratante.trim(),
        email_agenda_google: emailAgendaGoogle.trim() || undefined,
      };

      const res = await fetchApi(`/api/gd/public/proposals/${id}/assinar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const mensagem = errJson.message || "Não conseguimos registrar o aceite agora. Tente de novo em alguns minutos.";
        if (res.status === 410) setRecusadaPorValidade(true);
        if (res.status === 409) loadPublicProposal();
        const campo = CAMPOS_ACEITE.find((c) => c === errJson.campo);
        if (campo) {
          setErrosServidor({ [campo]: mensagem });
          irParaCampo(campo);
        }
        throw new Error(mensagem);
      }

      const data = await res.json();
      if (data.success) {
        apagarRascunho(id);
        toast({
          title: "Aceite Registrado com Sucesso!",
          // Sem contract_id: faltou dado na proposta e a equipe monta o contrato. Não prometer o que não saiu.
          description: data.contract_id
            ? "Obrigado! A proposta comercial foi aceita e o contrato foi gerado pelo Cartório GD."
            : "Obrigado! A proposta comercial foi aceita. Nossa equipe vai preparar o seu contrato."
        });
        loadPublicProposal();
      }
    } catch (err: any) {
      console.error(err);
      // Falha de rede chega como TypeError em inglês: traduz.
      setErroAceite(
        err instanceof TypeError
          ? "Sem conexão com o sistema. Confira a internet e tente de novo. O que você digitou continua aqui."
          : `${err.message} O que você digitou continua aqui.`
      );
    } finally {
      setIsSubmittingSign(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-white">
        <span className="animate-spin h-8 w-8 border-4 border-purple-500 border-t-transparent rounded-full" />
      </div>
    );
  }

  if (errorMsg || !proposal) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-white p-6">
        <Card className="bg-slate-900 border-slate-800 text-center max-w-md w-full p-6">
          <CardContent className="space-y-4">
            <Info className="h-12 w-12 text-red-400 mx-auto" />
            <h3 className="text-lg font-bold text-white">Link Inválido</h3>
            <p className="text-xs text-slate-400">
              {errorMsg || "A proposta procurada não existe ou está inacessível."}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Remove o módulo Vexo fantasma legado (R$ 980, sem product_id) do escopo exibido.
  const items = (Array.isArray(proposal.itens) ? proposal.itens : []).filter(
    (it) => !(!it.product_id && String(it.descricao || "").includes("Inteligência de Atendimento"))
  );
  const packages = Array.isArray(proposal.packages) ? proposal.packages : [];
  const setupVexoValue = proposal.cobrar_setup ? Number(proposal.valor_setup_vexo || 0) : 0;
  const grandTotal = Number(proposal.valor_setup || 0) + Number(proposal.valor_recorrente || 0) + setupVexoValue;
  const offeredTermsAll = Array.isArray(proposal.condicoes_pagamento?.ofertadas)
    ? proposal.condicoes_pagamento!.ofertadas
    : [];
  const chosenTerm = proposal.condicoes_pagamento?.escolhida || null;
  const validadeDate = proposal.validade_ate ? new Date(proposal.validade_ate) : null;
  const validadeExpirada = recusadaPorValidade || (validadeDate ? validadeDate.getTime() < Date.now() : false);

  // Passa os pacotes vivos (proposal.packages) para o cálculo refletir edições
  // feitas no pacote depois da criação da proposta. Sem isso, o cálculo caía no
  // valor congelado do item salvo e divergia do card do plano.
  const calc = calculateProposalValues(proposal, packages);

  const setupBaseVal = calc.setupOriginal;
  const setupFinalVal = calc.setupFinal;
  // Setup isentado na negociação: o valor segue gravado em valor_setup_vexo,
  // só não é cobrado (cobrar_setup = false). Mostrar o valor cheio riscado ao
  // lado de "Isento" deixa a concessão visível — aqui o riscado é real, ao
  // contrário do que a permuta exibia.
  const setupIsentadoVal = !proposal.cobrar_setup ? Number(proposal.valor_setup_vexo || 0) : 0;
  const setupIsento = calc.setupFinal === 0;
  // Entrada isenta: forma de entrada some da lista (senão aparecia "10x de R$ 0,00").
  const offeredTerms = condicoesVisiveis(offeredTermsAll, {
    setupIsento,
    escolhidaId: proposal.status === "aceita" ? chosenTerm?.id : chosenTermId,
  });

  const mensalBaseVal = calc.mensalidadeOriginal;
  const mensalFinalVal = calc.mensalidadeFinal;

  const MEIO_LABELS_PUB: Record<string, string> = { cartao: "Cartão", boleto: "Boleto", pix: "PIX" };
  // meio_pagamento pode ser string (legado) ou array (multi-seleção).
  const meiosAsArray = (v: string | string[] | undefined | null): string[] =>
    Array.isArray(v) ? v.filter(Boolean) : v ? [v] : [];
  const meiosPubLabel = (v: string | string[] | undefined | null): string | null => {
    const arr = meiosAsArray(v).map((m) => MEIO_LABELS_PUB[m] || m);
    return arr.length > 0 ? arr.join(" · ") : null;
  };
  // Meio de cada trilha vem das formas marcadas no editor; a coluna antiga
  // meio_pagamento só vale para proposta velha sem forma (ver publicPaymentView).
  const meioSetupArr = meiosDaTrilha(proposal, "setup", { setupIsento });
  const meioMensalArr = meiosDaTrilha(proposal, "mensalidade");
  const meioSetupPub = meiosPubLabel(meioSetupArr);
  const meioMensalPub = meiosPubLabel(meioMensalArr);

  // Resumo "Como você vai pagar" por trilha (meio + parcelamento + condição)
  const condSetupEscolhida = chosenTerm && termAplicaA(chosenTerm) === "setup" ? chosenTerm : null;
  const condMensalEscolhida = chosenTerm && termAplicaA(chosenTerm) === "mensalidade" ? chosenTerm : null;
  const pagamentoEntrada = proposal.esconder_valores
    ? (setupIsento ? "Isenta nesta proposta" : (meioSetupPub ? `no ${meioSetupPub}` : "conforme acordado"))
    : [
        condSetupEscolhida ? computePaymentBreakdown(condSetupEscolhida, setupFinalVal).linhas[0] : null,
        !condSetupEscolhida ? "à vista" : null,
        meioSetupPub ? `no ${meioSetupPub}` : null,
      ].filter(Boolean).join(" · ");
  const baseMensalEscolhida = baseCobrancaMensal(calc, condMensalEscolhida?.id);
  const pagamentoMensalidade = proposal.esconder_valores
    ? [condMensalEscolhida ? condMensalEscolhida.nome : "faturamento mensal recorrente", meioMensalPub ? `no ${meioMensalPub}` : null].filter(Boolean).join(" · ")
    : [
        condMensalEscolhida ? computePaymentBreakdown(condMensalEscolhida, baseMensalEscolhida).linhas[0] : "faturamento mensal recorrente",
        meioMensalPub ? `no ${meioMensalPub}` : null,
      ].filter(Boolean).join(" · ");
  const temResumoPagamento = !!(meioSetupPub || meioMensalPub || chosenTerm);

  // 1º vencimento: a data informada no editor vence a carência (que é "hoje + N"
  // e por isso andava a cada dia que o cliente abria a proposta).
  const vencimento = primeiroVencimento(proposal);
  const primeiraMensalidadeDate = vencimento?.data ?? null;
  const textoVencimento = vencimento ? textoPrimeiroVencimento(vencimento) : "";

  const isVexo = isVexoProposal(proposal);

  const handleReturnToSystem = () => {
    const targetUrl = isVexo 
      ? `/crm/comercial-vexo?tab=propostas&proposta=${id}`
      : `/crm/propostas-gd?proposta=${id}`;
    navigate(targetUrl);
  };

  return (
    <div className="dark min-h-screen bg-slate-950 text-white font-sans selection:bg-purple-500/35 pb-16">
      {previa && (
        <div role="status" className="sticky top-0 z-50 bg-amber-400 text-slate-950 text-center text-xs font-bold py-2 px-3">
          PRÉ-VISUALIZAÇÃO da equipe: o cliente vê exatamente isto. Aqui não dá para trocar o plano nem dar o aceite.
        </div>
      )}

      {/* Background decoration */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden z-0">
        <div className="absolute top-0 right-0 h-[400px] w-[400px] rounded-full bg-purple-600/5 blur-[100px]" />
        <div className="absolute bottom-0 left-0 h-[400px] w-[400px] rounded-full bg-pink-600/5 blur-[100px]" />
      </div>

      <header className="relative z-10 max-w-7xl mx-auto px-6 lg:px-10 py-8 flex justify-between items-center border-b border-slate-900">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 flex items-center justify-center text-white font-black text-lg">
            {isVexo ? "VX" : "GD"}
          </div>
          <div>
            <h2 className="text-base font-black text-white leading-tight">
              {isVexo ? "Vexo OS" : "Geração Digital"}
            </h2>
            <span className="text-[10px] text-slate-400 uppercase font-mono">Proposta Comercial</span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {/* Ações do vendedor logado (cliente não vê). O botão de envio pega o
              link desta proposta aberta — sem risco de pegar a proposta errada. */}
          {isAuthenticated && !embed && (
            <>
              <Button
                onClick={() => setShowShare(true)}
                className="h-9 gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
              >
                <Share2 className="h-3.5 w-3.5" />
                Enviar ao Cliente
              </Button>
              <Button
                // Leva o id de volta para a lista reabrir ESTA proposta no módulo correto.
                onClick={handleReturnToSystem}
                variant="outline"
                className="h-9 gap-1.5 border-white/15 bg-white/5 text-slate-200 hover:bg-white/10 hover:text-white text-xs font-bold"
              >
                <X className="h-3.5 w-3.5" />
                Voltar ao sistema
              </Button>
            </>
          )}
          <Badge
            className={cn(
              "text-xs font-extrabold px-3 py-1 border-none",
              proposal.status === "aceita" ? "bg-emerald-500 text-white" : "bg-purple-600 text-white animate-pulse"
            )}
          >
            {proposal.status === "aceita" ? "Fechado ✔" : "Aguardando Assinatura"}
          </Badge>
        </div>
      </header>

      {isAuthenticated && proposal && (
        <ShareProposalDialog
          open={showShare}
          onOpenChange={setShowShare}
          proposalId={proposal.id}
          prospectName={proposal.prospect_name}
          clientId={clientId}
          getIdToken={getIdToken}
        />
      )}

      <main className="relative z-10 max-w-7xl mx-auto px-6 lg:px-10 mt-10 grid gap-8 grid-cols-1 lg:grid-cols-12 items-start">

        {/* ================= COLUNA ESQUERDA (conteúdo) ================= */}
        <div className="lg:col-span-8 space-y-6">

          {/* Header compacto */}
          <div className="space-y-1.5">
            <span className="text-[10px] text-purple-400 font-mono font-bold uppercase tracking-wider">Apresentado para</span>
            <h1 className="text-3xl md:text-5xl font-black text-white leading-[1.05]">{proposal.prospect_name}</h1>
            <p className="text-xs text-slate-400 font-mono">Proposta comercial emitida em {new Date(proposal.created_at).toLocaleDateString("pt-BR")}</p>
          </div>

          {/* Validade da proposta (gatilho de urgência) — banner compacto */}
          {validadeDate && proposal.status !== "aceita" && (
            <div
              className={cn(
                "rounded-xl px-4 py-3 border backdrop-blur-xl space-y-0.5",
                validadeExpirada
                  ? "bg-red-500/10 border-red-500/30"
                  : "bg-amber-500/10 border-amber-500/25"
              )}
            >
              <div className="flex items-center gap-2">
                <Clock className={cn("h-4 w-4 shrink-0", validadeExpirada ? "text-red-400" : "text-amber-400")} />
                <span className={cn("text-sm font-black", validadeExpirada ? "text-red-300" : "text-amber-300")}>
                  {validadeExpirada
                    ? `Proposta expirada em ${validadeDate.toLocaleDateString("pt-BR")}`
                    : `Proposta válida até ${validadeDate.toLocaleDateString("pt-BR")}`}
                </span>
              </div>
              {(proposal.observacao_validade || (!proposal.esconder_valores && proposal.valor_apos_validade)) && (
                <p className="text-[11px] text-slate-300 leading-relaxed pl-6">
                  {proposal.observacao_validade
                    ? proposal.observacao_validade
                    : `Após esta data as condições desta proposta expiram.`}
                  {proposal.observacao_validade && !proposal.esconder_valores && proposal.valor_apos_validade
                    ? ` Após o prazo: R$ ${Number(proposal.valor_apos_validade || 0).toLocaleString("pt-BR")}.`
                    : ""}
                </p>
              )}
            </div>
          )}

          {/* Carência do primeiro vencimento — banner compacto */}
          {primeiraMensalidadeDate && proposal.status !== "aceita" && (
            <div className="rounded-xl px-4 py-3 border bg-emerald-500/10 border-emerald-500/25 backdrop-blur-xl flex items-center gap-3">
              <Clock className="h-5 w-5 text-emerald-400 shrink-0" />
              <div>
                <span className="text-sm font-black text-emerald-300 block">
                  Primeira mensalidade em {textoVencimento}
                </span>
                <span className="text-[11px] text-slate-400">
                  {vencimento?.fixa
                    ? "A entrada é paga na contratação; a mensalidade começa nessa data."
                    : "A entrada é paga na contratação; a mensalidade só começa após a carência."}
                </span>
              </div>
            </div>
          )}

          {/* Seletor de Pacotes — cards compactos */}
          {proposal.status !== "aceita" && packages.length > 0 && (
            <div className="space-y-3">
              <span className="text-[10px] text-purple-400 font-mono font-bold uppercase tracking-wider block">Escolha seu Plano</span>
              <div className="grid gap-3 grid-cols-2 lg:grid-cols-3">
                {packages.map((pkg: any) => {
                  const isSelected = proposal.package_id === pkg.id || proposal.package_vexo_id === pkg.id;
                  const periodoKey = pkg.periodo || 'mensal';
                  const periodoLabel = pkg.periodo ? (PERIODO_LABELS[pkg.periodo] || pkg.periodo) : null;
                  const meses = pkg.periodo === 'anual' ? 12 : pkg.periodo === 'semestral' ? 6 : pkg.periodo === 'trimestral' ? 3 : 1;

                  // Desconto deste prazo (prioriza descontos_por_periodo, fallback para desconto_mensal_pct)
                  let rawDescontos = proposal.descontos_por_periodo ?? (proposal as any).descontosPorPeriodo;
                  if (typeof rawDescontos === "string") {
                    try { rawDescontos = JSON.parse(rawDescontos); } catch (_) { rawDescontos = null; }
                  }
                  let descPct = 0;
                  const hasDescontosPorPeriodo = rawDescontos && typeof rawDescontos === "object" && Object.keys(rawDescontos).length > 0;
                  if (hasDescontosPorPeriodo) {
                    const pVal = (rawDescontos as Record<string, any>)[periodoKey];
                    if (pVal !== undefined && pVal !== null && pVal !== "") {
                      descPct = Math.max(0, Math.min(100, Number(pVal)));
                    } else {
                      descPct = 0;
                    }
                  } else {
                    descPct = Math.max(0, Math.min(100, Number(proposal.desconto_mensal_pct || 0)));
                  }

                  const valorMensalOriginal = meses > 1 ? Number(pkg.valor || 0) / meses : Number(pkg.valor || 0);
                  const valorMensalFinal = descPct > 0
                    ? Math.round(valorMensalOriginal * (1 - descPct / 100) * 100) / 100
                    : valorMensalOriginal;
                  const valorTabelaPeriodo = Number(pkg.valor_tabela || 0);
                  const valorTabelaMensal = valorTabelaPeriodo > 0 ? (meses > 1 ? valorTabelaPeriodo / meses : valorTabelaPeriodo) : 0;

                  // Se houver valor_tabela explícito maior que o valor mensal final:
                  const temTabelaExplicita = valorTabelaMensal > valorMensalFinal;
                  // Se houver desconto para aquele prazo e não houver valor_tabela explícito:
                  const temDescontoSemTabela = !temTabelaExplicita && descPct > 0 && valorMensalOriginal > valorMensalFinal;
                  const temValorRiscado = temTabelaExplicita || temDescontoSemTabela;
                  const valorRiscado = temTabelaExplicita ? valorTabelaMensal : valorMensalOriginal;

                  const totalPeriodo = descPct > 0
                    ? Math.round(valorMensalFinal * meses * 100) / 100
                    : Number(pkg.valor || 0);

                  return (
                    <button
                      key={pkg.id}
                      onClick={() => handleSelectPackage(pkg.id)}
                      className={cn(
                        "text-left p-3.5 rounded-xl border transition-all duration-300 relative flex flex-col justify-between gap-3 backdrop-blur-xl",
                        isSelected
                          ? "bg-violet-600/15 border-violet-500 shadow-lg shadow-violet-600/20"
                          : "bg-white/[0.03] border-white/10 hover:border-white/25"
                      )}
                    >
                      <div className="space-y-0.5 pr-5">
                        <h4 className="text-[13px] font-black text-white leading-snug">{pkg.nome}</h4>
                        {periodoLabel && (
                          <span className="text-[9px] text-slate-400 font-mono">{periodoLabel}</span>
                        )}
                      </div>
                      {proposal.esconder_valores ? (
                        <div className="pt-1">
                          <span className="text-[11px] font-bold text-purple-300 bg-purple-500/20 px-2 py-0.5 rounded border border-purple-500/30">
                            Sob consulta
                          </span>
                        </div>
                      ) : (
                        <div>
                          {temValorRiscado && (
                            <span className="text-[11px] text-slate-400 line-through block font-mono">
                              De R$ {valorRiscado.toLocaleString("pt-BR")}/mês
                            </span>
                          )}
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-base font-black text-pink-500 font-mono">
                              R$ {valorMensalFinal.toLocaleString("pt-BR")}<span className="text-[10px] font-bold text-slate-400">/mês</span>
                            </span>
                            {descPct > 0 && (
                              <span className="text-[9px] font-extrabold text-emerald-400 bg-emerald-500/20 px-1.5 py-0.5 rounded border border-emerald-500/30">
                                -{descPct}%
                              </span>
                            )}
                          </div>
                          {meses > 1 && (
                            <span className="text-[9px] text-slate-500 block font-mono">
                              Total: R$ {totalPeriodo.toLocaleString("pt-BR")} ({meses} meses)
                            </span>
                          )}
                        </div>
                      )}
                      {isSelected && (
                        <div className="absolute top-2.5 right-2.5 h-5 w-5 bg-violet-600 rounded-full flex items-center justify-center text-white">
                          <Check className="h-3 w-3" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Escopo de Serviços — grid denso (check + nome) */}
          <div className="rounded-2xl bg-white/5 backdrop-blur-xl border border-white/10 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-white">Escopo de Serviços</h3>
              <span className="text-[10px] text-slate-400 font-mono">tudo incluído no pacote</span>
            </div>
            <div className="columns-1 sm:columns-2 gap-x-1.5">
              {(() => {
                // Desduplicação (mesma regra de antes): product_id ou nome sem prefixo.
                const dedupKey = (it: ProposalItem) => {
                  if (it.product_id) return `pid:${it.product_id}`;
                  const nome = String(it.descricao || "")
                    .replace(/^(GD:|Vexo OS:|Módulo:|Pacote Vexo:|Pacote:)\s*/, "")
                    .trim()
                    .toLowerCase();
                  return `nome:${nome}`;
                };
                const vexoPlanType = (proposal as any)?.vexo_plan || (proposal as any)?.vexoPlan || (proposal?.package_vexo_id ? "essencial" : null);
                const hasAvancado = vexoPlanType === "avancado" || items.some(i => i.descricao?.toLowerCase().includes("avançado") || i.descricao?.toLowerCase().includes("avancado"));
                const hasEssencial = vexoPlanType === "essencial" || items.some(i => i.categoria === "vexo") || Boolean(proposal.package_vexo_id) || Boolean((proposal as any)?.cobrar_setup && Number((proposal as any)?.valor_setup_vexo || 0) > 0);

                const vexoScopeItems: ProposalItem[] = hasAvancado
                  ? [
                      { descricao: "Conexões de Chips WhatsApp Múltiplas", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Variações Antiban com IA (Groq AI)", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Agente IA por Campanha (Prompt Dedicado)", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Base de Conhecimento RAG (PDFs & Docs)", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Broadcast SDR & Distribuição da Fila", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Rastreamento de Origem do Lead (Mkt Attribution)", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Follow-up Avançado com Reabertura", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                    ]
                  : hasEssencial
                  ? [
                      { descricao: "1 Conexão de Chip WhatsApp", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "IA de Atendimento & Vendas Automático", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Disparos por Planilha (Gerador de Mensagens)", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Inbox de Atendimento ao Vivo", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                      { descricao: "Follow-up Inteligente Simples", categoria: "vexo", valor: 0, recorrencia: "mensal" },
                    ]
                  : [];

                const allItems = [...items, ...vexoScopeItems];

                const uniqueItems = allItems
                  .filter((item) => {
                    const d = String(item.descricao || "");
                    return !d.startsWith("Pacote:") && !d.startsWith("Pacote Vexo:");
                  })
                  .filter(
                    (item, index, self) => index === self.findIndex(t => dedupKey(t) === dedupKey(item))
                  );
                // Ordena: TODOS os serviços GD primeiro, depois TODOS os Vexo.
                const byValor = (a: ProposalItem, b: ProposalItem) => Number(b.valor || 0) - Number(a.valor || 0);
                const gdItems = uniqueItems.filter(i => i.categoria !== "vexo").sort(byValor);
                const vexoItems = uniqueItems.filter(i => i.categoria === "vexo").sort(byValor);
                const ordered = [...gdItems, ...vexoItems];
                return ordered.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.03] border border-white/5 px-3 py-2 mb-1.5 break-inside-avoid"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span className="text-[13px] text-slate-100 truncate">{item.descricao}</span>
                      <span className={cn("h-1.5 w-1.5 rounded-full shrink-0", item.categoria === "vexo" ? "bg-blue-400/70" : "bg-purple-400/70")} />
                    </div>
                    {/* Tudo aqui está no plano, então tudo é "incluso". Imprimir
                        preço por item contradizia o próprio cabeçalho e fazia o
                        cliente somar de novo o que já estava na mensalidade —
                        valores que desde PACOTE FECHADO não entram em conta
                        nenhuma. */}
                    <span className="text-[10px] text-emerald-400/70 font-mono shrink-0">incluso</span>
                  </div>
                ));
              })()}
            </div>
          </div>

          {/* Condições de pagamento ofertadas — escolha do cliente */}
          {offeredTerms.length > 0 && (
            <div className="rounded-2xl bg-white/5 backdrop-blur-xl border border-white/10 p-5 space-y-3">
              <h3 className="font-black text-white text-base">Condições de Pagamento</h3>
              <p className="text-[11px] text-slate-400">
                {proposal.status === "aceita"
                  ? "Condições ofertadas nesta proposta:"
                  : "Escolha a condição de pagamento de sua preferência antes de assinar:"}
              </p>
              <div className="grid gap-2.5 sm:grid-cols-2">
                {offeredTerms.map((term) => {
                  const aplicaA = termAplicaA(term);
                  // "Parcelar o total do período" incide sobre o compromisso
                  // inteiro, não sobre a mensalidade — senão 12x sairia de uma
                  // parcela só.
                  // Com permuta, só a parte em reais é cobrada: é ela a base do parcelamento.
                  const base =
                    term.id === "cartao_total_parcelado" || term.id === "cartao_parcelado_periodo" || aplicaA === "mensalidade"
                      ? baseCobrancaMensal(calc, term.id)
                      : setupFinalVal;
                  const breakdown = computePaymentBreakdown(term, base);
                  const isChosen = proposal.status === "aceita"
                    ? chosenTerm?.id === term.id
                    : chosenTermId === term.id;
                  return (
                    <button
                      key={term.id}
                      type="button"
                      disabled={proposal.status === "aceita"}
                      onClick={() => setChosenTermId(term.id)}
                      className={cn(
                        "text-left p-3.5 rounded-xl border transition-all space-y-1.5",
                        isChosen
                          ? "bg-violet-600/15 border-violet-500/60"
                          : "bg-white/[0.03] border-white/10 hover:border-white/25",
                        proposal.status === "aceita" && "cursor-default"
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white leading-tight">
                          {resolveTermNomeExibicao(term)}
                          <span className={aplicaA === "mensalidade" ? "text-[8px] font-black uppercase text-blue-400 ml-1.5" : "text-[8px] font-black uppercase text-purple-400 ml-1.5"}>
                            · {APLICA_A_LABELS[aplicaA]}
                          </span>
                        </span>
                        {isChosen && <CheckCircle className="h-4 w-4 text-violet-400 shrink-0" />}
                      </div>
                      {breakdown.linhas.map((linha, idx) => (
                        <p key={idx} className="text-[10px] text-slate-300 font-medium">{linha}</p>
                      ))}
                    </button>
                  );
                })}
              </div>
              {proposal.status === "aceita" && chosenTerm && (
                <p className="text-[10px] text-emerald-400 font-bold">
                  Condição escolhida: {resolveTermNomeExibicao(chosenTerm)}
                </p>
              )}
            </div>
          )}

          {/* Card Destacado do Plano Vexo OS */}
          {(() => {
            const hasAvancado = items.some(i => i.descricao.toLowerCase().includes("avançado") || i.descricao.toLowerCase().includes("avancado"));
            const hasEssencial = items.some(i => i.descricao.toLowerCase().includes("essencial") || i.categoria === "vexo");
            const planType = hasAvancado ? "avancado" : hasEssencial ? "essencial" : null;

            if (!planType) return null;

            return (
              <div className={cn(
                "rounded-2xl p-5 border backdrop-blur-xl space-y-3",
                planType === "avancado"
                  ? "bg-purple-500/15 border-purple-500/40"
                  : "bg-emerald-500/15 border-emerald-500/40"
              )}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <Badge className={planType === "avancado" ? "bg-purple-600 text-white font-bold text-xs" : "bg-emerald-600 text-white font-bold text-xs"}>
                    {planType === "avancado" ? "🟣 Plano Avançado Vexo OS" : "🟢 Plano Essencial Vexo OS"}
                  </Badge>
                  <span className="text-xs font-mono font-bold text-slate-300">
                    {planType === "avancado" ? "Plano Completo" : "Plano Base"}
                  </span>
                </div>
                <p className="text-xs text-slate-200 leading-relaxed font-medium">
                  {planType === "avancado"
                    ? "Inclui Múltiplos Chips, Variações Antiban (Groq AI), Agente por Campanha, Base de Conhecimento RAG, Broadcast SDR, Origem de Leads e Follow-up Avançado."
                    : "Inclui 1 Conexão de Chip, IA de Atendimento & Vendas, Disparos por Planilha, Inbox e Follow-up simples."}
                </p>
              </div>
            );
          })()}

          {/* Quadro: CONDIÇÕES DE PAGAMENTO OFERECIDAS / CONDIÇÃO ESPECIAL (Apenas se condicoes_especiais estiver preenchido) */}
          {Boolean((proposal as any).condicoes_especiais || (proposal as any).condicao_especial) && (
            <div className="rounded-2xl bg-gradient-to-r from-amber-500/10 to-amber-600/10 border border-amber-500/30 p-5 space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-amber-400 flex items-center gap-2">
                <Info className="h-4 w-4 text-amber-400" />
                CONDIÇÕES DE PAGAMENTO OFERECIDAS & ESPECIAIS
              </h4>
              <p className="text-xs text-amber-100 whitespace-pre-wrap leading-relaxed">
                {(proposal as any).condicoes_especiais || (proposal as any).condicao_especial}
              </p>
            </div>
          )}

          {/* Condições negociadas na mesa */}

          {/* Detalhes longos em Acordeão — economiza scroll */}
          <div className="space-y-3">
            {/* Setup / Implantação (só quando cobrado) */}
            {proposal.cobrar_setup && (
              <details className="group rounded-2xl bg-white/5 backdrop-blur-xl border border-white/10 overflow-hidden">
                <summary className="cursor-pointer list-none flex items-center justify-between gap-3 px-5 py-4">
                  <span className="font-black text-white text-sm">Serviços de Implantação</span>
                  <ChevronDown className="h-4 w-4 text-slate-400 transition-transform group-open:rotate-180 shrink-0" />
                </summary>
                <div className="px-5 pb-5 -mt-1">
                  <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line font-light">
                    {SETUP_JUSTIFICATION}
                  </p>
                </div>
              </details>
            )}

            {/* Condições de Implantação e Contrato (só quando a proposta tem texto) */}
            {proposal.condicoes?.trim() && (
            <details className="group rounded-2xl bg-white/5 backdrop-blur-xl border border-white/10 overflow-hidden">
              <summary className="cursor-pointer list-none flex items-center justify-between gap-3 px-5 py-4">
                <span className="font-black text-white text-sm">Condições de Implantação e Contrato</span>
                <ChevronDown className="h-4 w-4 text-slate-400 transition-transform group-open:rotate-180 shrink-0" />
              </summary>
              <div className="px-5 pb-5 -mt-1">
                <p className="text-sm text-slate-300 leading-relaxed whitespace-pre-line font-light">
                  {proposal.condicoes}
                </p>
              </div>
            </details>
            )}
          </div>
        </div>

        {/* ================= COLUNA DIREITA (checkout sticky) ================= */}
        <div className="lg:col-span-4 lg:sticky lg:top-6 lg:self-start space-y-5">

          {/* Valores Propostos */}
          <div className="rounded-2xl bg-white/[0.06] backdrop-blur-xl border border-white/10 p-6 space-y-5 shadow-2xl">
            {proposal.esconder_valores ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-black text-white text-lg">Valores Propostos</h3>
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-purple-300 bg-purple-500/20 px-2.5 py-1 rounded-full border border-purple-500/30 flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-purple-300" />
                    Condições Especiais
                  </span>
                </div>

                <div className="rounded-xl bg-purple-950/40 border border-purple-500/20 p-5 text-center space-y-3">
                  <div className="h-10 w-10 mx-auto rounded-full bg-purple-500/20 border border-purple-500/30 flex items-center justify-center">
                    <Sparkles className="h-5 w-5 text-purple-300" />
                  </div>
                  <div>
                    <h4 className="font-bold text-white text-base">Valores sob Consulta</h4>
                    <p className="text-xs text-slate-300 leading-relaxed mt-1">
                      Esta proposta possui formatos e condições de investimento acordados de forma individualizada com seu consultor.
                    </p>
                  </div>
                  {proposal.condicoes_especiais && (
                    <div className="pt-3 mt-3 border-t border-purple-500/20 text-left">
                      <span className="text-[10px] text-purple-300 font-mono uppercase tracking-wider block font-bold">Acordo Comercial:</span>
                      <p className="text-xs text-purple-100 italic mt-1 whitespace-pre-wrap">{proposal.condicoes_especiais}</p>
                    </div>
                  )}
                </div>

                {proposal.periodo_plano && PERIODO_LABELS[proposal.periodo_plano] && (
                  <div className="flex justify-between items-center text-sm font-mono pt-2 border-t border-white/10">
                    <span className="text-slate-400">Período Selecionado:</span>
                    <span className="text-white font-bold">{PERIODO_LABELS[proposal.periodo_plano]}</span>
                  </div>
                )}
              </div>
            ) : (
              <>
                <h3 className="font-black text-white text-lg">Valores Propostos</h3>

                <div className="space-y-4">
                  <div className="pb-4 border-b border-white/10 space-y-1 transition-all duration-500 ease-in-out">
                    <span className="text-[11px] text-slate-400 font-mono font-bold uppercase tracking-widest block transition-colors duration-500">Investimento único (Setup)</span>
                    <span className="text-purple-300 font-black text-3xl block transition-all duration-500 ease-in-out">
                      {setupIsento ? (
                        <>
                          {setupIsentadoVal > 0 && (
                            <span className="text-slate-500 line-through mr-2 font-bold text-lg">
                              R$ {setupIsentadoVal.toLocaleString("pt-BR")}
                            </span>
                          )}
                          <span className="text-emerald-400 transition-colors duration-500">Isento</span>
                        </>
                      ) : (
                        // A camada de concessões saiu na fase 5c: final e base são
                        // sempre iguais, então o riscado aqui só podia enganar.
                        <>R$ {setupFinalVal.toLocaleString("pt-BR")}</>
                      )}
                    </span>
                  </div>
                  <div className="pb-4 border-b border-white/10 space-y-1 transition-all duration-500 ease-in-out">
                    <span className="text-[11px] text-slate-400 font-mono font-bold uppercase tracking-widest block transition-colors duration-500">Mensalidade</span>
                    {(() => {
                      const pkgItem = (proposal.itens || (proposal as any).items || []).find((i: any) => i.categoria === "gd" && (Number(i.valor || 0) > 0 || Number(i.valor_tabela || 0) > 0));
                      const valorTabelaPeriodo = pkgItem ? Number(pkgItem.valor_tabela || 0) : 0;
                      const mesesItem = pkgItem ? (pkgItem.meses || calc.mesesPeriodo || 1) : 1;
                      const rawTabelaMensal = valorTabelaPeriodo > 0 ? Math.round((valorTabelaPeriodo / mesesItem) * 100) / 100 : Number((proposal as any).valor_tabela_mensal || 0);
                      const temTabelaExplicita = rawTabelaMensal > mensalFinalVal;
                      const temDescontoPercentual = !temTabelaExplicita && calc.descontoMensalPorcentagem > 0 && calc.mensalidadeOriginal > mensalFinalVal;
                      const temPrecoCheio = temTabelaExplicita || temDescontoPercentual;
                      const valorRiscado = temTabelaExplicita ? rawTabelaMensal : calc.mensalidadeOriginal;
                      const badgeTexto = temTabelaExplicita ? "Condição Especial" : `-${calc.descontoMensalPorcentagem}%`;
                      // Com permuta, o destaque é o que o cliente paga em reais; o total do plano vira contexto.
                      const destaque = destaqueMensalidade(calc);

                      return (
                        <>
                          {temPrecoCheio && destaque.totalPlano === null && (
                            <div className="flex items-center gap-2 pt-0.5 pb-1">
                              <span className="text-slate-400 line-through font-bold text-lg">
                                R$ {valorRiscado.toLocaleString("pt-BR")}/mês
                              </span>
                              <span className="text-emerald-400 text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/20 px-2 py-0.5 rounded-full border border-emerald-500/30">
                                {badgeTexto}
                              </span>
                            </div>
                          )}

                          {destaque.rotulo && (
                            <span className="text-[11px] text-pink-300 font-bold block">{destaque.rotulo}</span>
                          )}
                          <span className="text-pink-400 font-black text-3xl block transition-all duration-500 ease-in-out">
                            R$ {destaque.valor.toLocaleString("pt-BR")}<span className="text-base font-bold text-slate-400 transition-colors duration-500">/mês</span>
                          </span>
                          {destaque.totalPlano !== null && (
                            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-400">
                              <span>Valor total do plano:</span>
                              {temPrecoCheio && (
                                <span className="line-through">R$ {valorRiscado.toLocaleString("pt-BR")}/mês</span>
                              )}
                              <span className="font-bold text-slate-200">R$ {destaque.totalPlano.toLocaleString("pt-BR")}/mês</span>
                              {temPrecoCheio && (
                                <span className="text-emerald-400 text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/20 px-2 py-0.5 rounded-full border border-emerald-500/30">
                                  {badgeTexto}
                                </span>
                              )}
                            </div>
                          )}
                          {calc.temVp && (
                            <div className="mt-2 space-y-1">
                              <span className="text-[10px] text-slate-400 block">Composição da mensalidade</span>
                              <div className="flex items-center justify-between py-1.5 px-3 bg-pink-500/10 border border-pink-500/20 rounded-md">
                                <span className="text-[11px] text-slate-300 font-bold uppercase tracking-wider">Em reais</span>
                                <span className="text-pink-300 text-sm font-black">R$ {calc.dinheiroMensal.toLocaleString("pt-BR")}/mês</span>
                              </div>
                              <div className="flex items-center justify-between py-1.5 px-3 bg-emerald-500/10 border border-emerald-500/20 rounded-md">
                                <span className="text-[11px] text-emerald-300 font-bold uppercase tracking-wider">Em permuta</span>
                                <span className="text-emerald-400 text-sm font-black">R$ {calc.vpMensal.toLocaleString("pt-BR")}/mês</span>
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}
                    {primeiraMensalidadeDate && (
                      <span className="text-xs font-bold text-amber-300 block pt-1 transition-colors duration-500">
                        Primeira mensalidade em {textoVencimento}
                      </span>
                    )}
                  </div>
                  {calc.mesesPeriodo > 1 && (
                    <div className="pb-4 border-b border-white/10 space-y-1 transition-all duration-500 ease-in-out">
                      <span className="text-[11px] text-slate-400 font-mono font-bold uppercase tracking-widest block transition-colors duration-500 font-semibold">Compromisso do Período</span>
                      <span className="text-indigo-400 font-black text-3xl block transition-all duration-500 ease-in-out">
                        R$ {calc.compromissoFinal.toLocaleString("pt-BR")}
                      </span>
                      {calc.temVp && (
                        <div className="mt-2 space-y-1">
                          <span className="text-[10px] text-slate-400 block">Composição do período</span>
                          <div className="flex items-center justify-between py-1.5 px-3 bg-indigo-500/10 border border-indigo-500/20 rounded-md">
                            <span className="text-[11px] text-slate-300 font-bold uppercase tracking-wider">Em reais</span>
                            <span className="text-indigo-300 text-sm font-black">R$ {calc.dinheiroPeriodo.toLocaleString("pt-BR")}</span>
                          </div>
                          <div className="flex items-center justify-between py-1.5 px-3 bg-emerald-500/10 border border-emerald-500/20 rounded-md">
                            <span className="text-[11px] text-emerald-300 font-bold uppercase tracking-wider">Em permuta</span>
                            <span className="text-emerald-400 text-sm font-black">R$ {calc.vpPeriodo.toLocaleString("pt-BR")}</span>
                          </div>
                        </div>
                      )}
                      <span className="text-[10px] text-slate-400 block pt-1 transition-colors duration-500">
                        Soma total das mensalidades por {calc.mesesPeriodo} meses.
                        {calc.temVp && ` Desse total, R$ ${calc.vpPeriodo.toLocaleString("pt-BR")} são pagos em permuta.`}
                      </span>
                    </div>
                  )}
                  {calc.temVp && (
                    <div className="pb-4 border-b border-white/10 space-y-1 animate-fade-in transition-all duration-500 ease-in-out">
                      <span className="text-[11px] text-slate-400 font-mono font-bold uppercase tracking-widest block transition-colors duration-500">Permuta Comercial (VP)</span>
                      <span className="text-purple-400 font-black text-3xl block transition-all duration-500 ease-in-out">
                        R$ {calc.vpMensal.toLocaleString("pt-BR")}<span className="text-base font-bold text-slate-400">/mês</span>
                      </span>
                      <span className="text-[10px] text-purple-300 block font-light leading-snug">
                        Acordo realizado via permuta comercial física ou de serviços ({calc.vpPercent}% da mensalidade).
                      </span>
                    </div>
                  )}

                  {proposal.periodo_plano && PERIODO_LABELS[proposal.periodo_plano] && (
                    <div className="flex justify-between items-center text-sm font-mono">
                      <span className="text-slate-400">Período do Plano:</span>
                      <span className="text-white font-bold">{PERIODO_LABELS[proposal.periodo_plano]}</span>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Pay Now Button (if link exists) */}
            {proposal.payment_link && (
              <Button
                asChild
                className="w-full bg-gradient-to-r from-violet-700 to-indigo-600 hover:opacity-90 font-extrabold text-white py-6 rounded-xl text-xs shadow-lg shadow-violet-600/25 flex items-center justify-center gap-1.5"
              >
                <a href={proposal.payment_link} target="_blank" rel="noopener noreferrer">
                  Pagar agora
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
            )}

            {/* Como você vai pagar + Formas aceitas — consolidados no checkout */}
            {(temResumoPagamento || meioSetupPub || meioMensalPub) && (
              <div className="pt-4 border-t border-white/10 space-y-3">
                {temResumoPagamento && (
                  <div className="grid gap-2">
                    <div className="p-3 rounded-xl bg-white/[0.03] border border-purple-500/20 space-y-0.5">
                      <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-purple-400 block">Entrada (Setup)</span>
                      <span className="text-[13px] font-bold text-white block">
                        {setupIsento ? "Isenta nesta proposta" : pagamentoEntrada || "à vista"}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-white/[0.03] border border-blue-500/20 space-y-0.5">
                      <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-blue-400 block">Mensalidade</span>
                      <span className="text-[13px] font-bold text-white block">{pagamentoMensalidade}</span>
                      {primeiraMensalidadeDate && (
                        <span className="text-[11px] font-bold text-amber-300 block">
                          1º vencimento em {textoVencimento}
                        </span>
                      )}
                    </div>
                  </div>
                )}
                <div className="space-y-2">
                  <span className="text-[11px] text-slate-400 font-mono font-bold uppercase tracking-widest block">Formas de pagamento aceitas</span>
                  <div className="flex flex-wrap gap-2">
                    {([["pix", "PIX"], ["cartao", "Cartão de Crédito"]] as const).map(([key, label]) => {
                      const selecionado = meioSetupArr.includes(key) || meioMensalArr.includes(key);
                      return (
                        <span
                          key={key}
                          className={cn(
                            "px-3 py-1.5 rounded-lg text-xs font-bold border",
                            selecionado
                              ? "bg-violet-600 text-white border-violet-500"
                              : "bg-white/[0.03] text-slate-200 border-white/10"
                          )}
                        >
                          {label}
                          {selecionado && " ✓"}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Signature or Confirmation card */}
          <Card className="bg-white/5 backdrop-blur-xl border-white/10 p-6 space-y-5">

            {proposal.status === "aceita" ? (
              <div className="space-y-4 text-center">
                <div className="h-10 w-10 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto">
                  <CheckCircle className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-white">Proposta Aceita!</h4>
                  <p className="text-[10px] text-slate-400">Assinado legalmente por:</p>
                  <span className="text-xs font-mono font-bold text-emerald-400 block">{proposal.signer_name}</span>
                </div>

                {proposal.assinatura && (
                  proposal.assinatura.startsWith("data:image") ? (
                    <div className="h-20 w-full max-w-[200px] bg-white rounded-lg p-1.5 mx-auto flex items-center justify-center overflow-hidden">
                      <img src={proposal.assinatura} alt="Assinatura" className="max-h-full max-w-full object-contain" />
                    </div>
                  ) : (
                    <div className="py-3 text-center">
                      <span className="font-mono text-lg italic font-bold text-slate-800 bg-white border border-slate-200 rounded-lg px-4 py-1.5 inline-block max-w-xs mx-auto shadow-sm tracking-wider dark:text-white">
                        {proposal.assinatura}
                      </span>
                      <span className="text-[9px] text-slate-500 block mt-1 font-mono uppercase dark:text-slate-400">Assinatura Digitada</span>
                    </div>
                  )
                )}

                <div className="text-[9px] text-slate-550 font-mono space-y-0.5 pt-1.5 border-t border-slate-800 dark:text-slate-400">
                  <div>Assinado em: {proposal.signed_at ? new Date(proposal.signed_at).toLocaleString("pt-BR") : ""}</div>
                  {proposal.assinatura_metodo && (
                    <div>Método de Aceite: {proposal.assinatura_metodo === "digitado" ? "Nome Digitado" : "Desenho Livre"}</div>
                  )}
                  <div>IP registrado: {proposal.signer_ip || "Registrado"}</div>
                </div>
              </div>
            ) : validadeExpirada ? (
              // Vencida: avisa ANTES do preenchimento. O servidor recusaria no fim (410 PROPOSTA_VENCIDA).
              <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 space-y-2 text-left font-sans">
                <p className="text-sm font-black text-red-300">
                  {validadeDate ? `Esta proposta venceu em ${validadeDate.toLocaleDateString("pt-BR")}` : "Esta proposta venceu"}
                </p>
                <p className="text-xs text-slate-200 leading-relaxed">
                  Por isso ela não pode ser aceita agora. Peça a renovação à nossa equipe: o link continua o mesmo.
                  Depois de renovada, atualize esta página. O que você já tinha preenchido neste aparelho volta por 24 horas.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="text-[10px] text-slate-700 dark:text-slate-300 leading-relaxed bg-slate-50 dark:bg-slate-950 p-3 rounded-lg border border-slate-200 dark:border-slate-800 transition-colors duration-500">
                  <span className="font-bold text-slate-900 dark:text-white block mb-1 uppercase font-mono tracking-wider">Termo de Aceite:</span>
                  "Declaro estar de acordo com os serviços, valores e condições desta proposta e autorizo o início dos trabalhos."
                </div>

                {/* Dados Cadastrais da Empresa para o Contrato */}
                <div className="rounded-xl border border-slate-700/60 bg-slate-900/90 p-4 space-y-3.5 text-left shadow-xl backdrop-blur-md">
                  <div className="flex items-center gap-2 border-b border-slate-800 pb-2.5">
                    <Building2 className="h-4 w-4 text-violet-400 shrink-0" />
                    <div>
                      <span className="text-xs font-bold text-white uppercase tracking-wider block font-sans">
                        Dados Cadastrais da Empresa
                      </span>
                      <span className="text-[10px] text-slate-400 font-sans block">
                        Para emissão e assinatura do contrato oficial
                      </span>
                    </div>
                  </div>

                  {(salvoAqui || recuperado) && (
                    <div className="flex items-start justify-between gap-2 text-[11px] font-sans">
                      <span role="status" className="text-emerald-300 leading-snug">
                        {salvoAqui ? "✓ Salvo neste aparelho" : ""}
                        {recuperado && <span className="block text-slate-400">Recuperamos o que você já tinha digitado. Confira antes de aceitar.</span>}
                      </span>
                      <button type="button" onClick={limparCadastro} className="shrink-0 font-semibold text-pink-400 hover:text-pink-300 underline">
                        Limpar dados
                      </button>
                    </div>
                  )}

                  <div className="space-y-3 font-sans">
                    {/* Razão Social (Largura total) */}
                    <div className="space-y-1">
                      <Label className="text-[11px] font-medium text-slate-300">
                        Razão Social / Nome da Empresa <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        {...marcaErro("razao_social")}
                        value={razaoSocial}
                        onChange={(e) => setRazaoSocial(e.target.value)}
                        placeholder="Ex: Minha Empresa Ltda"
                        className={cn("bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg", errosAceite.razao_social && "border-red-500 ring-1 ring-red-500")}
                      />
                      <ErroCampo campo="razao_social" erros={errosAceite} />
                    </div>

                    {/* CNPJ + Telefone */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Label className="flex items-center justify-between min-h-[22px] mb-1.5 text-[11px] font-medium text-slate-300">
                          <span>
                            CNPJ da Empresa <span className="text-red-400">*</span>
                          </span>
                          {cnpj && (
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${validarCnpjMatematico(cnpj) ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-300"}`}>
                              {validarCnpjMatematico(cnpj) ? "✓ Válido" : "Inválido"}
                            </span>
                          )}
                        </Label>
                        <Input
                          {...marcaErro("cnpj")}
                          value={cnpj}
                          onChange={(e) => setCnpj(e.target.value)}
                          placeholder="00.000.000/0000-00"
                          className={cn("bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg", errosAceite.cnpj && "border-red-500 ring-1 ring-red-500")}
                        />
                        <ErroCampo campo="cnpj" erros={errosAceite} />
                      </div>

                      <div className="space-y-1">
                        <Label className="flex items-center justify-between min-h-[22px] mb-1.5 text-[11px] font-medium text-slate-300">
                          <span>
                            Telefone / WhatsApp <span className="text-red-400">*</span>
                          </span>
                        </Label>
                        <Input
                          {...marcaErro("telefone")}
                          value={telefone}
                          onChange={(e) => setTelefone(e.target.value)}
                          placeholder="(34) 99999-9999"
                          className={cn("bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg", errosAceite.telefone && "border-red-500 ring-1 ring-red-500")}
                        />
                        <ErroCampo campo="telefone" erros={errosAceite} />
                      </div>
                    </div>

                    {/* Responsável Legal (Largura total) */}
                    <div className="space-y-1">
                      <Label className="text-[11px] font-medium text-slate-300">
                        Nome do Responsável Legal <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        {...marcaErro("responsavel_nome")}
                        value={responsavelNome}
                        onChange={(e) => setResponsavelNome(e.target.value)}
                        placeholder="Nome completo do representante"
                        className={cn("bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg", errosAceite.responsavel_nome && "border-red-500 ring-1 ring-red-500")}
                      />
                      <ErroCampo campo="responsavel_nome" erros={errosAceite} />
                    </div>

                    {/* CPF + E-mail Contrato */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <Label className="flex items-center justify-between min-h-[22px] mb-1.5 text-[11px] font-medium text-slate-300">
                          <span>
                            CPF do Responsável <span className="text-slate-500 text-[10px]">(Opcional)</span>
                          </span>
                        </Label>
                        <Input
                          value={responsavelCpf}
                          onChange={(e) => setResponsavelCpf(e.target.value)}
                          placeholder="000.000.000-00"
                          className="bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="flex items-center justify-between min-h-[22px] mb-1.5 text-[11px] font-medium text-slate-300">
                          <span>
                            E-mail para Envio <span className="text-red-400">*</span>
                          </span>
                        </Label>
                        <Input
                          {...marcaErro("email_contratante")}
                          type="email"
                          value={emailContratante}
                          onChange={(e) => setEmailContratante(e.target.value)}
                          placeholder="contato@suaempresa.com.br"
                          className={cn("bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg", errosAceite.email_contratante && "border-red-500 ring-1 ring-red-500")}
                        />
                        <ErroCampo campo="email_contratante" erros={errosAceite} />
                      </div>
                    </div>

                    {/* E-mail Agenda / Google Meet */}
                    <div className="space-y-1">
                      <Label className="text-[11px] font-medium text-slate-300">
                        E-mail da Agenda Google <span className="text-red-400">*</span> <span className="text-slate-500 text-[10px]">(convites Google Meet / reuniões)</span>
                      </Label>
                      <Input
                        {...marcaErro("email_agenda_google")}
                        type="email"
                        value={emailAgendaGoogle}
                        onChange={(e) => setEmailAgendaGoogle(e.target.value)}
                        placeholder="agenda@suaempresa.com.br"
                        className={cn("bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg", errosAceite.email_agenda_google && "border-red-500 ring-1 ring-red-500")}
                      />
                      <ErroCampo campo="email_agenda_google" erros={errosAceite} />
                    </div>
                  </div>

                  {/* Endereço da Empresa */}
                  <div className="pt-2.5 border-t border-slate-800 space-y-2.5 font-sans">
                    <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider block">
                      Endereço da Empresa
                    </span>

                    {/* CEP + Número */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <Label className="text-[10px] text-slate-400">CEP</Label>
                        <Input
                          value={cep}
                          onChange={(e) => handleCepChange(e.target.value)}
                          placeholder="38400-000"
                          className="bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 h-9 rounded-lg"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[10px] text-slate-400">Número</Label>
                        <Input
                          value={numero}
                          onChange={(e) => setNumero(e.target.value)}
                          placeholder="123, Sala 4"
                          className="bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 h-9 rounded-lg"
                        />
                      </div>
                    </div>

                    {/* Rua / Logradouro */}
                    <div className="space-y-1">
                      <Label className="text-[10px] text-slate-400">Rua / Logradouro</Label>
                      <Input
                        value={logradouro}
                        onChange={(e) => setLogradouro(e.target.value)}
                        placeholder="Av. Principal"
                        className="bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 h-9 rounded-lg"
                      />
                    </div>

                    {/* Bairro + Cidade + UF */}
                    <div className="grid grid-cols-5 gap-2">
                      <div className="space-y-1 col-span-2">
                        <Label className="text-[10px] text-slate-400">Bairro</Label>
                        <Input
                          value={bairro}
                          onChange={(e) => setBairro(e.target.value)}
                          placeholder="Centro"
                          className="bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 h-9 rounded-lg"
                        />
                      </div>
                      <div className="space-y-1 col-span-2">
                        <Label className="text-[10px] text-slate-400">Cidade</Label>
                        <Input
                          value={cidade}
                          onChange={(e) => setCidade(e.target.value)}
                          placeholder="Uberlândia"
                          className="bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 h-9 rounded-lg"
                        />
                      </div>
                      <div className="space-y-1 col-span-1">
                        <Label className="text-[10px] text-slate-400">UF</Label>
                        <Input
                          value={uf}
                          onChange={(e) => setUf(e.target.value.toUpperCase())}
                          placeholder="MG"
                          maxLength={2}
                          className="bg-slate-950/80 border-slate-700/80 text-xs text-white text-center placeholder:text-slate-500 focus:border-violet-500 h-9 rounded-lg"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 font-sans">
                  <Label className="text-[11px] font-medium text-slate-300">
                    Nome Completo do Assinante no Termo <span className="text-red-400">*</span>
                  </Label>
                  <Input
                    {...marcaErro("signer_name")}
                    value={signerName}
                    onChange={(e) => setAssinante(e.target.value)}
                    placeholder="Nome do Responsável Legal"
                    className={cn("bg-slate-950/80 border-slate-700/80 text-xs text-white placeholder:text-slate-500 focus:border-violet-500 focus:ring-1 focus:ring-violet-500 h-9 rounded-lg", errosAceite.signer_name && "border-red-500 ring-1 ring-red-500")}
                  />
                  <ErroCampo campo="signer_name" erros={errosAceite} />
                </div>

                {/* Seleção do Método de Assinatura */}
                <div className="space-y-2 font-sans">
                  <Label className="text-[11px] font-medium text-slate-300 block">Escolha a Forma de Aceite</Label>
                  <div className="flex bg-slate-950/80 p-1 rounded-lg border border-slate-800 gap-1">
                    <button
                      type="button"
                      onClick={() => setSignMethod('desenho')}
                      className={cn(
                        "flex-1 py-1.5 text-xs font-bold rounded-md transition-all font-sans",
                        signMethod === 'desenho' ? "bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow" : "text-slate-400 hover:text-white"
                      )}
                    >
                      Desenhar Assinatura
                    </button>
                    <button
                      type="button"
                      onClick={() => setSignMethod('digitado')}
                      className={cn(
                        "flex-1 py-1.5 text-xs font-bold rounded-md transition-all font-sans",
                        signMethod === 'digitado' ? "bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow" : "text-slate-400 hover:text-white"
                      )}
                    >
                      Digitar Nome
                    </button>
                  </div>
                </div>

                {signMethod === 'desenho' ? (
                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <Label className="text-[10px] text-slate-400 font-mono">Assine com o Mouse ou Dedo</Label>
                      <button onClick={clearCanvas} className="text-[10px] text-pink-400 hover:text-pink-300 font-semibold font-mono">
                        Limpar
                      </button>
                    </div>

                    <canvas
                      {...marcaErro("assinatura")}
                      tabIndex={-1}
                      ref={canvasRef}
                      width={320}
                      height={120}
                      onMouseDown={startDrawing}
                      onMouseMove={draw}
                      onMouseUp={stopDrawing}
                      onMouseLeave={stopDrawing}
                      onTouchStart={startDrawing}
                      onTouchMove={draw}
                      onTouchEnd={stopDrawing}
                      style={{ touchAction: "none" }}
                      className="w-full bg-white border border-slate-300 dark:border-slate-700 rounded-xl cursor-crosshair h-[120px]"
                    />
                    <ErroCampo campo="assinatura" erros={errosAceite} />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Label className="text-[10px] text-slate-400 font-mono">Visualização da Assinatura Digitada</Label>
                    <div className="h-[120px] w-full bg-slate-950 border border-slate-900 rounded-xl flex items-center justify-center p-4">
                      {signerName.trim() ? (
                        <span className="font-mono text-xl italic text-pink-500 font-extrabold border-b border-dashed border-pink-500/50 pb-1 px-4 tracking-wider select-none">
                          {signerName}
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-500 italic font-mono dark:text-slate-400">Digite seu nome completo acima para pré-visualizar...</span>
                      )}
                    </div>
                  </div>
                )}

                {erroAceite && (
                  <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-xs font-semibold text-red-300 leading-relaxed font-sans">
                    {erroAceite}
                  </div>
                )}

                <Button
                  onClick={handleSignProposal}
                  disabled={isSubmittingSign || previa}
                  className="w-full bg-gradient-to-r from-purple-700 to-indigo-600 hover:opacity-90 font-extrabold text-white py-3 rounded-xl text-xs"
                >
                  <PenTool className="h-4 w-4 mr-1.5" />
                  {previa ? "Aceite desligado na pré-visualização" : isSubmittingSign ? "Registrando e Gerando Contrato..." : "Registrar Assinatura de Aceite"}
                </Button>
              </div>
            )}
          </Card>
        </div>
      </main>

    </div>
  );
}
