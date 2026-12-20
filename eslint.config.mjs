// Flat config, deliberately small.
//
// Type-aware rules run for TypeScript through `projectService`. A type-checked
// rule set builds a TypeScript program per package, so lint is heavier and an
// error-heavy run can need extra heap (`NODE_OPTIONS=--max-old-space-size=...`).
// It is **not a style config**: formatting is
// not linted here, so a rule that fires is a claim about correctness or dead
// code, which is the only kind worth reading.
//
// Every rule below is either the recommended set (`typescript-eslint`, which is
// ES Module + TypeScript correctness) or one added because this codebase has a
// failure mode it catches. The added ones are commented with that failure mode.

import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // Build output, dependencies and generated types are not source.
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/out/**",
      "**/next-env.d.ts",
      "packages/ui/.next/**",
    ],
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: {
          // The UI tests are outside the Next.js tsconfig on purpose: they
          // are not part of a build and do not typecheck as a whole yet.
          allowDefaultProject: ["packages/ui/tests/*.ts", "packages/ui/tests/*.tsx"],
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 100,
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Every `test("...", ...)` call from `node:test` returns a promise. The
      // test runner owns its lifecycle, so only that call is exempt from the
      // floating-promise check; other unawaited promises stay errors.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            {
              from: "package",
              package: "node:test",
              name: ["test", "it", "describe", "suite", "before", "after", "beforeEach", "afterEach"],
            },
          ],
        },
      ],
      // Ports and fakes are async by contract; some implementations return a
      // settled value without an `await`. The signature is the promise, not
      // the body, so this rule only produces noise here.
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-deprecated": "error",
      "@typescript-eslint/no-misused-spread": "error",
      "@typescript-eslint/no-meaningless-void-operator": "error",
      // A switch over a union must name every case or say what the default is
      // for; a new union member should not fall silently into a fallback.
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
      // A `require()` in an ESM-only tree is a runtime failure under
      // `verbatimModuleSyntax`; the type system does not catch it.
      "@typescript-eslint/no-require-imports": "error",
      // `import { type Foo }` is the house style, and it is enforced because
      // `verbatimModuleSyntax` makes a value import of a type a runtime import.
      //
      // `disallowTypeAnnotations: false` is a deliberate setting, not an
      // exclusion: an inline `import("./x.js").Foo` annotation is a type-only
      // reference that TypeScript erases, and this codebase uses it where a
      // top-of-file import would create a cycle a reader has to trace. The rule
      // that matters — a module imported *only* for types must use `import type`
      // — is still on.
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports", disallowTypeAnnotations: false },
      ],
      // A rest-sibling ignore is the standard allowance: `const { a, ...rest } = x`
      // deliberately discards `a`.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
          ignoreRestSiblings: true,
        },
      ],
      // `==` on `null` is the one deliberate exception, and this repository uses
      // it only through `x === null`; a loose comparison elsewhere is a bug.
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": ["error", { destructuring: "all" }],
      "no-var": "error",
      // `console` in a server or a library bypasses the logger registry, which is
      // the whole reason the registry exists. The CLI prints through `emit`.
      "no-console": "error",
      "no-return-await": "off",
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-non-null-assertion": "warn",
    },
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    extends: [tseslint.configs.recommended],
    rules: {
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": ["error", { destructuring: "all" }],
      "no-var": "error",
      "no-console": "error",
    },
  },
  {
    // Tests may reach for `any` to build a deliberately malformed value, and a
    // non-null assertion on a fixture the test just created is readable. Both are
    // warnings there, which is what they are in source too. JSON responses are
    // deliberately untyped in test helpers, so the unsafe-* family stops there.
    files: ["**/tests/**/*.ts", "**/tests/**/*.tsx"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-return": "off",
    },
  },
);
