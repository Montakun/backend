// ESLint flat config for the Montakun backend.
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/coverage/**",
      "**/.turbo/**",
      "**/playwright-report/**",
      "**/next-env.d.ts",
      "supabase/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      eqeqeq: ["error", "smart"],
      "no-console": ["warn", { allow: ["warn", "error"] }],
      // API keys stay in the backend: read secrets only in backend/src/env.ts.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^(SUPABASE_SERVICE_ROLE_KEY|R2_SECRET_ACCESS_KEY|FAL_KEY|GEMINI_API_KEY|XAI_API_KEY|CRON_SECRET|FAL_WEBHOOK_SECRET|SUPABASE_JWT_SECRET|SESSION_SECRET|UPLOAD_SIGNING_SECRET|TURNSTILE_SECRET_KEY|UPSTASH_REDIS_REST_TOKEN)$/]",
          message: "Read server secrets only in backend/src/env.ts.",
        },
      ],
    },
  },
  {
    rules: {
      // The backend stays framework-free and modules talk through their index.ts.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["next", "next/*", "react", "react/*"],
              message: "Keep the backend free of Next.js and React.",
            },
            {
              group: ["**/modules/*/*", "!./*"],
              message: "Import another module only through its index (modules/<name>).",
            },
          ],
        },
      ],
    },
  },
  // Secrets are read in env.ts only.
  { files: ["src/env.ts"], rules: { "no-restricted-syntax": "off" } },
  prettier,
);
