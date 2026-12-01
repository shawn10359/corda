import { describe, expect, it } from 'vitest';
import { isValidEmail, normalizeEmail } from '@/lib/notify-email';

describe('notify email rules', () => {
  it('trims and lowercases, and keeps dots and +tags', () => {
    expect(normalizeEmail('  Jane.Doe+Vaults@Example.COM ')).toBe('jane.doe+vaults@example.com');
  });

  it.each(['a@b.co', 'first.last@sub.example.org', 'x+y@example.io'])('accepts %s', (email) => {
    expect(isValidEmail(email)).toBe(true);
  });

  it.each([
    '',
    'plain',
    '@example.com',
    'a@',
    'a@example',
    'a@@example.com',
    'a b@example.com',
    'a@example..com',
    `${'a'.repeat(65)}@example.com`,
    `a@${'b'.repeat(250)}.com`,
  ])('rejects %j', (email) => {
    expect(isValidEmail(email)).toBe(false);
  });
});
