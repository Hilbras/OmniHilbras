import sitemap from '@astrojs/sitemap';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://omnihilbras.hilbras.com',
  integrations: [sitemap()],
  output: 'static',
});
