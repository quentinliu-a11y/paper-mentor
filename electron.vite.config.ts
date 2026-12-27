import { defineConfig } from 'electron-vite'

// Entries use electron-vite's defaults:
//   src/main/index.ts, src/preload/index.ts, src/renderer/index.html
// Nothing is listed under "dependencies", so main-process libraries
// (the Anthropic SDK) are bundled and the packaged app needs no node_modules.
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    build: {
      target: 'esnext',
      chunkSizeWarningLimit: 4000
    }
  }
})
