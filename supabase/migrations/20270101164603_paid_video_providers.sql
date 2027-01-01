-- Prices per second on fal.ai, checked 2026-12-30. Both stay off until the owner has set FAL_KEY and
-- chosen one. fal = Wan 2.2 A14B (draft 480p, final 720p); veo = Veo 3.1 Lite, 720p without sound.
insert into public.provider_config (name, enabled, is_default, price_draft_usd, price_final_usd)
values ('fal', false, false, 0.04, 0.08), ('veo', false, false, 0.03, 0.03)
on conflict (name) do nothing;
