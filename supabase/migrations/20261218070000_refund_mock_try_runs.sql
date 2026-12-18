-- Bug 2026-12-18: on the deployed site, video try-runs used the mock provider, whose result is a
-- sample clip that does not exist there. Users paid 1 Credit for an empty player. The server now
-- refuses mock try-runs when deployed; this gives back every Credit spent on a finished mock run.
-- Same key as refundCredit ('refund:tryrun:<id>'), so it never refunds twice.
insert into public.credit_ledger (user_id, amount, type, status, idempotency_key, source,
                                  created_at, updated_at)
select l.user_id, -l.amount, 'refund', 'available', 'refund:tryrun:' || t.id::text,
       jsonb_build_object('key', 'tryrun:' || t.id::text, 'ledgerId', l.id,
                          'reason', 'Try-run had no real result'),
       now(), now()
from public.try_runs t
join public.credit_ledger l on l.idempotency_key = 'spend:tryrun:' || t.id::text
where t.provider = 'mock' and t.status = 'done' and l.amount < 0
on conflict (idempotency_key) do nothing;
