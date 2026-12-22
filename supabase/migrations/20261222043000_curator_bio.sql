-- The site speaks of prompts, not tickets.
update public.profiles
set bio = 'Prompts collected from public posts. Each prompt links to its original author.'
where bio = 'Prompts collected from public posts. Each ticket links to its original author.';
