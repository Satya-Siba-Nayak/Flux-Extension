import js from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";

export default defineConfig([
  // Base rules only — no environment globals leaked across runtimes
  {
    files: ["**/*.{js,mjs,cjs}"],
    plugins: { js },
    extends: ["js/recommended"],
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
      "no-console": "off",
    },
  },

  // Ignore non-source directories
  {
    ignores: ["node_modules/", "web-ext-artifacts/", "assets/", "dist/"],
  },

  // Content script and popup UI (browser DOM + WebExtensions + FluxUtils)
  {
    files: ["content.js", "popup.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        FluxUtils: "readonly",
      },
    },
  },

  // Early theme bootstrap script (DOM + localStorage only)
  {
    files: ["theme-init.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },

  // Background service worker (no DOM, no FluxUtils)
  {
    files: ["background.js"],
    languageOptions: {
      globals: {
        ...globals.serviceworker,
        ...globals.webextensions,
      },
    },
  },

  // Dual-environment shared utility module (browser + CommonJS tests)
  {
    files: ["currency-utils.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        module: "readonly",
      },
    },
  },

  // Node.js scripts and test files
  {
    files: ["scripts/**/*.js", "tests/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
]);
