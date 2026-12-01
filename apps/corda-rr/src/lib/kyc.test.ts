import { describe, expect, it } from 'vitest';

import { KYC_SUBJECT_TYPES, parseKycSubjectType, sumsubExternalUserId } from '@/lib/kyc';

const DID = 'did:privy:clabc123def456';
const VAULT = '29xcyAqt8DzUqhavwAZmbQnz87MVthPgVoqrKYD5qr4f';

describe('parseKycSubjectType', () => {
  it('accepts the two Sumsub entity types', () => {
    expect(parseKycSubjectType('individual')).toBe('individual');
    expect(parseKycSubjectType('company')).toBe('company');
  });

  it('rejects anything else', () => {
    for (const raw of ['', 'business', 'Individual', null, undefined, 1, {}]) {
      expect(parseKycSubjectType(raw)).toBeNull();
    }
  });
});

describe('sumsubExternalUserId', () => {
  // Lockstep with webhooks.rs::parse_external_user_id.
  it("leaves an individual's id in the original form", () => {
    expect(sumsubExternalUserId(DID, VAULT, 'individual')).toBe(`${DID}-${VAULT}`);
  });

  it('marks a business so it is a separate Sumsub applicant', () => {
    expect(sumsubExternalUserId(DID, VAULT, 'company')).toBe(`${DID}-company-${VAULT}`);
  });

  it('keeps the vault as the segment after the last dash', () => {
    for (const subject of KYC_SUBJECT_TYPES) {
      const id = sumsubExternalUserId(DID, VAULT, subject);
      expect(id.slice(id.lastIndexOf('-') + 1)).toBe(VAULT);
    }
  });
});
