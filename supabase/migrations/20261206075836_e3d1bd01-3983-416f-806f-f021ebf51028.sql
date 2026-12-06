DROP POLICY IF EXISTS "Allow authenticated insert access to petty_cash_sheets" ON public.petty_cash_sheets;
DROP POLICY IF EXISTS "Allow authenticated update access to petty_cash_sheets" ON public.petty_cash_sheets;
DROP POLICY IF EXISTS "tenant_isolation_petty_cash_sheets" ON public.petty_cash_sheets;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.petty_cash_sheets FROM authenticated, anon;