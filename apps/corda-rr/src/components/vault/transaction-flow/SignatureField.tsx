import { useId } from 'react';
import type { KycSubjectType } from '@/lib/kyc';
import {
  ENTITY_AUTHORITY_CONFIRMATION,
  ENTITY_INVESTOR_NAME_SENTENCE,
  ENTITY_SIGNING_SENTENCE,
  ENTITY_TITLE_HINT,
  ENTITY_TITLE_SENTENCE,
  SUBSCRIPTION_SIGNING_SENTENCE,
} from '@/lib/legal-documents';
import { TYPED_NAME_MAX_CHARS, type Signatory } from '@/lib/signatory';
import { ReviewCheckbox } from '@/components/vault/transaction-flow/ReviewStep';

export interface EntitySignatureProps {
  investorName: string;
  onInvestorNameChange: (value: string) => void;
  signatoryTitle: string;
  onSignatoryTitleChange: (value: string) => void;
  authorityConfirmed: boolean;
  onAuthorityConfirmedChange: (checked: boolean) => void;
}

export interface SignatureFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** null = loading: inputs disabled. */
  signatory: Signatory | null;
  /** Known before the signatory loads; a business signs with the entity block. */
  subject: KycSubjectType | null;
  entity: EntitySignatureProps;
}

const LOADING = 'Loading your verification details…';

const TEXT = 'font-display text-label-sm text-text-gray dark:text-text-secondary leading-[165%]';
const INPUT =
  'h-11 w-full rounded-lg border border-border-med dark:border-lines-base bg-white dark:bg-surface-primary-panel px-3 font-display text-label-sm text-text-black dark:text-text-primary placeholder:text-text-gray focus:outline-none focus:ring-1 focus:ring-brand-orange disabled:opacity-40 disabled:cursor-not-allowed';

function Field({
  sentence,
  label,
  helper,
  value,
  onChange,
  disabled,
  autoComplete,
}: {
  sentence: string;
  label: string;
  helper: string | null;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  autoComplete: string;
}) {
  const id = useId();
  return (
    <div className='flex flex-col gap-2'>
      <p className={TEXT}>{sentence}</p>
      <input
        type='text'
        aria-label={label}
        placeholder={label}
        maxLength={TYPED_NAME_MAX_CHARS}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-describedby={helper ? id : undefined}
        className={INPUT}
      />
      {helper && (
        <p id={id} className={TEXT}>
          {helper}
        </p>
      )}
    </div>
  );
}

function individualHelper(signatory: Signatory | null): string | null {
  if (signatory === null) return LOADING;
  if (signatory.subject === 'individual') {
    return signatory.verified && signatory.name
      ? `Your verified name: ${signatory.name}`
      : 'Type your full legal name as it appears on your identity document.';
  }
  return null;
}

export function SignatureField({ value, onChange, signatory, subject, entity }: SignatureFieldProps) {
  const disabled = signatory === null;
  if (subject !== 'company') {
    return (
      <Field
        sentence={SUBSCRIPTION_SIGNING_SENTENCE}
        label='Full legal name'
        helper={individualHelper(signatory)}
        value={value}
        onChange={onChange}
        disabled={disabled}
        autoComplete='name'
      />
    );
  }
  return (
    <div className='flex flex-col gap-5'>
      <Field
        sentence={ENTITY_INVESTOR_NAME_SENTENCE}
        label="Investor's full legal name"
        helper={signatory === null ? LOADING : signatory.name ? `Verified investor: ${signatory.name}` : null}
        value={entity.investorName}
        onChange={entity.onInvestorNameChange}
        disabled={disabled}
        autoComplete='organization'
      />
      <Field
        sentence={ENTITY_SIGNING_SENTENCE}
        label='Full legal name'
        helper={signatory?.signatoryName ? `Your verified name: ${signatory.signatoryName}` : null}
        value={value}
        onChange={onChange}
        disabled={disabled}
        autoComplete='name'
      />
      <Field
        sentence={ENTITY_TITLE_SENTENCE}
        label='Title'
        helper={ENTITY_TITLE_HINT}
        value={entity.signatoryTitle}
        onChange={entity.onSignatoryTitleChange}
        disabled={disabled}
        autoComplete='organization-title'
      />
      <ReviewCheckbox checked={entity.authorityConfirmed} onChange={entity.onAuthorityConfirmedChange} disabled={disabled}>
        {ENTITY_AUTHORITY_CONFIRMATION}
      </ReviewCheckbox>
    </div>
  );
}
