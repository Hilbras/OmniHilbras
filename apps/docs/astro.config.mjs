import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';

/**
 * The operator documentation site.
 *
 * It is its own Astro app because Starlight owns the routes it generates: mounting it inside the
 * marketing site would collide with the site's own `/docs/` page. `base: '/docs'` puts every page
 * and asset under that path, and the release build copies the output into the site's `dist/docs`
 * so one Vercel deploy serves both.
 */
export default defineConfig({
  site: 'https://omnihilbras.hilbras.com',
  base: '/docs',
  integrations: [
    starlight({
      title: 'OmniHilbras',
      description: 'Operator documentation for the OmniHilbras gateway, providers and token saver.',
      sidebar: [
        { label: 'Start', items: ['index', 'quickstart', 'operators'] },
        { label: 'Operating', items: ['backup'] },
        { label: 'Prompting', items: ['token-saver', 'token-saver-plan'] },
      ],
    }),
  ],
});
