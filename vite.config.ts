import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

const SERVER_CODE = {
  group: ["**/server/**", "node:*"],
  message: "The browser can't run server code. Put what both sides need in src/shared.",
};
const PAGE_CODE = {
  group: ["**/web/**", "react", "react-dom*", "nanostores"],
  message: "The server must not depend on the page. Put what both sides need in src/shared.",
};
const TEST_CODE = {
  group: ["**/dev/**", "**/test/**", "**/e2e/**"],
  message: "Shipped code must not depend on the stand-ins or the tests.",
};
const MOD_CODE = {
  group: ["**/mod/**"],
  message: "The mod runs inside Claude Code. Put what both need in src/shared.",
};
/** The mod is copied to a computer by itself, and runs where Node isn't. */
const OUTSIDE_THE_MOD = {
  regex: "^([^.]|\\.\\.)",
  message: "Claude Code loads only the mod's own files. It has no Node and no packages.",
};
const NO_FETCH = {
  name: "fetch",
  message:
    "Only api.ts talks to the hub. It tells an unreachable hub from a refusal, which decides whether a message is kept.",
};
const NO_STORAGE = ["localStorage", "sessionStorage"].map((name) => ({
  name,
  message: "Use storage.ts. Storage throws in a private window.",
}));
const NO_TIMERS = ["setTimeout", "setInterval", "requestAnimationFrame"].map((name) => ({
  name,
  message:
    "A timer in a component usually hides a missing state. Derive it, or write a hook in src/web/hooks.",
}));
const NO_MOD_GLOBALS = ["fetch", "setTimeout", "setInterval", "process", "console"].map((name) => ({
  name,
  message: "A mod doesn't have this. Use $.process, $.clock, $.http or $.ui.",
}));
const NO_REVEAL = {
  property: "reveal",
  message:
    "Pass the Secret on instead. Only github.ts, session.ts, signature.ts and sockudo.ts may open one.",
};

export default defineConfig({
  root: "src/web",
  plugins: [react()],
  build: { outDir: "../../dist/web", emptyOutDir: true, sourcemap: true },
  server: {
    port: 20480,
    proxy: { "/api": "http://localhost:8787", "/auth": "http://localhost:8787" },
  },
  pack: {
    entry: ["src/server/main.ts"],
    outDir: "dist/server",
    format: "esm",
    platform: "node",
    sourcemap: true,
    dts: false,
    // One file with everything in it, so the image needs no node_modules.
    deps: { alwaysBundle: [/.*/], onlyBundle: false },
  },
  fmt: { printWidth: 100 },
  lint: {
    // Claude Code's own test kit runs these. Its types aren't in this repository.
    ignorePatterns: ["mod/tests/**"],
    options: { typeAware: true, typeCheck: true, denyWarnings: true },
    plugins: ["typescript", "unicorn", "oxc", "react", "import"],
    categories: { correctness: "error", suspicious: "error", perf: "error" },
    rules: {
      "typescript/no-explicit-any": "error",
      "typescript/no-non-null-assertion": "off",
      "typescript/switch-exhaustiveness-check": "error",
      "typescript/consistent-type-imports": "error",
      "react/exhaustive-deps": "error",
      "react/rules-of-hooks": "error",
      "react/react-in-jsx-scope": "off",
      "react/no-danger": "error",
      "no-restricted-properties": ["error", NO_REVEAL],
      // One request after another is often the point here: pages of comments, messages in order.
      "no-await-in-loop": "off",
      // Copies are the point: the page compares old and new state.
      "oxc/no-map-spread": "off",
      // A helper reads best next to its only caller.
      "unicorn/consistent-function-scoping": "off",
    },
    overrides: [
      {
        files: ["src/web/**"],
        rules: {
          "no-restricted-imports": ["error", { patterns: [SERVER_CODE, MOD_CODE, TEST_CODE] }],
          "no-restricted-globals": ["error", NO_FETCH, ...NO_STORAGE],
        },
      },
      {
        files: ["src/web/App.tsx", "src/web/components/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [SERVER_CODE, TEST_CODE],
              paths: [
                {
                  name: "react",
                  importNames: ["useEffect", "useLayoutEffect"],
                  message:
                    "Effects live in src/web/hooks, where each has a name and one job. Most components need none: derive the value while rendering, or act in the event handler.",
                },
              ],
            },
          ],
          "no-restricted-globals": ["error", NO_FETCH, ...NO_STORAGE, ...NO_TIMERS],
        },
      },
      {
        files: ["src/web/api.ts", "src/web/storage.ts"],
        // Both read JSON that this project wrote itself, with types from src/shared.
        rules: { "no-restricted-globals": "off", "typescript/no-unsafe-type-assertion": "off" },
      },
      { files: ["src/web/main.tsx"], rules: { "import/no-unassigned-import": "off" } },
      { files: ["src/web/components/Markdown.tsx"], rules: { "react/no-danger": "off" } },
      {
        files: ["src/server/**"],
        rules: {
          "no-restricted-imports": ["error", { patterns: [PAGE_CODE, MOD_CODE, TEST_CODE] }],
        },
      },
      {
        files: ["src/shared/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            { patterns: [SERVER_CODE, PAGE_CODE, MOD_CODE, TEST_CODE] },
          ],
        },
      },
      {
        files: ["mod/hooks/**"],
        rules: {
          "no-restricted-imports": ["error", { patterns: [OUTSIDE_THE_MOD] }],
          "no-restricted-globals": ["error", ...NO_MOD_GLOBALS],
        },
      },
      {
        files: ["src/server/{github,session,signature,sockudo}.ts", "test/**"],
        rules: { "no-restricted-properties": "off" },
      },
      {
        files: ["test/**", "dev/**", "e2e/**"],
        rules: {
          "typescript/no-unsafe-type-assertion": "off",
          "typescript/consistent-type-imports": "off",
          // Playwright calls the function that hands over a fixture "use".
          "react/rules-of-hooks": "off",
        },
      },
    ],
  },
  test: {
    root: ".",
    include: ["test/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["src/server/**", "src/shared/**", "mod/hooks/**"],
      // main.ts only starts things. The browser tests and the image job run it for real.
      exclude: ["src/server/main.ts"],
      reporter: ["text"],
      // Where it stands today. Raise these, never lower them.
      thresholds: { lines: 95, branches: 80 },
    },
  },
});
