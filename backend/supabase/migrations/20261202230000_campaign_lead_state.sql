-- campaign_lead_state: o andamento de cada lead em cada campanha numa tabela própria (F2 da reforma do disparo,
-- 02/12/2026). Até aqui ele vivia só em JSON (lead_import_items.normalized_data.campaign_progress e
-- leads.dados.campaign_progress), por linha de planilha, casado por 4 grafias de telefone: editar a campanha trocava o
-- import e o andamento sumia do casamento; a mesma campanha mostrava 4 contagens diferentes na tela.
--
-- Esta migration:
--   1. cria public.vexo_phone_canon(text), a MESMA regra de services/canonicalPhone.js (SQL_CANONICAL_PHONE; o teste
--      test/campaignLeadStateMigration.test.js confere as duas);
--   2. cria a tabela, uma linha por (campanha, telefone canônico);
--   3. liga gatilhos: toda mudança do JSON de andamento (venha de qual caminho vier: motor, webhook, fila, reset de lead)
--      atualiza a tabela NA MESMA transação. Quem lê não muda nesta fase: o JSON continua sendo a fonte;
--   4. copia o andamento que já existe (backfill), ficando com o mais recente quando o mesmo telefone tem duas linhas.
-- Não apaga nem altera nenhum dado existente. Desfazer: DROP TRIGGER/FUNCTION/TABLE (o JSON segue intacto).

CREATE OR REPLACE FUNCTION public.vexo_phone_canon(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT 
  CASE
    WHEN p LIKE '%@g.us' OR p LIKE '%@lid' THEN p
    WHEN length(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g')) = 12 AND regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g') ~ '^55[1-9]{2}[6-9]'
      THEN '55' || substr(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g'), 3, 2) || '9' || substr(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g'), 5)
    WHEN length(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g')) = 10 AND regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g') ~ '^[1-9]{2}[6-9]'
      THEN '55' || substr(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g'), 1, 2) || '9' || substr(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g'), 3)
    WHEN length(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g')) = 10 AND regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g') ~ '^[1-9]{2}[2-5]'
      THEN '55' || regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g')
    WHEN length(regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g')) = 11 AND regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g') ~ '^[1-9]{2}9'
      THEN '55' || regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g')
    ELSE regexp_replace(regexp_replace(p, '@(s\.whatsapp\.net|c\.us)$', '', 'i'), '\D', '', 'g')
  END
$fn$;

CREATE TABLE IF NOT EXISTS public.campaign_lead_state (
  campaign_id         uuid        NOT NULL,
  client_id           text        NOT NULL,
  phone_canon         text        NOT NULL,
  source              text        NOT NULL CHECK (source IN ('planilha', 'crm')),
  lead_import_item_id uuid,
  lead_id             uuid,
  dispatch_id         uuid,
  lead_name           text,
  status              text,
  next_step_index     integer,
  total_steps         integer,
  wait_for_reply      boolean,
  progress_updated_at timestamptz,
  last_reply_at       timestamptz,
  completed_at        timestamptz,
  -- Ramos por resposta (jornada R1-R6, aprovado pelo Conrado em 03/12/2026; o motor preenche a partir da R3):
  current_node        text,        -- id do passo/nó onde o lead está
  wait_until          timestamptz, -- prazo do "sem resposta em N dias"
  branch_taken        text,        -- opção escolhida pelo lead
  end_reason          text CHECK (end_reason IS NULL OR end_reason IN ('sem_interesse', 'encerrado', 'handoff')),
  progress            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  synced_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, phone_canon)
);
CREATE INDEX IF NOT EXISTS idx_campaign_lead_state_client_phone ON public.campaign_lead_state (client_id, phone_canon);
ALTER TABLE public.campaign_lead_state ADD COLUMN IF NOT EXISTS current_node text;
ALTER TABLE public.campaign_lead_state ADD COLUMN IF NOT EXISTS wait_until timestamptz;
ALTER TABLE public.campaign_lead_state ADD COLUMN IF NOT EXISTS branch_taken text;
ALTER TABLE public.campaign_lead_state ADD COLUMN IF NOT EXISTS end_reason text;
CREATE INDEX IF NOT EXISTS idx_campaign_lead_state_wait_until ON public.campaign_lead_state (wait_until) WHERE wait_until IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_campaign_lead_state_node ON public.campaign_lead_state (campaign_id, current_node, status);
CREATE INDEX IF NOT EXISTS idx_campaign_lead_state_waiting
  ON public.campaign_lead_state (client_id, campaign_id) WHERE status IN ('aguardando_usuario', 'aguardando_resposta', 'pendente');

-- Converte sem lançar: JSON antigo tem valores tortos (texto em campo de número/data). Gatilho que lança derrubaria a
-- gravação do andamento, e isso nunca pode acontecer por causa do espelho.
CREATE OR REPLACE FUNCTION public.vexo_try_int(v text) RETURNS integer LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE WHEN v ~ '^-?[0-9]{1,9}$' THEN v::integer END
$fn$;
CREATE OR REPLACE FUNCTION public.vexo_try_ts(v text) RETURNS timestamptz LANGUAGE plpgsql IMMUTABLE AS $fn$
BEGIN
  IF v IS NULL OR v = '' THEN RETURN NULL; END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN RETURN NULL;
END
$fn$;

-- Grava (ou atualiza, se o andamento for igual ou mais novo) uma linha do espelho.
CREATE OR REPLACE FUNCTION public.vexo_campaign_lead_state_upsert(
  p_campaign_id text, p_client_id text, p_phone text, p_source text, p_item_id uuid, p_lead_id uuid, p_prog jsonb
) RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  v_canon text := public.vexo_phone_canon(p_phone);
  v_updated timestamptz := public.vexo_try_ts(p_prog->>'updatedAt');
BEGIN
  IF p_campaign_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR coalesce(v_canon, '') = '' OR jsonb_typeof(p_prog) <> 'object' THEN
    RETURN;
  END IF;
  INSERT INTO public.campaign_lead_state AS s (
    campaign_id, client_id, phone_canon, source, lead_import_item_id, lead_id, dispatch_id, lead_name, status,
    next_step_index, total_steps, wait_for_reply, progress_updated_at, last_reply_at, completed_at, progress, synced_at
  ) VALUES (
    p_campaign_id::uuid, p_client_id, v_canon, p_source, p_item_id, p_lead_id,
    CASE WHEN p_prog->>'dispatchId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (p_prog->>'dispatchId')::uuid END,
    p_prog->>'leadName', p_prog->>'status', public.vexo_try_int(p_prog->>'nextStepIndex'), public.vexo_try_int(p_prog->>'totalSteps'),
    CASE WHEN p_prog->>'waitForReply' IN ('true', 'false') THEN (p_prog->>'waitForReply')::boolean END,
    v_updated, public.vexo_try_ts(p_prog->>'lastReplyAt'), public.vexo_try_ts(p_prog->>'completedAt'), p_prog, now()
  )
  ON CONFLICT (campaign_id, phone_canon) DO UPDATE SET
    client_id = EXCLUDED.client_id, source = EXCLUDED.source, lead_import_item_id = EXCLUDED.lead_import_item_id,
    lead_id = EXCLUDED.lead_id, dispatch_id = EXCLUDED.dispatch_id, lead_name = EXCLUDED.lead_name, status = EXCLUDED.status,
    next_step_index = EXCLUDED.next_step_index, total_steps = EXCLUDED.total_steps, wait_for_reply = EXCLUDED.wait_for_reply,
    progress_updated_at = EXCLUDED.progress_updated_at, last_reply_at = EXCLUDED.last_reply_at,
    completed_at = EXCLUDED.completed_at, progress = EXCLUDED.progress, synced_at = now()
  WHERE s.progress_updated_at IS NULL OR EXCLUDED.progress_updated_at IS NULL OR EXCLUDED.progress_updated_at >= s.progress_updated_at;
END
$fn$;

-- Gatilho: espelha o JSON de andamento. Chave que sumiu do JSON (reset do lead) apaga a linha DESTA origem.
-- Qualquer erro aqui vira aviso: o espelho nunca impede a gravação do andamento.
CREATE OR REPLACE FUNCTION public.vexo_campaign_lead_state_sync() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  v_new jsonb; v_old jsonb; v_source text; v_item uuid; v_lead uuid; r record;
BEGIN
  BEGIN
    IF TG_TABLE_NAME = 'lead_import_items' THEN
      v_source := 'planilha'; v_item := NEW.id; v_lead := NEW.lead_id;
      v_new := NEW.normalized_data->'campaign_progress';
      v_old := CASE WHEN TG_OP = 'UPDATE' THEN OLD.normalized_data->'campaign_progress' END;
    ELSE
      v_source := 'crm'; v_item := NULL; v_lead := NEW.id;
      v_new := NEW.dados->'campaign_progress';
      v_old := CASE WHEN TG_OP = 'UPDATE' THEN OLD.dados->'campaign_progress' END;
    END IF;
    IF jsonb_typeof(v_new) = 'object' THEN
      FOR r IN SELECT key, value FROM jsonb_each(v_new) LOOP
        IF coalesce(jsonb_typeof(v_old), '') <> 'object' OR (v_old->r.key) IS DISTINCT FROM r.value THEN
          PERFORM public.vexo_campaign_lead_state_upsert(r.key, NEW.client_id, NEW.telefone, v_source, v_item, v_lead, r.value);
        END IF;
      END LOOP;
    END IF;
    IF jsonb_typeof(v_old) = 'object' THEN
      DELETE FROM public.campaign_lead_state s
       WHERE s.phone_canon = public.vexo_phone_canon(NEW.telefone)
         AND s.campaign_id::text IN (SELECT k FROM jsonb_object_keys(v_old) k
                                      WHERE coalesce(jsonb_typeof(v_new), '') <> 'object' OR NOT (v_new ? k))
         AND ((v_source = 'planilha' AND s.lead_import_item_id = v_item) OR (v_source = 'crm' AND s.lead_id = v_lead));
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'campaign_lead_state sync falhou (%): %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS trg_campaign_lead_state_items ON public.lead_import_items;
DROP TRIGGER IF EXISTS trg_campaign_lead_state_items_ins ON public.lead_import_items;
DROP TRIGGER IF EXISTS trg_campaign_lead_state_items_upd ON public.lead_import_items;
CREATE TRIGGER trg_campaign_lead_state_items_ins
  AFTER INSERT ON public.lead_import_items
  FOR EACH ROW
  WHEN (NEW.normalized_data ? 'campaign_progress')
  EXECUTE FUNCTION public.vexo_campaign_lead_state_sync();
-- No UPDATE também quando o andamento SUMIU (reset do lead apaga a chave inteira).
CREATE TRIGGER trg_campaign_lead_state_items_upd
  AFTER UPDATE OF normalized_data, telefone ON public.lead_import_items
  FOR EACH ROW
  WHEN ((NEW.normalized_data ? 'campaign_progress' OR OLD.normalized_data ? 'campaign_progress')
        AND (NEW.normalized_data->'campaign_progress' IS DISTINCT FROM OLD.normalized_data->'campaign_progress' OR NEW.telefone IS DISTINCT FROM OLD.telefone))
  EXECUTE FUNCTION public.vexo_campaign_lead_state_sync();

DROP TRIGGER IF EXISTS trg_campaign_lead_state_leads ON public.leads;
DROP TRIGGER IF EXISTS trg_campaign_lead_state_leads_ins ON public.leads;
DROP TRIGGER IF EXISTS trg_campaign_lead_state_leads_upd ON public.leads;
CREATE TRIGGER trg_campaign_lead_state_leads_ins
  AFTER INSERT ON public.leads
  FOR EACH ROW
  WHEN (NEW.dados ? 'campaign_progress')
  EXECUTE FUNCTION public.vexo_campaign_lead_state_sync();
-- No UPDATE também quando o andamento SUMIU (reset do lead apaga a chave inteira).
CREATE TRIGGER trg_campaign_lead_state_leads_upd
  AFTER UPDATE OF dados, telefone ON public.leads
  FOR EACH ROW
  WHEN ((NEW.dados ? 'campaign_progress' OR OLD.dados ? 'campaign_progress')
        AND (NEW.dados->'campaign_progress' IS DISTINCT FROM OLD.dados->'campaign_progress' OR NEW.telefone IS DISTINCT FROM OLD.telefone))
  EXECUTE FUNCTION public.vexo_campaign_lead_state_sync();

-- Backfill: o andamento que já existe, do mais antigo para o mais novo (o upsert fica com o mais recente).
DO $bf$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT x.* FROM (
      SELECT i.client_id, i.telefone, 'planilha' AS source, i.id AS item_id, i.lead_id, p.key, p.value
        FROM public.lead_import_items i
        CROSS JOIN LATERAL jsonb_each(i.normalized_data->'campaign_progress') p
       WHERE jsonb_typeof(i.normalized_data->'campaign_progress') = 'object'
      UNION ALL
      SELECT l.client_id, l.telefone, 'crm', NULL::uuid, l.id, p.key, p.value
        FROM public.leads l
        CROSS JOIN LATERAL jsonb_each(l.dados->'campaign_progress') p
       WHERE jsonb_typeof(l.dados->'campaign_progress') = 'object'
    ) x
    ORDER BY public.vexo_try_ts(x.value->>'updatedAt') ASC NULLS FIRST
  LOOP
    PERFORM public.vexo_campaign_lead_state_upsert(r.key, r.client_id, r.telefone, r.source, r.item_id, r.lead_id, r.value);
  END LOOP;
END
$bf$;
