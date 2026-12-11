-- MI FINANZAS - esquema inicial actualizado
-- Ejecutar completo en Supabase > SQL Editor.
-- La clave service_role NUNCA debe utilizarse en el navegador.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  phone text,
  address text,
  created_at timestamptz not null default now()
);

alter table public.profiles add column if not exists phone text;
alter table public.profiles add column if not exists address text;

create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  invite_code text not null unique default upper(substr(encode(gen_random_bytes(8),'hex'),1,10)),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','member')),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  type text not null check (type in ('income','expense')),
  title text not null check (length(trim(title)) between 1 and 120),
  amount numeric(14,2) not null check (amount > 0),
  category text not null default 'Otros',
  occurred_on date not null default current_date,
  paid_by uuid references auth.users(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  constraint transaction_scope_household_check check (
    (scope = 'personal' and household_id is null)
    or (scope = 'shared' and household_id is not null)
  )
);

create index if not exists transactions_owner_date_idx on public.transactions(owner_id, occurred_on desc);
create index if not exists transactions_household_date_idx on public.transactions(household_id, occurred_on desc);

-- Crear automáticamente el perfil al registrarse.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', ''));
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

-- Un usuario crea el espacio y queda como propietario.
create or replace function public.create_household(p_name text)
returns table(id uuid, name text, invite_code text)
language plpgsql
security definer
set search_path = ''
as $$
declare new_id uuid;
begin
  if auth.uid() is null then raise exception 'Debés iniciar sesión.'; end if;
  if exists (select 1 from public.household_members hm where hm.user_id = auth.uid()) then
    raise exception 'Ya pertenecés a un espacio compartido.';
  end if;
  if length(trim(coalesce(p_name,''))) < 2 then raise exception 'El nombre debe tener al menos 2 caracteres.'; end if;
  insert into public.households(name, created_by) values (trim(p_name), auth.uid())
  returning households.id into new_id;
  insert into public.household_members(household_id,user_id,role)
  values(new_id,auth.uid(),'owner');
  return query select h.id,h.name,h.invite_code from public.households h where h.id=new_id;
end;
$$;

-- Extensiones de módulos financieros
alter table public.transactions add column if not exists idempotency_key uuid;
alter table public.transactions add column if not exists paid_by uuid references auth.users(id) on delete set null;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'transactions_paid_by_shared_expense_check'
      and conrelid = 'public.transactions'::regclass
  ) then
    alter table public.transactions
      add constraint transactions_paid_by_shared_expense_check
      check (paid_by is null or (scope = 'shared' and type = 'expense'));
  end if;
end;
$$;
create unique index if not exists transactions_owner_idempotency_idx
  on public.transactions(owner_id, idempotency_key)
  where idempotency_key is not null;

create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  name text not null check (length(trim(name)) between 1 and 80),
  type text not null check (type in ('cash','bank','debit','credit')),
  balance numeric(14,2) not null default 0,
  created_at timestamptz not null default now(),
  constraint accounts_scope_household_check check (
    (scope = 'personal' and household_id is null)
    or (scope = 'shared' and household_id is not null)
  )
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 60),
  kind text not null check (kind in ('income','expense')),
  scope text not null check (scope in ('personal','shared')),
  created_at timestamptz not null default now(),
  unique(owner_id, household_id, name, kind, scope)
);

create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  category text not null,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  amount numeric(14,2) not null check (amount >= 0),
  created_at timestamptz not null default now(),
  unique(owner_id, household_id, scope, category, month),
  constraint budgets_scope_household_check check (
    (scope = 'personal' and household_id is null)
    or (scope = 'shared' and household_id is not null)
  )
);

create table if not exists public.savings_goals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  name text not null check (length(trim(name)) between 1 and 80),
  target_amount numeric(14,2) not null check (target_amount > 0),
  saved_amount numeric(14,2) not null default 0 check (saved_amount >= 0),
  target_date date,
  created_at timestamptz not null default now(),
  constraint goals_scope_household_check check (
    (scope = 'personal' and household_id is null)
    or (scope = 'shared' and household_id is not null)
  )
);

create table if not exists public.credit_cards (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  name text not null,
  credit_limit numeric(14,2) not null check (credit_limit >= 0),
  used_balance numeric(14,2) not null default 0 check (used_balance >= 0),
  cut_day smallint check (cut_day between 1 and 31),
  due_day smallint check (due_day between 1 and 31),
  created_at timestamptz not null default now()
);

create table if not exists public.debt_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  creditor text not null,
  original_amount numeric(14,2) not null check (original_amount >= 0),
  balance numeric(14,2) not null check (balance >= 0),
  interest_rate numeric(6,3) default 0,
  due_date date,
  created_at timestamptz not null default now()
);

create table if not exists public.recurring_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete cascade,
  scope text not null check (scope in ('personal','shared')),
  type text not null check (type in ('income','expense')),
  title text not null,
  amount numeric(14,2) not null check (amount > 0),
  category text not null,
  next_date date not null,
  frequency text not null check (frequency in ('weekly','monthly','yearly')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.household_invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  code_hash text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists household_invites_lookup_idx on public.household_invites(household_id, expires_at);

create or replace function public.delete_empty_household(p_household_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
begin
  if auth.uid() is null then raise exception 'Debés iniciar sesión.'; end if;

  perform 1
  from public.households h
  where h.id = p_household_id and h.created_by = auth.uid()
  for update;
  if not found then
    raise exception 'No se encontró el espacio o no eres su propietario.';
  end if;

  if exists (select 1 from public.transactions t where t.household_id = p_household_id)
    or exists (select 1 from public.accounts a where a.household_id = p_household_id)
    or exists (select 1 from public.categories c where c.household_id = p_household_id)
    or exists (select 1 from public.budgets b where b.household_id = p_household_id)
    or exists (select 1 from public.savings_goals g where g.household_id = p_household_id)
    or exists (select 1 from public.credit_cards cc where cc.household_id = p_household_id)
    or exists (select 1 from public.debt_accounts d where d.household_id = p_household_id)
    or exists (select 1 from public.recurring_items ri where ri.household_id = p_household_id) then
    raise exception 'No se puede eliminar el espacio porque todavía tiene datos compartidos.';
  end if;

  delete from public.households h where h.id = p_household_id;
end;
$$;

revoke all on function public.delete_empty_household(uuid) from public;
grant execute on function public.delete_empty_household(uuid) to authenticated;

-- Activar RLS en TODAS las tablas
alter table public.profiles enable row level security;
alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.transactions enable row level security;
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.budgets enable row level security;
alter table public.savings_goals enable row level security;
alter table public.credit_cards enable row level security;
alter table public.debt_accounts enable row level security;
alter table public.recurring_items enable row level security;
alter table public.household_invites enable row level security;

-- Cada usuario solo puede leer/editar su propio perfil.
drop policy if exists "profile select own" on public.profiles;
create policy "profile select own" on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists "profile update own" on public.profiles;
create policy "profile update own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Los integrantes pueden consultar el espacio al que pertenecen.
drop policy if exists "household members can read household" on public.households;
create policy "household members can read household" on public.households for select to authenticated
using (exists (select 1 from public.household_members hm where hm.household_id = id and hm.user_id = auth.uid()));

drop policy if exists "owners can update household name" on public.households;
create policy "owners can update household name" on public.households for update to authenticated
using (created_by = auth.uid())
with check (created_by = auth.uid());

-- Función SECURITY DEFINER para consultar membresías sin provocar
-- recursión en la política RLS de household_members.
create or replace function public.is_household_member(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members hm
    where hm.household_id = p_household_id and hm.user_id = auth.uid()
  );
$$;

-- Cada integrante puede consultar las membresías de su propio espacio.
drop policy if exists "members can read own household memberships" on public.household_members;
create policy "members can read own household memberships" on public.household_members for select to authenticated
using (public.is_household_member(household_id));

grant execute on function public.is_household_member(uuid) to authenticated;

-- Movimientos personales: solo propietario. Compartidos: ambos integrantes.
drop policy if exists "read own or shared transactions" on public.transactions;
create policy "read own or shared transactions" on public.transactions for select to authenticated
using (
  (scope = 'personal' and owner_id = auth.uid())
  or
  (scope = 'shared' and exists (
    select 1 from public.household_members hm
    where hm.household_id = transactions.household_id and hm.user_id = auth.uid()
  ))
);

drop policy if exists "insert own or shared transactions" on public.transactions;
create policy "insert own or shared transactions" on public.transactions for insert to authenticated
with check (
  (scope = 'personal' and owner_id = auth.uid() and household_id is null and paid_by is null)
  or
  (scope = 'shared' and owner_id = auth.uid() and exists (
    select 1 from public.household_members hm
    where hm.household_id = transactions.household_id and hm.user_id = auth.uid()
  ) and (
    paid_by is null or exists (
      select 1 from public.household_members payer
      where payer.household_id = transactions.household_id and payer.user_id = transactions.paid_by
    )
  ))
);

drop policy if exists "update own or shared transactions" on public.transactions;
create policy "update own or shared transactions" on public.transactions for update to authenticated
using (
  (scope = 'personal' and owner_id = auth.uid())
  or
  (scope = 'shared' and exists (
    select 1 from public.household_members hm
    where hm.household_id = transactions.household_id and hm.user_id = auth.uid()
  ))
)
with check (
  (scope = 'personal' and owner_id = auth.uid() and household_id is null and paid_by is null)
  or
  (scope = 'shared' and owner_id = auth.uid() and exists (
    select 1 from public.household_members hm
    where hm.household_id = transactions.household_id and hm.user_id = auth.uid()
  ) and (
    paid_by is null or exists (
      select 1 from public.household_members payer
      where payer.household_id = transactions.household_id and payer.user_id = transactions.paid_by
    )
  ))
);

drop policy if exists "delete own or shared transactions" on public.transactions;
create policy "delete own or shared transactions" on public.transactions for delete to authenticated
using (
  (scope = 'personal' and owner_id = auth.uid())
  or
  (scope = 'shared' and owner_id = auth.uid() and exists (
    select 1 from public.household_members hm
    where hm.household_id = transactions.household_id and hm.user_id = auth.uid()
  ))
);

-- Invites are private: only household owners can create or see them.
drop policy if exists "owners manage household invites" on public.household_invites;
create policy "owners manage household invites" on public.household_invites for all to authenticated
using (exists (
  select 1 from public.household_members hm
  where hm.household_id = household_invites.household_id
    and hm.user_id = auth.uid() and hm.role = 'owner'
))
with check (exists (
  select 1 from public.household_members hm
  where hm.household_id = household_invites.household_id
    and hm.user_id = auth.uid() and hm.role = 'owner'
));

-- Políticas genéricas para las tablas de módulos
do $$
declare t text;
begin
  foreach t in array array['accounts','budgets','savings_goals','credit_cards','debt_accounts','recurring_items','categories'] loop
    execute format('drop policy if exists "%s read scoped" on public.%I', t, t);
    execute format($p$create policy "%1$s read scoped" on public.%1$I for select to authenticated using (
      (scope = 'personal' and owner_id = auth.uid()) or
      (scope = 'shared' and exists (select 1 from public.household_members hm where hm.household_id = %1$I.household_id and hm.user_id = auth.uid()))
    )$p$, t);

    execute format('drop policy if exists "%s insert scoped" on public.%I', t, t);
    execute format($p$create policy "%1$s insert scoped" on public.%1$I for insert to authenticated with check (
      (scope = 'personal' and owner_id = auth.uid() and household_id is null) or
      (scope = 'shared' and owner_id = auth.uid() and exists (select 1 from public.household_members hm where hm.household_id = %1$I.household_id and hm.user_id = auth.uid()))
    )$p$, t);

    execute format('drop policy if exists "%s update scoped" on public.%I', t, t);
    execute format($p$create policy "%1$s update scoped" on public.%1$I for update to authenticated using (
      (scope = 'personal' and owner_id = auth.uid()) or
      (scope = 'shared' and owner_id = auth.uid())
    ) with check (
      (scope = 'personal' and owner_id = auth.uid() and household_id is null) or
      (scope = 'shared' and owner_id = auth.uid() and exists (select 1 from public.household_members hm where hm.household_id = %1$I.household_id and hm.user_id = auth.uid()))
    )$p$, t);

    execute format('drop policy if exists "%s delete scoped" on public.%I', t, t);
    execute format($p$create policy "%1$s delete scoped" on public.%1$I for delete to authenticated using (owner_id = auth.uid())$p$, t);
  end loop;
end $$;

-- Reemplaza el código permanente por un código firmado por hash y de uso único.
create or replace function public.join_household(p_invite_code text)
returns void
language plpgsql
security definer
set search_path = ''
set row_security = off
as $$
declare
  target_invite public.household_invites%rowtype;
  code_value text;
begin
  if auth.uid() is null then raise exception 'Debés iniciar sesión.'; end if;
  code_value := upper(trim(coalesce(p_invite_code,'')));
  if length(code_value) < 8 then raise exception 'Código de invitación inválido.'; end if;
  if exists (select 1 from public.household_members hm where hm.user_id = auth.uid()) then
    raise exception 'Ya pertenecés a un espacio compartido.';
  end if;
  select i.* into target_invite
  from public.household_invites i
  where i.code_hash = encode(digest(code_value, 'sha256'), 'hex')
    and i.used_at is null and i.revoked_at is null
    and i.expires_at > now()
  limit 1
  for update;
  if target_invite.id is null then raise exception 'Código de invitación inválido, revocado o vencido.'; end if;
  if (select count(*) from public.household_members hm where hm.household_id=target_invite.household_id) >= 2 then
    raise exception 'Este espacio ya tiene el máximo de dos integrantes.';
  end if;
  insert into public.household_members(household_id,user_id,role)
  values(target_invite.household_id,auth.uid(),'member');
  update public.household_invites set used_at=now() where id=target_invite.id;
end;
$$;

revoke all on function public.join_household(text) from public;
grant execute on function public.join_household(text) to authenticated;

-- Permisos de acceso para usuarios autenticados
grant usage on schema public to authenticated;
grant select, update on public.profiles to authenticated;
revoke insert, update, delete on public.households from authenticated;
grant select on public.households to authenticated;
grant update (name) on public.households to authenticated;
grant select on public.household_members to authenticated;
grant select, insert, update, delete on public.transactions to authenticated;
grant select, insert, update, delete on public.accounts to authenticated;
grant select, insert, update, delete on public.categories to authenticated;
grant select, insert, update, delete on public.budgets to authenticated;
grant select, insert, update, delete on public.savings_goals to authenticated;
grant select, insert, update, delete on public.credit_cards to authenticated;
grant select, insert, update, delete on public.debt_accounts to authenticated;
grant select, insert, update, delete on public.recurring_items to authenticated;
grant select, insert, update, delete on public.household_invites to authenticated;
grant execute on function public.create_household(text) to authenticated;

-- Refrescar caché de esquema de PostgREST
notify pgrst, 'reload schema';