import { defineConfig, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // The repository's /assets folder (outside client/) holds images imported by the app (e.g. assets/branca.jpg for the
    // subscription notice). Dev server only: the production build copies each imported file into dist/ with a hash.
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), '../assets'] },
    // Dev only. The API listens on 127.0.0.1 (not on ::1): the proxy points to the IPv4 address explicitly.
    proxy: { '/api': 'http://127.0.0.1:4000', '/uploads': 'http://127.0.0.1:4000' },
  },
});
