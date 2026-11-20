import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/beneficiary-app/',
  plugins: [react()],
  server: {
    port: Number(process.env.BENEFICIARY_UI_PORT || process.env.VITE_PORT || 5173),
    strictPort: true,
    allowedHosts: ['mupuma-7', '192.168.100.219'],
    proxy: {
      '/beneficiary-app/medical-claims/api': process.env.BENEFICIARY_API_BASE_URL || `http://127.0.0.1:${process.env.BENEFICIARY_API_PORT || process.env.PORT || 4179}`,
      '/api/beneficiaries': process.env.BENEFICIARY_API_BASE_URL || `http://127.0.0.1:${process.env.BENEFICIARY_API_PORT || process.env.PORT || 4179}`
    }
  }
});
