import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import pluginVue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import vueParser from 'vue-eslint-parser';

export default tseslint.config(
  {
    name: 'lingcraft/ignores',
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.egg/**',
      '**/logs/**',
      '**/run/**',
      '**/coverage/**',
      '**/test-results/**',
      '**/playwright-report/**',
      '**/blob-report/**',
      'server/typings/**',
      'patches/**',
      // 设计确认用静态原型（一次性样稿），不纳入产品代码 lint
      'docs/design/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/essential'],
  {
    name: 'lingcraft/vue',
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    rules: {
      // 页面组件多为单词名（LoginView 等已有 View 后缀，第三方/单文件组件不强制多词）
      'vue/multi-word-component-names': 'off',
      // Vue 模板与 TS 类型由 vue-tsc 检查未定义标识符，ESLint 的 no-undef 对 TS 语法误报
      'no-undef': 'off',
    },
  },
  {
    name: 'lingcraft/node',
    files: ['server/**/*.ts', 'server/**/*.mjs', 'e2e/**/*.ts', '*.mjs', 'scripts/**/*.mjs', 'web/vite.config.ts'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    name: 'lingcraft/browser',
    files: ['web/src/**/*.{ts,vue}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    name: 'lingcraft/rules',
    rules: {
      // 允许以 _ 前缀显式标记未使用的参数/变量（如 Egg 装饰器参数、解构忽略项）
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      // catch 块内允许空语句块的显式忽略写法保留检查，但允许空的 catch（有意吞掉异常时需注释说明）
      'no-empty': ['error', { allowEmptyCatch: false }],
      // 显式 any 由评审关注；现有业务组件（form-create 设计器 JSON 等）广泛使用 any，不阻断
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    name: 'lingcraft/server-release-boundary',
    files: ['server/app/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/scripts/**', 'tar', 'tar/*'],
              allowTypeImports: true,
              message:
                '生产运行代码不得静态 import scripts/ 打包/CLI 脚本或 tar；打包器在开发任务内经源码路径动态 import，类型引用用 import type。',
            },
          ],
        },
      ],
    },
  },
  eslintConfigPrettier,
);
