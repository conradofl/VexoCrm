import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { RootRouteHandler } from "../App";
import { RedirecionaSite } from "../components/RedirecionaSite";

const auth = { isAuthenticated: false, isClientUser: false, defaultRoute: "/crm/dashboard" };
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth, AuthProvider: ({ children }: { children: unknown }) => children }));

const original = window.location;
const replace = vi.fn();
const abrirEm = (hostname: string, search = "") =>
  Object.defineProperty(window, "location", { writable: true, configurable: true, value: { ...original, hostname, search, replace } });

beforeEach(() => { replace.mockClear(); auth.isAuthenticated = false; });
afterEach(() => Object.defineProperty(window, "location", { writable: true, configurable: true, value: original }));

describe("página antiga da Vexo redireciona para o site", () => {
  it("leva para o vexoia.com mantendo os parâmetros de campanha", () => {
    abrirEm("crm.vexoia.com", "?utm_source=instagram&utm_campaign=tz&fbclid=abc");
    render(<RedirecionaSite />);
    expect(replace).toHaveBeenCalledWith("https://www.vexoia.com/?utm_source=instagram&utm_campaign=tz&fbclid=abc");
  });

  it.each(["crm.vexoia.com", "www.vexoia.com", "localhost"])("a raiz em %s vai para o login e nunca para o site (sem laço)", (host) => {
    abrirEm(host);
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<RootRouteHandler />} />
          <Route path="/login" element={<div>Tela de login</div>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText("Tela de login")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("a raiz leva quem já entrou para o sistema", () => {
    auth.isAuthenticated = true;
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<RootRouteHandler />} />
          <Route path="/crm/dashboard" element={<div>Sistema</div>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText("Sistema")).toBeInTheDocument();
  });

  it.each(["vercel.json", "../vercel.json"])("%s redireciona só /home e /institucional", (arquivo) => {
    const { redirects } = JSON.parse(readFileSync(resolve(process.cwd(), arquivo), "utf8"));
    expect(redirects).toEqual([{ source: "/(home|institucional){/}?", destination: "https://www.vexoia.com/", permanent: true }]);
  });

  it("o código da página antiga não existe mais", () => {
    expect(existsSync(resolve(process.cwd(), "src/pages/LandingPage.tsx"))).toBe(false);
    expect(existsSync(resolve(process.cwd(), "src/pages/LandingPage"))).toBe(false);
  });
});
