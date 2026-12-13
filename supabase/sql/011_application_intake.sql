-- 011: application intake answers (2026-12)
--
-- The "New application" carousel now asks what the application contains
-- (pieces, counts, prompts, stage, focus). The answers are stored as one
-- jsonb blob; its shape is owned by app/components/applications/intake.ts.
-- Additive only: safe to apply before the deploy.

alter table public.application_requests
  add column if not exists intake jsonb;

alter table public.application_requests
  drop constraint if exists application_requests_intake_check;
alter table public.application_requests
  add constraint application_requests_intake_check
  check (
    intake is null
    or (jsonb_typeof(intake) = 'object' and octet_length(intake::text) <= 20000)
  );

-- Members write it alongside the other request fields. No table-level grant
-- exists for authenticated (only SELECT), so column grants are effective.
grant insert (intake) on public.application_requests to authenticated;
grant update (intake) on public.application_requests to authenticated;
