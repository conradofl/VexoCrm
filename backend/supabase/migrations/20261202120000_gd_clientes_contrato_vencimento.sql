-- Vencimento de contrato da GD (regra do Caio, 01/12/2026).
-- Dois campos novos e opcionais em gd_clientes. Nenhum dado existente é alterado.
-- O Tião (Vigia GD) avisa 20, 10 e 3 dias antes do vencimento de contratos
-- trimestrais, semestrais e anuais. Cliente sem data ou sem tipo não gera alerta.

ALTER TABLE public.gd_clientes
  ADD COLUMN IF NOT EXISTS contrato_inicio  date,
  ADD COLUMN IF NOT EXISTS contrato_periodo text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'gd_clientes_contrato_periodo_check'
  ) THEN
    ALTER TABLE public.gd_clientes
      ADD CONSTRAINT gd_clientes_contrato_periodo_check
      CHECK (contrato_periodo IS NULL OR contrato_periodo IN ('mensal', 'trimestral', 'semestral', 'anual'));
  END IF;
END $$;
