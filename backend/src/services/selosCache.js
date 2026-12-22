// Cache dos selos do seletor de empresas (GET /api/lead-clients/selos). Folha do grafo de imports: quem muda chip
// (status, exclusão, cadastro, diário do chip) limpa daqui sem importar a rota.
//
// Por quê (22/12/2026): o cache de 60 s guardava a conta antiga; Conrado excluiu um chip e a bolinha vermelha seguiu
// igual, e o chip Secretario aparecia "Desconectado" na tela de chips sem bolinha no seletor.

export const selosCache = new Map();

export function limparCacheSelos() {
  selosCache.clear();
}
