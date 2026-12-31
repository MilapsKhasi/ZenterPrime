
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const DEFAULT_CANONICAL_URL = 'https://zenterprime.vercel.app/';

function resolveCanonicalSiteUrl(): string {
  const raw =
    process.env.VITE_SITE_URL ||
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.VERCEL_URL ||
    '';
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_CANONICAL_URL;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProtocol.endsWith('/') ? withProtocol : `${withProtocol}/`;
}

function canonicalSiteUrlPlugin(): Plugin {
  return {
    name: 'zenterprime-canonical-site-url',
    transformIndexHtml(html) {
      const canonicalUrl = resolveCanonicalSiteUrl();
      if (canonicalUrl === DEFAULT_CANONICAL_URL) return html;
      return html.split(DEFAULT_CANONICAL_URL).join(canonicalUrl);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), canonicalSiteUrlPlugin()],
  define: {
    global: 'globalThis',
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 3000,
    host: '0.0.0.0'
  }
});
