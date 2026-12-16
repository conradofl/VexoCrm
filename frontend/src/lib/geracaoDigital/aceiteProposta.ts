// Regras do formulário de aceite da proposta pública: o que falta, em qual campo e por quê.
// O servidor valida de novo (POST /api/gd/public/proposals/:id/assinar) e devolve `campo` na recusa.
// Motivo (15/12/2026): um cliente foi recusado 3 vezes pelo telefone e, na 4ª, porque a proposta estava vencida.
// O erro saía só num aviso rápido no canto, sem apontar o campo, depois de preencher tudo.
import { validarCnpjMatematico } from "./contractMerge";

export interface DadosAceite {
  razao_social: string;
  cnpj: string;
  telefone: string;
  responsavel_nome: string;
  email_contratante: string;
  email_agenda_google: string;
  signer_name: string;
  /** Falso só quando escolheu desenhar e o quadro está em branco. */
  assinatura_feita: boolean;
}

export type CampoAceite = Exclude<keyof DadosAceite, "assinatura_feita"> | "assinatura";
export type ErrosAceite = Partial<Record<CampoAceite, string>>;

/** Ordem em que os campos aparecem na tela: o foco vai para o primeiro com erro. */
export const CAMPOS_ACEITE: CampoAceite[] = [
  "razao_social", "cnpj", "telefone", "responsavel_nome", "email_contratante", "email_agenda_google", "signer_name", "assinatura",
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Mesma regra de lerTelefone (backend/src/domains/gdClientes/campos.js). */
export function erroDoTelefone(bruto: string): string | null {
  const digitos = bruto.replace(/\D/g, "");
  if (!digitos) return "Informe o telefone com DDD.";
  const completo = digitos.length === 10 || digitos.length === 11 ? `55${digitos}` : digitos;
  if (/^55[1-9][0-9]{9,10}$/.test(completo)) return null;
  if (digitos.length < 10) return `Faltam números: use o DDD e o número, como (34) 99999-9999. Você digitou ${digitos.length}.`;
  if (digitos.length > 11 && !digitos.startsWith("55")) {
    return `Há números a mais: use o DDD e o número, como (34) 99999-9999. Você digitou ${digitos.length}.`;
  }
  return "Confira o telefone: use o DDD e o número, como (34) 99999-9999.";
}

export function validarAceite(d: DadosAceite): ErrosAceite {
  const erros: ErrosAceite = {};
  if (!d.razao_social.trim()) erros.razao_social = "Informe a razão social da empresa.";
  else if (d.razao_social.trim().length > 200) erros.razao_social = "A razão social pode ter até 200 letras.";
  if (!d.cnpj.replace(/\D/g, "")) erros.cnpj = "Informe o CNPJ da empresa.";
  else if (!validarCnpjMatematico(d.cnpj)) erros.cnpj = "Este CNPJ não é válido. Confira os números.";
  const fone = erroDoTelefone(d.telefone);
  if (fone) erros.telefone = fone;
  if (!d.responsavel_nome.trim()) erros.responsavel_nome = "Informe o nome do responsável legal.";
  if (!d.email_contratante.trim()) erros.email_contratante = "Informe o e-mail que vai receber o contrato.";
  else if (!EMAIL.test(d.email_contratante.trim())) erros.email_contratante = "Este e-mail não está completo. Exemplo: nome@empresa.com.br";
  if (!d.email_agenda_google.trim()) erros.email_agenda_google = "Informe o e-mail da Agenda Google.";
  else if (!EMAIL.test(d.email_agenda_google.trim())) erros.email_agenda_google = "Este e-mail não está completo. Exemplo: nome@empresa.com.br";
  if (!d.signer_name.trim()) erros.signer_name = "Informe o nome de quem está assinando.";
  if (!d.assinatura_feita) erros.assinatura = "Falta assinar: desenhe no quadro ou escolha Digitar Nome.";
  return erros;
}

// ── Rascunho: o que foi digitado sobrevive a erro, recarregar e fechar. ──
// Fica só neste navegador, um por proposta. Tem CPF: vence em 24 h, some no aceite e tem botão de limpar.
// Nunca guarda a assinatura nem a forma de aceite: isso a pessoa confirma de novo.
const PREFIXO = "gd-aceite-rascunho:";
export const RASCUNHO_VALE_MS = 24 * 60 * 60 * 1000;

const ler = (chave: string): { em: number; dados: Record<string, string> } | null => {
  try {
    const v = JSON.parse(localStorage.getItem(chave) || "null");
    return v && typeof v.em === "number" && v.dados && typeof v.dados === "object" ? v : null;
  } catch {
    return null;
  }
};

/** Apaga os rascunhos vencidos de TODAS as propostas abertas neste aparelho. */
export function limparRascunhosVencidos(agora = Date.now()): void {
  try {
    for (const chave of Object.keys(localStorage)) {
      if (!chave.startsWith(PREFIXO)) continue;
      const v = ler(chave);
      if (!v || agora - v.em > RASCUNHO_VALE_MS) localStorage.removeItem(chave);
    }
  } catch {
    /* navegador sem armazenamento */
  }
}

export function lerRascunho(id: string): Record<string, string> | null {
  limparRascunhosVencidos();
  return ler(PREFIXO + id)?.dados ?? null;
}

/** Devolve se ficou salvo. Navegador sem armazenamento (aba anônima, por exemplo): false. */
export function salvarRascunho(id: string, dados: Record<string, string>): boolean {
  try {
    localStorage.setItem(PREFIXO + id, JSON.stringify({ em: Date.now(), dados }));
    return true;
  } catch {
    return false;
  }
}

export function apagarRascunho(id: string): void {
  try { localStorage.removeItem(PREFIXO + id); } catch { /* idem */ }
}
