-- The app kept a client's entity type in the notes record only; ca_clients.entity_type stayed at its default ("Private Limited").
-- Copy what the person chose into the column, for clients whose notes hold JSON with an entityType.
UPDATE public.ca_clients
SET entity_type = (notes::jsonb ->> 'entityType')
WHERE notes IS NOT NULL
  AND notes ~ '^\s*\{'
  AND (notes::jsonb ->> 'entityType') IS NOT NULL
  AND (notes::jsonb ->> 'entityType') <> ''
  AND entity_type IS DISTINCT FROM (notes::jsonb ->> 'entityType');
