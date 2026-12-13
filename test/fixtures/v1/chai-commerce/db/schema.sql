create table customers (
  id          bigserial primary key,
  phone       text unique not null,
  name        text,
  email       text,
  created_at  timestamptz not null default now()
);

create table products (
  id           bigserial primary key,
  slug         text unique not null,
  name         text not null,
  description  text not null,
  price_paise  integer not null,
  image_url    text not null,
  active       boolean not null default true
);

create table inventory (
  product_id  bigint primary key references products(id),
  stock       integer not null check (stock >= 0),
  reserved    integer not null default 0
);

create table orders (
  id                 bigserial primary key,
  customer_id        bigint not null references customers(id),
  status             text not null default 'pending', -- pending | paid | shipped | cancelled
  total_paise        integer not null,
  razorpay_order_id  text unique,
  razorpay_payment_id text,
  shipment_id        text,
  address            jsonb not null,
  created_at         timestamptz not null default now()
);

create table order_items (
  order_id    bigint not null references orders(id),
  product_id  bigint not null references products(id),
  quantity    integer not null,
  price_paise integer not null,
  primary key (order_id, product_id)
);
