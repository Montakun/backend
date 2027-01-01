# Contributing

Thanks for helping with the Montakun backend! Bug reports, ideas and pull requests are welcome, in English or Vietnamese.

## Before you start

- For anything bigger than a small fix, open an issue first, so that nobody works on the same thing twice.
- **Security problems:** do not open a public issue. Use the [feedback form](https://montakun.com/en/feedback) (needs an account); only the site owner reads it.

## Set up

You need Node 22.12 or newer (CI uses the version in `.nvmrc`) and pnpm 10.

```bash
pnpm install && pnpm dev
```

It runs on http://localhost:4000 without any account or key: an in-memory database with sample data, a development sign-in and local uploads.

The [README](README.md) has the details.

## Make a change

1. Branch from `main`.
2. Keep one topic per pull request, and add a test that fails without your change.
3. Run `pnpm check` (format, lint, typecheck, test, build). CI runs the same.
4. Open a pull request into `main` and fill in the template. `main` is protected: CI has to be green, and the project owner reviews and merges.

## Rules

- Never commit a key, token or `.env` file, not even an old one. CI scans the history for secrets.
- Credit is private: only the owner of an account may see it. No public endpoint returns it.
- Modules use each other only through their `index.ts`.
- Change the database with a new migration (`npx drizzle-kit generate --name <what>`). Never edit one that is already on `main`.
- `src/shared/core` and `src/shared/timeline` are the originals of copies in the website repositories. Say so in your pull request when you change them.

## License

The code is under the license in [LICENSE](LICENSE). By sending a pull request you agree that your contribution is under the same license.
