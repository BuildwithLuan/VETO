import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import type { Plugin, ResolvedConfig } from 'vite';

function offline(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'veto-offline',
    enforce: 'post',
    apply: 'build',
    configResolved(value) { config = value; },
    generateBundle(_options, bundle) {
      const assets = new Map<string, string | Uint8Array>();
      for (const [name, output] of Object.entries(bundle)) {
        assets.set(name, output.type === 'chunk' ? output.code : output.source);
      }
      function collect(directory: string, prefix = ''): void {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const name = prefix + entry.name;
          if (entry.isDirectory()) collect(join(directory, entry.name), `${name}/`);
          else if (entry.isFile()) assets.set(name, readFileSync(join(directory, entry.name)));
        }
      }
      if (config.publicDir) collect(config.publicDir);
      const names = [...assets.keys()].sort();
      const template = `const CACHE = 'veto-VERSION';
const ASSETS = ${JSON.stringify([...names, 'sw.js'])}.map(path => new URL(path, self.registration.scope).href);
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('veto-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  const key = event.request.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : url.href;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(key)).then(response => response || fetch(event.request)));
});
`;
      const hash = createHash('sha256').update(template);
      for (const name of names) { hash.update(name); hash.update(assets.get(name)!); }
      const source = template.replace('veto-VERSION', `veto-${hash.digest('hex').slice(0, 16)}`);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({ base: './', plugins: [offline()] });