/* One case per row of the helper-text table: the field suggests the verified
   name and never blocks on it. A business signs with the entity block instead. */

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { KycSubjectType } from '@/lib/kyc';
import { freeTextSignatory, type Signatory } from '@/lib/signatory';
import {
  ENTITY_AUTHORITY_CONFIRMATION,
  ENTITY_INVESTOR_NAME_SENTENCE,
  ENTITY_SIGNING_SENTENCE,
  ENTITY_TITLE_HINT,
  ENTITY_TITLE_SENTENCE,
  SUBSCRIPTION_SIGNING_SENTENCE,
} from '@/lib/legal-documents';
import { SignatureField, type EntitySignatureProps } from '@/components/vault/transaction-flow/SignatureField';

const VERIFIED: Signatory = {
  subject: 'individual',
  name: 'Jane Public',
  acceptedNames: ['Jane Public'],
  verified: true,
  signatoryName: null,
};
const VERIFIED_LINE = 'Your verified name: Jane Public';
const BUSINESS: Signatory = {
  ...freeTextSignatory('company'),
  name: 'Acme Ltd',
  signatoryName: 'John Mock-Doe',
};
const LOADING = 'Loading your verification details…';

function entityProps(overrides: Partial<EntitySignatureProps> = {}): EntitySignatureProps {
  return {
    investorName: '',
    onInvestorNameChange: () => {},
    signatoryTitle: '',
    onSignatoryTitleChange: () => {},
    authorityConfirmed: false,
    onAuthorityConfirmedChange: () => {},
    ...overrides,
  };
}

function renderField(
  signatory: Signatory | null,
  value = '',
  onChange = () => {},
  subject: KycSubjectType | null = signatory?.subject ?? null,
  entity = entityProps()
) {
  render(<SignatureField value={value} onChange={onChange} signatory={signatory} subject={subject} entity={entity} />);
  return screen.getByLabelText('Full legal name') as HTMLInputElement;
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

/** The helper, when there is one, is the paragraph the input describes. */
function helperOf(input: HTMLInputElement): string | null {
  const id = input.getAttribute('aria-describedby');
  if (!id) return null;
  const helper = document.getElementById(id);
  expect(helper?.tagName).toBe('P');
  return helper?.textContent ?? null;
}

describe('SignatureField', () => {
  it('always renders the signing sentence', () => {
    renderField(freeTextSignatory(null));
    expect(screen.getByText(SUBSCRIPTION_SIGNING_SENTENCE)).toBeTruthy();
  });

  it('is disabled while the signatory loads', () => {
    const input = renderField(null);
    expect(input.disabled).toBe(true);
    expect(helperOf(input)).toBe(LOADING);
  });

  it('suggests the verified name and keeps suggesting it whatever is typed', () => {
    const input = renderField(VERIFIED, 'Jane Q');
    expect(input.disabled).toBe(false);
    expect(helperOf(input)).toBe(VERIFIED_LINE);
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('asks an individual without a verified name for the document name', () => {
    const input = renderField(freeTextSignatory('individual'));
    expect(helperOf(input)).toBe('Type your full legal name as it appears on your identity document.');
  });

  it('shows no helper without a subject', () => {
    const input = renderField(freeTextSignatory(null));
    expect(input.getAttribute('aria-describedby')).toBeNull();
    expect(document.querySelectorAll('p')).toHaveLength(1);
  });

  it('bounds the input and reports the raw value typed', () => {
    const onChange = vi.fn();
    const input = renderField(freeTextSignatory('individual'), '', onChange);
    expect(input.maxLength).toBe(256);
    fireEvent.change(input, { target: { value: '  Jane Public' } });
    expect(onChange).toHaveBeenCalledWith('  Jane Public');
  });

  describe('for a business', () => {
    it('renders the entity block with the verified hints', () => {
      renderField(BUSINESS, '', () => {}, 'company', entityProps({ signatoryTitle: 'CEO' }));
      for (const sentence of [ENTITY_INVESTOR_NAME_SENTENCE, ENTITY_SIGNING_SENTENCE, ENTITY_TITLE_SENTENCE]) {
        expect(screen.getByText(sentence)).toBeTruthy();
      }
      expect(screen.queryByText(SUBSCRIPTION_SIGNING_SENTENCE)).toBeNull();
      expect(helperOf(input("Investor's full legal name"))).toBe('Verified investor: Acme Ltd');
      expect(helperOf(input('Full legal name'))).toBe('Your verified name: John Mock-Doe');
      const title = input('Title');
      expect(title.value).toBe('CEO');
      expect(helperOf(title)).toBe(ENTITY_TITLE_HINT);
      const box = screen.getByLabelText(ENTITY_AUTHORITY_CONFIRMATION) as HTMLInputElement;
      expect(box.type).toBe('checkbox');
      expect(box.checked).toBe(false);
      expect(box.disabled).toBe(false);
    });

    it('hints nothing Sumsub does not have', () => {
      renderField(freeTextSignatory('company'));
      expect(input("Investor's full legal name").getAttribute('aria-describedby')).toBeNull();
      expect(input('Full legal name').getAttribute('aria-describedby')).toBeNull();
      expect(helperOf(input('Title'))).toBe(ENTITY_TITLE_HINT);
    });

    it('disables the whole block while the signatory loads', () => {
      renderField(null, '', () => {}, 'company');
      for (const label of ["Investor's full legal name", 'Full legal name', 'Title']) {
        expect(input(label).disabled).toBe(true);
      }
      expect(helperOf(input("Investor's full legal name"))).toBe(LOADING);
      const box = screen.getByLabelText(ENTITY_AUTHORITY_CONFIRMATION) as HTMLInputElement;
      expect(box.disabled).toBe(true);
    });

    it('reports each value typed and the tick', () => {
      const onChange = vi.fn();
      const onInvestorNameChange = vi.fn();
      const onSignatoryTitleChange = vi.fn();
      const onAuthorityConfirmedChange = vi.fn();
      renderField(BUSINESS, '', onChange, 'company', entityProps({ onInvestorNameChange, onSignatoryTitleChange, onAuthorityConfirmedChange }));
      fireEvent.change(input("Investor's full legal name"), { target: { value: 'Acme Ltd ' } });
      fireEvent.change(input('Full legal name'), { target: { value: ' John Mock-Doe' } });
      fireEvent.change(input('Title'), { target: { value: 'Director' } });
      fireEvent.click(screen.getByLabelText(ENTITY_AUTHORITY_CONFIRMATION));
      expect(onInvestorNameChange).toHaveBeenCalledWith('Acme Ltd ');
      expect(onChange).toHaveBeenCalledWith(' John Mock-Doe');
      expect(onSignatoryTitleChange).toHaveBeenCalledWith('Director');
      expect(onAuthorityConfirmedChange).toHaveBeenCalledWith(true);
      for (const label of ["Investor's full legal name", 'Full legal name', 'Title']) {
        expect(input(label).maxLength).toBe(256);
      }
    });
  });
});
