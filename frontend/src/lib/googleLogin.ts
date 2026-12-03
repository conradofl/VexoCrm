// Regras do "Entrar com Google" (03/12/2026, pedido do Conrado). Google só entra se o e-mail já for de um usuário do
// Vexo: nada de criar conta nova pelo Google. Funções puras, para teste; a parte do Firebase fica em lib/firebase.ts.

export type GoogleLoginErrorKind = "not_registered" | "needs_link";

export class GoogleLoginError extends Error {
  kind: GoogleLoginErrorKind;
  email: string;
  constructor(kind: GoogleLoginErrorKind, email: string) {
    super(kind === "not_registered" ? "google_not_registered" : "google_needs_link");
    this.name = "GoogleLoginError";
    this.kind = kind;
    this.email = email;
  }
}

/** Usuário do Vexo = tem papel ou empresa nas claims (quem o admin cadastrou em Usuários). */
export function hasVexoAccessClaims(claims: Record<string, unknown> | null | undefined): boolean {
  if (!claims) return false;
  const nonEmpty = (v: unknown) => (Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim() !== "" : false);
  return nonEmpty(claims.role) || nonEmpty(claims.clientId) || nonEmpty(claims.clientIds) || nonEmpty(claims.tenantId) || nonEmpty(claims.tenantIds);
}

/**
 * - conta que o Google acabou de criar: apaga e recusa (e-mail não cadastrado);
 * - conta que já existia, mas sem acesso no Vexo: só sai e recusa (não apaga nada de ninguém);
 * - usuário do Vexo: entra com as mesmas permissões.
 */
export function decideGoogleLogin({
  isNewUser,
  claims,
}: {
  isNewUser: boolean;
  claims: Record<string, unknown> | null | undefined;
}): "allow" | "refuse" | "delete_and_refuse" {
  if (isNewUser) return "delete_and_refuse";
  return hasVexoAccessClaims(claims) ? "allow" : "refuse";
}

/** Frase da tela para cada erro do botão Google. null = não mostrar nada (pessoa fechou a janela). */
export function googleLoginErrorMessage(err: unknown): string | null {
  if (err instanceof GoogleLoginError) {
    if (err.kind === "not_registered") {
      return `O e-mail ${err.email || "escolhido"} não tem acesso ao Vexo. Peça ao administrador da sua empresa para cadastrar você.`;
    }
    return `O e-mail ${err.email || "escolhido"} já entra com senha. Digite a senha abaixo e clique em Entrar uma vez: depois disso o Google fica ligado à sua conta.`;
  }
  const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: string }).code || "") : "";
  const messages: Record<string, string | null> = {
    "auth/popup-closed-by-user": null,
    "auth/cancelled-popup-request": null,
    "auth/popup-blocked": "O navegador bloqueou a janela do Google. Libere pop-ups para este site e tente de novo.",
    "auth/unauthorized-domain": "O login com Google ainda não foi liberado neste endereço. Entre com e-mail e senha por enquanto.",
    "auth/operation-not-allowed": "O login com Google ainda não foi ligado. Entre com e-mail e senha por enquanto.",
    "auth/user-disabled": "Usuario desativado.",
    "auth/network-request-failed": "Sem conexão. Confira a internet e tente de novo.",
  };
  if (code in messages) return messages[code];
  return "Não foi possível entrar com o Google. Tente de novo ou entre com e-mail e senha.";
}
