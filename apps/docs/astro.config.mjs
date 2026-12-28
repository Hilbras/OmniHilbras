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
      description:
        'Documentation for the OmniHilbras local AI gateway: routing, providers, token saving, keys, backup and the desktop app.',
      logo: { src: './src/assets/logo.svg', alt: 'OmniHilbras' },
      favicon: '/favicon.svg',
      customCss: ['./src/styles/custom.css'],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/Hilbras/OmniHilbras',
        },
      ],
      editLink: {
        baseUrl: 'https://github.com/Hilbras/OmniHilbras/edit/main/apps/docs/src/content/docs/',
      },
      sidebar: [
        { label: 'Start here', items: ['index', 'quickstart', 'cli', 'desktop'] },
        {
          label: 'Core concepts',
          items: ['architecture', 'routing', 'virtual-models', 'api-keys', 'security'],
        },
        {
          label: 'Guides',
          items: [
            'api-reference',
            'token-saver',
            'backup',
            'mcp',
            'resources',
            'operators',
            'migration',
            'troubleshooting',
          ],
        },
        { label: 'Providers', items: ['providers', 'zcode-protocol'] },
        { label: 'Reference', items: ['configuration'] },
      ],
    }),
  ],
});
