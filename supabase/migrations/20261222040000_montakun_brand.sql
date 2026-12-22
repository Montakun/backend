-- The product is now called Montakun (montakun.com). Rename the curator account that imported
-- prompts are posted under; its auth.users row and id stay the same.
update public.profiles
set handle = 'montakun_curator',
    display_name = 'Montakun Curator'
where handle = 'montaku_curator'
  and not exists (select 1 from public.profiles where lower(handle) = 'montakun_curator');
