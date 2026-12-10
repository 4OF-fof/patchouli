import path from 'node:path'
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin'
import { defineConfig, lazyPlugins } from 'vite-plus'
import { playwright } from 'vite-plus/test/browser-playwright'
import solid from '@solidjs/vite-plugin'

export default defineConfig({
  staged: {
    '*': 'vp check --fix',
  },
  fmt: {
    semi: false,
    singleQuote: true,
    printWidth: 120,
  },
  lint: {
    plugins: ['typescript', 'unicorn', 'oxc', 'import', 'jsx-a11y', 'vitest'],
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    categories: {
      correctness: 'error',
      suspicious: 'warn',
    },
    rules: {
      'vite-plus/prefer-vite-plus-imports': 'error',
      // Solid の `let el!: HTMLElement` + `ref={el}` はコンパイル時に代入されるので誤検知になる
      'no-unassigned-vars': 'off',
      // 部品は CSS を副作用の import で読み込む
      'import/no-unassigned-import': ['warn', { allow: ['**/*.css'] }],
      // 検索結果の listbox などは見た目のために ARIA で組んでいて、select などには置き換えられない
      'jsx-a11y/prefer-tag-over-role': 'off',
    },
    env: {
      builtin: true,
      browser: true,
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  // 開発サーバーでは既定で Performance パネル用の記録を取る。反応のたびに performance.measure を呼び、操作が数倍重くなるので切る
  plugins: lazyPlugins(() => [solid({ performanceTracks: false })]),
  // app/packages/ のライブラリは、あとで切り出せるようにパッケージ名で読み込む。tsconfig.app.json の paths とそろえる
  resolve: {
    alias: [
      { find: /^@patchouli\/motion$/, replacement: path.join(import.meta.dirname, 'packages/motion/index.ts') },
      { find: /^@patchouli\/motion\/(.*)$/, replacement: path.join(import.meta.dirname, 'packages/motion/$1') },
      { find: /^@patchouli\/ui$/, replacement: path.join(import.meta.dirname, 'packages/ui/index.ts') },
      { find: /^@patchouli\/ui\/(.*)$/, replacement: path.join(import.meta.dirname, 'packages/ui/$1') },
      { find: /^@patchouli\/frame$/, replacement: path.join(import.meta.dirname, 'packages/frame/index.ts') },
      { find: /^@patchouli\/frame\/(.*)$/, replacement: path.join(import.meta.dirname, 'packages/frame/$1') },
    ],
  },
  // Tauri は devUrl のポートを決め打ちで開くので、ずらさない
  server: {
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.{ts,tsx}'],
        },
      },
      {
        extends: true,
        plugins: [storybookTest({ configDir: path.join(import.meta.dirname, '.storybook') })],
        // 上の server.strictPort を受け継ぐと、ほかのワークツリーで同時に流したテストとブラウザのポートを取り合って失敗するので外す
        server: { strictPort: false },
        test: {
          name: 'storybook',
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({}),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
})
