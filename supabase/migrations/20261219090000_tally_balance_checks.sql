-- After a batch is confirmed posted, FynHelp asks the connector for the bank ledger's closing balance on that date and compares it with the
-- statement's own balance. Read only. One row per company, bank ledger and date; asking again resets the row.
CREATE TABLE IF NOT EXISTS public.ca_tally_balance_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ca_firm_id uuid NOT NULL REFERENCES public.ca_firms(id) ON DELETE CASCADE,
  business_id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES public.ca_tally_companies(id) ON DELETE CASCADE,
  bank_ledger text NOT NULL,
  from_date date NOT NULL,
  as_on date NOT NULL,
  expected numeric NOT NULL,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'sent', 'agree', 'differs', 'unknown')),
  tally_balance numeric,
  diff numeric,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  read_at timestamptz,
  UNIQUE (company_id, bank_ledger, as_on)
);
CREATE INDEX IF NOT EXISTS ca_tally_balance_checks_firm_idx ON public.ca_tally_balance_checks (ca_firm_id, business_id, as_on DESC);
ALTER TABLE public.ca_tally_balance_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_tally_balance_checks FROM anon, authenticated;
