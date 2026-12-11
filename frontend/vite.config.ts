import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
// VITE_PORT: worktree 環境で別 port を使う場合に設定 (#703 R-5 D-2)
const VITE_PORT = parseInt(process.env.VITE_PORT ?? "5173", 10);
// VITE_HOST: dev server の待ち受けの宛先 (#1637)。未設定なら今までどおり全部の口 (host: true) で、Host を見ない。
// 値 (127.0.0.1 など) を入れたら、その宛先だけで待ち、Host も localhost / 127.0.0.1 に絞る (docs/spec/server-security.md)
const VITE_HOST = process.env.VITE_HOST?.trim() || undefined;

/**
 * 画面の版の識別子 (#1572)。`vite build` のたびに 1 つ作り、バンドルに `__HARMONY_BUILD_ID__` として埋め込み、
 * `build-id.txt` にも書く。backend は dist の build-id.txt を読んで、接続してきた画面に自分の版を知らせる。
 * dev (serve) では何もしない (画面の ID は null で、版の比較をしない)。
 */
function buildIdPlugin(): Plugin {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    name: 'harmony-build-id',
    apply: 'build',
    config: () => ({ define: { __HARMONY_BUILD_ID__: JSON.stringify(id) } }),
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'build-id.txt', source: `${id}\n` })
    },
  }
}

export default defineConfig({
  plugins: [react(), buildIdPlugin()],
  build: {
    rolldownOptions: {
      output: {
        // 図のライブラリ (@xyflow/react) と、それだけが使う依存 (d3-*・zustand・use-sync-external-store・classcat) を、自分のチャンクに分ける。
        // 分けないと、図を使う画面の共通のコード (useDiagramView) と同じチャンクに入り、ライブラリだけで 1 チャンクの予算 (400 kB) の大半を使う
        // (2026-12 の実測で 398 kB。画面のコードを少し足すだけで、ビルドサイズの予算の検査が落ちる状態だった。#1611)。
        // ライブラリの大きさは版で決まるので、分けておけば、画面のコードの増え方を予算で見張れる。図を使わない画面は、これを読まない (遅延読み込みのまま)
        codeSplitting: {
          // ライブラリが使う共通の依存 (React など) は、このチャンクに巻き込まない (巻き込むと、入口がこのチャンクを読むことになり、図を使わない画面でも読み込まれる)。
          // そのかわり、ライブラリだけが使う依存は、下の test に全部並べる (1 つでも外へ残ると、このチャンクと、残った先のチャンクが互いに読み合う形になり、読む順によって実行時に落ちる)
          includeDependenciesRecursively: false,
          groups: [{ name: 'diagram-lib', test: /node_modules[\\/](@xyflow|d3-[^\\/]+|zustand|use-sync-external-store|classcat)[\\/].*\.m?js$/ }],
        },
      },
    },
  },
  server: {
    port: VITE_PORT,
    strictPort: VITE_PORT === 5173, // 標準 port のみ strictPort (worktree は別 port で起動)
    host: VITE_HOST ?? true,
    allowedHosts: VITE_HOST ? ['localhost', '127.0.0.1'] : true,
  },
})
