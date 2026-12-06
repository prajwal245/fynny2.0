-- Layout memory: where the columns of a bank's statement layout sit, remembered after the AI read one statement of it and the result
-- passed the statement checks. Stores a fingerprint and column positions in points only: no text, no amounts, nothing of the client.
-- One row per firm and layout. Server-only (service role), like ca_ledger_map. Additive and safe to run again.
CREATE TABLE IF NOT EXISTS public.ca_statement_layouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ca_firm_id uuid NOT NULL REFERENCES public.ca_firms(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  hint jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dropped')),
  reads_ok integer NOT NULL DEFAULT 0,
  -- Consecutive statements that did not tie when read with this layout. Two in a row drops it until the AI reads the layout again.
  miss_streak integer NOT NULL DEFAULT 0,
  last_miss_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at timestamptz,
  UNIQUE (ca_firm_id, fingerprint)
);
ALTER TABLE public.ca_statement_layouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_statement_layouts FROM anon, authenticated;
GRANT ALL ON public.ca_statement_layouts TO service_role;
