drop table if exists settlement_ledger;
drop function if exists settlement_ledger_block();
drop table if exists finance_companies;
alter table shipping_options drop column if exists return_fee;
alter table orders drop column if exists prepaid, drop column if exists finance_company, drop column if exists finance_amount,
  drop column if exists finance_rate, drop column if exists shipping_cost, drop column if exists return_fee, drop column if exists closed_ts;
