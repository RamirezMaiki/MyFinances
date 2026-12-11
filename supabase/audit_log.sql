-- Audit trail for authenticated changes to public application data.
-- Run after schema.sql in Supabase SQL Editor.

create table if not exists public.activity_logs (
  id bigint generated always as identity primary key,
  actor_id uuid,
  entity_table text not null,
  entity_id text,
  operation text not null check (operation in ('INSERT', 'UPDATE', 'DELETE')),
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);

create index if not exists activity_logs_actor_created_idx
  on public.activity_logs(actor_id, created_at desc);

alter table public.activity_logs enable row level security;
revoke all on public.activity_logs from anon, authenticated;
grant select on public.activity_logs to authenticated;

drop policy if exists "users read own activity logs" on public.activity_logs;
create policy "users read own activity logs" on public.activity_logs
  for select to authenticated
  using (actor_id = auth.uid());

create or replace function public.capture_activity_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_row jsonb;
  new_row jsonb;
  source_row jsonb;
  actor uuid;
  record_key text;
begin
  if tg_op = 'INSERT' then
    new_row := to_jsonb(new) - array['invite_code', 'code_hash', 'idempotency_key', 'phone', 'address'];
    source_row := to_jsonb(new);
  elsif tg_op = 'UPDATE' then
    old_row := to_jsonb(old) - array['invite_code', 'code_hash', 'idempotency_key', 'phone', 'address'];
    new_row := to_jsonb(new) - array['invite_code', 'code_hash', 'idempotency_key', 'phone', 'address'];
    source_row := to_jsonb(new);
    if old_row is not distinct from new_row then
      return new;
    end if;
  else
    old_row := to_jsonb(old) - array['invite_code', 'code_hash', 'idempotency_key', 'phone', 'address'];
    source_row := to_jsonb(old);
  end if;

  actor := auth.uid();
  if actor is null then
    actor := nullif(coalesce(
      source_row ->> 'owner_id',
      source_row ->> 'user_id',
      source_row ->> 'created_by',
      source_row ->> 'id'
    ), '')::uuid;
  end if;

  record_key := coalesce(
    source_row ->> 'id',
    (source_row ->> 'household_id') || ':' || (source_row ->> 'user_id'),
    source_row ->> 'user_id'
  );

  insert into public.activity_logs (
    actor_id, entity_table, entity_id, operation, old_data, new_data
  ) values (
    actor, tg_table_name, record_key, tg_op, old_row, new_row
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.capture_activity_log() from public;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'profiles',
    'households',
    'household_members',
    'household_invites',
    'transactions',
    'accounts',
    'categories',
    'budgets',
    'savings_goals',
    'credit_cards',
    'debt_accounts',
    'recurring_items'
  ] loop
    execute format('drop trigger if exists capture_activity_log on public.%I', table_name);
    execute format(
      'create trigger capture_activity_log after insert or update or delete on public.%I for each row execute function public.capture_activity_log()',
      table_name
    );
  end loop;
end;
$$;

notify pgrst, 'reload schema';
