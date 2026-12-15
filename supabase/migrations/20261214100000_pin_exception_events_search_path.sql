-- The append-only guard on exception history uses only built-ins (pg_trigger_depth, RAISE). Pinning its search_path clears the
-- "function_search_path_mutable" security lint and changes nothing it does.
ALTER FUNCTION public.ca_exception_events_append_only() SET search_path = '';
