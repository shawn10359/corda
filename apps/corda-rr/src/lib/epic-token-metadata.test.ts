import { afterEach, describe, expect, it } from 'vitest';
import { loader } from '~/routes/metadata.epic';

const ENV_KEYS = ['SITE_URL', 'EPIC_TOKEN_NAME', 'EPIC_TOKEN_SYMBOL'] as const;
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('EPIC token metadata', () => {
  it.each(['https://app.demo.devnet.corda.xyz', 'https://app.preprod.mainnet.corda.xyz'])("uses the deployed site's asset URL for %s", async (siteUrl) => {
    process.env.SITE_URL = siteUrl;

    const response = loader();
    const metadata = await response.json();

    expect(response.headers.get('content-type')).toContain('application/json');
    expect(metadata.name).toBe('Corda Equity Premium Income');
    expect(metadata.symbol).toBe('EPIC');
    expect(metadata.image).toBe(`${siteUrl}/metadata/epic-token-icon.png`);
    expect(metadata.properties.files[0].uri).toBe(metadata.image);
    expect(metadata.external_url).toBe(`${siteUrl}/`);
  });

  it("uses the environment's token name and symbol when set", async () => {
    process.env.EPIC_TOKEN_NAME = 'EPIC Preprod';
    process.env.EPIC_TOKEN_SYMBOL = 'pEPIC';

    const metadata = await loader().json();

    expect(metadata.name).toBe('EPIC Preprod');
    expect(metadata.symbol).toBe('pEPIC');
  });
});
