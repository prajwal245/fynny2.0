-- Safe auto-approve for repeat Tally patterns. Off for every firm until a partner turns it on.
-- Settings live in their own table with row security on and no policy, so only the server (service role) can read or change them:
-- a junior cannot switch it on from the browser.

CREATE TABLE IF NOT EXISTS public.ca_tally_auto_settings (
  ca_firm_id uuid PRIMARY KEY REFERENCES public.ca_firms(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  cap_inr numeric NOT NULL DEFAULT 5000 CHECK (cap_inr > 0 AND cap_inr <= 100000),
  undo_minutes integer NOT NULL DEFAULT 30 CHECK (undo_minutes BETWEEN 10 AND 240),
  enabled_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ca_tally_auto_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_tally_auto_settings FROM anon, authenticated;

-- An entry approved by the firm's rule is marked "auto", so it is never mistaken for a person's approval.
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.ca_tally_postings'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%approval_basis%'
  LOOP
    EXECUTE format('ALTER TABLE public.ca_tally_postings DROP CONSTRAINT %I', c);
  END LOOP;
  ALTER TABLE public.ca_tally_postings
    ADD CONSTRAINT ca_tally_postings_approval_basis_check CHECK (approval_basis IS NULL OR approval_basis IN ('suggested', 'chosen', 'auto'));
END $$;
