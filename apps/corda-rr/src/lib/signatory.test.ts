import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SIGNATORY_TIMEOUT_MS,
  fetchSignatory,
  freeTextSignatory,
  parseSignatoryResponse,
  signatoryFromApplicant,
  signerApplicantIds,
  typedNameInBounds,
} from '@/lib/signatory';

describe('typedNameInBounds', () => {
  it.each(['', '  ', '\t', 'a'.repeat(257)])('rejects %j', (typed) => {
    expect(typedNameInBounds(typed)).toBe(false);
  });

  it.each(['a'.repeat(256), ' \tJane', '-'])('accepts %j', (typed) => {
    expect(typedNameInBounds(typed)).toBe(true);
  });
});

const APPROVED = {
  review: { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } },
};

describe('signatoryFromApplicant', () => {
  it('prefers the info names and drops En and idDocs duplicates', () => {
    const out = signatoryFromApplicant('individual', {
      ...APPROVED,
      info: {
        firstName: 'Jane',
        middleName: 'Quinn',
        lastName: 'Public',
        firstNameEn: 'Jane',
        lastNameEn: 'Public',
        idDocs: [{ firstName: 'JANE', lastName: 'PUBLIC' }],
      },
    });
    expect(out).toEqual({
      subject: 'individual',
      status: 'approved',
      name: 'Jane Quinn Public',
      acceptedNames: ['Jane Quinn Public', 'Jane Public'],
      source: 'info',
      verified: true,
      signatoryName: null,
    });
    expect(Object.keys(out).sort()).toEqual(['acceptedNames', 'name', 'signatoryName', 'source', 'status', 'subject', 'verified']);
  });

  it('falls back to idDocs when info carries no name', () => {
    const out = signatoryFromApplicant('individual', {
      ...APPROVED,
      info: { idDocs: [{ firstName: 'Jane', lastName: 'Public' }] },
    });
    expect(out.source).toBe('idDocs');
    expect(out.name).toBe('Jane Public');
    expect(out.acceptedNames).toEqual(['Jane Public']);
  });

  it('offers no name until the applicant is approved', () => {
    const out = signatoryFromApplicant('individual', {
      review: { reviewStatus: 'pending' },
      info: { firstName: 'Jane', lastName: 'Public' },
    });
    expect(out).toMatchObject({
      status: 'pending',
      name: null,
      acceptedNames: [],
      source: null,
      verified: false,
    });
  });

  it('keeps both the native and the transliterated name', () => {
    const out = signatoryFromApplicant('individual', {
      ...APPROVED,
      info: {
        firstName: 'Иван',
        lastName: 'Петров',
        firstNameEn: 'Ivan',
        lastNameEn: 'Petrov',
      },
    });
    expect(out.acceptedNames).toEqual(['Иван Петров', 'Ivan Petrov']);
    expect(out.name).toBe('Иван Петров');
  });

  it('is none for a missing applicant', () => {
    expect(signatoryFromApplicant('individual', null)).toEqual({
      subject: 'individual',
      status: 'none',
      name: null,
      acceptedNames: [],
      source: null,
      verified: false,
      signatoryName: null,
    });
  });

  it('names the company an approved business signs for', () => {
    const out = signatoryFromApplicant('company', {
      ...APPROVED,
      info: { companyInfo: { companyName: ' Acme Ltd ' } },
    });
    expect(out).toEqual({
      subject: 'company',
      status: 'approved',
      name: 'Acme Ltd',
      acceptedNames: [],
      source: 'companyInfo',
      verified: false,
      signatoryName: null,
    });
  });

  it('adds the one verified signer of an approved business', () => {
    const company = { ...APPROVED, info: { companyInfo: { companyName: 'Acme Ltd' } } };
    const signer = (first: string, last: string, review: object = APPROVED) => ({
      ...review,
      info: { firstName: first, lastName: last },
    });
    const pending = { review: { reviewStatus: 'pending' } };
    const named = (signers: unknown[], applicant: unknown = company) => signatoryFromApplicant('company', applicant, signers).signatoryName;

    expect(named([signer('John', 'Mock-Doe')])).toBe('John Mock-Doe');
    expect(named([signer('John', 'Mock-Doe'), signer('JOHN', 'MOCK-DOE')])).toBe('John Mock-Doe');
    expect(named([signer('John', 'Mock-Doe'), signer('Jane', 'Public')])).toBeNull();
    expect(named([signer('John', 'Mock-Doe', pending)])).toBeNull();
    expect(named([{ ...APPROVED, info: {} }])).toBeNull();
    expect(named([signer('John', 'Mock-Doe')], { info: company.info })).toBeNull();
    expect(signatoryFromApplicant('individual', signer('John', 'Mock-Doe'), [signer('Jane', 'Public')]).signatoryName).toBeNull();
  });
});

describe('signerApplicantIds', () => {
  it('picks the beneficiaries Sumsub lists as signers, once each', () => {
    const applicant = {
      info: {
        companyInfo: {
          beneficiaries: [
            { applicantId: 'a1', types: ['ubo', 'representative'] },
            { applicantId: 'a2', types: ['director'] },
            { applicantId: 'a3', types: ['authorizedSignatory'] },
            { applicantId: 'a1', types: ['authorizedSignatory'] },
            { types: ['representative'] },
            'junk',
          ],
        },
      },
    };
    expect(signerApplicantIds(applicant)).toEqual(['a1', 'a3']);
    expect(signerApplicantIds(null)).toEqual([]);
    expect(signerApplicantIds({ info: { companyInfo: {} } })).toEqual([]);
  });
});

describe('parseSignatoryResponse', () => {
  it("accepts the route's shape and rejects anything else", () => {
    const valid = {
      subject: 'individual',
      status: 'approved',
      name: 'Jane',
      acceptedNames: ['Jane'],
      source: 'info',
      verified: true,
      signatoryName: null,
    };
    expect(parseSignatoryResponse(valid)).toEqual(valid);
    expect(parseSignatoryResponse({ ...valid, signatoryName: 'John' })).toMatchObject({
      signatoryName: 'John',
    });
    expect(parseSignatoryResponse(null)).toBeNull();
    expect(parseSignatoryResponse({ ...valid, signatoryName: 5 })).toBeNull();
    expect(parseSignatoryResponse({ ...valid, subject: 'business' })).toBeNull();
    expect(parseSignatoryResponse({ ...valid, acceptedNames: 'Jane' })).toBeNull();
    expect(parseSignatoryResponse({ ...valid, verified: 'yes' })).toBeNull();
  });
});

describe('fetchSignatory', () => {
  const BODY = {
    subject: 'individual',
    status: 'approved',
    name: 'Jane Public',
    acceptedNames: ['Jane Public'],
    source: 'info',
    verified: true,
    signatoryName: null,
  };
  const MAPPED = {
    subject: 'individual',
    name: 'Jane Public',
    acceptedNames: ['Jane Public'],
    verified: true,
    signatoryName: null,
  };
  const response = (status: number, body: unknown = null) => ({
    status,
    json: async () => body,
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('maps a valid answer and sends the bearer and subject', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(200, BODY));
    vi.stubGlobal('fetch', fetchMock);
    const token = vi.fn().mockResolvedValue('tok-1');

    await expect(fetchSignatory('individual', token)).resolves.toEqual(MAPPED);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/kyc/signatory?subject=individual');
    expect(init.headers).toEqual({ Authorization: 'Bearer tok-1' });
  });

  it('is free text without a token and never fetches', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchSignatory('company', vi.fn().mockResolvedValue(null))).resolves.toEqual(freeTextSignatory('company'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is free text on a 503', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(503, { error: 'x' })));
    await expect(fetchSignatory('individual', vi.fn().mockResolvedValue('tok'))).resolves.toEqual(freeTextSignatory('individual'));
  });

  it('is free text on a malformed 200', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, { nope: 1 })));
    await expect(fetchSignatory('individual', vi.fn().mockResolvedValue('tok'))).resolves.toEqual(freeTextSignatory('individual'));
  });

  it('is free text when the network fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(fetchSignatory('individual', vi.fn().mockResolvedValue('tok'))).resolves.toEqual(freeTextSignatory('individual'));
  });

  it('retries a 401 once with a fresh token', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200, BODY));
    vi.stubGlobal('fetch', fetchMock);
    const token = vi.fn().mockResolvedValueOnce('stale').mockResolvedValueOnce('fresh');

    await expect(fetchSignatory('individual', token)).resolves.toEqual(MAPPED);
    expect(token).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers).toEqual({ Authorization: 'Bearer fresh' });
  });

  it('gives up after a second 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(401));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchSignatory('individual', vi.fn().mockResolvedValue('tok'))).resolves.toEqual(freeTextSignatory('individual'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is free text once the timeout aborts the request', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn((_: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))))
    );
    const pending = fetchSignatory('individual', vi.fn().mockResolvedValue('tok'));
    await vi.advanceTimersByTimeAsync(SIGNATORY_TIMEOUT_MS);
    await expect(pending).resolves.toEqual(freeTextSignatory('individual'));
  });
});
