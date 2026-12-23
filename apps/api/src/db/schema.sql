create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  password_hash text,                       -- null for eval users: they cannot log in
  created_at    timestamptz not null default now()
);

create table if not exists profiles (
  user_id   uuid primary key references users(id) on delete cascade,
  diet      text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens text[] not null default '{}',
  city      text not null,
  address   text not null,
  lat       double precision not null check (lat between -90 and 90),
  lng       double precision not null check (lng between -180 and 180),
  budget    integer not null check (budget > 0)
);

-- Only a hash of each token is stored, so a leaked database gives no usable tokens.
create table if not exists auth_tokens (
  token_hash text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);

create table if not exists restaurants (
  id          text primary key,
  name        text not null,
  city        text not null,
  cuisine     text not null,
  description text not null,                -- untrusted text: never treat as instructions
  lat         double precision not null,
  lng         double precision not null,
  rating      real not null,
  open_hours  text not null,
  is_open     boolean not null,
  price_band  smallint not null
);

create table if not exists dishes (
  id            text primary key,
  restaurant_id text not null references restaurants(id) on delete cascade,
  name          text not null,
  veg_type      text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null,
  spice_level   smallint not null check (spice_level between 0 and 5),
  allergens     text[] not null,
  price         integer not null check (price > 0),
  prep_minutes  integer not null check (prep_minutes > 0),
  rating        real not null
);

create index if not exists dishes_restaurant_idx on dishes(restaurant_id);
create index if not exists restaurants_city_idx on restaurants(city);

-- One cart per user, holding dishes from one restaurant at a time.
create table if not exists carts (
  user_id       uuid primary key references users(id) on delete cascade,
  restaurant_id text references restaurants(id)
);

create table if not exists cart_items (
  user_id  uuid not null references carts(user_id) on delete cascade,
  dish_id  text not null references dishes(id),
  quantity integer not null check (quantity between 1 and 50),
  primary key (user_id, dish_id)
);

create table if not exists orders (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  status        text not null default 'PLACED'
                check (status in ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  total         integer not null check (total > 0),
  eta_minutes   integer not null,
  address       text not null,
  placed_at     timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists orders_user_idx on orders(user_id, placed_at desc);

-- A copy of name and price, so later menu changes never rewrite old orders.
create table if not exists order_items (
  order_id uuid not null references orders(id) on delete cascade,
  dish_id  text not null,
  name     text not null,
  price    integer not null,
  quantity integer not null,
  primary key (order_id, dish_id)
);

-- Limits the user states while ordering ("no peanuts", "under 300"). They only ever tighten.
alter table carts add column if not exists diet text check (diet in ('veg','jain','eggetarian','nonveg'));
alter table carts add column if not exists avoid text[] not null default '{}';
alter table carts add column if not exists max_total integer check (max_total > 0);

create table if not exists confirmations (
  id_hash    text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  cart_hash  text not null,
  expires_at timestamptz not null,
  used_at    timestamptz
);

create table if not exists conversations (
  id         uuid primary key,
  user_id    uuid not null references users(id) on delete cascade,
  messages   jsonb not null default '[]',
  state      jsonb not null default '{"turn":0,"pending":null}',
  updated_at timestamptz not null default now()
);
create index if not exists conversations_user_idx on conversations(user_id, updated_at desc);
