import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import monkey from 'vite-plugin-monkey';

export default defineConfig({
  plugins: [
    svelte({
      compilerOptions: {
        css: 'injected',
      },
    }),
    monkey({
      entry: 'src/userscript.js',
      userscript: {
        name: 'Twitch Clip Editor (Refined Svelte)',
        namespace: 'https://github.com/braac/twitch-clip-editor',
        homepageURL: 'https://github.com/braac/twitch-clip-editor',
        supportURL: 'https://github.com/braac/twitch-clip-editor/issues',
        downloadURL: 'https://github.com/braac/twitch-clip-editor/releases/latest/download/twitch-clip-editor-refined.user.js',
        updateURL: 'https://github.com/braac/twitch-clip-editor/releases/latest/download/twitch-clip-editor-refined.user.js',
        version: '1.0.0',
        description: 'Ultra-fast Svelte 5 replacement for the Twitch PiP Clip Editor (>=10x faster than native React).',
        match: ['https://www.twitch.tv/*'],
        grant: ['GM_addStyle', 'unsafeWindow'],
        'run-at': 'document-start',
      },
      build: {
        fileName: 'twitch-clip-editor-refined.user.js',
      },
    }),
  ],
  build: {
    minify: 'esbuild',
    target: 'es2022',
  },
});
