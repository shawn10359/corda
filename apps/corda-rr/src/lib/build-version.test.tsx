import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { loader } from '~/routes/version';
import { FooterBar } from '@/components/ui/FooterBar';
import { buildVersion } from '@/lib/build-version';

afterEach(() => {
  delete window.ENV;
  delete process.env.BUILD_VERSION;
});

describe('build version', () => {
  it('reads the version the image sets', () => {
    window.ENV = { BUILD_VERSION: '0.1.239-3befaae' };
    expect(buildVersion()).toBe('0.1.239-3befaae');
  });

  it('falls back to the dev version when unset', () => {
    expect(buildVersion()).toBe('0.0.0-dev');
  });

  it('is served at /version', async () => {
    process.env.BUILD_VERSION = '0.1.239-3befaae';
    const response = loader();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ service: 'corda-rr', version: '0.1.239-3befaae' });
  });

  it('is shown in the footer', () => {
    window.ENV = { BUILD_VERSION: '0.1.239-3befaae' };
    render(
      <MemoryRouter>
        <FooterBar />
      </MemoryRouter>
    );
    expect(screen.getByText('Version 0.1.239-3befaae')).toBeTruthy();
  });
});
