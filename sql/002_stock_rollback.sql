drop view if exists stock_balance;
drop trigger if exists orders_stock_sync_t on orders;
drop function if exists orders_stock_sync();
drop table if exists stock_min;
drop table if exists stock_ledger;
drop function if exists stock_ledger_block();
drop table if exists warehouses;
alter table orders drop column if exists warehouse_id;
