-- Precision audit: a partner checks a random sample of the matches Recon made on its own, and says right or wrong.
-- One row per match in a sample. Stores the verdict and a note, never a copy of the transaction: the lines are read from their own tables.
-- Server-only table (service role), like ca_ledger_map.
CREATE TABLE IF NOT EXISTS public.ca_match_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ca_firm_id uuid NOT NULL REFERENCES public.ca_firms(id) ON DELETE CASCADE,
  business_id uuid NOT NULL,
  sample_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  match_id uuid NOT NULL,
  stage text NOT NULL,
  verdict text CHECK (verdict IN ('right', 'wrong')),
  note text,
  checked_by uuid,
  checked_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sample_id, match_id)
);
CREATE INDEX IF NOT EXISTS ca_match_audits_firm_idx ON public.ca_match_audits (ca_firm_id, business_id, period_start);
CREATE INDEX IF NOT EXISTS ca_match_audits_sample_idx ON public.ca_match_audits (sample_id);
ALTER TABLE public.ca_match_audits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_match_audits FROM anon, authenticated;
GRANT ALL ON public.ca_match_audits TO service_role;
