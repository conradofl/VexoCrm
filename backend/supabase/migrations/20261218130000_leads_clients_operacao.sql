-- De qual operação é cada empresa do Vexo (planta de 18/12/2026, "pode planta 1" do Conrado).
--   'gd'      = cliente da Geração Digital em parceria com a Vexo
--   'conrado' = Vexo direto (operação do Conrado)
-- Mesmos valores do diário de eventos (diario_gd / diario_conrado). A Wandinha só lê empresas 'gd'.
-- Preenche antes de travar: o migrate.js roda no boot, e NOT NULL sem dado preenchido derrubaria o deploy.
--
-- Desfazer sem apagar dado:
--   ALTER TABLE public.leads_clients DROP CONSTRAINT IF EXISTS leads_clients_operacao_check;
--   ALTER TABLE public.leads_clients ALTER COLUMN operacao DROP NOT NULL;
-- (DROP COLUMN apaga a marca e pede "pode" à parte.)

ALTER TABLE public.leads_clients ADD COLUMN IF NOT EXISTS operacao text;

-- Decisão do Conrado: só a vexo-adm é dele; todas as demais (geracao-digital e gesthor-empresarial inclusive) são GD.
UPDATE public.leads_clients SET operacao = 'conrado' WHERE id = 'vexo-adm' AND operacao IS NULL;
UPDATE public.leads_clients SET operacao = 'gd' WHERE operacao IS NULL;

ALTER TABLE public.leads_clients ALTER COLUMN operacao SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_clients_operacao_check') THEN
    ALTER TABLE public.leads_clients
      ADD CONSTRAINT leads_clients_operacao_check CHECK (operacao IN ('gd', 'conrado'));
  END IF;
END $$;
