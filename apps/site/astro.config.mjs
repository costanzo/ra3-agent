import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  site: 'https://www.ra3agent.com',
  integrations: [sitemap()],
  trailingSlash: 'always',
  devToolbar: { enabled: false },
  vite: {
    plugins: [tailwindcss()],
    server: { fs: { allow: ['.', '../../design/public/r3.svg'] } },
  },
});
