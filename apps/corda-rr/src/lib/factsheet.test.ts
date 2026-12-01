// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { vtokenFactsheetUrl } from '@/lib/factsheet';
import { RUNTIME_ENV_KEYS } from '@/lib/runtime-env';

afterEach(() => {
  delete window.ENV;
  vi.unstubAllEnvs();
});

describe('vtokenFactsheetUrl', () => {
  it('is unset when no URL is configured', () => {
    vi.stubEnv('PUBLIC_EPIC_FACTSHEET_URL', '');
    expect(vtokenFactsheetUrl()).toBeUndefined();
  });

  it.each(['/documents/epic-vault-factsheet-2026-10.pdf', 'https://example.com/epic-factsheet.pdf'])('returns the configured URL %s', (value) => {
    window.ENV = { PUBLIC_EPIC_FACTSHEET_URL: value };
    expect(vtokenFactsheetUrl()).toBe(value);
  });

  it('reads the server environment during SSR', () => {
    vi.stubEnv('PUBLIC_EPIC_FACTSHEET_URL', '/documents/epic.pdf');
    expect(vtokenFactsheetUrl()).toBe('/documents/epic.pdf');
  });

  it.each(['javascript:alert(1)', '//evil.example/epic.pdf', 'documents/epic.pdf'])('treats %s as unset', (value) => {
    window.ENV = { PUBLIC_EPIC_FACTSHEET_URL: value };
    expect(vtokenFactsheetUrl()).toBeUndefined();
  });

  it('is exposed to the browser', () => {
    expect(RUNTIME_ENV_KEYS).toContain('PUBLIC_EPIC_FACTSHEET_URL');
  });
});
