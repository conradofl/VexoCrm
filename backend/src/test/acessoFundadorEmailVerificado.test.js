// 03/12/2026: o atalho "fundador por e-mail" dava superadmin a qualquer conta com e-mail @vexoia.com ou
// conradofinzi@gmail.com, mesmo sem verificar o e-mail. O Firebase deixa criar conta com senha usando qualquer e-mail,
// então qualquer pessoa podia virar superadmin. Agora o atalho exige e-mail verificado; claims continuam valendo.
import { describe, expect, it } from "vitest";
import { buildAccessProfile } from "../access/claims.js";

const token = (extra) => ({ uid: "u1", ...extra });

describe("atalho do fundador por e-mail", () => {
  it("e-mail @vexoia.com SEM verificar não vira superadmin", () => {
    const p = buildAccessProfile(token({ email: "invasor@vexoia.com", email_verified: false }));
    expect(p.role).not.toBe("superadmin");
    expect(p.isAdmin).not.toBe(true);
    expect(p.emailVerified).toBe(false);
  });

  it("conradofinzi@gmail.com criado com senha (sem verificar) não vira superadmin", () => {
    const p = buildAccessProfile(token({ email: "conradofinzi@gmail.com" }));
    expect(p.role).not.toBe("superadmin");
  });

  it("e-mail do fundador verificado (ex.: entrou pelo Google) continua superadmin", () => {
    const p = buildAccessProfile(token({ email: "time@vexoia.com", email_verified: true }));
    expect(p.role).toBe("superadmin");
    expect(p.isAdmin).toBe(true);
  });

  it("caso real do Conrado (conradofl@gmail.com, não verificado, isAdmin na claim) não muda", () => {
    const p = buildAccessProfile(token({ email: "conradofl@gmail.com", email_verified: false, role: "internal", isAdmin: true }));
    expect(p.role).toBe("internal");
    expect(p.isAdmin).toBe(true);
  });
});
