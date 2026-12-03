// Entrar com Google (03/12/2026): só entra quem já é usuário do Vexo; conta nova criada pelo Google é apagada e recusada.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { GoogleLoginError, decideGoogleLogin, googleLoginErrorMessage, hasVexoAccessClaims } from "@/lib/googleLogin";

const fb = vi.hoisted(() => ({
  loginWithGoogle: vi.fn(),
  getCurrentIdTokenResult: vi.fn(async () => null),
  getPendingGoogleLinkEmail: vi.fn(() => null as string | null),
  linkPendingGoogleCredential: vi.fn(async () => true),
  resetPassword: vi.fn(),
}));
vi.mock("@/lib/firebase", () => fb);
const login = vi.fn(async () => undefined);
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: false, mustChangePassword: false, loading: false, login, defaultRoute: "/" }),
}));
vi.mock("@/components/ui/sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import Login from "@/pages/Login";

describe("regra do login com Google", () => {
  it("conta criada agora pelo Google é apagada e recusada", () => {
    expect(decideGoogleLogin({ isNewUser: true, claims: { role: "client", clientIds: ["x"] } })).toBe("delete_and_refuse");
  });
  it("conta que já existia, sem acesso no Vexo, é recusada sem apagar", () => {
    expect(decideGoogleLogin({ isNewUser: false, claims: {} })).toBe("refuse");
    expect(decideGoogleLogin({ isNewUser: false, claims: { role: "" } })).toBe("refuse");
  });
  it("usuário do Vexo entra (papel ou empresa nas claims)", () => {
    expect(decideGoogleLogin({ isNewUser: false, claims: { role: "admin" } })).toBe("allow");
    expect(hasVexoAccessClaims({ clientIds: ["tinge-brasil"] })).toBe(true);
    expect(hasVexoAccessClaims({ clientIds: [] })).toBe(false);
  });
  it("mensagens claras; fechar a janela não mostra erro", () => {
    expect(googleLoginErrorMessage(new GoogleLoginError("not_registered", "fulano@gmail.com"))).toContain("não tem acesso ao Vexo");
    expect(googleLoginErrorMessage(new GoogleLoginError("needs_link", "ana@empresa.com"))).toContain("já entra com senha");
    expect(googleLoginErrorMessage({ code: "auth/popup-closed-by-user" })).toBeNull();
    expect(googleLoginErrorMessage({ code: "auth/operation-not-allowed" })).toContain("ainda não foi ligado");
    expect(googleLoginErrorMessage({ code: "auth/unauthorized-domain" })).toContain("não foi liberado");
  });
});

describe("tela de login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fb.getPendingGoogleLinkEmail.mockReturnValue(null);
  });

  const renderLogin = () =>
    render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

  it("mostra o botão e recusa e-mail sem cadastro com mensagem clara", async () => {
    fb.loginWithGoogle.mockRejectedValueOnce(new GoogleLoginError("not_registered", "estranho@gmail.com"));
    renderLogin();
    fireEvent.click(screen.getByTestId("login-google"));
    await waitFor(() => expect(screen.getByText(/estranho@gmail.com não tem acesso ao Vexo/)).toBeTruthy());
  });

  it("e-mail que entra por senha: preenche o e-mail, pede a senha e liga o Google depois do login", async () => {
    fb.loginWithGoogle.mockRejectedValueOnce(new GoogleLoginError("needs_link", "ana@empresa.com"));
    renderLogin();
    fireEvent.click(screen.getByTestId("login-google"));
    await waitFor(() => expect(screen.getByText(/já entra com senha/)).toBeTruthy());
    expect((screen.getByDisplayValue("ana@empresa.com") as HTMLInputElement).value).toBe("ana@empresa.com");

    fb.getPendingGoogleLinkEmail.mockReturnValue("ana@empresa.com");
    const senha = document.querySelector('input[type="password"]') as HTMLInputElement;
    fireEvent.change(senha, { target: { value: "senhaForte123" } });
    fireEvent.submit(senha.closest("form")!);
    await waitFor(() => expect(fb.linkPendingGoogleCredential).toHaveBeenCalledTimes(1));
    expect(login).toHaveBeenCalledWith("ana@empresa.com", "senhaForte123");
  });

  it("usuário do Vexo entra sem erro", async () => {
    fb.loginWithGoogle.mockResolvedValueOnce({ uid: "u1" });
    renderLogin();
    fireEvent.click(screen.getByTestId("login-google"));
    await waitFor(() => expect(fb.getCurrentIdTokenResult).toHaveBeenCalled());
    expect(screen.queryByText(/não tem acesso/)).toBeNull();
  });
});
