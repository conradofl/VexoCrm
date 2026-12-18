-- Etapa 1 da camada de agentes: diário de eventos.
-- Duas operações, dois esquemas, dois papéis. Nenhum papel enxerga o outro esquema nem o public.
-- Só INSERT e SELECT: o diário só cresce. Não mexe em tabela existente.
-- Planta: ~/Desktop/projetos/camada-agentes/ETAPA-1-DIARIO.md. Quem grava: src/diario/diario.js (comPapel).
-- Desfazer de vez (apaga dado, pede "pode"): DROP SCHEMA diario_gd CASCADE; DROP SCHEMA diario_conrado CASCADE;
--   DROP ROLE diario_gd_rw; DROP ROLE diario_conrado_rw;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'diario_conrado_rw') THEN
    CREATE ROLE diario_conrado_rw NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'diario_gd_rw') THEN
    CREATE ROLE diario_gd_rw NOLOGIN;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS diario_conrado;
CREATE SCHEMA IF NOT EXISTS diario_gd;
REVOKE ALL ON SCHEMA diario_conrado FROM PUBLIC;
REVOKE ALL ON SCHEMA diario_gd FROM PUBLIC;

-- Mesma forma nos dois esquemas (repetida de propósito, sem função dinâmica).
CREATE TABLE IF NOT EXISTS diario_conrado.eventos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  operacao       text NOT NULL DEFAULT 'conrado' CHECK (operacao = 'conrado'),
  ator           text NOT NULL,              -- chave interna: revisor, var-metas, corte, aviso-aprovar, wandinha, vander, humano:caio
  ator_tipo      text NOT NULL CHECK (ator_tipo IN ('robo', 'secretario', 'humano', 'sistema')),
  acao           text NOT NULL,              -- verbo curto: revisou, avisou, editou_video, propos, aprovou, falhou
  cliente        text,                       -- slug do cliente; nulo = a operação toda
  ocorrido_em    timestamptz NOT NULL,       -- quando aconteceu
  registrado_em  timestamptz NOT NULL DEFAULT now(),
  resultado      text NOT NULL CHECK (resultado IN ('ok', 'falhou', 'pulou', 'aguarda_aprovacao')),
  proximo_passo  text,                       -- o que falta fazer
  proximo_quem   text,                       -- quem faz (robô ou pessoa)
  proximo_ate    timestamptz,                -- prazo (o Fiscal da etapa 4 lê isto)
  origem_ref     text,                       -- id externo: card do Trello, id do lead
  chave_idem     text UNIQUE,                -- evita duplicar no reenvio do pendente
  detalhe        jsonb NOT NULL DEFAULT '{}'::jsonb
                 CHECK (pg_column_size(detalhe) < 16384)  -- nunca segredo, nunca texto de conversa inteiro
);
CREATE INDEX IF NOT EXISTS idx_diario_conrado_cliente ON diario_conrado.eventos (cliente, ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS idx_diario_conrado_ator    ON diario_conrado.eventos (ator, ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS idx_diario_conrado_prazo   ON diario_conrado.eventos (proximo_ate) WHERE proximo_passo IS NOT NULL;

CREATE TABLE IF NOT EXISTS diario_gd.eventos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  operacao       text NOT NULL DEFAULT 'gd' CHECK (operacao = 'gd'),
  ator           text NOT NULL,
  ator_tipo      text NOT NULL CHECK (ator_tipo IN ('robo', 'secretario', 'humano', 'sistema')),
  acao           text NOT NULL,
  cliente        text,
  ocorrido_em    timestamptz NOT NULL,
  registrado_em  timestamptz NOT NULL DEFAULT now(),
  resultado      text NOT NULL CHECK (resultado IN ('ok', 'falhou', 'pulou', 'aguarda_aprovacao')),
  proximo_passo  text,
  proximo_quem   text,
  proximo_ate    timestamptz,
  origem_ref     text,
  chave_idem     text UNIQUE,
  detalhe        jsonb NOT NULL DEFAULT '{}'::jsonb
                 CHECK (pg_column_size(detalhe) < 16384)
);
CREATE INDEX IF NOT EXISTS idx_diario_gd_cliente ON diario_gd.eventos (cliente, ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS idx_diario_gd_ator    ON diario_gd.eventos (ator, ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS idx_diario_gd_prazo   ON diario_gd.eventos (proximo_ate) WHERE proximo_passo IS NOT NULL;

-- Cada papel só no seu.
GRANT USAGE ON SCHEMA diario_conrado TO diario_conrado_rw;
GRANT SELECT, INSERT ON diario_conrado.eventos TO diario_conrado_rw;
GRANT USAGE ON SCHEMA diario_gd TO diario_gd_rw;
GRANT SELECT, INSERT ON diario_gd.eventos TO diario_gd_rw;
