-- Module 3: return receipts (good -> back to stock, damaged -> recorded only). Append-only.
create table if not exists return_receipts (
  id bigint generated always as identity primary key,
  order_id text not null,
  product text not null,
  qty_expected numeric not null,
  qty_good numeric not null default 0,
  qty_damaged numeric not null default 0,
  warehouse_id bigint references warehouses(id),
  note text default '',
  created_by text default '',
  created_at timestamptz default now()
);
create index if not exists return_receipts_order_idx on return_receipts(order_id);
create or replace function return_receipts_block() returns trigger language plpgsql as $$
begin raise exception 'return_receipts is append-only'; end $$;
drop trigger if exists return_receipts_ro on return_receipts;
create trigger return_receipts_ro before update or delete on return_receipts
  for each row execute function return_receipts_block();
alter table return_receipts enable row level security;
drop policy if exists allow_all on return_receipts;
create policy allow_all on return_receipts for all using (true) with check (true);

-- p_items: [{"product":"..","good":n,"damaged":n}, ...]
create or replace function receive_return(p_order text, p_wh bigint, p_items jsonb, p_by text, p_note text default '')
returns json language plpgsql as $$
declare o record; it jsonb; p text; g numeric; d numeric; expct numeric; shipped numeric; back numeric;
begin
  select id,status,items into o from orders where id=p_order for update;
  if not found then raise exception 'الأوردر غير موجود'; end if;
  if o.status <> 'rejected' then raise exception 'الأوردر مش مرتجع'; end if;
  if exists (select 1 from return_receipts where order_id=p_order) then raise exception 'تم استلام مرتجع الأوردر ده قبل كده'; end if;
  if not exists (select 1 from warehouses where id=p_wh) then raise exception 'مخزن غير صحيح'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    p := btrim(it->>'product');
    g := coalesce((it->>'good')::numeric,0);
    d := coalesce((it->>'damaged')::numeric,0);
    if g < 0 or d < 0 then raise exception 'كميات سالبة'; end if;
    select coalesce(sum(coalesce(nullif(x->>'qty','')::numeric,1)),0) into expct
      from jsonb_array_elements(coalesce(o.items,'[]'::jsonb)) x where btrim(coalesce(x->>'name','')) = p;
    if expct = 0 then raise exception 'منتج مش في الأوردر: %', p; end if;
    if g + d > expct then raise exception 'كمية % أكبر من المباعة (%)', p, expct; end if;
    insert into return_receipts(order_id,product,qty_expected,qty_good,qty_damaged,warehouse_id,note,created_by)
      values (p_order,p,expct,g,d,p_wh,coalesce(p_note,''),coalesce(p_by,''));
    select coalesce(-sum(qty),0) into shipped from stock_ledger where order_id=p_order and kind='ship' and product=p;
    back := least(g, shipped);
    if back > 0 then
      insert into stock_ledger(product,warehouse_id,qty,kind,order_id,note,created_by)
        values (p,p_wh,back,'return',p_order,'استلام مرتجع أوردر '||p_order,coalesce(p_by,''));
    end if;
  end loop;
  return json_build_object('ok',true);
end $$;
