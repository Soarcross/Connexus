-- 010_application_stats.sql -- aggregate stats + leaderboard for the editor area.
--
-- Depends on 009_applications.sql. Safe to re-run.
-- All functions are SECURITY DEFINER (they read across members' rows, which
-- RLS would hide), so each one gates on the caller itself: platform admin or
-- at least one application_editors row, otherwise it raises. They return
-- aggregates only -- no member names, emails, titles or URLs. The leaderboard
-- exposes editors' own name/avatar (already readable by every authenticated
-- user via profiles_select_authenticated).

create or replace function public.application_stats(p_since timestamptz default null)
returns table (
  total_requests bigint,
  open_count bigint,
  claimed_count bigint,
  done_count bigint,
  cancelled_count bigint,
  done_since bigint,
  avg_hours_to_claim double precision,
  avg_hours_to_done double precision
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    or exists (select 1 from public.application_editors e where e.profile_id = auth.uid())
  ) then
    raise exception 'Only editors and platform admins can view application stats';
  end if;

  return query
  select
    count(*)::bigint,
    count(*) filter (where r.status = 'Open')::bigint,
    count(*) filter (where r.status = 'Claimed')::bigint,
    count(*) filter (where r.status = 'Done')::bigint,
    count(*) filter (where r.status = 'Cancelled')::bigint,
    count(*) filter (where r.status = 'Done'
                       and (p_since is null or r.completed_at >= p_since))::bigint,
    (avg(extract(epoch from (r.claimed_at - r.created_at)) / 3600.0)
       filter (where r.claimed_at is not null))::double precision,
    (avg(extract(epoch from (r.completed_at - r.claimed_at)) / 3600.0)
       filter (where r.completed_at is not null and r.claimed_at is not null))::double precision
  from public.application_requests r;
end;
$$;

create or replace function public.application_stats_by_type(p_since timestamptz default null)
returns table (app_type text, done_count bigint, open_count bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    or exists (select 1 from public.application_editors e where e.profile_id = auth.uid())
  ) then
    raise exception 'Only editors and platform admins can view application stats';
  end if;

  return query
  select
    t.app_type,
    count(r.id) filter (where r.status = 'Done'
                          and (p_since is null or r.completed_at >= p_since))::bigint,
    count(r.id) filter (where r.status = 'Open')::bigint
  from (values ('internship'),('program'),('leadership'),('college'),('other')) as t(app_type)
  left join public.application_requests r on r.app_type = t.app_type
  group by t.app_type
  order by t.app_type;
end;
$$;

create or replace function public.editor_leaderboard(
  p_since timestamptz default null,
  p_limit int default 20
)
returns table (
  editor_id uuid,
  full_name text,
  avatar_url text,
  done_count bigint,
  claimed_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    or exists (select 1 from public.application_editors e where e.profile_id = auth.uid())
  ) then
    raise exception 'Only editors and platform admins can view the leaderboard';
  end if;

  return query
  with agg as (
    select r.editor_id as eid,
           count(*) filter (where r.status = 'Done'
                              and (p_since is null or r.completed_at >= p_since)) as done_n,
           count(*) filter (where r.status = 'Done') as done_ever,
           count(*) filter (where r.status = 'Claimed') as claimed_n
    from public.application_requests r
    where r.editor_id is not null
    group by r.editor_id
  )
  select p.id, p.full_name, p.avatar_url,
         coalesce(a.done_n, 0)::bigint,
         coalesce(a.claimed_n, 0)::bigint
  from public.profiles p
  left join agg a on a.eid = p.id
  where exists (select 1 from public.application_editors e where e.profile_id = p.id)
     or coalesce(a.done_ever, 0) > 0
  order by coalesce(a.done_n, 0) desc, p.full_name
  limit greatest(coalesce(p_limit, 20), 0);
end;
$$;

-- Name PUBLIC explicitly: EXECUTE defaults to PUBLIC, which anon inherits.
revoke execute on function public.application_stats(timestamptz) from public, anon, authenticated;
revoke execute on function public.application_stats_by_type(timestamptz) from public, anon, authenticated;
revoke execute on function public.editor_leaderboard(timestamptz, int) from public, anon, authenticated;
grant execute on function public.application_stats(timestamptz) to authenticated;
grant execute on function public.application_stats_by_type(timestamptz) to authenticated;
grant execute on function public.editor_leaderboard(timestamptz, int) to authenticated;
