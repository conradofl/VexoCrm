/**
 * Clientes da GD como estão no banco (gd_clientes + gd_estados). Até 17/12/2026 a Wandinha consultava colunas que não
 * existem (empresa, telefone, estado, valor_mensal, prazo_vence_em), o erro era engolido e virava "não encontrei".
 * Aqui nada engole erro: banco com problema tem de aparecer como problema.
 */
export async function buscarClientesGd(termo, pool) {
  const { rows } = await pool.query(
    `SELECT c.id, c.nome, c.aprovador_nome, c.aprovador_telefone, c.contract_id IS NOT NULL AS tem_contrato, c.drive_url,
            c.briefing_agendado_inicio, COALESCE(e.rotulo_interno, c.estado_atual) AS etapa
       FROM public.gd_clientes c
       LEFT JOIN public.gd_estados e ON e.codigo = c.estado_atual
      WHERE c.dono_client_id = 'geracao-digital'
        AND (c.nome ILIKE $1 OR c.aprovador_nome ILIKE $1 OR ($2 <> '' AND c.aprovador_telefone LIKE '%' || $2))
      ORDER BY c.created_at DESC
      LIMIT 5`,
    [`%${String(termo || "").trim()}%`, (String(termo || "").match(/\d/g) || []).length >= 8 ? String(termo).replace(/\D/g, "").slice(-8) : ""]
  );
  return rows || [];
}

/** Mesma conta da tela: só etapa com prazo em horas corridas. Horas úteis ficam de fora, para não inventar atraso. */
export async function clientesComPrazoVencido(pool) {
  const { rows } = await pool.query(
    `SELECT c.id, c.nome, e.rotulo_interno AS estado, c.estado_desde + make_interval(hours => e.prazo_horas) AS prazo_vence_em
       FROM public.gd_clientes c
       JOIN public.gd_estados e ON e.codigo = c.estado_atual
      WHERE c.dono_client_id = 'geracao-digital' AND e.prazo_contagem = 'horas_corridas' AND e.prazo_horas IS NOT NULL
        AND c.estado_desde + make_interval(hours => e.prazo_horas) < NOW()
      ORDER BY 4 ASC
      LIMIT 10`
  );
  return rows || [];
}
