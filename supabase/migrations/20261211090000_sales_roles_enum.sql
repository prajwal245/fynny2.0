-- Sales roles. A new enum value cannot be used in the transaction that adds it, so the table and policies that use it are in the next migration.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'sales_manager';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'sales_rep';
