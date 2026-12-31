import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 一般画面と admin 画面を別々に作る。admin の部品をインターネット側に置かないためである。
// 置き場所（例: /tabi）は、サーバーが HTML を返すときに __BASE__ を書き換えて決める。
export default defineConfig(({ mode }) => ({
  root: import.meta.dirname,
  base: "/__BASE__/",
  plugins: [react()],
  build: {
    outDir: `../dist/${mode}`,
    emptyOutDir: true,
    rollupOptions: { input: `${import.meta.dirname}/${mode}.html` },
    // 既定の圧縮は、接頭辞の無い backdrop-filter を消してしまう
    cssMinify: false,
  },
}));
