import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

/**
 * The evidence wall is only as strong as the cast ban.
 *
 * `@qarth/cli` imports every package, so it can hand suite evidence to profile
 * pass A with a single type assertion and no dependency rule will ever see it.
 * The nominal wrapper classes in @qarth/core make that impossible without an
 * assertion; these rules make the assertion impossible.
 */
const CAST_BAN = [
  {
    selector: 'TSAsExpression[typeAnnotation.typeName.name="AppEvidence"]',
    message:
      "Evidence may not be cast. AppEvidence is minted only by readAppEvidence() in @qarth/core — see Plans/Tech/Bootstrap §04.",
  },
  {
    selector: 'TSAsExpression[typeAnnotation.typeName.name="SuiteEvidence"]',
    message:
      "Evidence may not be cast. SuiteEvidence is minted only by readSuiteEvidence() in @qarth/core — see Plans/Tech/Bootstrap §04.",
  },
  {
    selector: 'TSAsExpression > TSAsExpression[typeAnnotation.type="TSUnknownKeyword"]',
    message:
      "`as unknown as T` defeats every nominal type in this repo. Parse and validate instead.",
  },
];

const ENV_BAN = {
  selector: 'MemberExpression[object.name="process"][property.name="env"]',
  message: "Read configuration through @qarth/core. Bare process.env is untracked input.",
};

export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "**/node_modules/**",
      "fixtures/**",
      // Dataset clones are other people's code, pinned at a SHA. Linting them
      // would both fail loudly and tempt someone to "fix" a target repo.
      "experimental/**",
      "Plans/**",
      "**/*.d.ts",
      // Linked git worktrees under here are a separate checkout that git
      // itself already skips. ESLint has no such awareness and will otherwise
      // walk into one, re-lint its files under a path that doesn't match any
      // of the package-scoped overrides below, and flag files that are
      // correctly exempted at their real location.
      ".kilo/**",
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      // Matches tsc's own convention, which exempts _-prefixed parameters.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "as", objectLiteralTypeAssertions: "never" },
      ],
      eqeqeq: ["error", "always"],
      curly: ["error", "all"],
      "no-throw-literal": "error",
      "no-console": "off",

      // Cross-package imports go through @qarth/*; intra-package through #src/*.
      // Relative parent traversal makes the package graph unreadable, and the
      // graph is what verify:layers checks.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../**"],
              message: "Use @qarth/<package> across packages, #src/* within one.",
            },
          ],
        },
      ],

      "no-restricted-syntax": ["error", ...CAST_BAN, ENV_BAN],
    },
  },

  // Core owns configuration access and is the only place evidence is minted.
  {
    files: ["packages/core/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...CAST_BAN],
    },
  },

  // Build scripts run outside the pipeline and never produce artifacts.
  {
    files: ["scripts/**/*.ts", "eslint.config.mjs"],
    rules: {
      "no-restricted-syntax": ["error", ...CAST_BAN],
      "no-restricted-imports": "off",
    },
  },

  // E3's marker hook runs inside the target's own test process, under the
  // target's vitest. Its two settings arrive through the environment, which is
  // that process's input and not the pipeline's — the same exemption the E4
  // probes get, for the same reason.
  {
    files: ["packages/e3/src/hook/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", URL: "readonly" },
    },
    rules: {
      "no-restricted-syntax": ["error", ...CAST_BAN],
    },
  },

  // E4's probes run in a node container against a target's generated client,
  // not in this workspace. The connection string reaches them through the
  // environment, which is the container's input, not the pipeline's.
  {
    files: ["packages/e4/probe/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", URL: "readonly" },
    },
    rules: {
      "no-restricted-syntax": ["error", ...CAST_BAN],
    },
  },

  prettier,
);
