// O site da Vexo mora em outro projeto. A página antiga que existia aqui saiu em 17/12/2026 (preço e endereço velhos).
export const SITE_INSTITUCIONAL = "https://www.vexoia.com/";

// Mantém os parâmetros de campanha (utm_*, fbclid...) ao mandar a pessoa para o site.
export function urlDoSite(search = ""): string {
  return SITE_INSTITUCIONAL + search;
}
