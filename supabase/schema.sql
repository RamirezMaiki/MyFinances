-- MI FINANZAS - esquema inicial
-- Ejecutar completo en Supabase > SQL Editor.
-- La clave service_role NUNCA debe utilizarse en el navegador.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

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

-- El segundo usuario se une usando el código que le compartieron.
create or replace function public.join_household(p_invite_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare target_id uuid;
begin
  if auth.uid() is null then raise exception 'Debés iniciar sesión.'; end if;
  if exists (select 1 from public.household_members hm where hm.user_id = auth.uid()) then
    raise exception 'Ya pertenecés a un espacio compartido.';
  end if;
  select h.id into target_id from public.households h
  where h.invite_code = upper(trim(p_invite_code));
  if target_id is null then raise exception 'Código de invitación inválido.'; end if;
  if (select count(*) from public.household_members hm where hm.household_id=target_id) >= 2 then
    raise exception 'Este espacio ya tiene el máximo de dos integrantes.';
  end if;
  insert into public.household_members(household_id,user_id,role)
  values(target_id,auth.uid(),'member');
end;
$$;

alter table public.profiles enable row level security;
alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.transactions enable row level security;

-- Cada usuario solo puede leer/editar su propio perfil.
drop policy if exists "profile select own" on public.profiles;
create policy "profile select own" on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists "profile update own" on public.profiles;
create policy "profile update own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Los integrantes pueden consultar el espacio al que pertenecen.
drop policy if exists "household members can read household" on public.households;
create policy "household members can read household" on public.households for select to authenticated
using (exists (select 1 from public.household_members hm where hm.household_id = id and hm.user_id = auth.uid()));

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
  (scope = 'personal' and owner_id = auth.uid() and household_id is null)
  or
  (scope = 'shared' and owner_id = auth.uid() and exists (
    select 1 from public.household_members hm
    where hm.household_id = transactions.household_id and hm.user_id = auth.uid()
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
  (scope = 'personal' and owner_id = auth.uid() and household_id is null)
  or
  (scope = 'shared' and owner_id = auth.uid() and exists (
    select 1 from public.household_members hm
    where hm.household_id = transactions.household_id and hm.user_id = auth.uid()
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

grant usage on schema public to authenticated;
grant select, update on public.profiles to authenticated;
grant select on public.households to authenticated;
grant select on public.household_members to authenticated;
grant select, insert, update, delete on public.transactions to authenticated;
grant execute on function public.create_household(text) to authenticated;
grant execute on function public.join_household(text) to authenticated;
