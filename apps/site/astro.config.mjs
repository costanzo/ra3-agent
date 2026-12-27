import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: process.env.RA3_PAGES_ORIGIN || 'https://costanzo.github.io',
  base: process.env.RA3_PAGES_BASE || '/',
  trailingSlash: 'always',
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss()],
    server: { fs: { allow: ['.', '../../design/public/r3.svg'] } },
  },
});
