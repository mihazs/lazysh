// The app's dev server with the macOS device check's driver added to the page (packages/terminal-runtime/prototypes/macos-surface).
import {defineConfig, mergeConfig} from 'vite';
import base from '../../vite.config';

export default mergeConfig(base, defineConfig({
  plugins: [{name: 'lazysh-macos-drive', transformIndexHtml: () => [{tag: 'script', attrs: {type: 'module', src: '/e2e/macos/driver.js'}, injectTo: 'body' as const}]}],
  server: {proxy: {'/drive': {target: 'http://127.0.0.1:1421', rewrite: (path: string) => path.replace('/drive', '')}}},
}));
