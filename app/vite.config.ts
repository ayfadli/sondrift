import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import about from './package.json' with { type: 'json' };

export default defineConfig({
  plugins: [react()],
  define: { __VERSION__: JSON.stringify(about.version) },
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // The web views of macOS 14 and of current Windows.
  build: {
    target: ['safari17', 'chrome111'],
    // The security policy in tauri.conf.json only allows files, not fonts inside the styles.
    assetsInlineLimit: 0,
  },
});
