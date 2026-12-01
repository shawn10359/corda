import epic from '~/content/epic-token-metadata.json';
import { siteUrl } from '@/lib/legal-config';
import { runtimeEnv } from '@/lib/runtime-env';

/**
 * Public Metaplex JSON, with asset URLs resolved for this deployment's host.
 * EPIC_TOKEN_NAME / EPIC_TOKEN_SYMBOL override the production name and symbol
 * where an environment's mint differs from it (mainnet preprod).
 */
export function loader() {
  const origin = new URL(siteUrl()).origin;
  const image = new URL('/metadata/epic-token-icon.png', origin).href;

  return Response.json(
    {
      ...epic,
      name: runtimeEnv('EPIC_TOKEN_NAME') ?? epic.name,
      symbol: runtimeEnv('EPIC_TOKEN_SYMBOL') ?? epic.symbol,
      image,
      external_url: `${origin}/`,
      properties: {
        files: [{ uri: image, type: 'image/png' }],
        category: 'image',
      },
    },
    {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=300',
      },
    }
  );
}
