import { describe, expect, it } from 'vitest';
import { EMAIL_PLACEHOLDER, scrubEmails } from '@/lib/sentry-scrub';

describe('scrubEmails', () => {
  it('masks email addresses anywhere in an event', () => {
    const event = {
      message: 'Failed for jane.doe+x@example.com today',
      exception: { values: [{ value: 'bad <bob@corp.io>' }] },
      breadcrumbs: [{ data: { body: '{"email":"amy@example.org"}' } }],
      level: 'error',
      count: 3,
    };
    const scrubbed = scrubEmails(event);

    expect(scrubbed.message).toBe(`Failed for ${EMAIL_PLACEHOLDER} today`);
    expect(scrubbed.exception.values[0].value).toBe(`bad <${EMAIL_PLACEHOLDER}>`);
    expect(scrubbed.breadcrumbs[0].data.body).toBe(`{"email":"${EMAIL_PLACEHOLDER}"}`);
    expect(scrubbed.level).toBe('error');
    expect(scrubbed.count).toBe(3);
  });

  it('leaves strings without an address alone', () => {
    expect(scrubEmails({ message: 'user @handle and a.b' })).toEqual({ message: 'user @handle and a.b' });
  });

  it.each(['react@18.3.1', 'at @sentry/react-router@10.1.0 (chunk.js:1:2)', 'pkg@1.0.0-beta.1', 'user@localhost'])('leaves %j readable', (message) => {
    expect(scrubEmails({ message })).toEqual({ message });
  });

  it.each(['jane@mail.example.co.uk', 'jane@exämple.de', 'jane@example.xn--p1ai', 'JANE@EXAMPLE.COM'])('masks %j', (email) => {
    expect(scrubEmails({ message: `for ${email}.` }).message).toBe(`for ${EMAIL_PLACEHOLDER}.`);
  });

  it('survives a cyclic value', () => {
    const event: Record<string, unknown> = { message: 'x@y.io' };
    event.self = event;
    expect(scrubEmails(event).message).toBe(EMAIL_PLACEHOLDER);
  });
});
