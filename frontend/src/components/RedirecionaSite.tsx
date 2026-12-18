import { useEffect } from "react";
import { urlDoSite } from "@/lib/siteInstitucional";

// Em acesso direto quem redireciona é o vercel.json. Este componente cobre os links internos para /home
// (404 e portal do cliente), que não passam pelo servidor.
export function RedirecionaSite() {
  const destino = urlDoSite(window.location.search);

  useEffect(() => {
    window.location.replace(destino);
  }, [destino]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-6 text-sm text-muted-foreground">
      <a href={destino}>Abrindo o site da Vexo...</a>
    </div>
  );
}
