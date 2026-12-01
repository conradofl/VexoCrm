// Harness da Torre de Clientes (página REAL de src/pages/SuperAdmin.tsx) para abrir em Chromium de verdade.
// O servidor é de mentira: o teste responde a /api/** pelo Playwright. ?tema=escuro liga o modo escuro.
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import "@/index.css";
import SuperAdmin from "@/pages/SuperAdmin";

if (new URLSearchParams(window.location.search).get("tema") === "escuro") {
  document.documentElement.classList.add("dark");
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <SuperAdmin />
  </MemoryRouter>
);
