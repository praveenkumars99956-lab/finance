-- GPS and proof photos are captured when a loan is created, before any payment
-- exists. Existing collection evidence rows are attached to a payment, so
-- payment_id must be nullable for the new loan-creation rows.

do $do$
begin
  if to_regclass('public.collection_evidence') is not null then
    alter table public.collection_evidence
      alter column payment_id drop not null;
  end if;
end
$do$;
