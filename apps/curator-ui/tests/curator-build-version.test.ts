import { describe, expect, it } from 'vitest';
import { DEV_BUILD_VERSION, parseBuildVersion } from '../src/lib/buildVersion';

describe('parseBuildVersion', () => {
  it('reads the version the image wrote', () => {
    expect(parseBuildVersion({ service: 'curator-ui', version: '0.1.239-3befaae' })).toBe('0.1.239-3befaae');
  });

  it('falls back to the dev version for anything else', () => {
    expect(parseBuildVersion(null)).toBe(DEV_BUILD_VERSION);
    expect(parseBuildVersion({ version: '' })).toBe(DEV_BUILD_VERSION);
    expect(parseBuildVersion({ version: 239 })).toBe(DEV_BUILD_VERSION);
  });
});
