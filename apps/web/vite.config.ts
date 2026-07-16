import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The API is a separate service (apps/api on :8787). Proxying /api keeps the
// browser same-origin, so there is no CORS config to get wrong in either place.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
});
