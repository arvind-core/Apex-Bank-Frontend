import path from "node:path";
import { fileURLToPath } from "node:url";
import js from "@eslint/js";
import globals from "globals";
import hooks from "eslint-plugin-react-hooks";
import refresh from "eslint-plugin-react-refresh";

const source = fileURLToPath(new URL("./src", import.meta.url));
const features = path.join(source, "features");
const boundary = {
  meta: {
    schema: [],
    messages: { private: "Import the feature through its index.js." },
  },
  create(context) {
    const check = (node, specifier) => {
      if (typeof specifier !== "string") {
        if (node.type === "ImportExpression") {
          context.report({
            node,
            message: "Use a static string for dynamic imports.",
          });
        }
        return;
      }
      const normalized = specifier.replace(/[?#].*$/, "");
      const target = normalized.startsWith("@/")
        ? path.resolve(source, normalized.slice(2))
        : path.resolve(path.dirname(context.filename), normalized);
      const parts = path.relative(features, target).split(path.sep);
      const [feature, entry] = parts;
      const [origin] = path
        .relative(features, context.filename)
        .split(path.sep);
      if (feature === ".." || feature === origin) return;
      if (
        parts.length > 2 ||
        (entry && !["index", "index.js"].includes(entry))
      ) {
        context.report({ node, messageId: "private" });
      }
    };
    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) => {
        if (node.source) check(node, node.source.value);
      },
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) => check(node, node.source.value),
    };
  },
};

export default [
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["**/*.{js,jsx}"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: {
      "react-hooks": hooks,
      "react-refresh": refresh,
      architecture: { rules: { "feature-exports": boundary } },
    },
    rules: {
      ...hooks.configs.recommended.rules,
      "no-unused-vars": [
        "error",
        { varsIgnorePattern: "^[A-Z]", argsIgnorePattern: "^_" },
      ],
      "architecture/feature-exports": "error",
    },
  },
  {
    files: ["src/**/*.jsx"],
    rules: { "react-refresh/only-export-components": "error" },
  },
];
