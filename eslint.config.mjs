/**
 * 存量违规基线：eslint-suppressions.json 记录接入 lint 时已存在的违规（按文件、规则计数）。
 * 新增违规直接失败；修掉存量后跑 `npm run lint -- --prune-suppressions` 收紧基线。
 * 不要用手写 eslint-disable 掩盖新违规；确实需要豁免时写明原因（无用的豁免会报错）。
 */
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      ".*/**",
      "**/node_modules/**",
      "**/dist/**",
      "**/.next*/**",
      "**/out/**",
      "data/**",
      "logs/**",
      "reviews/**",
      "artifacts/**",
      "prototypes/**",
      "templates/**",
      "test-projects/**",
      "docs/**",
      "scripts/agent-space/**",
      "scripts/weekly/**",
      "apps/portal/src/app/api/artifacts/legacy/route.ts",
    ],
  },
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx,mts}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node, ...globals.es2024 },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
  },
  tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx,mts}"],
    rules: {
      // 规则表达式引擎自带解析器；动态执行代码会把 Agent 输入变成可执行代码。
      "no-eval": "error",
      "no-implied-eval": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["apps/portal/src/**/*.{ts,tsx}", "apps/portal/scripts/**/*.{ts,mts}", "apps/portal/tests/**/*.ts", "apps/portal/server.ts"],
    plugins: { "react-hooks": reactHooks },
    settings: { react: { version: "18.3" } },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      // react-hooks 推荐配置里的编译器规则（不开编译器也能用）：渲染必须是纯的，渲染期间不得读写引用。
      // 同一推荐配置里的 set-state-in-effect 暂未开启：涉及 19 个组件的数据加载写法，另行安排。
      "react-hooks/purity": "error",
      "react-hooks/refs": "error",
      // ECharts 只在 components/**/echarts.ts 装配，并经 next/dynamic 懒加载；
      // 其他模块静态导入会把图表运行时打进首屏包。
      "no-restricted-imports": [
        "error",
        {
          paths: ["echarts", "echarts/core", "echarts/charts", "echarts/components", "echarts/renderers"].map((name) => ({
            name,
            allowTypeImports: true,
            message: "图表只能在 components/**/echarts.ts 里装配，并经 next/dynamic 引用。",
          })),
        },
      ],
    },
  },
  {
    files: ["apps/portal/src/components/**/echarts.ts"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["apps/portal/src/components/**/*.{ts,tsx}", "apps/portal/src/lib/**/*.{ts,tsx}"],
    rules: {
      // 应用内跳转走 next/navigation；整页跳转只用于登出与会话失效。
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":matches(CallExpression[callee.object.object.name='window'][callee.object.property.name='location'][callee.property.name=/^(assign|replace|reload)$/], AssignmentExpression[left.object.object.name='window'][left.object.property.name='location'][left.property.name='href'])",
          message: "应用内跳转请用 next/navigation 的 router；整页跳转只用于登出与会话失效。",
        },
      ],
    },
  },
  {
    files: ["apps/portal/src/app/api/**/route.ts", "apps/portal/src/lib/*-schemas.ts"],
    rules: {
      // API 请求体 schema：strict 拒绝未声明字段，scope 只来自会话、不得由浏览器声明。
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.name='z'][callee.property.name='object']:not(MemberExpression[property.name='strict'] > CallExpression)",
          message: "请求体 schema 必须 .strict()：未声明的字段一律拒绝。仅校验 URL 查询参数的 schema 可就地豁免并写明原因。",
        },
        {
          selector:
            "CallExpression[callee.object.name='z'][callee.property.name='object'] > ObjectExpression > Property[key.name=/^(userId|projectId|instanceId|assistantId)$/]",
          message: "scope 字段只能来自会话，请求体 schema 不得声明 userId / projectId / instanceId / assistantId。",
        },
      ],
    },
  },
  {
    files: ["src/**/*.ts"],
    rules: {
      // 日志统一经 logger 序列化；裸 console 输出不进日志轮转与脱敏。
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    files: ["src/lib/logger.ts", "src/scripts/**", "apps/**"],
    rules: { "no-console": "off" },
  },
  {
    // 色值只能定义在 tokens.ts；其他视图层一律引用 var(--xxx)。
    files: ["src/admin/platform-ui/**/*.ts"],
    ignores: ["src/admin/platform-ui/tokens.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":matches(Literal[value.raw=/#[0-9a-fA-F]{3,8}\\b/], TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}\\b/])",
          message: "色值只能在 tokens.ts 定义，视图层请引用 var(--xxx) 令牌。",
        },
      ],
    },
  },
);
