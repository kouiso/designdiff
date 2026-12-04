import eslintComments from "@eslint-community/eslint-plugin-eslint-comments";
import js from "@eslint/js";
import importPlugin from "eslint-plugin-import";
import reactHooksPlugin from "eslint-plugin-react-hooks";
import globals from "globals";
import path from "node:path";
import { fileURLToPath } from "node:url";
import typescriptEslint from "typescript-eslint";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PIXELMATCH_MESSAGE =
  "@figdiff/shared の comparePixels を使う (白合成の採点意味論を共有するため)。";
const PIXELMATCH_COMPARE_FILE = "package/shared/src/pixel-compare.ts";
// 製品コードから独立させる物差し。白合成は self-test の check5 / check6 で固定している。
const PIXELMATCH_ORACLE_FILE = "script/oracle-compare.mjs";
// vi.mock("pixelmatch") した mock を取り出し、comparePixels へ渡る引数を検証する
// ためだけに動的 import するテスト。採点には使わないので、ここだけ例外にする。
// テスト全体を例外にすると、採点用テストが動的 import で市松合成へ戻せてしまう。
const PIXELMATCH_MOCK_INSPECTION_FILES = [
  "app/desktop/src/service/image-compare.test.ts",
  "app/mcp-server/src/service/image-compare-service.test.ts",
];
// no-restricted-syntax は後ろのブロックが配列ごと上書きするため、同ルールを持つ
// ブロックすべてにこの selector を入れる。
// `pixelmatch` のようなテンプレートリテラル指定も同じモジュールを読むので一緒に塞ぐ。
const PIXELMATCH_DYNAMIC_IMPORT = {
  selector:
    "ImportExpression[source.value='pixelmatch'], ImportExpression[source.quasis.0.value.cooked='pixelmatch']",
  message: PIXELMATCH_MESSAGE,
};
const DESKTOP_PROPS_SELECTORS = [
  {
    selector: "TSTypeAliasDeclaration[id.name='Props']",
    message: "Name props type after the component: use `XxxProps`, not bare `Props`.",
  },
  {
    selector: "TSInterfaceDeclaration[id.name='Props']",
    message: "Name props interface after the component: use `XxxProps`, not bare `Props`.",
  },
];

export default [
  {
    ignores: [
      "**/node_modules/",
      "**/dist/",
      // カバレッジのHTMLレポートに含まれる生成JS。gitignore済みだが、
      // 同じ作業ツリーで coverage を回すと lint が拾って落ちる。
      "**/coverage/",
      "**/target/",
      "**/.turbo/",
      "**/*.d.ts",
      "app/desktop/src/__mock__/",
      "app/desktop/e2e/",
      "**/*.config.ts",
      "**/*.config.mjs",
      "app/chrome-extension/build.mjs",
      "app/figma-plugin/build.mjs",
    ],
  },

  // Base configs
  js.configs.recommended,
  ...typescriptEslint.configs.recommended,
  ...typescriptEslint.configs.strict,
  ...typescriptEslint.configs.stylistic,

  // TypeScript files
  {
    files: ["**/*.ts", "**/*.tsx"],

    plugins: {
      "@typescript-eslint": typescriptEslint.plugin,
      import: importPlugin,
    },

    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parser: typescriptEslint.parser,
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: {
        tsconfigRootDir: __dirname,
        project: "./tsconfig.eslint.json",
        ecmaFeatures: {
          jsx: true,
        },
      },
    },

    rules: {
      // Console control
      "no-console": [
        "error",
        {
          allow: ["info", "error", "warn"],
        },
      ],

      // TypeScript strict rules (from example-org/sample-project-backend)
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/prefer-optional-chain": "warn",
      "@typescript-eslint/no-unsafe-assignment": "warn",
      "@typescript-eslint/no-unsafe-call": "warn",
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/no-unsafe-return": "warn",
      "@typescript-eslint/ban-ts-comment": "error",
      "@typescript-eslint/no-non-null-assertion": "off",

      // Type assertions — strict but allow as const and satisfies
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        {
          assertionStyle: "never",
        },
      ],
      "@typescript-eslint/prefer-as-const": "error",

      // Unused variables — strict
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],

      // Import ordering
      "import/order": [
        "error",
        {
          groups: ["builtin", "external", "parent", "sibling", "index", "object", "type"],
          pathGroups: [
            {
              pattern: "react",
              group: "external",
              position: "before",
            },
            {
              pattern: "@figdiff/**",
              group: "parent",
              position: "before",
            },
            {
              pattern: "@/**",
              group: "parent",
              position: "before",
            },
          ],
          pathGroupsExcludedImportTypes: ["builtin"],
          alphabetize: {
            order: "asc",
            caseInsensitive: true,
          },
          "newlines-between": "always",
        },
      ],

      // Import/export control
      "@typescript-eslint/consistent-type-imports": [
        "error",
        {
          prefer: "type-imports",
          fixStyle: "inline-type-imports",
        },
      ],
      "import/no-unresolved": "off",

      // General best practices (from example-org/sample-project-backend)
      "prefer-const": "error",
      "no-var": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-caller": "error",
      "no-extend-native": "error",
      "no-extra-bind": "error",
      "no-lone-blocks": "error",
      "no-loop-func": "error",
      "no-multi-spaces": "error",
      "no-multi-str": "error",
      "no-global-assign": "error",
      "no-return-assign": "error",
      "no-self-compare": "error",
      "no-sequences": "error",
      "no-throw-literal": "error",
      "no-unmodified-loop-condition": "error",
      "no-unused-expressions": "error",
      "no-useless-call": "error",
      "no-useless-concat": "error",
      "no-void": "error",
      "prefer-promise-reject-errors": "error",
      radix: "error",
      yoda: "error",
      eqeqeq: "error",
      "no-debugger": "error",
      "no-alert": "error",
    },
  },

  // Hoistingで宣言順の不具合を隠さないため、MCP error boundaryは
  // 関数宣言を禁止し、const arrow functionだけを受け付ける。
  {
    files: ["app/mcp-server/src/tool/error.ts"],
    rules: {
      "func-style": ["error", "expression", { allowArrowFunctions: true }],
    },
  },

  // Every eslint-disable / eslint-enable directive must carry a justification
  // (prohibition #8). Applies to TS, TSX, and plain JS/MJS scripts alike so the
  // repo scripts under script/** and verification/script/** are also covered.
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.mjs", "**/*.cjs", "**/*.js"],
    plugins: {
      "@eslint-community/eslint-comments": eslintComments,
    },
    rules: {
      "@eslint-community/eslint-comments/require-description": ["error", { ignore: [] }],
      "@eslint-community/eslint-comments/no-unused-disable": "error",
    },
  },

  {
    files: ["**/*.ts", "**/*.tsx"],
    ignores: [PIXELMATCH_COMPARE_FILE, ...PIXELMATCH_MOCK_INSPECTION_FILES],
    rules: {
      "no-restricted-syntax": ["error", PIXELMATCH_DYNAMIC_IMPORT],
    },
  },

  // React hooks rules + props type naming
  {
    files: ["app/desktop/src/**/*.tsx", "app/desktop/src/**/*.ts"],
    plugins: {
      "react-hooks": reactHooksPlugin,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",

      // Props types are named after the component (`XxxProps`), never bare `Props`.
      "no-restricted-syntax": ["error", ...DESKTOP_PROPS_SELECTORS, PIXELMATCH_DYNAMIC_IMPORT],
    },
  },
  {
    files: PIXELMATCH_MOCK_INSPECTION_FILES.filter((file) => file.startsWith("app/desktop/")),
    rules: {
      "no-restricted-syntax": ["error", ...DESKTOP_PROPS_SELECTORS],
    },
  },

  // Figma Plugin — relaxed rules
  // figma global (showUI, ui, on, etc.) is declared via @figma/plugin-typings ambient declarations,
  // which the ESLint TypeScript parser cannot resolve through tsconfig.eslint.json.
  // Unsafe rules are suppressed here because the warnings are structural artifacts of Figma's
  // ambient type approach, not actual type-safety issues in our code.
  {
    files: ["app/figma-plugin/src/**/*.ts"],
    rules: {
      "@typescript-eslint/consistent-type-assertions": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "no-alert": "off",
    },
  },

  // Chrome Extension — relaxed unsafe rules
  // chrome global (chrome.runtime, chrome.tabs, chrome.storage, etc.) is provided by @types/chrome
  // as ambient declarations. The ESLint TypeScript parser resolves types through tsconfig.eslint.json
  // which does not include Chrome extension lib types, causing false-positive unsafe warnings.
  {
    files: ["app/chrome-extension/src/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
    },
  },

  // Test files — relaxed rules
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "**/*.spec.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/consistent-type-assertions": "off",
      "no-console": "off",
    },
  },

  // compare_design の初期化順を明示し、機能追加時も巻き上げへ依存させないため、
  // このファイルの補助関数はアロー関数だけに限定する。
  {
    files: ["app/mcp-server/src/tool/compare-design.ts"],
    rules: {
      "func-style": ["error", "expression", { allowArrowFunctions: true }],
      "no-restricted-syntax": [
        "error",
        {
          selector: "FunctionExpression",
          message: "Use an arrow function in the compare_design tool.",
        },
        PIXELMATCH_DYNAMIC_IMPORT,
      ],
    },
  },

  // MCP server は stdio transport で動くので、stdout は JSON-RPC の通信路そのもの。
  // console.info / console.log は stdout へ書くため、テストを含む src 全体で
  // stderr 系 (warn / error) だけを許し、process.stdout への直接アクセスも禁止する。
  {
    files: ["app/mcp-server/src/**/*.ts"],
    rules: {
      "no-console": ["error", { allow: ["error", "warn"] }],
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "stdout",
          message:
            "MCP server の stdout は JSON-RPC の通信路。ログや診断は console.warn / console.error (stderr) へ出す。",
        },
      ],
    },
  },

  // MCP server のテストだけは「stdout へ何も書かれない」ことを証明するために
  // process.stdout.write を spy する必要がある。console の縛りはテストにも残す。
  {
    files: ["app/mcp-server/src/**/*.test.ts"],
    rules: {
      "no-restricted-properties": "off",
    },
  },

  // Verification + repo-root Node.js utility scripts
  {
    files: ["verification/**/*.mjs", "script/**/*.mjs", "app/desktop/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
      ecmaVersion: "latest",
      sourceType: "module",
    },
    rules: {
      "no-console": "off",
      "no-unused-expressions": "off",
      "@typescript-eslint/no-unused-expressions": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-empty-function": "off",
    },
  },

  // github-script が require する CommonJS（#428）。インラインの無効化コメントでなく、このファイルだけに CJS の前提を当てる。
  {
    files: [".github/scripts/text-checks-caller.cjs"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
      sourceType: "commonjs",
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },

  // 再現スクリプトに Node globals だけを付与する。rules は定義しない
  // (既存の off 指定を持ち込まず、severity は既存のまま)。
  {
    files: ["docs/evidence/residual-parity-359/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
      ecmaVersion: "latest",
      sourceType: "module",
    },
  },

  // App-level smoke/contract scripts (Node.js + browser globals for page.evaluate contexts)
  // e2e 配下の driver も page.evaluate / chrome.* API を文字列評価内で参照するため
  // browser + webextensions global を足す。
  {
    files: [
      "app/chrome-extension/script/**/*.mjs",
      "app/chrome-extension/e2e/**/*.mjs",
      "app/desktop/script/**/*.mjs",
      "app/figma-plugin/e2e/**/*.mjs",
      "app/mcp-server/script/**/*.mjs",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
        ...globals.webextensions,
      },
      ecmaVersion: "latest",
      sourceType: "module",
    },
    rules: {
      "no-console": "off",
      "no-unused-expressions": "off",
      "@typescript-eslint/no-unused-expressions": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-empty-function": "off",
    },
  },

  // pixelmatch 7 の既定は半透明画素を市松模様へ合成する。製品の採点は白合成なので、
  // 直接呼ぶと同じ画像でも面ごとに diffPixelCount がずれる。比較は comparePixels に集約する。
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.mjs", "**/*.cjs", "**/*.js"],
    ignores: [PIXELMATCH_COMPARE_FILE, PIXELMATCH_ORACLE_FILE],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "pixelmatch", message: PIXELMATCH_MESSAGE }] },
      ],
    },
  },

  // 検証スクリプトも新しい採点経路になり得る。ts 側のブロックは no-restricted-syntax を
  // 別の規則と共有しているため、js 系はここで動的 import と require をまとめて塞ぐ。
  {
    files: ["**/*.mjs", "**/*.cjs", "**/*.js"],
    ignores: [PIXELMATCH_ORACLE_FILE],
    rules: {
      "no-restricted-syntax": [
        "error",
        PIXELMATCH_DYNAMIC_IMPORT,
        {
          selector:
            "CallExpression[callee.name='require'][arguments.0.value='pixelmatch'], CallExpression[callee.name='require'][arguments.0.quasis.0.value.cooked='pixelmatch']",
          message: PIXELMATCH_MESSAGE,
        },
      ],
    },
  },
];
