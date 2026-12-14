import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { createReadOnlyRpcProxy } from './server/rpc-proxy';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'eduproof-verification-rpc',
      configureServer(server) {
        server.middlewares.use(createReadOnlyRpcProxy());
      },
      configurePreviewServer(server) {
        server.middlewares.use(createReadOnlyRpcProxy());
      }
    }
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.data/**']
    },
    // Keep the public 5173 host for the API's same-origin session protection.
    proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } }
  },
  build: {
    rollupOptions: {
      input: { main: resolve('index.html'), verifier: resolve('verify.html') },
      output: {
        manualChunks: {
          ethereum: ['ethers'],
          react: ['react', 'react-dom'],
          validation: ['zod', 'canonicalize']
        }
      }
    }
  }
});
