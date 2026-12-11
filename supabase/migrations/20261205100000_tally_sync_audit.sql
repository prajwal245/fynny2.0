-- Tally sync: a company's financial year, what each approval rested on, bounded retries, and a history nobody can edit.
-- Nothing here writes to Tally. Additive only: every existing row and status keeps its meaning.

-- The financial year of each Tally company, read by the connector (1.6.0 and later) or confirmed by a partner.
-- An entry is written only inside it; with no year known, nothing is written.
ALTER TABLE public.ca_tally_companies
  ADD COLUMN IF NOT EXISTS books_from date,
  ADD COLUMN IF NOT EXISTS fy_start date,
  ADD COLUMN IF NOT EXISTS fy_end date,
  ADD COLUMN IF NOT EXISTS period_source text CHECK (period_source IN ('tally', 'person')),
  ADD COLUMN IF NOT EXISTS period_confirmed_by uuid,
  ADD COLUMN IF NOT EXISTS period_synced_at timestamptz;

-- What an approval rested on, bounded retries, and a partner's override of a signed-off month.
ALTER TABLE public.ca_tally_postings
  ADD COLUMN IF NOT EXISTS approval_basis text CHECK (approval_basis IN ('suggested', 'chosen')),
  ADD COLUMN IF NOT EXISTS confidence numeric(4, 2),
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS dead_lettered_at timestamptz,
  ADD COLUMN IF NOT EXISTS override_reason text,
  ADD COLUMN IF NOT EXISTS override_by uuid,
  -- A person asked to look in Tally for this entry's id before deciding what to do with a held entry.
  ADD COLUMN IF NOT EXISTS recheck_requested_at timestamptz;

-- "manual": the entry was exported for a person to import into Tally by hand. FynHelp never also writes it.
ALTER TABLE public.ca_tally_postings DROP CONSTRAINT IF EXISTS ca_tally_postings_status_check;
ALTER TABLE public.ca_tally_postings ADD CONSTRAINT ca_tally_postings_status_check
  CHECK (status IN ('queued', 'sent', 'posted', 'failed', 'cancelled', 'manual'));
-- A bank line is still written once: an entry waiting to be imported by hand counts as live.
DROP INDEX IF EXISTS public.ca_tally_postings_live_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS ca_tally_postings_live_uidx ON public.ca_tally_postings (txn_id) WHERE status IN ('queued', 'sent', 'posted', 'manual');

-- Every step an entry or a ledger request goes through, as it happened. Append-only: no one edits or deletes a row.
CREATE TABLE IF NOT EXISTS public.ca_tally_sync_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ca_firm_id uuid NOT NULL REFERENCES public.ca_firms(id) ON DELETE CASCADE,
  business_id uuid,
  company_id uuid,
  posting_id uuid,
  event text NOT NULL,
  actor_kind text NOT NULL DEFAULT 'system' CHECK (actor_kind IN ('person', 'connector', 'agent', 'system')),
  actor uuid,
  detail text,
  request_xml text,
  reply_xml text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ca_tally_sync_events_posting_idx ON public.ca_tally_sync_events (ca_firm_id, posting_id, created_at);
CREATE INDEX IF NOT EXISTS ca_tally_sync_events_firm_idx ON public.ca_tally_sync_events (ca_firm_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.ca_tally_sync_events_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- A firm being erased removes its rows through the foreign key (a nested trigger); nothing else may change or remove one.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'ca_tally_sync_events is append-only';
END $$;
REVOKE ALL ON FUNCTION public.ca_tally_sync_events_immutable() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ca_tally_sync_events_no_change ON public.ca_tally_sync_events;
CREATE TRIGGER ca_tally_sync_events_no_change BEFORE UPDATE OR DELETE ON public.ca_tally_sync_events
  FOR EACH ROW EXECUTE FUNCTION public.ca_tally_sync_events_immutable();

GRANT SELECT ON public.ca_tally_sync_events TO authenticated;
GRANT ALL ON public.ca_tally_sync_events TO service_role;
ALTER TABLE public.ca_tally_sync_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "firm reads tally sync events" ON public.ca_tally_sync_events;
CREATE POLICY "firm reads tally sync events" ON public.ca_tally_sync_events FOR SELECT TO authenticated USING (public.user_in_ca_firm(ca_firm_id));
NOTIFY pgrst, 'reload schema';
