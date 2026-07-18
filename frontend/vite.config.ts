import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],

  server: {
    // strictPort so a silent fallback to :5174 can never happen — the backend
    // proxy target and the docs both assume 5173, and getUserMedia only works
    // on a secure context (localhost). Always browse via localhost/127.0.0.1;
    // a LAN IP is an insecure origin and kills the webcam.
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },

  build: {
    outDir: 'dist',
    // The Docker stage copies dist/ straight into /app/static. Sourcemaps would
    // roughly double the layer for zero demo value.
    sourcemap: false,
    // three + r3f + drei + postprocessing legitimately exceed the 500kB default.
    chunkSizeWarningLimit: 1600,
  },

  // public/mediapipe/** (wasm + .task models) is copied verbatim into dist by
  // Vite's default publicDir handling — that is what makes the demo work offline.
});
