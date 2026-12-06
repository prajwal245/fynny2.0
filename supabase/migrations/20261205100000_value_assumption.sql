-- The assumption behind the "hours saved" estimate: seconds a person takes per bank line by hand. One number per firm, editable in Settings.
-- Null means the default (45). The card always prints the number it used.
ALTER TABLE public.ca_firms ADD COLUMN IF NOT EXISTS hand_seconds_per_line integer;
DO $$ BEGIN
  ALTER TABLE public.ca_firms ADD CONSTRAINT ca_firms_hand_seconds_per_line_check CHECK (hand_seconds_per_line IS NULL OR hand_seconds_per_line BETWEEN 5 AND 600);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
