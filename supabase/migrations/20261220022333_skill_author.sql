ALTER TABLE "skills" ADD COLUMN "author_name" text;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "author_url" text;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "source_stars" integer;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "source_license" text;--> statement-breakpoint
-- Hand-written: skills crawled from GitHub keep the repo owner as their author.
update public.skills
set author_name = substring(url from '^https://github\.com/([^/]+)/'),
    author_url = 'https://github.com/' || substring(url from '^https://github\.com/([^/]+)/')
where author_name is null and url ~ '^https://github\.com/[^/]+/[^/]+';
