// A Wandinha só enxerga empresas da operação da GD (leads_clients.operacao = 'gd').
// Regra do Conrado, 18/12/2026: ela não acessa empresas nem dados da operação dele.
// Nome desconhecido não cai em empresa nenhuma (antes caía na Nous).

export const RECUSA_FORA_DA_GD =
  "Essa empresa não é da operação da GD, então não tenho acesso a ela. Se ela deveria ser da GD, peça ao Conrado para conferir o cadastro.";

const normalizar = (s) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");

const APELIDOS = { nus: "nous", gd: "geracaodigital" };

/** Ids de todas as empresas da GD. Falha de banco devolve lista vazia (fecha, não abre). */
export async function idsDasEmpresasGd(pool) {
  try {
    const { rows } = await pool.query(`SELECT id FROM public.leads_clients WHERE operacao = 'gd' ORDER BY id`);
    return rows.map((r) => r.id);
  } catch (err) {
    console.warn("[Wandinha] Não consegui ler as empresas da GD:", err.message);
    return [];
  }
}

/**
 * Acha uma empresa da GD por id ou nome.
 * Devolve { clientId, clientName } ou { erro } (nunca inventa e nunca cai em outra empresa).
 */
export async function empresaDaGd(nomeOuId, pool) {
  const bruto = normalizar(nomeOuId);
  if (!bruto) return { erro: "De qual empresa? Me diga o nome dela no Vexo." };
  const alvo = APELIDOS[bruto] || bruto;

  let rows = [];
  try {
    ({ rows } = await pool.query(`SELECT id, name, operacao FROM public.leads_clients`));
  } catch (err) {
    console.warn("[Wandinha] Não consegui ler as empresas:", err.message);
    return { erro: "Não consegui consultar as empresas agora. Tenta de novo em alguns minutos." };
  }

  const exatas = rows.filter((r) => normalizar(r.id) === alvo || normalizar(r.name) === alvo);
  const achadas = exatas.length
    ? exatas
    : rows.filter((r) => {
        const id = normalizar(r.id);
        const nome = normalizar(r.name);
        return (alvo.length >= 3 && (id.includes(alvo) || nome.includes(alvo))) || (nome && alvo.startsWith(nome));
      });

  const daGd = achadas.filter((r) => r.operacao === "gd");
  if (daGd.length === 1) return { clientId: daGd[0].id, clientName: daGd[0].name || daGd[0].id };
  if (daGd.length > 1) {
    return { erro: `Achei mais de uma empresa da GD com esse nome: ${daGd.map((r) => r.name || r.id).join(", ")}. Qual delas?` };
  }
  if (achadas.length) return { erro: RECUSA_FORA_DA_GD, foraDaGd: true };
  return { erro: "Não achei essa empresa entre as da GD. Qual é o nome dela no Vexo?" };
}
