// Empresas e selos de exemplo do harness do seletor (formato de GET /api/lead-clients e /api/lead-clients/selos).
export const empresasSeletor = [
  { id: "vexo-adm", name: "Vexo Adm", operacao: "conrado" },
  { id: "advocacia-almeida", name: "Advocacia Almeida", operacao: "gd" },
  { id: "container-led", name: "Container Led", operacao: "gd" },
  { id: "daflo", name: "Daflo", operacao: "gd" },
  { id: "geracao-digital", name: "Geração Digital", operacao: "gd" },
  { id: "gesthor-empresarial", name: "Gesthor Empresarial", operacao: "gd" },
  { id: "hostery-tech", name: "Hostery Tech", operacao: "gd" },
  { id: "iluminus", name: "Iluminus", operacao: "gd" },
  { id: "nous-gestao", name: "Nous Gestão", operacao: "gd" },
  { id: "tinge-brasil", name: "Tinge Brasil", operacao: "gd" },
  { id: "udi-capas", name: "UDI Capas", operacao: "gd" },
  { id: "via-permuta-3", name: "Via Permuta 3", operacao: "gd" },
  { id: "vp-litoral-norte", name: "VP Litoral Norte", operacao: "gd" },
  { id: "vox", name: "VOX", operacao: "gd" },
];

export const selosSeletor = [
  { clientId: "geracao-digital", chipsDesconectados: 1, esperando: 6 },
  { clientId: "nous-gestao", chipsDesconectados: 4, esperando: 9 },
  { clientId: "advocacia-almeida", chipsDesconectados: 1, esperando: 32 },
  { clientId: "daflo", chipsDesconectados: 1, esperando: 0 },
  { clientId: "udi-capas", chipsDesconectados: 1, esperando: 0 },
  { clientId: "tinge-brasil", chipsDesconectados: 0, esperando: 6 },
  { clientId: "container-led", chipsDesconectados: 0, esperando: 26 },
];

export const recentesSeletor = ["geracao-digital", "container-led", "vexo-adm"];
