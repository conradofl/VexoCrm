import { describe, it, expect } from "vitest";
import { removerSenha, CAMPOS_BRIEFING } from "../domains/geracaoDigital/briefingExtract.js";

// Senha de cliente nunca entra no briefing (revisão da máquina de entrada, 30/11/2026).
describe("removerSenha", () => {
  it("mantém o usuário e corta a senha ditada junto", () => {
    expect(removerSenha("@burgerflow.br com senha burger123flow")).toBe("@burgerflow.br");
    expect(removerSenha("User: @sorrisoclean | Senha: dentes2026")).toBe("User: @sorrisoclean");
    expect(removerSenha("burgerflowbr@gmail.com / password: x9")).toBe("burgerflowbr@gmail.com");
    expect(removerSenha("fb.com/pagina, a senha é a mesma")).toBe("fb.com/pagina");
  });

  it("zera o campo quando ele só tem a senha", () => {
    expect(removerSenha("Senha: abc123")).toBe("");
    expect(removerSenha("token 998877")).toBe("");
  });

  it("não mexe em valor sem senha", () => {
    expect(removerSenha("@vox.uberlandialidice")).toBe("@vox.uberlandialidice");
    expect(removerSenha("Será enviado no grupo")).toBe("Será enviado no grupo");
    expect(removerSenha("")).toBe("");
    expect(removerSenha(undefined)).toBe("");
  });

  it("as descrições dos campos de acesso pedem só usuário, nunca a senha", () => {
    for (const campo of ["instagram", "facebook", "google"]) {
      expect(CAMPOS_BRIEFING[campo]).toMatch(/NUNCA a senha/);
    }
  });
});
