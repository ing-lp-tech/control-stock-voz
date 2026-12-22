-- =====================================================================
-- StockVoz · Base de datos Supabase
-- Pegá TODO este archivo en Supabase → SQL Editor → New query → Run.
-- Se puede volver a ejecutar sin perder datos (crea solo lo que falta).
--
-- ANTES DE EJECUTAR: cambiá la clave de administrador en la sección 6
-- (buscá  CAMBIA-ESTA-CLAVE ). Al entrar por primera vez a admin.html
-- la app te va a pedir que la cambies otra vez.
--
-- Diseño de bajo consumo para el plan gratuito:
--   · No usa Supabase Auth, Realtime, Storage ni Edge Functions.
--   · Una sola fila por usuario con su inventario (JSON).
--   · Las tablas están cerradas (RLS sin políticas): solo se accede
--     por las funciones de abajo, que validan usuario y sesión.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;
-- Opcional: aviso automático por WhatsApp (CallMeBot). Si falla, el resto funciona igual.
create extension if not exists pg_net;

-- ---------------------------------------------------------------------
-- 1. Tablas
-- ---------------------------------------------------------------------
create table if not exists public.sv_users (
  id              uuid primary key default gen_random_uuid(),
  username        text not null unique check (username ~ '^[a-z0-9._-]{3,30}$'),
  password_hash   text not null,
  full_name       text not null default '',
  phone           text not null default '',
  business        text not null default '',
  status          text not null default 'pending' check (status in ('pending', 'approved', 'disabled')),
  failed_attempts int  not null default 0,
  locked_until    timestamptz,
  created_at      timestamptz not null default now(),
  approved_at     timestamptz,
  last_login_at   timestamptz
);

create table if not exists public.sv_sessions (
  token_hash text primary key,
  user_id    uuid references public.sv_users(id) on delete cascade,
  is_admin   boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists sv_sessions_user_idx on public.sv_sessions(user_id);

create table if not exists public.sv_data (
  user_id    uuid primary key references public.sv_users(id) on delete cascade,
  items      jsonb not null default '[]'::jsonb,
  history    jsonb not null default '[]'::jsonb,
  rev        int   not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.sv_config (
  key   text primary key,
  value text not null
);

-- Subcuentas (empleados): comparten el inventario de su dueño (owner_id). Seguro de re-ejecutar.
alter table public.sv_users add column if not exists owner_id uuid references public.sv_users(id) on delete cascade;
alter table public.sv_users add column if not exists role text not null default 'owner';
do $$ begin
  alter table public.sv_users add constraint sv_users_role_chk check (role in ('owner', 'employee'));
exception when duplicate_object then null; end $$;
create index if not exists sv_users_owner_idx on public.sv_users(owner_id);

-- Nadie puede leer/escribir las tablas directamente desde la API pública.
alter table public.sv_users    enable row level security;
alter table public.sv_sessions enable row level security;
alter table public.sv_data     enable row level security;
alter table public.sv_config   enable row level security;
revoke all on public.sv_users, public.sv_sessions, public.sv_data, public.sv_config from anon, authenticated;

-- ---------------------------------------------------------------------
-- 1b. Planes, tienda y caja fuerte de claves (v7). Seguro de re-ejecutar: no borra datos.
-- ---------------------------------------------------------------------
alter table public.sv_data add column if not exists extra jsonb not null default '{}'::jsonb;
-- Respaldo: la primera vez que se ejecuta esta versión se guarda una copia completa de cuentas y datos.
-- (Si algo sale mal, se puede restaurar desde estas tablas. Cuando todo funcione, se pueden borrar.)
create table if not exists public.sv_bak_v7_users as table public.sv_users;
create table if not exists public.sv_bak_v7_data  as table public.sv_data;
alter table public.sv_bak_v7_users enable row level security;
alter table public.sv_bak_v7_data  enable row level security;
revoke all on public.sv_bak_v7_users, public.sv_bak_v7_data from anon, authenticated;

alter table public.sv_users add column if not exists plan            text;        -- stock | precios | tienda
alter table public.sv_users add column if not exists plan_requested  text;        -- el que pidió al registrarse
alter table public.sv_users add column if not exists plan_expires_at timestamptz; -- null = sin vencimiento
alter table public.sv_users add column if not exists trial_until     timestamptz; -- prueba gratis de la tienda
alter table public.sv_users add column if not exists photo_limit     int not null default 20;
alter table public.sv_users add column if not exists store_slug      text;        -- dirección: /t/<store_slug>
alter table public.sv_users add column if not exists store_paused    boolean not null default false;
alter table public.sv_users add column if not exists pass_vault      text;        -- copia cifrada de la clave (solo la abre el admin)
alter table public.sv_users add column if not exists pass_vault_at   timestamptz;
-- Cuentas que ya existían: las que usan precios quedan en "Stock + Precios"; el resto en "Stock".
update public.sv_users u set plan = case when exists (
    select 1 from public.sv_data d where d.user_id = u.id and d.extra->'settings'->>'prices' = 'true') then 'precios' else 'stock' end
where u.plan is null;
alter table public.sv_users alter column plan set default 'precios';
alter table public.sv_users alter column plan set not null;
do $$ begin
  alter table public.sv_users add constraint sv_users_plan_chk check (plan in ('stock', 'precios', 'tienda'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.sv_users add constraint sv_users_photo_limit_chk check (photo_limit between 0 and 1000);
exception when duplicate_object then null; end $$;
create unique index if not exists sv_users_store_slug_idx on public.sv_users(store_slug) where store_slug is not null;

-- Direcciones viejas de una tienda: siguen funcionando y llevan a la nueva.
create table if not exists public.sv_store_aliases (
  slug       text primary key,
  user_id    uuid not null references public.sv_users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.sv_store_aliases enable row level security;
revoke all on public.sv_store_aliases from anon, authenticated;

-- Fotos de los productos de la tienda (v7.1). Van aparte del inventario para que sincronizar siga siendo liviano:
-- cada foto llega ya comprimida desde el teléfono (WebP o JPEG, ~50 KB). item_id = id del producto en la app.
create table if not exists public.sv_photos (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.sv_users(id) on delete cascade,
  item_id    text not null,
  mime       text not null check (mime in ('image/webp', 'image/jpeg')),
  data       bytea not null,
  bytes      int not null,
  created_at timestamptz not null default now()
);
create index if not exists sv_photos_owner_idx on public.sv_photos(owner_id, item_id);
alter table public.sv_photos enable row level security;
revoke all on public.sv_photos from anon, authenticated;

-- Pedidos que llegan desde la tienda online (v7.4). Los manda cualquier visitante (sin sesión), por eso van
-- aparte, con límites, y nunca tocan el stock: el comerciante los convierte en venta desde la app.
create table if not exists public.sv_orders (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.sv_users(id) on delete cascade,
  number     int  not null,
  status     text not null default 'new' check (status in ('new', 'done', 'cancelled')),
  name       text not null default '',
  note       text not null default '',
  lines      jsonb not null default '[]'::jsonb,
  totals     jsonb not null default '{}'::jsonb,
  remito_id  text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sv_orders_owner_idx on public.sv_orders(owner_id, created_at desc);
create unique index if not exists sv_orders_number_idx on public.sv_orders(owner_id, number);
alter table public.sv_orders enable row level security;
revoke all on public.sv_orders from anon, authenticated;

-- Estadísticas de la tienda: UNA fila por tienda y por día (la tabla no crece con cada visita).
-- items: { id_del_producto: veces que se abrió }.
create table if not exists public.sv_store_stats (
  owner_id uuid not null references public.sv_users(id) on delete cascade,
  day      date not null,
  visits   int  not null default 0,
  views    int  not null default 0,
  wa       int  not null default 0,
  orders   int  not null default 0,
  items    jsonb not null default '{}'::jsonb,
  primary key (owner_id, day)
);
alter table public.sv_store_stats enable row level security;
revoke all on public.sv_store_stats from anon, authenticated;

-- Comprobantes compartidos (v7.5): link público /c/<token> para ver y descargar el PDF de una venta o remito.
-- Se guarda una copia del comprobante al mandarlo por WhatsApp (unos pocos KB). Se borran solos al año.
create table if not exists public.sv_receipts (
  token      text primary key,
  owner_id   uuid not null references public.sv_users(id) on delete cascade,
  remito_id  text not null,
  data       jsonb not null,
  views      int  not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists sv_receipts_remito_idx on public.sv_receipts(owner_id, remito_id);
alter table public.sv_receipts enable row level security;
revoke all on public.sv_receipts from anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Funciones internas (no expuestas a la API)
-- ---------------------------------------------------------------------
create or replace function public.sv_hash_token(p_token text) returns text
language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
$$;

create or replace function public.sv_new_session(p_user uuid, p_admin boolean, p_hours int) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_exp   timestamptz := now() + make_interval(hours => p_hours);
begin
  delete from sv_sessions where expires_at < now();          -- limpieza: mantiene la tabla chica
  insert into sv_sessions(token_hash, user_id, is_admin, expires_at)
  values (sv_hash_token(v_token), p_user, p_admin, v_exp);
  return json_build_object('token', v_token, 'expires_at', v_exp);
end $$;

-- Contexto de una sesión: quién es (user_id), de quién es el inventario que usa (data_id) y su rol.
-- Un empleado usa el inventario de su dueño, y queda bloqueado si el dueño no está aprobado.
create or replace function public.sv_ctx(p_token text) returns table(user_id uuid, data_id uuid, role text)
language sql stable security definer set search_path = public, extensions as $$
  select u.id, coalesce(u.owner_id, u.id), u.role
  from sv_sessions s
  join sv_users u on u.id = s.user_id
  left join sv_users o on o.id = u.owner_id
  where s.token_hash = sv_hash_token(p_token) and s.expires_at > now() and not s.is_admin
    and u.status = 'approved' and (u.owner_id is null or o.status = 'approved')
$$;

-- Id del inventario de la sesión (el del dueño, también para sus empleados); null si no es válida.
create or replace function public.sv_uid(p_token text) returns uuid
language sql stable security definer set search_path = public, extensions as $$
  select data_id from sv_ctx(p_token)
$$;

-- Plan que rige hoy: la prueba gratis da "tienda"; un plan vencido baja a "stock" (no se borra nada).
create or replace function public.sv_plan_eff(p_plan text, p_expires timestamptz, p_trial timestamptz) returns text
language sql stable set search_path = public, extensions as $$
  select case when p_trial is not null and p_trial > now() then 'tienda'
              when p_expires is not null and p_expires < now() then 'stock'
              else coalesce(p_plan, 'stock') end
$$;

-- Máximo de empleados según el plan (se cambia desde admin.html).
create or replace function public.sv_max_team(p_plan text) returns int
language sql stable security definer set search_path = public, extensions as $$
  select coalesce((select value::int from sv_config where key = 'max_team_' || p_plan),
                  (select value::int from sv_config where key = 'max_team'), 10)
$$;

-- Plan y tienda de una cuenta (siempre la del dueño), para mostrar en la app.
create or replace function public.sv_account(p_owner uuid) returns json
language sql stable security definer set search_path = public, extensions as $$
  select json_build_object(
    'plan', sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until),
    'plan_base', u.plan, 'expires_at', u.plan_expires_at, 'trial_until', u.trial_until,
    'photo_limit', u.photo_limit, 'store_slug', u.store_slug, 'store_paused', u.store_paused,
    'photo_used', (select count(distinct p.item_id) from sv_photos p where p.owner_id = u.id and left(p.item_id, 2) <> '__'),
    'orders_new', (select count(*) from sv_orders o where o.owner_id = u.id and o.status = 'new'),
    'max_team', sv_max_team(sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until)))
  from sv_users u where u.id = p_owner
$$;

-- Guarda la copia cifrada de una clave si llegó una válida (la cifra el navegador con la llave pública del admin).
create or replace function public.sv_vault_ok(p_vault text) returns boolean
language sql immutable as $$
  select p_vault is not null and length(p_vault) between 40 and 2000 and p_vault ~ '^[A-Za-z0-9+/=]+$'
$$;

-- Devuelve null si la sesión de admin es válida; si no, el código de error.
create or replace function public.sv_admin_guard(p_token text, p_allow_default boolean default false) returns text
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from sv_sessions where token_hash = sv_hash_token(p_token) and is_admin and expires_at > now()) then
    return 'admin_session_invalid';
  end if;
  if not p_allow_default and coalesce((select value from sv_config where key = 'admin_must_change'), 'false') = 'true' then
    return 'must_change_password';
  end if;
  return null;
end $$;

-- Envía un WhatsApp al administrador con CallMeBot (si está configurado). Nunca rompe la operación.
create or replace function public.sv_notify_admin(p_text text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare v_phone text; v_key text;
begin
  select value into v_phone from sv_config where key = 'notify_phone';
  select value into v_key   from sv_config where key = 'notify_apikey';
  if coalesce(v_phone, '') = '' or coalesce(v_key, '') = '' then return false; end if;
  begin
    perform net.http_get(
      url    := 'https://api.callmebot.com/whatsapp.php',
      params := jsonb_build_object('phone', v_phone, 'text', p_text, 'apikey', v_key)
    );
    return true;
  exception when others then
    return false;
  end;
end $$;

-- ---------------------------------------------------------------------
-- 3. API pública: cuentas
-- ---------------------------------------------------------------------
drop function if exists public.sv_register(text, text, text, text, text);
create or replace function public.sv_register(p_username text, p_password text, p_full_name text default '', p_phone text default '', p_business text default '',
  p_plan text default 'precios', p_vault text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  v_user text := lower(trim(coalesce(p_username, '')));
  v_name text := left(trim(coalesce(p_full_name, '')), 80);
  v_phone text := left(regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g'), 20);
  v_biz text := left(trim(coalesce(p_business, '')), 80);
  v_plan text := case when p_plan in ('stock', 'precios', 'tienda') then p_plan else 'precios' end;
  v_names json := '{"stock":"Stock","precios":"Stock + Precios","tienda":"Tienda"}';
begin
  if v_user !~ '^[a-z0-9._-]{3,30}$' then return json_build_object('ok', false, 'error', 'invalid_username'); end if;
  if length(coalesce(p_password, '')) < 6 or length(p_password) > 72 then return json_build_object('ok', false, 'error', 'invalid_password'); end if;
  if (select count(*) from sv_users where created_at > now() - interval '1 hour') >= 20 then
    return json_build_object('ok', false, 'error', 'too_many_registrations');      -- freno anti-spam
  end if;
  if exists (select 1 from sv_users where username = v_user) then return json_build_object('ok', false, 'error', 'username_taken'); end if;

  insert into sv_users(username, password_hash, full_name, phone, business, plan, plan_requested, pass_vault, pass_vault_at)
  values (v_user, extensions.crypt(p_password, extensions.gen_salt('bf', 10)), v_name, v_phone, v_biz, v_plan, v_plan,
          case when sv_vault_ok(p_vault) then p_vault end, case when sv_vault_ok(p_vault) then now() end);

  perform sv_notify_admin(format('StockVoz: nueva solicitud de alta. Usuario: %s | Nombre: %s | Tel: %s | Negocio: %s | Plan: %s. Aprobala en admin.html',
    v_user, coalesce(nullif(v_name, ''), '-'), coalesce(nullif(v_phone, ''), '-'), coalesce(nullif(v_biz, ''), '-'), v_names->>v_plan));

  return json_build_object('ok', true, 'status', 'pending', 'username', v_user);
end $$;

drop function if exists public.sv_login(text, text);
create or replace function public.sv_login(p_username text, p_password text, p_vault text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare u sv_users; o sv_users; s json;
begin
  select * into u from sv_users where username = lower(trim(coalesce(p_username, '')));
  if u.id is null then
    perform pg_sleep(0.3);
    return json_build_object('ok', false, 'error', 'invalid_credentials');
  end if;
  if u.locked_until is not null and u.locked_until > now() then return json_build_object('ok', false, 'error', 'locked'); end if;
  if u.password_hash <> extensions.crypt(coalesce(p_password, ''), u.password_hash) then
    update sv_users set failed_attempts = failed_attempts + 1,
      locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else null end
    where id = u.id;
    return json_build_object('ok', false, 'error', 'invalid_credentials');
  end if;

  update sv_users set failed_attempts = 0, locked_until = null,
    last_login_at = case when status = 'approved' then now() else last_login_at end,
    pass_vault    = case when sv_vault_ok(p_vault) then p_vault else pass_vault end,
    pass_vault_at = case when sv_vault_ok(p_vault) then now() else pass_vault_at end
  where id = u.id;

  if u.status <> 'approved' then return json_build_object('ok', true, 'status', u.status); end if;
  -- Un empleado entra solo si la cuenta de su dueño está aprobada.
  if u.owner_id is not null then
    select * into o from sv_users where id = u.owner_id;
    if o.id is null or o.status <> 'approved' then return json_build_object('ok', true, 'status', 'disabled'); end if;
  end if;
  s := sv_new_session(u.id, false, 24 * 30);
  return json_build_object('ok', true, 'status', 'approved', 'token', s->>'token', 'expires_at', s->>'expires_at',
    'user', json_build_object('username', u.username, 'full_name', u.full_name, 'role', u.role,
      'business', coalesce(nullif(o.business, ''), nullif(u.business, ''), ''),
      'owner', case when o.id is null then null else json_build_object('username', o.username, 'full_name', o.full_name) end,
      'account', sv_account(coalesce(u.owner_id, u.id))));
end $$;

create or replace function public.sv_logout(p_token text) returns json
language sql security definer set search_path = public, extensions as $$
  delete from sv_sessions where token_hash = sv_hash_token(p_token);
  select json_build_object('ok', true);
$$;

-- ---------------------------------------------------------------------
-- 4. API pública: datos del inventario (1 fila por usuario)
-- ---------------------------------------------------------------------
-- Datos extra del negocio (clientes y proveedores, remitos). Seguro de re-ejecutar.
alter table public.sv_data add column if not exists extra jsonb not null default '{}'::jsonb;

-- Datos de la tienda que tiene cada producto (los edita solo el dueño desde la app v7.1 o más nueva).
create or replace function public.sv_store_keys() returns text[]
language sql immutable as $$ select array['desc', 'cat', 'shop', 'offer', 'photos', 'newUntil'] $$;

-- Una app de antes de la v7.1 no conoce esos datos y los borraría al guardar: se conservan los que ya había.
create or replace function public.sv_keep_store(p_existing jsonb, p_incoming jsonb) returns jsonb
language sql immutable set search_path = public as $$
  with prev as (
    select x->>'sku' as sku, (select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(x) where key = any(sv_store_keys())) as keep
    from jsonb_array_elements(coalesce(p_existing, '[]'::jsonb)) x
    where jsonb_typeof(x) = 'object' and coalesce(x->>'sku', '') <> ''
  )
  select coalesce(jsonb_agg(case when jsonb_typeof(i) = 'object' then coalesce(o.keep, '{}'::jsonb) || i else i end), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_incoming, '[]'::jsonb)) i
  left join (select distinct on (sku) sku, keep from prev) o on o.sku = i->>'sku'
$$;

-- ---- Ayudas internas para empleados: el servidor decide qué ven y calcula el stock ----
-- Movimientos que llegan y todavía no están guardados (se ignoran los "resumidos").
create or replace function public.sv_new_entries(p_existing jsonb, p_incoming jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'at'), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_incoming, '[]'::jsonb)) x
  where not coalesce((x->>'lite')::boolean, false)
    and coalesce(x->>'id', '') <> ''
    and (x->>'id') not in (select coalesce(y->>'id', '') from jsonb_array_elements(coalesce(p_existing, '[]'::jsonb)) y)
$$;

-- Historial al guardar un empleado: se agregan sus movimientos nuevos (firmados con su usuario); nada existente se toca.
create or replace function public.sv_emp_history(p_existing jsonb, p_new jsonb, p_user text) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(e order by e->>'at' desc), '[]'::jsonb) from (
    select e from (
      select (x - 'voided' - 'corrected' - 'lite') || jsonb_build_object('by', p_user) as e from jsonb_array_elements(p_new) x
      union all
      select y from jsonb_array_elements(coalesce(p_existing, '[]'::jsonb)) y
    ) u order by e->>'at' desc limit 1000
  ) t
$$;

-- Stock al guardar un empleado: se parte del stock guardado y se aplican SOLO sus movimientos nuevos.
-- Así nadie puede cambiar cantidades sin dejar un movimiento registrado con su nombre.
create or replace function public.sv_emp_items(p_existing jsonb, p_incoming jsonb, p_new jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare v_map jsonb := '{}'::jsonb; it jsonb; e jsonb; v_sku text; v_units numeric; v_store text[] := sv_store_keys();
begin
  for it in select value from jsonb_array_elements(coalesce(p_existing, '[]'::jsonb)) loop
    if coalesce(it->>'sku', '') <> '' then v_map := v_map || jsonb_build_object(it->>'sku', it); end if;
  end loop;
  -- Datos del producto (marca, prenda, etiquetas…) pueden venir del empleado; el stock, los precios y lo de la
  -- tienda (fotos, descripción, categoría, oferta) no: los pone solo el dueño y se conservan los guardados.
  for it in select value from jsonb_array_elements(coalesce(p_incoming, '[]'::jsonb)) loop
    v_sku := it->>'sku';
    if coalesce(v_sku, '') = '' then continue; end if;
    if v_map ? v_sku then
      v_map := jsonb_set(v_map, array[v_sku],
        (it - 'units' - 'price' - 'cost' - 'pricePer' - 'priceManual' - 'priceArs' - v_store)
        || (select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(v_map->v_sku)
            where key in ('price', 'cost', 'pricePer', 'priceManual', 'priceArs') or key = any(v_store))
        || jsonb_build_object('units', coalesce(v_map->v_sku->'units', '0'::jsonb)));
    elsif exists (select 1 from jsonb_array_elements(p_new) x where x->>'sku' = v_sku) then
      v_map := v_map || jsonb_build_object(v_sku, (it - 'price' - 'cost' - 'pricePer' - 'priceManual' - 'priceArs' - v_store) || jsonb_build_object('units', 0));   -- producto nuevo
    end if;
  end loop;
  for e in select value from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) loop
    v_sku := e->>'sku';
    if not (v_map ? v_sku) or jsonb_typeof(e->'before') is distinct from 'number' or jsonb_typeof(e->'after') is distinct from 'number' then continue; end if;
    v_units := coalesce((v_map->v_sku->>'units')::numeric, 0);
    if e->>'kind' = 'count' then v_units := (e->>'after')::numeric;
    elsif coalesce((e->>'abs')::boolean, false) then continue;            -- un empleado no fija el stock a mano
    elsif e->>'kind' in ('in', 'out', 'fix') then v_units := v_units + (e->>'after')::numeric - (e->>'before')::numeric;
    else continue;
    end if;
    v_map := jsonb_set(v_map, array[v_sku, 'units'], to_jsonb(round(greatest(v_units, 0), 2)));
  end loop;
  return coalesce((select jsonb_agg(value) from jsonb_each(v_map)), '[]'::jsonb);
end $$;

-- Lista por id: se agregan los elementos nuevos; los existentes no se modifican.
create or replace function public.sv_union_by_id(p_existing jsonb, p_incoming jsonb, p_user text default null) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(e), '[]'::jsonb) from (
    select y as e from jsonb_array_elements(coalesce(p_existing, '[]'::jsonb)) y
    union all
    select case when p_user is null then x else x || jsonb_build_object('by', p_user) end
    from jsonb_array_elements(coalesce(p_incoming, '[]'::jsonb)) x
    where coalesce(x->>'id', '') <> ''
      and (x->>'id') not in (select coalesce(z->>'id', '') from jsonb_array_elements(coalesce(p_existing, '[]'::jsonb)) z)
  ) t
$$;

-- p_known_rev: la versión que ya tiene el dispositivo. Si no cambió, responde casi vacío (ahorra transferencia).
-- Empleados: reciben el stock (sin el precio de costo), los clientes/proveedores, solo SUS movimientos de las
-- últimas 24 h y SUS remitos.
-- Del resto del historial solo se envía lo mínimo para avisar si una etiqueta numerada ya se escaneó.
create or replace function public.sv_pull(p_token text, p_known_rev int default -1)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare v_uid uuid; v_data uuid; v_role text; v_user text; d sv_data;
begin
  select c.user_id, c.data_id, c.role into v_uid, v_data, v_role from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  select * into d from sv_data where user_id = v_data;
  -- 'account': plan y tienda vigentes, para que un cambio hecho por el admin se vea sin volver a iniciar sesión.
  if d.user_id is null then return json_build_object('ok', true, 'rev', 0, 'items', '[]'::json, 'history', '[]'::json, 'extra', '{}'::json, 'account', sv_account(v_data)); end if;
  if d.rev = p_known_rev then return json_build_object('ok', true, 'rev', d.rev, 'unchanged', true, 'account', sv_account(v_data)); end if;
  if v_role <> 'employee' then
    return json_build_object('ok', true, 'rev', d.rev, 'items', d.items, 'history', d.history, 'extra', d.extra, 'updated_at', d.updated_at, 'account', sv_account(v_data));
  end if;
  select username into v_user from sv_users where id = v_uid;
  return json_build_object('ok', true, 'rev', d.rev, 'updated_at', d.updated_at, 'role', 'employee', 'account', sv_account(v_data),
    'items', (select coalesce(jsonb_agg(i - 'cost'), '[]'::jsonb) from jsonb_array_elements(coalesce(d.items, '[]'::jsonb)) i),
    'history', (select coalesce(jsonb_agg(
        case when e->>'by' = v_user and (e->>'at')::timestamptz > now() - interval '1 day' then e
             else jsonb_build_object('id', e->'id', 'at', e->'at', 'kind', e->'kind', 'sku', e->'sku', 'serial', e->'serial', 'voided', e->'voided', 'lite', true) end
        order by e->>'at' desc), '[]'::jsonb)
      from jsonb_array_elements(d.history) e
      where (e->>'by' = v_user and (e->>'at')::timestamptz > now() - interval '1 day') or (e ? 'serial')),
    'extra', coalesce(d.extra, '{}'::jsonb) || jsonb_build_object('remitos',
      (select coalesce(jsonb_agg(r), '[]'::jsonb) from jsonb_array_elements(coalesce(d.extra->'remitos', '[]'::jsonb)) r where r->>'by' = v_user)));
end $$;

-- Guarda solo si nadie más guardó desde p_base_rev (evita pisar cambios de otro dispositivo).
-- Dueño: guarda todo tal cual. Empleado: el servidor agrega sus movimientos y recalcula el stock.
-- p_v: versión de datos de la app (2 = conoce los datos de la tienda). Las apps viejas no la mandan.
drop function if exists public.sv_push(text, jsonb, jsonb, int);
drop function if exists public.sv_push(text, jsonb, jsonb, int, jsonb);
create or replace function public.sv_push(p_token text, p_items jsonb, p_history jsonb, p_base_rev int, p_extra jsonb default null, p_v int default 0)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid; v_data uuid; v_role text; v_user text; d sv_data; v_rev int; v_new jsonb;
  v_items jsonb := p_items; v_history jsonb := p_history; v_extra jsonb := p_extra;
begin
  select c.user_id, c.data_id, c.role into v_uid, v_data, v_role from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_typeof(p_history) <> 'array' or (p_extra is not null and jsonb_typeof(p_extra) <> 'object') then
    return json_build_object('ok', false, 'error', 'invalid_payload');
  end if;
  if pg_column_size(p_items) + pg_column_size(p_history) + coalesce(pg_column_size(p_extra), 0) > 3500000 then
    return json_build_object('ok', false, 'error', 'payload_too_large');
  end if;
  select * into d from sv_data where user_id = v_data;
  if d.user_id is not null and d.rev <> p_base_rev then
    return json_build_object('ok', false, 'error', 'conflict', 'rev', d.rev);
  end if;

  if v_role = 'employee' then
    select username into v_user from sv_users where id = v_uid;
    v_new := sv_new_entries(d.history, p_history);
    v_history := sv_emp_history(d.history, v_new, v_user);
    v_items := sv_emp_items(d.items, p_items, v_new);
    v_extra := coalesce(d.extra, '{}'::jsonb) || jsonb_build_object(
      'contacts', sv_union_by_id(d.extra->'contacts', p_extra->'contacts'),
      'remitos', sv_union_by_id(d.extra->'remitos', p_extra->'remitos', v_user),
      'remitoSeq', greatest(coalesce((d.extra->>'remitoSeq')::int, 0), coalesce((p_extra->>'remitoSeq')::int, 0)));
  elsif coalesce(p_v, 0) < 2 and d.user_id is not null then
    v_items := sv_keep_store(d.items, p_items);   -- app vieja: no se pierden fotos, descripciones ni categorías
  end if;

  insert into sv_data as t (user_id, items, history, extra, rev, updated_at)
  values (v_data, v_items, v_history, coalesce(v_extra, '{}'::jsonb), 1, now())
  on conflict (user_id) do update
    set items = excluded.items, history = excluded.history, extra = coalesce(v_extra, t.extra), rev = t.rev + 1, updated_at = now()
    where t.rev = p_base_rev
  returning rev into v_rev;

  if v_rev is null then
    return json_build_object('ok', false, 'error', 'conflict', 'rev', (select rev from sv_data where user_id = v_data));
  end if;
  -- Fotos que ya no usa ningún producto (se borró el producto): se eliminan. Las subidas en el último día se respetan
  -- (el producto que las usa puede no haberse guardado todavía). Solo con apps que conocen las fotos.
  -- El logo y las fotos de portada de la tienda ("Mi tienda") también se conservan.
  if coalesce(p_v, 0) >= 2 then
    select extra->'store' into v_new from sv_data where user_id = v_data;
    delete from sv_photos p
    where p.owner_id = v_data and p.created_at < now() - interval '1 day'
      and p.id::text is distinct from (v_new->>'logo')
      and not (jsonb_typeof(v_new->'hero') = 'array' and (v_new->'hero') ? p.id::text)
      and not exists (
        select 1 from jsonb_array_elements(v_items) i
        where jsonb_typeof(i) = 'object' and jsonb_typeof(i->'photos') = 'array' and (i->'photos') ? p.id::text);
  end if;
  return json_build_object('ok', true, 'rev', v_rev);
end $$;

-- Nombre del negocio (sale en los comprobantes, en la tienda y en la app). Solo el dueño.
create or replace function public.sv_set_business(p_token text, p_business text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid; v_role text; v_biz text := left(regexp_replace(trim(coalesce(p_business, '')), '\s+', ' ', 'g'), 80);
begin
  select c.user_id, c.role into v_uid, v_role from sv_ctx(p_token) c;
  if v_uid is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  update sv_users set business = v_biz where id = v_uid;
  update sv_users set business = v_biz where owner_id = v_uid;   -- los empleados ven el mismo nombre
  return json_build_object('ok', true, 'business', v_biz);
end $$;

-- ---- Comprobante compartido por link ----
-- p_remito: el comprobante tal cual está en la app. Devuelve el token del link (siempre el mismo para ese comprobante).
create or replace function public.sv_receipt_link(p_token text, p_remito jsonb)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_data uuid; v_id text := left(coalesce(p_remito->>'id', ''), 64); v_tok text;
begin
  select c.data_id into v_data from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if jsonb_typeof(p_remito) <> 'object' or v_id = '' or jsonb_typeof(p_remito->'lines') <> 'array' or pg_column_size(p_remito) > 60000 then
    return json_build_object('ok', false, 'error', 'invalid_payload');
  end if;
  if (select count(*) from sv_receipts where owner_id = v_data and created_at > now() - interval '1 hour') >= 300 then
    return json_build_object('ok', false, 'error', 'too_many');
  end if;
  delete from sv_receipts where owner_id = v_data and updated_at < now() - interval '365 days';
  select token into v_tok from sv_receipts where owner_id = v_data and remito_id = v_id;
  if v_tok is null then
    v_tok := translate(encode(extensions.gen_random_bytes(12), 'base64'), '+/=', '-_');
    insert into sv_receipts(token, owner_id, remito_id, data) values (v_tok, v_data, v_id, p_remito);
  else
    update sv_receipts set data = p_remito, updated_at = now() where token = v_tok;
  end if;
  return json_build_object('ok', true, 'link', v_tok);
end $$;

-- Lo ve cualquiera que tenga el link (sin sesión): el comprobante y los datos del negocio para armar el PDF.
create or replace function public.sv_receipt_get(p_link text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare r sv_receipts; u sv_users; d sv_data;
begin
  if coalesce(p_link, '') !~ '^[A-Za-z0-9_-]{8,40}$' then return json_build_object('ok', false, 'error', 'not_found'); end if;
  select * into r from sv_receipts where token = p_link;
  if r.token is null then return json_build_object('ok', false, 'error', 'not_found'); end if;
  select * into u from sv_users where id = r.owner_id;
  if u.status <> 'approved' then return json_build_object('ok', false, 'error', 'not_found'); end if;
  select * into d from sv_data where user_id = r.owner_id;
  update sv_receipts set views = views + 1 where token = p_link;
  return json_build_object('ok', true, 'remito', r.data,
    'business', coalesce(nullif(u.business, ''), nullif(u.full_name, ''), u.username), 'owner', u.full_name,
    'doc', coalesce(d.extra->'settings'->'doc', '{}'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 4b. API pública: equipo (empleados de una cuenta). Solo el dueño.
-- ---------------------------------------------------------------------
create or replace function public.sv_team_list(p_token text)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare v_uid uuid; v_role text;
begin
  select c.user_id, c.role into v_uid, v_role from sv_ctx(p_token) c;
  if v_uid is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  return json_build_object('ok', true,
    'max', (select sv_max_team(sv_plan_eff(plan, plan_expires_at, trial_until)) from sv_users where id = v_uid),
    'members', coalesce((select json_agg(json_build_object('id', id, 'username', username, 'full_name', full_name, 'status', status,
        'created_at', created_at, 'last_login_at', last_login_at) order by created_at)
      from sv_users where owner_id = v_uid), '[]'::json));
end $$;

drop function if exists public.sv_team_add(text, text, text, text);
create or replace function public.sv_team_add(p_token text, p_username text, p_password text, p_full_name text default '', p_vault text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid; v_role text; v_user text := lower(trim(coalesce(p_username, ''))); v_max int; v_biz text;
begin
  select c.user_id, c.role into v_uid, v_role from sv_ctx(p_token) c;
  if v_uid is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  if v_user !~ '^[a-z0-9._-]{3,30}$' then return json_build_object('ok', false, 'error', 'invalid_username'); end if;
  if length(coalesce(p_password, '')) < 6 or length(p_password) > 72 then return json_build_object('ok', false, 'error', 'invalid_password'); end if;
  v_max := (select sv_max_team(sv_plan_eff(plan, plan_expires_at, trial_until)) from sv_users where id = v_uid);
  if (select count(*) from sv_users where owner_id = v_uid) >= v_max then return json_build_object('ok', false, 'error', 'team_full', 'max', v_max); end if;
  if exists (select 1 from sv_users where username = v_user) then return json_build_object('ok', false, 'error', 'username_taken'); end if;
  select business into v_biz from sv_users where id = v_uid;
  insert into sv_users(username, password_hash, full_name, business, status, approved_at, owner_id, role, pass_vault, pass_vault_at)
  values (v_user, extensions.crypt(p_password, extensions.gen_salt('bf', 10)), left(trim(coalesce(p_full_name, '')), 80), coalesce(v_biz, ''),
          'approved', now(), v_uid, 'employee', case when sv_vault_ok(p_vault) then p_vault end, case when sv_vault_ok(p_vault) then now() end);
  return json_build_object('ok', true, 'username', v_user);
end $$;

-- p_status: 'approved' | 'disabled' | null (sin cambio) · p_password: null = sin cambio
drop function if exists public.sv_team_update(text, uuid, text, text);
create or replace function public.sv_team_update(p_token text, p_id uuid, p_status text default null, p_password text default null, p_vault text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid; v_role text;
begin
  select c.user_id, c.role into v_uid, v_role from sv_ctx(p_token) c;
  if v_uid is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  if not exists (select 1 from sv_users where id = p_id and owner_id = v_uid) then return json_build_object('ok', false, 'error', 'not_found'); end if;
  if p_status is not null then
    if p_status not in ('approved', 'disabled') then return json_build_object('ok', false, 'error', 'invalid_status'); end if;
    update sv_users set status = p_status where id = p_id;
    if p_status = 'disabled' then delete from sv_sessions where user_id = p_id; end if;
  end if;
  if p_password is not null then
    if length(p_password) < 6 or length(p_password) > 72 then return json_build_object('ok', false, 'error', 'invalid_password'); end if;
    update sv_users set password_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 10)), failed_attempts = 0, locked_until = null,
      pass_vault = case when sv_vault_ok(p_vault) then p_vault end, pass_vault_at = case when sv_vault_ok(p_vault) then now() end
    where id = p_id;
    delete from sv_sessions where user_id = p_id;
  end if;
  return json_build_object('ok', true);
end $$;

create or replace function public.sv_team_remove(p_token text, p_id uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid; v_role text; v_count int;
begin
  select c.user_id, c.role into v_uid, v_role from sv_ctx(p_token) c;
  if v_uid is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  delete from sv_users where id = p_id and owner_id = v_uid;
  get diagnostics v_count = row_count;
  return json_build_object('ok', true, 'count', v_count);
end $$;

-- ---------------------------------------------------------------------
-- 4c. API pública: fotos de los productos (plan Tienda). Las sube y las borra solo el dueño.
-- ---------------------------------------------------------------------
-- p_data: la imagen en base64, ya comprimida en el teléfono. Máximo 3 fotos por producto y
-- "photo_limit" productos con fotos por cuenta (lo fija el admin; 20 por defecto).
create or replace function public.sv_photo_add(p_token text, p_item text, p_mime text, p_data text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_data uuid; v_role text; u sv_users; v_bin bytea; v_id uuid; v_has int;
begin
  select c.data_id, c.role into v_data, v_role from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  select * into u from sv_users where id = v_data;
  if sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until) <> 'tienda' then return json_build_object('ok', false, 'error', 'plan_tienda'); end if;
  -- p_item: id del producto, o '__logo' / '__hero' para el logo y la portada de la tienda (no cuentan en el cupo).
  if coalesce(p_item, '') !~ '^[A-Za-z0-9_-]{1,64}$' then return json_build_object('ok', false, 'error', 'invalid_payload'); end if;
  if p_mime not in ('image/webp', 'image/jpeg') or length(coalesce(p_data, '')) > 220000 then
    return json_build_object('ok', false, 'error', 'invalid_photo');
  end if;
  begin v_bin := decode(p_data, 'base64'); exception when others then return json_build_object('ok', false, 'error', 'invalid_photo'); end;
  -- Tiene que ser de verdad una imagen WebP o JPEG (se miran los primeros bytes del archivo).
  if v_bin is null or length(v_bin) < 100 or length(v_bin) > 160000
     or (p_mime = 'image/jpeg' and substring(v_bin from 1 for 3) <> decode('ffd8ff', 'hex'))
     or (p_mime = 'image/webp' and (substring(v_bin from 1 for 4) <> decode('52494646', 'hex') or substring(v_bin from 9 for 4) <> decode('57454250', 'hex'))) then
    return json_build_object('ok', false, 'error', 'invalid_photo');
  end if;
  select count(*) into v_has from sv_photos where owner_id = v_data and item_id = p_item;
  if v_has >= 3 then return json_build_object('ok', false, 'error', 'photo_max'); end if;
  if v_has = 0 and left(p_item, 2) <> '__' and (select count(distinct item_id) from sv_photos where owner_id = v_data and left(item_id, 2) <> '__') >= u.photo_limit then
    return json_build_object('ok', false, 'error', 'photo_quota', 'limit', u.photo_limit);
  end if;
  insert into sv_photos(owner_id, item_id, mime, data, bytes) values (v_data, p_item, p_mime, v_bin, length(v_bin)) returning id into v_id;
  return json_build_object('ok', true, 'id', v_id, 'account', sv_account(v_data));
end $$;

-- Fotos de la cuenta por id (hasta 24 por llamada). Las ve todo el equipo.
create or replace function public.sv_photos_get(p_token text, p_ids jsonb)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare v_data uuid;
begin
  select c.data_id into v_data from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if jsonb_typeof(p_ids) is distinct from 'array' or jsonb_array_length(p_ids) > 24 then return json_build_object('ok', false, 'error', 'invalid_payload'); end if;
  return json_build_object('ok', true, 'photos', coalesce((
    select json_agg(json_build_object('id', p.id, 'mime', p.mime, 'data', translate(encode(p.data, 'base64'), chr(10), '')))
    from sv_photos p where p.owner_id = v_data and p.id::text in (select jsonb_array_elements_text(p_ids))), '[]'::json));
end $$;

create or replace function public.sv_photo_del(p_token text, p_id uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_data uuid; v_role text;
begin
  select c.data_id, c.role into v_data, v_role from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  delete from sv_photos where id = p_id and owner_id = v_data;
  return json_build_object('ok', true, 'account', sv_account(v_data));
end $$;

-- ---------------------------------------------------------------------
-- 4d. API pública: la tienda online (/t/<dirección>). La ve cualquiera, sin sesión.
-- Solo se publica lo que el dueño marcó "Mostrar en la tienda", y nunca el costo ni el historial.
-- ---------------------------------------------------------------------
create or replace function public.sv_store_get(p_slug text)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare v_slug text := lower(trim(coalesce(p_slug, ''))); u sv_users; d sv_data; v_to text; v_prices boolean;
begin
  if v_slug !~ '^[a-z0-9-]{3,40}$' then return json_build_object('ok', false, 'error', 'store_not_found'); end if;
  select * into u from sv_users where store_slug = v_slug;
  if u.id is null then
    -- Dirección vieja: lleva a la nueva.
    select s.store_slug into v_to from sv_store_aliases a join sv_users s on s.id = a.user_id where a.slug = v_slug and s.store_slug is not null;
    if v_to is not null then return json_build_object('ok', true, 'redirect', v_to); end if;
    return json_build_object('ok', false, 'error', 'store_not_found');
  end if;
  if u.status <> 'approved' or u.owner_id is not null then return json_build_object('ok', false, 'error', 'store_not_found'); end if;
  if sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until) <> 'tienda' then
    return json_build_object('ok', false, 'error', 'store_unavailable', 'name', coalesce(nullif(u.business, ''), u.full_name));
  end if;
  if u.store_paused then return json_build_object('ok', false, 'error', 'store_paused', 'name', coalesce(nullif(u.business, ''), u.full_name)); end if;
  select * into d from sv_data where user_id = u.id;
  v_prices := coalesce(d.extra->'settings'->>'prices', 'false') = 'true';
  return json_build_object('ok', true, 'slug', u.store_slug,
    'name', coalesce(nullif(u.business, ''), nullif(u.full_name, ''), u.username),
    'phone', coalesce(nullif(d.extra->'store'->>'whatsapp', ''), u.phone),
    'store', coalesce(d.extra->'store', '{}'::jsonb),
    'settings', jsonb_strip_nulls(jsonb_build_object('prices', v_prices, 'currency', d.extra->'settings'->'currency',
      'ars', d.extra->'settings'->'ars', 'arsRound', d.extra->'settings'->'arsRound', 'fxFixed', d.extra->'settings'->'fxFixed')),
    'categories', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', c->'id', 'name', c->'name', 'parent', c->'parent')))
      from jsonb_array_elements(coalesce(d.extra->'categories', '[]'::jsonb)) c
      where jsonb_typeof(c) = 'object' and not coalesce((c->>'deleted')::boolean, false)), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', i->'id', 'sku', i->'sku', 'brand', i->'brand', 'type', i->'type', 'desc', i->'desc', 'cat', i->'cat', 'photos', i->'photos',
        'units', i->'units', 'unitName', i->'unitName', 'displayUnit', i->'displayUnit', 'newUntil', i->'newUntil', 'createdAt', i->'createdAt',
        'price', case when v_prices then i->'price' end, 'priceArs', case when v_prices then i->'priceArs' end,
        'pricePer', case when v_prices then i->'pricePer' end, 'offer', case when v_prices then i->'offer' end)))
      from jsonb_array_elements(coalesce(d.items, '[]'::jsonb)) i
      where jsonb_typeof(i) = 'object' and i->>'shop' = 'true'), '[]'::jsonb),
    'updated_at', d.updated_at);
end $$;

-- Una foto de la tienda, solo si es de un producto publicado de una tienda activa.
create or replace function public.sv_store_photo(p_id uuid)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare p sv_photos; u sv_users;
begin
  select * into p from sv_photos where id = p_id;
  if p.id is null then return json_build_object('ok', false, 'error', 'not_found'); end if;
  select * into u from sv_users where id = p.owner_id;
  if u.store_slug is null or u.store_paused or u.status <> 'approved' or sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until) <> 'tienda'
     or (not exists (select 1 from sv_data d, jsonb_array_elements(d.items) i
                    where d.user_id = p.owner_id and jsonb_typeof(i) = 'object' and i->>'shop' = 'true'
                      and jsonb_typeof(i->'photos') = 'array' and (i->'photos') ? p.id::text)
         and not exists (select 1 from sv_data d where d.user_id = p.owner_id
                    and (d.extra->'store'->>'logo' = p.id::text or (jsonb_typeof(d.extra->'store'->'hero') = 'array' and (d.extra->'store'->'hero') ? p.id::text)))) then
    return json_build_object('ok', false, 'error', 'not_found');
  end if;
  return json_build_object('ok', true, 'mime', p.mime, 'data', translate(encode(p.data, 'base64'), chr(10), ''));
end $$;

-- Lo mínimo para la vista previa al compartir el link (WhatsApp, Instagram, Facebook): nombre, descripción y una imagen.
create or replace function public.sv_store_meta(p_slug text)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare u sv_users; d sv_data; v_img text;
begin
  select * into u from sv_users where store_slug = lower(trim(coalesce(p_slug, '')));
  if u.id is null or u.status <> 'approved' or u.store_paused or sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until) <> 'tienda' then
    return json_build_object('ok', false);
  end if;
  select * into d from sv_data where user_id = u.id;
  v_img := coalesce(d.extra->'store'->'hero'->>0,
    (select i->'photos'->>0 from jsonb_array_elements(coalesce(d.items, '[]'::jsonb)) i
     where jsonb_typeof(i) = 'object' and i->>'shop' = 'true' and jsonb_typeof(i->'photos') = 'array' and jsonb_array_length(i->'photos') > 0 limit 1),
    d.extra->'store'->>'logo');
  return json_build_object('ok', true, 'name', coalesce(nullif(u.business, ''), nullif(u.full_name, ''), u.username),
    'about', left(coalesce(d.extra->'store'->>'about', ''), 200), 'image', v_img);
end $$;

-- Tienda activa para recibir pedidos y estadísticas: devuelve el id del dueño o null.
create or replace function public.sv_store_owner(p_slug text) returns uuid
language sql stable security definer set search_path = public, extensions as $$
  select u.id from sv_users u
  where u.store_slug = lower(trim(coalesce(p_slug, ''))) and u.status = 'approved' and u.owner_id is null
    and not u.store_paused and sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until) = 'tienda'
$$;

-- Suma una visita, una vista de producto o un toque en WhatsApp al día de hoy (hora de Argentina).
-- p_kind: 'visit' | 'view' (p_item = id del producto) | 'wa'. La tienda cuenta una vez por persona y día.
create or replace function public.sv_store_hit(p_slug text, p_kind text, p_item text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_owner uuid := sv_store_owner(p_slug); v_day date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if v_owner is null or p_kind not in ('visit', 'view', 'wa') then return json_build_object('ok', false); end if;
  insert into sv_store_stats as t (owner_id, day, visits, views, wa, items)
  values (v_owner, v_day, (p_kind = 'visit')::int, (p_kind = 'view')::int, (p_kind = 'wa')::int,
          case when p_kind = 'view' and coalesce(p_item, '') ~ '^[A-Za-z0-9-]{1,64}$' then jsonb_build_object(p_item, 1) else '{}'::jsonb end)
  on conflict (owner_id, day) do update set
    visits = t.visits + (p_kind = 'visit')::int,
    views  = t.views + (p_kind = 'view')::int,
    wa     = t.wa + (p_kind = 'wa')::int,
    -- Hasta 400 productos distintos por día (freno para que la fila no crezca sin límite).
    items  = case when p_kind = 'view' and coalesce(p_item, '') ~ '^[A-Za-z0-9-]{1,64}$' and ((t.items ? p_item) or (select count(*) from jsonb_object_keys(t.items)) < 400)
                  then t.items || jsonb_build_object(p_item, coalesce((t.items->>p_item)::int, 0) + 1) else t.items end;
  return json_build_object('ok', true);
end $$;

-- Pedido desde la tienda (antes de abrir WhatsApp). El servidor arma las líneas con los datos guardados
-- de cada producto: solo vale lo publicado. El precio es el que mostró la tienda (estimado; se confirma al vender).
-- p_lines: [{ id, qty, mode: 'unit' | 'dozen', price?, cur? }]
create or replace function public.sv_order_add(p_slug text, p_lines jsonb, p_name text default '', p_note text default '')
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_owner uuid := sv_store_owner(p_slug); d sv_data; v_lines jsonb := '[]'::jsonb; v_totals jsonb := '{}'::jsonb;
  l jsonb; it jsonb; v_qty int; v_mode text; v_units numeric; v_price numeric; v_cur text; v_amount numeric; v_n int; v_id uuid;
  v_day date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if v_owner is null then return json_build_object('ok', false, 'error', 'store_not_found'); end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 60 or pg_column_size(p_lines) > 20000 then
    return json_build_object('ok', false, 'error', 'invalid_payload');
  end if;
  -- Frenos anti-abuso: 40 pedidos por hora y 300 sin atender por tienda.
  if (select count(*) from sv_orders where owner_id = v_owner and created_at > now() - interval '1 hour') >= 40
     or (select count(*) from sv_orders where owner_id = v_owner and status = 'new') >= 300 then
    return json_build_object('ok', false, 'error', 'too_many_orders');
  end if;
  select * into d from sv_data where user_id = v_owner;
  if coalesce((d.extra->'store'->'vacation'->>'on')::boolean, false)
     and (coalesce(d.extra->'store'->'vacation'->>'until', '') = '' or (d.extra->'store'->'vacation'->>'until') >= v_day::text) then
    return json_build_object('ok', false, 'error', 'vacation');
  end if;
  for l in select value from jsonb_array_elements(p_lines) loop
    select i into it from jsonb_array_elements(coalesce(d.items, '[]'::jsonb)) i
      where jsonb_typeof(i) = 'object' and i->>'shop' = 'true' and i->>'id' = l->>'id' limit 1;
    if it is null then continue; end if;
    v_qty := case when jsonb_typeof(l->'qty') = 'number' then least(greatest(floor((l->>'qty')::numeric), 0), 9999)::int else 0 end;
    if v_qty = 0 then continue; end if;
    v_mode := case when l->>'mode' = 'dozen' and coalesce(it->>'unitName', 'unidades') = 'unidades' then 'dozen' else 'unit' end;
    v_units := v_qty * case when v_mode = 'dozen' then 12 else 1 end;
    v_price := case when jsonb_typeof(l->'price') = 'number' and (l->>'price')::numeric > 0 then least((l->>'price')::numeric, 1e9) end;
    v_cur := case when l->>'cur' in ('ARS', 'USD') then l->>'cur' end;
    v_amount := case when v_price is not null and v_cur is not null and jsonb_typeof(l->'amount') = 'number' then least(greatest((l->>'amount')::numeric, 0), 1e10) end;
    v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', it->>'id', 'sku', it->>'sku',
      'title', left(trim(concat_ws(' ', it->>'type', it->>'brand')), 120), 'qty', v_qty, 'mode', v_mode, 'units', v_units,
      'price', v_price, 'per', case when v_price is not null then (case when l->>'per' = 'dozen' then 'dozen' else 'unit' end) end, 'cur', v_cur, 'amount', v_amount)));
    if v_amount is not null then v_totals := v_totals || jsonb_build_object(v_cur, coalesce((v_totals->>v_cur)::numeric, 0) + v_amount); end if;
  end loop;
  if jsonb_array_length(v_lines) = 0 then return json_build_object('ok', false, 'error', 'empty_order'); end if;
  perform pg_advisory_xact_lock(hashtext(v_owner::text));   -- número correlativo sin repetir
  v_n := coalesce((select max(number) from sv_orders where owner_id = v_owner), 0) + 1;
  insert into sv_orders(owner_id, number, name, note, lines, totals)
  values (v_owner, v_n, left(trim(coalesce(p_name, '')), 60), left(trim(coalesce(p_note, '')), 300), v_lines, v_totals)
  returning id into v_id;
  insert into sv_store_stats as t (owner_id, day, orders) values (v_owner, v_day, 1)
  on conflict (owner_id, day) do update set orders = t.orders + 1;
  return json_build_object('ok', true, 'number', v_n);
end $$;

-- ---- Pedidos y estadísticas en la app (solo el dueño) ----
-- Últimos 200 pedidos. Los atendidos o cancelados de hace más de 6 meses se borran solos.
create or replace function public.sv_orders_list(p_token text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_data uuid; v_role text;
begin
  select c.data_id, c.role into v_data, v_role from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  delete from sv_orders where owner_id = v_data and status <> 'new' and updated_at < now() - interval '180 days';
  return json_build_object('ok', true, 'orders', coalesce((select json_agg(json_build_object('id', o.id, 'number', o.number, 'status', o.status,
      'name', o.name, 'note', o.note, 'lines', o.lines, 'totals', o.totals, 'remito_id', o.remito_id, 'created_at', o.created_at, 'updated_at', o.updated_at)
      order by o.created_at desc) from (select * from sv_orders where owner_id = v_data order by created_at desc limit 200) o), '[]'::json),
    'account', sv_account(v_data));
end $$;

-- p_status: 'new' | 'done' | 'cancelled' · p_remito: id del remito o venta que se hizo con el pedido.
create or replace function public.sv_order_set(p_token text, p_id uuid, p_status text, p_remito text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_data uuid; v_role text;
begin
  select c.data_id, c.role into v_data, v_role from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  if p_status not in ('new', 'done', 'cancelled') then return json_build_object('ok', false, 'error', 'invalid_status'); end if;
  update sv_orders set status = p_status, updated_at = now(),
    remito_id = case when p_status = 'done' then coalesce(left(p_remito, 64), remito_id) when p_status = 'new' then null else remito_id end
  where id = p_id and owner_id = v_data;
  if not found then return json_build_object('ok', false, 'error', 'not_found'); end if;
  return json_build_object('ok', true, 'account', sv_account(v_data));
end $$;

-- Estadísticas de los últimos p_days días (máximo 365). Las de más de 400 días se borran solas.
create or replace function public.sv_store_stats_get(p_token text, p_days int default 30)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_data uuid; v_role text; v_from date := (now() at time zone 'America/Argentina/Buenos_Aires')::date - (least(greatest(coalesce(p_days, 30), 1), 365) - 1);
begin
  select c.data_id, c.role into v_data, v_role from sv_ctx(p_token) c;
  if v_data is null then return json_build_object('ok', false, 'error', 'session_invalid'); end if;
  if v_role <> 'owner' then return json_build_object('ok', false, 'error', 'owner_only'); end if;
  delete from sv_store_stats where owner_id = v_data and day < now()::date - 400;
  return json_build_object('ok', true, 'from', v_from, 'days', coalesce((select json_agg(json_build_object('day', s.day, 'visits', s.visits, 'views', s.views,
      'wa', s.wa, 'orders', s.orders, 'items', s.items) order by s.day) from sv_store_stats s where s.owner_id = v_data and s.day >= v_from), '[]'::json));
end $$;

-- ---------------------------------------------------------------------
-- 5. API de administración (admin.html)
-- ---------------------------------------------------------------------
create or replace function public.sv_admin_login(p_password text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text; v_fails int; v_locked timestamptz; s json;
begin
  select value into v_hash from sv_config where key = 'admin_hash';
  if v_hash is null then return json_build_object('ok', false, 'error', 'admin_not_configured'); end if;
  v_fails  := coalesce((select value::int from sv_config where key = 'admin_failed'), 0);
  v_locked := (select value::timestamptz from sv_config where key = 'admin_locked_until');
  if v_locked is not null and v_locked > now() then return json_build_object('ok', false, 'error', 'locked'); end if;

  if v_hash <> extensions.crypt(coalesce(p_password, ''), v_hash) then
    v_fails := v_fails + 1;
    insert into sv_config values ('admin_failed', v_fails::text) on conflict (key) do update set value = excluded.value;
    if v_fails >= 5 then
      insert into sv_config values ('admin_locked_until', (now() + interval '15 minutes')::text) on conflict (key) do update set value = excluded.value;
      update sv_config set value = '0' where key = 'admin_failed';
    end if;
    perform pg_sleep(0.4);
    return json_build_object('ok', false, 'error', 'invalid_credentials');
  end if;

  delete from sv_config where key in ('admin_failed', 'admin_locked_until');
  s := sv_new_session(null, true, 12);
  return json_build_object('ok', true, 'token', s->>'token', 'expires_at', s->>'expires_at',
    'must_change', coalesce((select value from sv_config where key = 'admin_must_change'), 'false') = 'true');
end $$;

-- Todo lo que necesita el panel en UNA sola llamada.
create or replace function public.sv_admin_overview(p_token text)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  return json_build_object(
    'ok', true,
    'users', coalesce((
      select json_agg(row_to_json(t) order by t.status = 'pending' desc, t.created_at desc) from (
        select u.id, u.username, u.full_name, u.phone, u.business, u.status, u.created_at, u.approved_at, u.last_login_at,
               u.role, o.username as owner_username, u.owner_id, o.phone as owner_phone, o.full_name as owner_full_name,
               (select count(*) from sv_users e where e.owner_id = u.id) as team,
               u.plan, u.plan_requested, u.plan_expires_at, u.trial_until, u.photo_limit, u.store_slug, u.store_paused,
               case when o.id is null then sv_plan_eff(u.plan, u.plan_expires_at, u.trial_until)
                    else sv_plan_eff(o.plan, o.plan_expires_at, o.trial_until) end as plan_eff,
               u.pass_vault is not null as has_vault, u.pass_vault_at,
               (select count(distinct p.item_id) from sv_photos p where p.owner_id = u.id and left(p.item_id, 2) <> '__') as photo_items,
               coalesce((select sum(p.bytes) from sv_photos p where p.owner_id = u.id), 0) as photo_bytes,
               coalesce(jsonb_array_length(d.items), 0) as items, d.updated_at as data_updated_at,
               coalesce(pg_column_size(d.items) + pg_column_size(d.history), 0) as bytes
        from sv_users u left join sv_data d on d.user_id = u.id left join sv_users o on o.id = u.owner_id
      ) t), '[]'::json),
    'db_bytes', pg_database_size(current_database()),
    'data_bytes', coalesce((select sum(pg_column_size(items) + pg_column_size(history) + pg_column_size(extra)) from sv_data), 0),
    'photo_bytes', coalesce((select sum(bytes) from sv_photos), 0),
    'notify_phone', coalesce((select value from sv_config where key = 'notify_phone'), ''),
    'notify_ready', coalesce((select value from sv_config where key = 'notify_apikey'), '') <> '',
    'vault_ready', exists (select 1 from sv_config where key = 'vault_pub'),
    'limits', json_build_object('stock', sv_max_team('stock'), 'precios', sv_max_team('precios'), 'tienda', sv_max_team('tienda'))
  );
end $$;

-- Plan, vencimiento, prueba gratis y tienda de una cuenta (dueño). p_patch solo trae lo que cambia:
-- { plan, expires_at ('' = sin vencimiento), trial_days (0 = quitar), photo_limit, store_slug ('' = quitar), store_paused }
create or replace function public.sv_admin_update_account(p_token text, p_id uuid, p_patch jsonb)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token); u sv_users; v_slug text; v_n int;
  v_reserved text[] := array['admin','api','app','t','tienda','tiendas','login','ingresar','registro','cuenta','css','js','icons','assets',
                             'static','www','stockvoz','soporte','ayuda','terminos','privacidad','demo','nuevo','nueva'];
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  select * into u from sv_users where id = p_id;
  if u.id is null then return json_build_object('ok', false, 'error', 'not_found'); end if;
  if u.owner_id is not null then return json_build_object('ok', false, 'error', 'employee_plan'); end if;
  if jsonb_typeof(p_patch) <> 'object' then return json_build_object('ok', false, 'error', 'invalid_payload'); end if;

  if p_patch ? 'plan' then
    if coalesce(p_patch->>'plan', '') not in ('stock', 'precios', 'tienda') then return json_build_object('ok', false, 'error', 'invalid_plan'); end if;
    update sv_users set plan = p_patch->>'plan' where id = p_id;
  end if;
  if p_patch ? 'expires_at' then
    update sv_users set plan_expires_at = nullif(p_patch->>'expires_at', '')::timestamptz where id = p_id;
  end if;
  if p_patch ? 'trial_days' then
    v_n := coalesce((p_patch->>'trial_days')::int, 0);
    update sv_users set trial_until = case when v_n > 0 then now() + make_interval(days => least(v_n, 90)) end where id = p_id;
  end if;
  if p_patch ? 'photo_limit' then
    v_n := (p_patch->>'photo_limit')::int;
    if v_n is null or v_n < 0 or v_n > 1000 then return json_build_object('ok', false, 'error', 'invalid_limit'); end if;
    update sv_users set photo_limit = v_n where id = p_id;
  end if;
  if p_patch ? 'store_paused' then
    update sv_users set store_paused = coalesce((p_patch->>'store_paused')::boolean, false) where id = p_id;
  end if;
  if p_patch ? 'store_slug' then
    v_slug := lower(trim(coalesce(p_patch->>'store_slug', '')));
    if v_slug = '' then
      update sv_users set store_slug = null where id = p_id;
    elsif v_slug !~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' or v_slug ~ '--' or v_slug = any(v_reserved) then
      return json_build_object('ok', false, 'error', 'invalid_slug');
    elsif exists (select 1 from sv_users where store_slug = v_slug and id <> p_id)
       or exists (select 1 from sv_store_aliases where slug = v_slug and user_id <> p_id) then
      return json_build_object('ok', false, 'error', 'slug_taken');
    elsif u.store_slug is distinct from v_slug then
      -- La dirección anterior queda como alias: los links ya compartidos siguen funcionando.
      if u.store_slug is not null then
        insert into sv_store_aliases(slug, user_id) values (u.store_slug, p_id) on conflict (slug) do update set user_id = excluded.user_id;
      end if;
      delete from sv_store_aliases where slug = v_slug;
      update sv_users set store_slug = v_slug where id = p_id;
    end if;
  end if;
  return json_build_object('ok', true, 'account', sv_account(p_id));
end $$;

-- Cambia el nombre de usuario de cualquier cuenta (dueño o empleado). Las sesiones abiertas siguen valiendo.
create or replace function public.sv_admin_set_username(p_token text, p_id uuid, p_username text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token); v_user text := lower(trim(coalesce(p_username, '')));
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  if v_user !~ '^[a-z0-9._-]{3,30}$' then return json_build_object('ok', false, 'error', 'invalid_username'); end if;
  if exists (select 1 from sv_users where username = v_user and id <> p_id) then return json_build_object('ok', false, 'error', 'username_taken'); end if;
  update sv_users set username = v_user where id = p_id;
  if not found then return json_build_object('ok', false, 'error', 'not_found'); end if;
  return json_build_object('ok', true, 'username', v_user);
end $$;

-- Máximo de empleados de cada plan.
create or replace function public.sv_admin_set_limits(p_token text, p_stock int, p_precios int, p_tienda int)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  if least(p_stock, p_precios, p_tienda) < 0 or greatest(p_stock, p_precios, p_tienda) > 100 then
    return json_build_object('ok', false, 'error', 'invalid_limit');
  end if;
  insert into sv_config values ('max_team_stock', p_stock::text), ('max_team_precios', p_precios::text), ('max_team_tienda', p_tienda::text)
  on conflict (key) do update set value = excluded.value;
  return json_build_object('ok', true);
end $$;

-- ---- Caja fuerte de claves ----
-- El navegador del admin crea un par de llaves. La pública queda acá para que la app cifre cada clave al
-- registrarse, ingresar o cambiarla. La privada se guarda cifrada con la clave de admin: ni la base de datos
-- sola ni nadie sin la clave de admin puede leer las contraseñas.
create or replace function public.sv_vault_pub()
returns json language sql stable security definer set search_path = public, extensions as $$
  select json_build_object('ok', true, 'pub', (select value from sv_config where key = 'vault_pub'))
$$;

create or replace function public.sv_admin_vault_get(p_token text)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  return json_build_object('ok', true,
    'pub',  (select value from sv_config where key = 'vault_pub'),
    'priv', (select value from sv_config where key = 'vault_priv'),
    'salt', (select value from sv_config where key = 'vault_salt'));
end $$;

-- Crea la caja fuerte, o vuelve a cifrar la llave privada cuando cambia la clave de admin (misma llave pública).
-- p_reset = true crea una caja nueva y descarta las copias anteriores (se vuelven a guardar al ingresar cada usuario).
create or replace function public.sv_admin_vault_save(p_token text, p_pub text, p_priv text, p_salt text, p_reset boolean default false)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token); v_old text;
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  if length(coalesce(p_pub, '')) not between 100 and 4000 or length(coalesce(p_priv, '')) not between 100 and 8000
     or length(coalesce(p_salt, '')) not between 8 and 200 then
    return json_build_object('ok', false, 'error', 'invalid_payload');
  end if;
  select value into v_old from sv_config where key = 'vault_pub';
  if v_old is not null and v_old <> p_pub and not p_reset then return json_build_object('ok', false, 'error', 'vault_exists'); end if;
  if v_old is not null and v_old <> p_pub then update sv_users set pass_vault = null, pass_vault_at = null where pass_vault is not null; end if;
  insert into sv_config values ('vault_pub', p_pub), ('vault_priv', p_priv), ('vault_salt', p_salt)
  on conflict (key) do update set value = excluded.value;
  return json_build_object('ok', true);
end $$;

create or replace function public.sv_admin_reveal(p_token text, p_id uuid)
returns json language plpgsql stable security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token); u sv_users;
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  select * into u from sv_users where id = p_id;
  if u.id is null then return json_build_object('ok', false, 'error', 'not_found'); end if;
  return json_build_object('ok', true, 'vault', u.pass_vault, 'at', u.pass_vault_at);
end $$;

create or replace function public.sv_admin_set_status(p_token text, p_ids jsonb, p_status text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token); v_count int;
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  if p_status not in ('pending', 'approved', 'disabled') then return json_build_object('ok', false, 'error', 'invalid_status'); end if;
  update sv_users set status = p_status,
    approved_at = case when p_status = 'approved' then coalesce(approved_at, now()) else approved_at end,
    failed_attempts = 0, locked_until = null
  where id::text in (select jsonb_array_elements_text(p_ids));
  get diagnostics v_count = row_count;
  if p_status <> 'approved' then
    delete from sv_sessions where user_id::text in (select jsonb_array_elements_text(p_ids));
  end if;
  return json_build_object('ok', true, 'count', v_count);
end $$;

create or replace function public.sv_admin_delete_users(p_token text, p_ids jsonb)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token); v_count int;
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  delete from sv_users where id::text in (select jsonb_array_elements_text(p_ids));
  get diagnostics v_count = row_count;
  return json_build_object('ok', true, 'count', v_count);
end $$;

drop function if exists public.sv_admin_reset_password(text, uuid, text);
create or replace function public.sv_admin_reset_password(p_token text, p_id uuid, p_password text, p_vault text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  if length(coalesce(p_password, '')) < 6 or length(p_password) > 72 then return json_build_object('ok', false, 'error', 'invalid_password'); end if;
  -- Clave nueva puesta por el admin: al menos 8 caracteres, una mayúscula, una minúscula y un número, sin espacios.
  if length(p_password) < 8 or p_password !~ '[A-ZÁÉÍÓÚÑ]' or p_password !~ '[a-záéíóúñ]' or p_password !~ '[0-9]' or p_password ~ '\s' then
    return json_build_object('ok', false, 'error', 'weak_password');
  end if;
  update sv_users set password_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 10)), failed_attempts = 0, locked_until = null,
    pass_vault = case when sv_vault_ok(p_vault) then p_vault end, pass_vault_at = case when sv_vault_ok(p_vault) then now() end
  where id = p_id;
  delete from sv_sessions where user_id = p_id;
  return json_build_object('ok', true);
end $$;

create or replace function public.sv_admin_change_password(p_token text, p_new text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token, true);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  if length(coalesce(p_new, '')) < 8 or length(p_new) > 72 then return json_build_object('ok', false, 'error', 'admin_password_short'); end if;
  if p_new = 'CAMBIA-ESTA-CLAVE' then return json_build_object('ok', false, 'error', 'admin_password_short'); end if;
  update sv_config set value = extensions.crypt(p_new, extensions.gen_salt('bf', 10)) where key = 'admin_hash';
  insert into sv_config values ('admin_must_change', 'false') on conflict (key) do update set value = 'false';
  delete from sv_sessions where is_admin and token_hash <> sv_hash_token(p_token);   -- cierra otras sesiones de admin
  return json_build_object('ok', true);
end $$;

-- p_apikey null = conservar la actual · '' = borrarla
create or replace function public.sv_admin_save_notify(p_token text, p_phone text, p_apikey text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  insert into sv_config values ('notify_phone', regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g'))
    on conflict (key) do update set value = excluded.value;
  if p_apikey is not null then
    insert into sv_config values ('notify_apikey', trim(p_apikey)) on conflict (key) do update set value = excluded.value;
  end if;
  return json_build_object('ok', true);
end $$;

create or replace function public.sv_admin_test_notify(p_token text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_err text := sv_admin_guard(p_token);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  if not sv_notify_admin('StockVoz: mensaje de prueba. Las notificaciones de nuevas cuentas funcionan.') then
    return json_build_object('ok', false, 'error', 'notify_not_ready');
  end if;
  return json_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- 6. Configuración inicial  ← CAMBIÁ LA CLAVE ANTES DE EJECUTAR
-- ---------------------------------------------------------------------
insert into public.sv_config(key, value)
values ('admin_hash', extensions.crypt('CAMBIA-ESTA-CLAVE', extensions.gen_salt('bf', 10)))
on conflict (key) do nothing;
insert into public.sv_config(key, value) values ('admin_must_change', 'true') on conflict (key) do nothing;
-- Tu número para recibir avisos (también se puede cambiar desde admin.html).
insert into public.sv_config(key, value) values ('notify_phone', '5491162021005') on conflict (key) do nothing;
-- Máximo de empleados por cuenta (se puede cambiar: update public.sv_config set value = '20' where key = 'max_team';)
insert into public.sv_config(key, value) values ('max_team', '10') on conflict (key) do nothing;
-- Máximo de empleados por plan (arranca igual que el general; se cambia desde admin.html).
insert into public.sv_config(key, value) select k, coalesce((select value from public.sv_config where key = 'max_team'), '10')
from unnest(array['max_team_stock', 'max_team_precios', 'max_team_tienda']) k on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 7. Permisos: solo las funciones públicas quedan accesibles
-- ---------------------------------------------------------------------
revoke all on function public.sv_hash_token(text) from public, anon, authenticated;
revoke all on function public.sv_new_session(uuid, boolean, int) from public, anon, authenticated;
revoke all on function public.sv_uid(text) from public, anon, authenticated;
revoke all on function public.sv_ctx(text) from public, anon, authenticated;
revoke all on function public.sv_new_entries(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.sv_emp_history(jsonb, jsonb, text) from public, anon, authenticated;
revoke all on function public.sv_emp_items(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.sv_union_by_id(jsonb, jsonb, text) from public, anon, authenticated;
revoke all on function public.sv_admin_guard(text, boolean) from public, anon, authenticated;
revoke all on function public.sv_notify_admin(text) from public, anon, authenticated;
revoke all on function public.sv_plan_eff(text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.sv_max_team(text) from public, anon, authenticated;
revoke all on function public.sv_account(uuid) from public, anon, authenticated;
revoke all on function public.sv_vault_ok(text) from public, anon, authenticated;
revoke all on function public.sv_store_keys() from public, anon, authenticated;
revoke all on function public.sv_keep_store(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.sv_store_owner(text) from public, anon, authenticated;

grant execute on function public.sv_register(text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.sv_login(text, text, text) to anon, authenticated;
grant execute on function public.sv_vault_pub() to anon, authenticated;
grant execute on function public.sv_logout(text) to anon, authenticated;
grant execute on function public.sv_pull(text, int) to anon, authenticated;
grant execute on function public.sv_push(text, jsonb, jsonb, int, jsonb, int) to anon, authenticated;
grant execute on function public.sv_photo_add(text, text, text, text) to anon, authenticated;
grant execute on function public.sv_photos_get(text, jsonb) to anon, authenticated;
grant execute on function public.sv_photo_del(text, uuid) to anon, authenticated;
grant execute on function public.sv_store_get(text) to anon, authenticated;
grant execute on function public.sv_store_photo(uuid) to anon, authenticated;
grant execute on function public.sv_store_meta(text) to anon, authenticated;
grant execute on function public.sv_store_hit(text, text, text) to anon, authenticated;
grant execute on function public.sv_set_business(text, text) to anon, authenticated;
grant execute on function public.sv_receipt_link(text, jsonb) to anon, authenticated;
grant execute on function public.sv_receipt_get(text) to anon, authenticated;
grant execute on function public.sv_order_add(text, jsonb, text, text) to anon, authenticated;
grant execute on function public.sv_orders_list(text) to anon, authenticated;
grant execute on function public.sv_order_set(text, uuid, text, text) to anon, authenticated;
grant execute on function public.sv_store_stats_get(text, int) to anon, authenticated;
grant execute on function public.sv_team_list(text) to anon, authenticated;
grant execute on function public.sv_team_add(text, text, text, text, text) to anon, authenticated;
grant execute on function public.sv_team_update(text, uuid, text, text, text) to anon, authenticated;
grant execute on function public.sv_team_remove(text, uuid) to anon, authenticated;
grant execute on function public.sv_admin_login(text) to anon, authenticated;
grant execute on function public.sv_admin_overview(text) to anon, authenticated;
grant execute on function public.sv_admin_set_status(text, jsonb, text) to anon, authenticated;
grant execute on function public.sv_admin_delete_users(text, jsonb) to anon, authenticated;
grant execute on function public.sv_admin_reset_password(text, uuid, text, text) to anon, authenticated;
grant execute on function public.sv_admin_update_account(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.sv_admin_set_username(text, uuid, text) to anon, authenticated;
grant execute on function public.sv_admin_set_limits(text, int, int, int) to anon, authenticated;
grant execute on function public.sv_admin_vault_get(text) to anon, authenticated;
grant execute on function public.sv_admin_vault_save(text, text, text, text, boolean) to anon, authenticated;
grant execute on function public.sv_admin_reveal(text, uuid) to anon, authenticated;
grant execute on function public.sv_admin_change_password(text, text) to anon, authenticated;
grant execute on function public.sv_admin_save_notify(text, text, text) to anon, authenticated;
grant execute on function public.sv_admin_test_notify(text) to anon, authenticated;

-- Recarga la API para que vea las funciones nuevas.
notify pgrst, 'reload schema';

-- Listo. Si querés olvidar la clave de admin y volver a empezar:
--   update public.sv_config set value = extensions.crypt('NUEVA-CLAVE', extensions.gen_salt('bf', 10)) where key = 'admin_hash';
