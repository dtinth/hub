import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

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
    deps: { alwaysBundle: [/.*/] },
  },
  fmt: { printWidth: 100 },
  lint: { options: { typeAware: true, typeCheck: true } },
  test: {
    root: ".",
    include: ["test/**/*.test.{ts,tsx}"],
  },
});
