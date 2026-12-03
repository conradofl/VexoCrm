-- lead_owner_rotation: a distribuição automática de leads entre os usuários de uma empresa (03/12/2026).
--
-- Uma linha por empresa:
--   enabled      — distribuição ligada. Ligada, ela também fecha a visão do operador: ele passa a ver só os leads dele
--                  e só as conversas do(s) chip(s) dele (decisão do Conrado, 03/12/2026). Gestor continua vendo tudo.
--   member_uids  — quem entra no rodízio (uid do Firebase), na ordem da volta.
--   cursor       — de quem é a vez. Incremento atômico (UPDATE ... RETURNING), mesmo molde de sdr_rotation_state:
--                  nada em memória, o servidor reinicia e a volta continua de onde parou.
--
-- Quem usa: services/leadOwnerRotation.js. Lead novo de formulário/webhook recebe o próximo da volta; lead sem dono
-- que recebe envio de campanha passa a ser do dono do chip que enviou.
--
-- Só cria a tabela. Não toca em nenhum dado existente. Desfazer: DROP TABLE public.lead_owner_rotation.

CREATE TABLE IF NOT EXISTS public.lead_owner_rotation (
  client_id   TEXT        PRIMARY KEY,
  enabled     BOOLEAN     NOT NULL DEFAULT false,
  member_uids TEXT[]      NOT NULL DEFAULT '{}'::text[],
  cursor      INTEGER     NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by  TEXT
);
