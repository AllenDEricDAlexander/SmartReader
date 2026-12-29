import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    strictPort: true,
    port: 1420,
  },
  envPrefix: ['VITE_', 'TAURI_'],
  // The compiler is discovered only when the PDF Worker starts. Without this
  // entry Vite reloads the editor midway through the first development export.
  optimizeDeps: {include: ['@myriaddreamin/typst-ts-web-compiler']},
  build: {
    target: 'es2022',
    minify: !process.env.TAURI_ENV_DEBUG ? 'esbuild' : false,
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.agents/**',
      '**/.oil-ui/**',
      '**/.worktrees/**',
      '**/src-tauri/target/**',
      '**/src-tauri/gen/**',
    ],
  },
});
