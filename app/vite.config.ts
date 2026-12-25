import path from "path"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

// https://vite.dev/config/
export default defineConfig(() => ({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // Spec 001 (T022): geteilter SAM-Client direkt als Source-Alias —
      // Vite bundelt die TS-Sources (kein Build-Schritt, kein node:net im
      // Web-Bundle; Plattform-Adapter kommen als Subpath-Exports dazu).
      "@secuchat/shared-i2p/adapters/ws": path.resolve(__dirname, "../packages/shared-i2p/src/adapters/ws-adapter.ts"),
      "@secuchat/shared-i2p/adapters/capacitor": path.resolve(__dirname, "../packages/shared-i2p/src/adapters/capacitor-adapter.ts"),
      "@secuchat/shared-i2p/adapters/node": path.resolve(__dirname, "../packages/shared-i2p/src/adapters/node-adapter.ts"),
      "@secuchat/shared-i2p": path.resolve(__dirname, "../packages/shared-i2p/src/index.ts"),
    },
  },
  server: {
    // Dev-Server: Zugriff auf den geteilten Client außerhalb des App-Roots.
    fs: { allow: [".."] },
  },
  build: {
    cssMinify: 'esbuild' as const,
  },
}));
