-- Module 2: multi-warehouse stock (append-only ledger), reservation shown in app, auto deduct on ship.
create table if not exists warehouses (
  id bigint generated always as identity primary key,
  name text unique not null,
  active boolean default true,
  created_at timestamptz default now()
);
insert into warehouses(name) values ('المخزن'),('الفرع') on conflict (name) do nothing;

create table if not exists stock_ledger (
  id bigint generated always as identity primary key,
  product text not null,
  warehouse_id bigint not null references warehouses(id),
  qty numeric not null,                       -- signed delta
  kind text not null check (kind in ('count','ship','return','transfer','adjust')),
  order_id text,
  note text default '',
  created_by text default '',
  reversal_of bigint references stock_ledger(id),
  created_at timestamptz default now()
);
create unique index if not exists stock_ledger_reversal_uq on stock_ledger(reversal_of) where reversal_of is not null;
create index if not exists stock_ledger_pw_idx on stock_ledger(product, warehouse_id);
create index if not exists stock_ledger_order_idx on stock_ledger(order_id);

create table if not exists stock_min (
  product text primary key,
  min_qty numeric not null default 0
);

alter table orders add column if not exists warehouse_id bigint default 1;

create or replace function stock_ledger_block() returns trigger language plpgsql as $$
begin raise exception 'stock_ledger is append-only'; end $$;
drop trigger if exists stock_ledger_ro on stock_ledger;
create trigger stock_ledger_ro before update or delete on stock_ledger
  for each row execute function stock_ledger_block();

alter table warehouses enable row level security;
alter table stock_ledger enable row level security;
alter table stock_min enable row level security;
drop policy if exists allow_all on warehouses;  create policy allow_all on warehouses  for all using (true) with check (true);
drop policy if exists allow_all on stock_ledger; create policy allow_all on stock_ledger for all using (true) with check (true);
drop policy if exists allow_all on stock_min;    create policy allow_all on stock_min    for all using (true) with check (true);

-- Deduct when an order moves from before-ship (pending/confirmed) to shipped/delivered/rejected;
-- reverse when an order with active ship rows goes back to pending/confirmed/cancelled.
-- Only products that already have a ledger row (counted) in the chosen warehouse are tracked.
create or replace function orders_stock_sync() returns trigger language plpgsql as $$
declare it jsonb; p text; q numeric; wh bigint; bal numeric; tracked boolean; r record; wname text;
begin
  if new.status is not distinct from old.status then return new; end if;
  wh := coalesce(new.warehouse_id, 1);

  if old.status in ('pending','confirmed') and new.status in ('shipped','delivered','rejected') then
    if exists (select 1 from stock_ledger s where s.order_id = new.id and s.kind='ship' and s.reversal_of is null
               and not exists (select 1 from stock_ledger x where x.reversal_of = s.id)) then
      return new;
    end if;
    for it in select * from jsonb_array_elements(coalesce(new.items,'[]'::jsonb)) loop
      p := btrim(coalesce(it->>'name',''));
      q := coalesce(nullif(it->>'qty','')::numeric, 1);
      continue when p = '' or q <= 0;
      select exists(select 1 from stock_ledger where product=p and warehouse_id=wh) into tracked;
      continue when not tracked;
      select coalesce(sum(qty),0) into bal from stock_ledger where product=p and warehouse_id=wh;
      if bal < q then
        select name into wname from warehouses where id=wh;
        raise exception 'مخزون غير كافي: % — المتاح % والمطلوب % في %', p, bal, q, wname;
      end if;
      insert into stock_ledger(product,warehouse_id,qty,kind,order_id,note,created_by)
        values (p,wh,-q,'ship',new.id,'شحن أوردر '||new.id,'system');
    end loop;

  elsif new.status in ('pending','confirmed','cancelled') and old.status in ('shipped') then
    for r in select s.* from stock_ledger s where s.order_id=new.id and s.kind='ship' and s.reversal_of is null
             and not exists (select 1 from stock_ledger x where x.reversal_of = s.id) loop
      insert into stock_ledger(product,warehouse_id,qty,kind,order_id,note,created_by,reversal_of)
        values (r.product,r.warehouse_id,-r.qty,'ship',new.id,'عكس شحن أوردر '||new.id,'system',r.id);
    end loop;
  end if;
  return new;
end $$;

drop trigger if exists orders_stock_sync_t on orders;
create trigger orders_stock_sync_t after update of status on orders
  for each row execute function orders_stock_sync();

create or replace view stock_balance with (security_invoker=true) as select product, warehouse_id, sum(qty) as qty from stock_ledger group by product, warehouse_id;
grant select on stock_balance to anon, authenticated;
