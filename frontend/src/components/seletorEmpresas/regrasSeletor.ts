// Regras do seletor de empresas do topo: grupos por operação, busca sem acento, recentes e selos.
// Puro (sem React) para ser testado direto.

export type Operacao = "conrado" | "gd";

export interface EmpresaDoSeletor {
  id: string;
  name: string;
  /** leads_clients.operacao: "conrado" = Vexo direto, "gd" = GD parceria. */
  operacao?: Operacao | string | null;
}

export interface SeloEmpresa {
  /** Chips da empresa fora do ar. */
  chipsDesconectados: number;
  /** Pessoas que responderam e esperam retorno. */
  esperando: number;
}

export type GrupoKey = "recentes" | "conrado" | "gd" | "encerradas";

export interface GrupoDoSeletor {
  key: GrupoKey;
  titulo: string;
  empresas: EmpresaDoSeletor[];
}

export const TITULO_GRUPO: Record<GrupoKey, string> = {
  recentes: "Recentes",
  conrado: "Vexo direto",
  gd: "GD parceria",
  encerradas: "Encerradas",
};

/**
 * Empresas encerradas. Vazio de propósito: o Conrado avisa quando VOX e NOUS entram.
 * Empresa aqui sai dos grupos ativos e só aparece em "Encerradas" (recolhido).
 */
export const EMPRESAS_ENCERRADAS: ReadonlySet<string> = new Set<string>();

export const RECENTES_KEY = "vexo.crm.empresas-recentes";
export const MAX_RECENTES = 3;

export function normalizar(texto: string): string {
  return String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/** Nome para mostrar: nunca vazio (empresa sem nome cai no id). */
export function nomeDaEmpresa(empresa: EmpresaDoSeletor): string {
  return String(empresa.name || "").trim() || String(empresa.id || "").trim() || "Empresa";
}

export function bateNaBusca(empresa: EmpresaDoSeletor, busca: string): boolean {
  const termo = normalizar(busca);
  if (!termo) return true;
  return normalizar(nomeDaEmpresa(empresa)).includes(termo) || normalizar(empresa.id).includes(termo);
}

const porNome = (a: EmpresaDoSeletor, b: EmpresaDoSeletor) => nomeDaEmpresa(a).localeCompare(nomeDaEmpresa(b), "pt-BR");

/**
 * Monta os grupos na ordem da tela: Recentes (só sem busca), Vexo direto, GD parceria, Encerradas.
 * Empresa sem operação conhecida cai em GD parceria (o padrão do banco para as antigas).
 * Encerradas sempre vem, mesmo vazio, para o grupo recolhido existir.
 */
export function montarGrupos(
  empresas: EmpresaDoSeletor[],
  { busca = "", recentes = [] as string[], encerradas = EMPRESAS_ENCERRADAS } = {}
): GrupoDoSeletor[] {
  const filtradas = empresas.filter((e) => bateNaBusca(e, busca));
  const ativas = filtradas.filter((e) => !encerradas.has(e.id));
  const grupos: GrupoDoSeletor[] = [];

  if (!normalizar(busca)) {
    const porId = new Map(ativas.map((e) => [e.id, e]));
    const lista = recentes.map((id) => porId.get(id)).filter((e): e is EmpresaDoSeletor => Boolean(e)).slice(0, MAX_RECENTES);
    if (lista.length) grupos.push({ key: "recentes", titulo: TITULO_GRUPO.recentes, empresas: lista });
  }

  grupos.push({ key: "conrado", titulo: TITULO_GRUPO.conrado, empresas: ativas.filter((e) => e.operacao === "conrado").sort(porNome) });
  grupos.push({ key: "gd", titulo: TITULO_GRUPO.gd, empresas: ativas.filter((e) => e.operacao !== "conrado").sort(porNome) });
  grupos.push({ key: "encerradas", titulo: TITULO_GRUPO.encerradas, empresas: filtradas.filter((e) => encerradas.has(e.id)).sort(porNome) });
  return grupos;
}

/** Coloca a empresa no topo dos recentes, sem repetir, no máximo 3. */
export function registrarRecente(recentes: string[], id: string): string[] {
  if (!id) return recentes;
  return [id, ...recentes.filter((x) => x !== id)].slice(0, MAX_RECENTES);
}

export function lerRecentes(): string[] {
  try {
    const bruto = window.localStorage.getItem(RECENTES_KEY);
    const lista = bruto ? JSON.parse(bruto) : [];
    return Array.isArray(lista) ? lista.filter((x) => typeof x === "string").slice(0, MAX_RECENTES) : [];
  } catch {
    return [];
  }
}

export function gravarRecentes(recentes: string[]): void {
  try {
    window.localStorage.setItem(RECENTES_KEY, JSON.stringify(recentes.slice(0, MAX_RECENTES)));
  } catch {
    // Sem localStorage (aba anônima): os recentes só valem nesta visita.
  }
}

export function textoSelos(selo: SeloEmpresa | undefined): string[] {
  if (!selo) return [];
  const out: string[] = [];
  if (selo.chipsDesconectados > 0) {
    out.push(`${selo.chipsDesconectados} ${selo.chipsDesconectados > 1 ? "chips desconectados" : "chip desconectado"}`);
  }
  if (selo.esperando > 0) {
    out.push(`${selo.esperando} ${selo.esperando > 1 ? "pessoas esperando resposta" : "pessoa esperando resposta"}`);
  }
  return out;
}

/**
 * Mesma regra da bolinha vermelha (rota /api/lead-clients/selos): chip ativo com estado gravado diferente de
 * "open"/"unknown" está fora do ar. Sem estado ainda ("unknown") não conta como caído.
 */
export function chipForaDoAr(chip: { active?: boolean | null; connection_state?: string | null }): boolean {
  if (chip?.active === false) return false;
  const estado = String(chip?.connection_state || "").trim().toLowerCase();
  return Boolean(estado) && estado !== "open" && estado !== "unknown";
}

/** Faixa da tela de chips: total cadastrado (conta para o limite do plano) e quantos estão fora do ar. */
export function contarChipsDaEmpresa(
  chips: Array<{ active?: boolean | null; connection_state?: string | null }> | null | undefined
): { total: number; conectados: number; desconectados: number } {
  const lista = Array.isArray(chips) ? chips : [];
  const desconectados = lista.filter(chipForaDoAr).length;
  return { total: lista.length, conectados: lista.length - desconectados, desconectados };
}

/** "4 chips de 4 · 3 conectados, 1 desconectado". */
export function textoFaixaDeChips(c: { total: number; conectados: number; desconectados: number }, limite: string): string {
  const base = `${c.total} ${c.total === 1 ? "chip" : "chips"} de ${limite}`;
  if (!c.total) return base;
  if (!c.desconectados) return `${base} · ${c.conectados === 1 ? "conectado" : "todos conectados"}`;
  const con = `${c.conectados} ${c.conectados === 1 ? "conectado" : "conectados"}`;
  const des = `${c.desconectados} ${c.desconectados === 1 ? "desconectado" : "desconectados"}`;
  return `${base} · ${con}, ${des}`;
}
