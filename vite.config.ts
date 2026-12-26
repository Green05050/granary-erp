import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In development the API runs in `wrangler dev` on port 8787.
    proxy: { '/api': 'http://localhost:8787' },
  },
  test: { include: ['tests/**/*.test.ts'] },
} as any);
