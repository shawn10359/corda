import { useMemo, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { useRevalidator } from 'react-router';
import { ArrowRight, Copy, X } from 'lucide-react';
import { PublicKey } from '@solana/web3.js';

import type { CuratorState, CuratorVaultConfigState } from '../../app/types';
import { tokenLabels, type TokenLabels } from '../../app/tokenLabels';
import { useCapability } from '../../app/auth/SessionContext';
import { CAPABILITIES } from '../../app/auth/session';
import { buildCuratorOperationSimulation, type BuildSimulationInput } from '../../chain/contracts/operationReview';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import ContractSimulationCard from './ContractSimulationCard';
import CuratorFooter from './CuratorFooter';
import PrivyTransactionPanel from './PrivyTransactionPanel';
import SolanaAddressLink from './SolanaAddressLink';

type EditableConfigField =
  | 'minimumInvestment'
  | 'entryFeeBps'
  | 'exitFeeBps'
  | 'priceToleranceBps'
  | 'complianceAuthority'
  | 'feeRecipient'
  | 'offboardDestination'
  | 'vtokenOracleWrapperConfig'
  | 'vtokenPriceFeed'
  | 'stablecoinOracleWrapperConfig'
  | 'stablecoinPriceFeed';

interface ConfigDraft {
  minimumInvestment: string;
  entryFeeBps: string;
  exitFeeBps: string;
  priceToleranceBps: string;
  complianceAuthority: string;
  feeRecipient: string;
  offboardDestination: string;
  vtokenOracleWrapperConfig: string;
  vtokenPriceFeed: string;
  stablecoinOracleWrapperConfig: string;
  stablecoinPriceFeed: string;
}

interface ConfigItem {
  id: string;
  title: string;
  helper: string;
  value: string;
  field?: EditableConfigField;
  canCopy?: boolean;
}

const USDC_DECIMALS = 6;
const FEE_MAX_BPS = 1_000;
const PRICE_TOLERANCE_MAX_BPS = 5_000;

function formatAtomicAmount(value: string, unit: string) {
  try {
    const amount = BigInt(value);
    const scale = 10n ** BigInt(USDC_DECIMALS);
    const whole = amount / scale;
    const fraction = amount % scale;
    const wholeLabel = new Intl.NumberFormat('en-US').format(Number(whole));
    if (fraction === 0n) return `${wholeLabel} ${unit}`;
    const fractionLabel = fraction.toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '');
    return `${wholeLabel}.${fractionLabel} ${unit}`;
  } catch {
    return value;
  }
}

function atomicUsdcToInput(value: string) {
  try {
    const amount = BigInt(value);
    const scale = 10n ** BigInt(USDC_DECIMALS);
    const whole = amount / scale;
    const fraction = amount % scale;
    if (fraction === 0n) return whole.toString();
    return `${whole.toString()}.${fraction.toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '')}`;
  } catch {
    return '10000';
  }
}

function inputUsdcToAtomic(value: string) {
  try {
    const normalized = value.trim();
    if (!normalized || !/^\d*(\.\d*)?$/.test(normalized)) return '0';
    const [wholeRaw, fractionRaw = ''] = normalized.split('.');
    const whole = BigInt(wholeRaw || '0');
    const fraction = BigInt(fractionRaw.padEnd(USDC_DECIMALS, '0').slice(0, USDC_DECIMALS) || '0');
    return (whole * 10n ** BigInt(USDC_DECIMALS) + fraction).toString();
  } catch {
    return '0';
  }
}

function formatBps(value: number) {
  return `${(value / 100).toLocaleString('en-US', {
    minimumFractionDigits: value % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}%`;
}

function formatDateTime(value?: string | null) {
  if (!value) return 'Unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function formatNumber(value: number, digits = 2) {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: digits,
  }).format(value);
}

function gateLabel(isPaused: boolean) {
  return isPaused ? 'Paused' : 'Open';
}

function AddressValue({ value }: { value: string }) {
  return (
    <span className='inline-flex max-w-full items-center gap-2'>
      <SolanaAddressLink address={value} className='truncate font-mono text-[12px]'>
        {value}
      </SolanaAddressLink>
      <button
        type='button'
        onClick={() => void navigator.clipboard?.writeText(value)}
        className='grid size-6 shrink-0 place-items-center rounded-[6px] text-[#999999] hover:bg-[#eeeeee] hover:text-[#111111]'
        aria-label={`Copy ${value}`}
        title='Copy'
      >
        <Copy size={13} aria-hidden='true' />
      </button>
    </span>
  );
}

function displayValue<T extends string | number | boolean>(config: CuratorVaultConfigState | undefined, value: T, formatter?: (value: T) => string) {
  if (!config?.exists || config.source !== 'program') return 'Unavailable';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (formatter) return formatter(value);
  return String(value);
}

const fieldLabels = (tokens: TokenLabels): Record<EditableConfigField, string> => ({
  minimumInvestment: 'Minimum Investment',
  entryFeeBps: 'Entry Fee',
  exitFeeBps: 'Exit Fee',
  priceToleranceBps: 'Price Tolerance',
  complianceAuthority: 'Compliance Authority',
  feeRecipient: 'Fee Recipient',
  offboardDestination: 'Offboard Destination',
  vtokenOracleWrapperConfig: `${tokens.vtoken} Oracle Config`,
  vtokenPriceFeed: `${tokens.vtoken} Price Feed`,
  stablecoinOracleWrapperConfig: `${tokens.stablecoin} Oracle Config`,
  stablecoinPriceFeed: `${tokens.stablecoin} Price Feed`,
});

const fieldHelp = (tokens: TokenLabels): Record<EditableConfigField, string> => ({
  minimumInvestment: 'Smallest accepted subscription amount.',
  entryFeeBps: `Fee applied when deposits settle into ${tokens.vtoken}.`,
  exitFeeBps: `Fee applied when redemptions settle back to ${tokens.stablecoin}.`,
  priceToleranceBps: 'Maximum settlement price movement before the program rejects the operation.',
  complianceAuthority: 'Public key used for investor compliance attestations.',
  feeRecipient: `Pinned ${tokens.stablecoin} token account for entry and exit fees.`,
  offboardDestination: `Pinned ${tokens.stablecoin} token account for curator offboarding.`,
  vtokenOracleWrapperConfig: `Oracle wrapper config for ${tokens.vtoken} pricing.`,
  vtokenPriceFeed: `Price feed configured in the ${tokens.vtoken} oracle wrapper.`,
  stablecoinOracleWrapperConfig: `Oracle wrapper config for ${tokens.stablecoin} pricing.`,
  stablecoinPriceFeed: `Price feed configured in the ${tokens.stablecoin} oracle wrapper.`,
});

function draftFromConfig(config: CuratorVaultConfigState | undefined): ConfigDraft {
  if (!config?.exists || config.source !== 'program') {
    return {
      minimumInvestment: '1000',
      entryFeeBps: '5',
      exitFeeBps: '5',
      priceToleranceBps: '100',
      complianceAuthority: '',
      feeRecipient: '',
      offboardDestination: '',
      vtokenOracleWrapperConfig: '',
      vtokenPriceFeed: '',
      stablecoinOracleWrapperConfig: '',
      stablecoinPriceFeed: '',
    };
  }

  return {
    minimumInvestment: atomicUsdcToInput(config.minInvestment),
    entryFeeBps: String(config.entryFeeBps),
    exitFeeBps: String(config.exitFeeBps),
    priceToleranceBps: String(config.priceToleranceBps),
    complianceAuthority: config.complianceAuthority,
    feeRecipient: config.feeRecipient,
    offboardDestination: config.offboardDestination,
    vtokenOracleWrapperConfig: config.vtokenOracleWrapperConfig,
    vtokenPriceFeed: config.vtokenPriceFeed,
    stablecoinOracleWrapperConfig: config.stablecoinOracleWrapperConfig,
    stablecoinPriceFeed: config.stablecoinPriceFeed,
  };
}

function displayDraftValue(field: EditableConfigField, value: string, tokens: TokenLabels) {
  if (field === 'minimumInvestment') return formatAtomicAmount(inputUsdcToAtomic(value), tokens.stablecoin);
  if (field === 'entryFeeBps' || field === 'exitFeeBps' || field === 'priceToleranceBps') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? formatBps(parsed) : value;
  }
  return value || 'Not set';
}

function inputModeForField(field: EditableConfigField): InputHTMLAttributes<HTMLInputElement>['inputMode'] {
  if (field === 'minimumInvestment') return 'decimal';
  if (field === 'entryFeeBps' || field === 'exitFeeBps' || field === 'priceToleranceBps') return 'numeric';
  return 'text';
}

function isAddressField(field: EditableConfigField) {
  return field === 'complianceAuthority' || field === 'feeRecipient' || field === 'offboardDestination' || isOracleField(field);
}

function isOracleField(field: EditableConfigField) {
  return field === 'vtokenOracleWrapperConfig' || field === 'vtokenPriceFeed' || field === 'stablecoinOracleWrapperConfig' || field === 'stablecoinPriceFeed';
}

function oracleAssetLabel(field: EditableConfigField, tokens: TokenLabels) {
  if (field === 'vtokenOracleWrapperConfig' || field === 'vtokenPriceFeed') return `${tokens.vtoken} (vToken)`;
  if (field === 'stablecoinOracleWrapperConfig' || field === 'stablecoinPriceFeed') return `${tokens.stablecoin} (stablecoin)`;
  return '';
}

function fieldsForUpdate(field: EditableConfigField): EditableConfigField[] {
  if (field === 'vtokenOracleWrapperConfig' || field === 'vtokenPriceFeed') {
    return ['vtokenOracleWrapperConfig', 'vtokenPriceFeed'];
  }
  if (field === 'stablecoinOracleWrapperConfig' || field === 'stablecoinPriceFeed') {
    return ['stablecoinOracleWrapperConfig', 'stablecoinPriceFeed'];
  }
  return [field];
}

function isValidSolanaAddress(value: string) {
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
}

const contractArgByField = {
  minimumInvestment: 'min_investment',
  entryFeeBps: 'entry_fee_bps',
  exitFeeBps: 'exit_fee_bps',
  priceToleranceBps: 'price_tolerance_bps',
  complianceAuthority: 'compliance_authority',
};

function contractValueForField(field: EditableConfigField, draft: ConfigDraft) {
  if (field === 'minimumInvestment') return inputUsdcToAtomic(draft.minimumInvestment);
  return draft[field].trim();
}

function validationMessageForField(field: EditableConfigField, value: string, tokens: TokenLabels) {
  const labels = fieldLabels(tokens);
  const nextValue = value.trim();
  if (!nextValue) return `${labels[field]} is required.`;

  if (field === 'minimumInvestment') {
    if (!/^\d+(\.\d{1,6})?$/.test(nextValue)) {
      return `Enter a ${tokens.stablecoin} amount with up to 6 decimal places.`;
    }
    if (BigInt(inputUsdcToAtomic(nextValue)) <= 0n) {
      return `Minimum investment must be greater than 0 ${tokens.stablecoin}.`;
    }
  }

  if (field === 'entryFeeBps' || field === 'exitFeeBps' || field === 'priceToleranceBps') {
    const parsed = Number(nextValue);
    const maxBps = field === 'priceToleranceBps' ? PRICE_TOLERANCE_MAX_BPS : FEE_MAX_BPS;
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > maxBps) {
      return `${labels[field]} must be a whole number from 0 to ${maxBps}.`;
    }
  }

  if (isAddressField(field) && !isValidSolanaAddress(nextValue)) {
    return `${labels[field]} must be a valid Solana public key.`;
  }

  return '';
}

function hasContractChange(field: EditableConfigField, draft: ConfigDraft, value: string) {
  return contractValueForField(field, draft) !== contractValueForField(field, { ...draft, [field]: value.trim() });
}

function buildSimulationOverrides(field: EditableConfigField, draft: ConfigDraft): Pick<BuildSimulationInput, 'argOverrides' | 'accountOverrides'> {
  if (field === 'vtokenOracleWrapperConfig' || field === 'vtokenPriceFeed' || field === 'stablecoinOracleWrapperConfig' || field === 'stablecoinPriceFeed') {
    const isVtoken = field === 'vtokenOracleWrapperConfig' || field === 'vtokenPriceFeed';
    const wrapperConfig = draft[isVtoken ? 'vtokenOracleWrapperConfig' : 'stablecoinOracleWrapperConfig'].trim();
    return {
      argOverrides: {
        'oracle_wrapper.oracle_wrapper_config': wrapperConfig,
        'oracle_wrapper.price_feed': draft[isVtoken ? 'vtokenPriceFeed' : 'stablecoinPriceFeed'].trim(),
        'oracle_wrapper.asset_type': isVtoken ? 'VToken' : 'StableCoin',
      },
      accountOverrides: { oracle_wrapper_config: wrapperConfig },
    };
  }
  if (field === 'feeRecipient' || field === 'offboardDestination') {
    const account = field === 'feeRecipient' ? 'fee_recipient' : 'offramp_destination';
    return { accountOverrides: { [account]: draft[field].trim() } };
  }
  return { argOverrides: { [contractArgByField[field]]: contractValueForField(field, draft) } };
}

function ModalShell({
  title,
  description,
  children,
  compact = false,
  onClose,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  compact?: boolean;
  onClose: () => void;
}) {
  return (
    <div className='fixed inset-0 z-50 overflow-y-auto bg-[#1b1a1a]/55 px-4 py-8' role='dialog' aria-modal='true' aria-label={title}>
      <div
        className={`mx-auto w-full max-w-[720px] overflow-hidden rounded-[20px] bg-white shadow-[0_24px_80px_rgba(0,0,0,0.28)] ${compact ? 'mt-12 md:mt-[180px]' : 'md:mt-12'}`}
      >
        <header className='border-b border-[#eeeeee] px-6 py-5'>
          <div className='flex items-start justify-between gap-4'>
            <div className='min-w-0'>
              <h2 className='m-0 text-[20px] font-semibold leading-6 text-[#1b1a1a]'>{title}</h2>
              {description ? <p className='m-0 mt-2 max-w-[604px] text-[14px] font-normal leading-5 text-[#777777]'>{description}</p> : null}
            </div>
            <button
              type='button'
              onClick={onClose}
              className='grid size-8 shrink-0 place-items-center rounded-full text-[#888888] hover:bg-[#eeeeee] hover:text-[#1b1a1a]'
              aria-label='Close modal'
            >
              <X size={20} aria-hidden='true' />
            </button>
          </div>
        </header>
        <div className='p-6'>{children}</div>
      </div>
    </div>
  );
}

function ChangeCard({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={`min-w-0 rounded-[10px] border p-4 ${accent ? 'border-[#ffb8a7] bg-[#fff3ef]' : 'border-[#e4e4e4] bg-[#fafafa]'}`}>
      <span className={`block text-[12px] font-medium uppercase tracking-[0.08em] ${accent ? 'text-[#c23d21]' : 'text-[#888888]'}`}>{label}</span>
      <strong className={`mt-2 block break-words text-[18px] font-semibold leading-6 text-[#1b1a1a] ${value.length > 42 ? 'font-mono text-[12px]' : ''}`}>
        {value}
      </strong>
    </div>
  );
}

function ConfigEditModal({
  currentDraft,
  draft,
  field,
  tokens,
  onClose,
  onContinue,
}: {
  currentDraft: ConfigDraft;
  draft: ConfigDraft;
  field: EditableConfigField;
  tokens: TokenLabels;
  onClose: () => void;
  onContinue: (nextDraft: ConfigDraft) => void;
}) {
  const [nextDraft, setNextDraft] = useState(draft);
  const labels = fieldLabels(tokens);
  const fields = fieldsForUpdate(field);
  const validationMessage = fields.map((item) => validationMessageForField(item, nextDraft[item], tokens)).find(Boolean);
  const changed = fields.some((item) => hasContractChange(item, currentDraft, nextDraft[item]));
  const disabled = Boolean(validationMessage) || !changed;
  const helperMessage = validationMessage || (!changed ? 'Change the value before reviewing the contract update.' : fieldHelp(tokens)[field]);
  const asset = oracleAssetLabel(field, tokens);

  return (
    <ModalShell
      title={`Update ${labels[field]}`}
      description={asset ? `Oracle asset: ${asset}. The wrapper config and its matching price feed will be updated together.` : undefined}
      compact={!asset}
      onClose={onClose}
    >
      <form
        className='grid gap-10'
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled) return;
          onContinue({ ...nextDraft, ...Object.fromEntries(fields.map((item) => [item, nextDraft[item].trim()])) });
        }}
      >
        <div className='grid gap-6'>
          {fields.map((item) => (
            <div key={item} className='grid gap-4'>
              <div className='rounded-[8px] border border-[#333333] bg-[#272626] p-4'>
                <span className='block text-[14px] font-normal leading-4 text-[#c4c4c4]'>Current {labels[item]}</span>
                <strong
                  className={`mt-3 block break-words text-[20px] font-medium leading-6 text-[#fbfbfb] ${currentDraft[item].length > 42 ? 'font-mono text-[12px]' : ''}`}
                >
                  {displayDraftValue(item, currentDraft[item], tokens)}
                </strong>
              </div>
              <label className='grid gap-2'>
                <span className='text-[14px] font-medium leading-4 text-[#555555]'>New {labels[item]}</span>
                <Input
                  value={nextDraft[item]}
                  onChange={(event) => setNextDraft({ ...nextDraft, [item]: event.target.value })}
                  inputMode={inputModeForField(item)}
                  aria-invalid={Boolean(validationMessageForField(item, nextDraft[item], tokens))}
                  className={`h-12 rounded-[8px] border border-[#e4e4e4] bg-[#fbfbfb] px-4 text-[14px] text-[#1b1a1a] outline-none focus:border-[#ff5b30] focus:ring-2 focus:ring-[#ff5b30]/20 ${isAddressField(item) ? 'font-mono text-[12px]' : ''}`}
                />
              </label>
            </div>
          ))}
          <p className={`m-0 text-[13px] leading-5 ${validationMessage ? 'text-[#a30000]' : 'text-[#777777]'}`}>{helperMessage}</p>
        </div>

        <div className='grid gap-4 sm:grid-cols-2'>
          <button
            type='button'
            onClick={onClose}
            className='h-12 rounded-[8px] border border-[#1b1a1a] bg-transparent px-6 text-[16px] font-medium leading-4 text-[#1b1a1a] hover:bg-[#eeeeee]'
          >
            Cancel
          </button>
          <button
            type='submit'
            disabled={disabled}
            className='h-12 rounded-[8px] bg-[#ff5b30] px-6 text-[16px] font-medium leading-4 text-[#fbfbfb] hover:bg-[#ef4f2a] disabled:cursor-not-allowed disabled:opacity-60'
          >
            Review
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function ConfigConfirmationModal({
  currentDraft,
  field,
  tokens,
  nextDraft,
  onBack,
  onClose,
  onConfirmed,
  onWalletAddressChange,
  simulation,
}: {
  currentDraft: ConfigDraft;
  field: EditableConfigField;
  tokens: TokenLabels;
  nextDraft: ConfigDraft;
  onBack: () => void;
  onClose: () => void;
  onConfirmed: () => void;
  onWalletAddressChange: (walletAddress: string) => void;
  simulation: ReturnType<typeof buildCuratorOperationSimulation>;
}) {
  const labels = fieldLabels(tokens);
  const asset = oracleAssetLabel(field, tokens);
  return (
    <ModalShell
      title={`Confirm ${labels[field]}`}
      description='Review the change, inspect the transaction if needed, then approve it with Dfns.'
      onClose={onClose}
    >
      <div className='grid gap-6'>
        {asset ? <p className='m-0 text-[14px] text-[#555555]'>Oracle asset: {asset}. Both accounts will be updated in one transaction.</p> : null}
        <section className='grid gap-3'>
          <div className='flex items-center justify-between gap-4'>
            <h3 className='m-0 text-[14px] font-semibold text-[#1b1a1a]'>Change</h3>
            <button
              type='button'
              onClick={onBack}
              className='rounded-[6px] px-2 py-1 text-[13px] font-medium text-[#555555] hover:bg-[#eeeeee] hover:text-[#1b1a1a]'
            >
              Edit
            </button>
          </div>
          {fieldsForUpdate(field).map((item) => (
            <div key={item} className='grid gap-2'>
              {asset ? <h4 className='m-0 text-[14px] font-medium text-[#555555]'>{labels[item]}</h4> : null}
              <div className='grid items-center gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'>
                <ChangeCard label='Current' value={displayDraftValue(item, currentDraft[item], tokens)} />
                <div className='grid size-8 place-items-center justify-self-center rounded-full bg-[#eeeeee] text-[#555555]'>
                  <ArrowRight className='rotate-90 sm:rotate-0' size={16} aria-hidden='true' />
                </div>
                <ChangeCard label='New' value={displayDraftValue(item, nextDraft[item], tokens)} accent />
              </div>
            </div>
          ))}
        </section>

        <PrivyTransactionPanel
          onWalletAddressChange={onWalletAddressChange}
          onConfirmed={onConfirmed}
          sessionWalletAddress=''
          simulation={simulation}
          syncSession={false}
          variant='compact'
        />
      </div>
    </ModalShell>
  );
}

function ConfigRow({ item, onUpdate, updateDisabled }: { item: ConfigItem; onUpdate?: (field: EditableConfigField) => void; updateDisabled: boolean }) {
  return (
    <div className='grid min-h-[72px] gap-4 border-b border-[#eeeeee] py-5 last:border-b-0 md:grid-cols-[minmax(280px,44%)_minmax(0,1fr)_auto] md:items-center'>
      <div className='min-w-0'>
        <h3 className='m-0 text-[16px] font-medium leading-4 text-[#1b1a1a]'>{item.title}</h3>
        <p className='m-0 mt-2 text-[12px] font-normal leading-4 text-[#888888]'>{item.helper}</p>
      </div>
      <div className='min-w-0 text-[14px] font-normal leading-5 text-[#555555]'>{item.canCopy ? <AddressValue value={item.value} /> : item.value}</div>
      {item.field && onUpdate ? (
        <Button
          type='button'
          variant='outline'
          size='sm'
          disabled={updateDisabled}
          onClick={() => onUpdate(item.field as EditableConfigField)}
          className='justify-self-start rounded-[8px] bg-[#1b1a1a] text-[#fbfbfb] hover:bg-[#333333] hover:text-[#fbfbfb] md:justify-self-end'
        >
          Update
        </Button>
      ) : (
        <span className='hidden md:block' aria-hidden='true' />
      )}
    </div>
  );
}

function ConfigSection({
  onUpdate,
  title,
  updateDisabled = false,
  rows,
}: {
  onUpdate?: (field: EditableConfigField) => void;
  title: string;
  updateDisabled?: boolean;
  rows: ConfigItem[];
}) {
  return (
    <section className='grid gap-4'>
      <h2 className='m-0 text-[20px] font-medium leading-6 text-[#1b1a1a]'>{title}</h2>
      <div className='rounded-[8px] border border-[#e4e4e4] bg-[#fbfbfb] px-6'>
        {rows.map((item) => (
          <ConfigRow key={item.id} item={item} onUpdate={onUpdate} updateDisabled={updateDisabled} />
        ))}
      </div>
    </section>
  );
}

export default function VaultConfigScreen({ curator, isSubmitting }: { curator: CuratorState; isSubmitting: boolean }) {
  const canUpdateVaultConfig = useCapability(CAPABILITIES.vaultConfig);
  const liveConfig = curator.contract.vaultConfig;
  const tokens = tokenLabels(liveConfig);
  const hasProgramState = liveConfig?.exists && liveConfig.source === 'program';
  const revalidator = useRevalidator();
  const [walletAddress, setWalletAddress] = useState('');
  const [editingField, setEditingField] = useState<EditableConfigField | null>(null);
  const [editingDraft, setEditingDraft] = useState<ConfigDraft | null>(null);
  const [confirmingUpdate, setConfirmingUpdate] = useState<{ field: EditableConfigField; draft: ConfigDraft } | null>(null);
  const baseDraft = useMemo(() => draftFromConfig(liveConfig), [liveConfig]);
  const latestPrice = curator.priceEvents?.items.find((item) => item.price > 0);

  const simulation = useMemo(
    () =>
      buildCuratorOperationSimulation({
        instructionName: 'update_vault_config',
        operation: 'update-vault-config',
        curatorAddress: walletAddress || undefined,
        vaultConfig: liveConfig,
        ...(confirmingUpdate ? buildSimulationOverrides(confirmingUpdate.field, confirmingUpdate.draft) : {}),
      }),
    [confirmingUpdate, liveConfig, walletAddress]
  );

  const sections = useMemo(() => {
    const generalRows: ConfigItem[] = [
      {
        id: 'vault-pda',
        title: 'Vault PDA',
        helper: 'The account that stores this vault state',
        value: liveConfig?.vault || curator.contract.vaultPda,
        canCopy: true,
      },
      {
        id: 'vault-id',
        title: 'Vault ID',
        helper: 'Identifier used in the vault PDA seed',
        value: liveConfig?.exists ? liveConfig.vaultId : curator.contract.vaultId,
      },
      {
        id: 'program-id',
        title: 'Vault Program',
        helper: 'Program that owns and enforces this vault account',
        value: curator.contract.programId,
        canCopy: true,
      },
      {
        id: 'network',
        title: 'Network',
        helper: 'Solana cluster used for these reads and updates',
        value: curator.contract.network,
      },
      {
        id: 'minimum-investment',
        title: 'Minimum Investment',
        helper: 'Smallest accepted subscription amount',
        value: displayValue(liveConfig, liveConfig?.minInvestment ?? '0', (amount) => formatAtomicAmount(amount, tokens.stablecoin)),
        field: 'minimumInvestment',
      },
      {
        id: 'entry-fee',
        title: 'Entry Fee',
        helper: `Fee applied when deposits settle into ${tokens.vtoken}`,
        value: displayValue(liveConfig, liveConfig?.entryFeeBps ?? 0, formatBps),
        field: 'entryFeeBps',
      },
      {
        id: 'exit-fee',
        title: 'Exit Fee',
        helper: `Fee applied when redemptions settle back to ${tokens.stablecoin}`,
        value: displayValue(liveConfig, liveConfig?.exitFeeBps ?? 0, formatBps),
        field: 'exitFeeBps',
      },
      {
        id: 'platform-fee',
        title: 'Platform Fee',
        helper: 'No platform fee field exists in the current vault contract or indexer schema',
        value: 'Not contract-backed',
      },
      {
        id: 'performance-fee',
        title: 'Curator Fee',
        helper: 'No curator fee field exists in the current vault contract or indexer schema',
        value: 'Not contract-backed',
      },
      {
        id: 'price-tolerance',
        title: 'Price Tolerance',
        helper: 'Maximum settlement price movement before the program rejects the operation',
        value: displayValue(liveConfig, liveConfig?.priceToleranceBps ?? 0, formatBps),
        field: 'priceToleranceBps',
      },
      {
        id: 'deposits',
        title: 'Deposits',
        helper: 'Current deposit gate',
        value: hasProgramState ? gateLabel(Boolean(liveConfig?.depositsPaused)) : 'Unavailable',
      },
      {
        id: 'redemptions',
        title: 'Redemptions',
        helper: 'Current redemption gate',
        value: hasProgramState ? gateLabel(Boolean(liveConfig?.redemptionsPaused)) : 'Unavailable',
      },
      {
        id: 'emergency-stop',
        title: 'Emergency Stop',
        helper: 'Vault-wide kill switch',
        value: hasProgramState ? (liveConfig?.emergencyStop ? 'Engaged' : 'Clear') : 'Unavailable',
      },
    ];

    const authorityRows: ConfigItem[] = [
      {
        id: 'vault-authority',
        title: 'Vault Authority',
        helper: 'Signer or PDA that gates privileged vault operations',
        value: displayValue(liveConfig, liveConfig?.authority ?? ''),
        canCopy: hasProgramState,
      },
      {
        id: 'compliance-authority',
        title: 'Compliance Authority',
        helper: 'Public key used for investor compliance attestations',
        value: displayValue(liveConfig, liveConfig?.complianceAuthority ?? ''),
        field: 'complianceAuthority',
        canCopy: hasProgramState,
      },
      {
        id: 'fee-recipient',
        title: 'Fee Recipient',
        helper: `Pinned ${tokens.stablecoin} token account for entry and exit fees`,
        value: displayValue(liveConfig, liveConfig?.feeRecipient ?? ''),
        field: 'feeRecipient',
        canCopy: hasProgramState,
      },
      {
        id: 'offboard-destination',
        title: 'Off-ramp Destination',
        helper: `Pinned ${tokens.stablecoin} token account for curator off-ramping`,
        value: displayValue(liveConfig, liveConfig?.offboardDestination ?? ''),
        field: 'offboardDestination',
        canCopy: hasProgramState,
      },
    ];

    const tokenRows: ConfigItem[] = [
      {
        id: 'usdc-mint',
        title: `${tokens.stablecoin} Mint`,
        helper: 'Settlement asset mint',
        value: displayValue(liveConfig, liveConfig?.stablecoinMint ?? ''),
        canCopy: hasProgramState,
      },
      {
        id: 'vtoken-mint',
        title: `${tokens.vtoken} mint`,
        helper: `${tokens.vtoken} mint used for vault shares`,
        value: displayValue(liveConfig, liveConfig?.vtokenMint ?? ''),
        canCopy: hasProgramState,
      },
      {
        id: 'usdc-vault',
        title: `${tokens.stablecoin} Vault Account`,
        helper: `Vault-owned ${tokens.stablecoin} token account`,
        value: displayValue(liveConfig, liveConfig?.stablecoinVault ?? ''),
        canCopy: hasProgramState,
      },
      {
        id: 'vtoken-vault',
        title: `${tokens.vtoken} escrow`,
        helper: `Vault-owned ${tokens.vtoken} escrow for redemptions`,
        value: displayValue(liveConfig, liveConfig?.vtokenVault ?? ''),
        canCopy: hasProgramState,
      },
    ];

    const oracleRows: ConfigItem[] = [
      {
        id: 'oracle-program',
        title: 'Oracle Program',
        helper: 'Program wrapping price feed reads',
        value: displayValue(liveConfig, liveConfig?.oracleWrapperProgram ?? ''),
        canCopy: hasProgramState,
      },
      {
        id: 'vtoken-oracle-config',
        title: `${tokens.vtoken} oracle config`,
        helper: `Oracle wrapper config for ${tokens.vtoken} pricing`,
        value: displayValue(liveConfig, liveConfig?.vtokenOracleWrapperConfig ?? ''),
        field: 'vtokenOracleWrapperConfig',
        canCopy: hasProgramState,
      },
      {
        id: 'vtoken-feed',
        title: `${tokens.vtoken} price feed`,
        helper: `Price feed used for ${tokens.vtoken} settlement checks`,
        value: displayValue(liveConfig, liveConfig?.vtokenPriceFeed ?? ''),
        field: 'vtokenOracleWrapperConfig',
        canCopy: hasProgramState,
      },
      {
        id: 'usdc-oracle-config',
        title: `${tokens.stablecoin} Oracle Config`,
        helper: 'Oracle wrapper config for settlement asset pricing',
        value: displayValue(liveConfig, liveConfig?.stablecoinOracleWrapperConfig ?? ''),
        field: 'stablecoinOracleWrapperConfig',
        canCopy: hasProgramState,
      },
      {
        id: 'usdc-feed',
        title: `${tokens.stablecoin} Price Feed`,
        helper: 'Price feed used for settlement asset checks',
        value: displayValue(liveConfig, liveConfig?.stablecoinPriceFeed ?? ''),
        field: 'stablecoinOracleWrapperConfig',
        canCopy: hasProgramState,
      },
    ];

    return [
      { title: 'Subscription & Fee Terms', rows: generalRows },
      { title: 'Authority & Routing', rows: authorityRows },
      { title: 'Token Accounts', rows: tokenRows },
      { title: 'Oracle Controls', rows: oracleRows },
    ];
  }, [curator.contract.network, curator.contract.programId, curator.contract.vaultId, curator.contract.vaultPda, hasProgramState, liveConfig]);

  const indexedRows: ConfigItem[] = [
    {
      id: 'latest-vtoken-price',
      title: `Latest ${tokens.vtoken} price`,
      helper: latestPrice ? 'Read from indexed price events' : 'Waiting for an indexed price event',
      value: latestPrice ? `$${formatNumber(latestPrice.price, 6)}` : (curator.priceEvents?.error ?? 'No indexed price event'),
    },
    {
      id: 'price-updated',
      title: 'Price Updated',
      helper: 'Most recent on-chain or indexer timestamp',
      value: latestPrice ? formatDateTime(latestPrice.onChainTimestamp ?? latestPrice.indexerUpdatedAt) : 'Unavailable',
    },
    {
      id: 'vtoken-supply',
      title: `Total ${tokens.vtoken} supply`,
      helper: `Current indexed ${tokens.vtoken} balance`,
      value: curator.vtokenSupply?.loaded ? formatNumber(curator.vtokenSupply.totalBalance, 6) : (curator.vtokenSupply?.error ?? 'Unavailable'),
    },
    {
      id: 'indexed-holders',
      title: 'Indexed Holders',
      helper: 'Wallets included in the current token index',
      value: curator.vtokenSupply?.loaded ? formatNumber(curator.vtokenSupply.ownersCount, 0) : 'Unavailable',
    },
    {
      id: 'investor-records',
      title: 'Investor Records',
      helper: 'Investor accounts returned by the indexer',
      value: curator.investorsRead?.loaded ? formatNumber(curator.investorsRead.total, 0) : (curator.investorsRead?.error ?? 'Unavailable'),
    },
    {
      id: 'emergency-events',
      title: 'Emergency Events',
      helper: 'Indexed history of emergency state changes',
      value: curator.emergencyEvents?.loaded ? formatNumber(curator.emergencyEvents.total, 0) : (curator.emergencyEvents?.error ?? 'Unavailable'),
    },
  ];

  const metadataRows: ConfigItem[] = [
    { id: 'description', title: 'Vault Description', helper: 'Display metadata for this vault', value: curator.vaultInfo.description },
    {
      id: 'eligibility',
      title: 'Eligibility Requirements',
      helper: 'Display-only investor eligibility guidance',
      value: curator.vaultInfo.eligibilityRequirements,
    },
    {
      id: 'strategy-manager',
      title: 'Strategy Manager',
      helper: 'Entity or individual responsible for the investment strategy',
      value: curator.vaultInfo.strategyManager,
    },
    { id: 'transferability', title: 'Transferability', helper: 'Display-only transfer policy', value: curator.vaultInfo.transferability },
    { id: 'timeline', title: 'Redemptions & Subscriptions Timeline', helper: 'Expected operating timeline', value: curator.vaultInfo.timeline },
    { id: 'price-updates', title: 'Price Updates', helper: 'Display guidance for valuation updates', value: curator.vaultInfo.priceUpdates },
    { id: 'risks', title: 'Risks', helper: 'Product risk disclosure', value: curator.vaultInfo.risks },
    { id: 'custody', title: 'Custody', helper: 'Display description of the custody model', value: curator.vaultInfo.custody },
  ];

  const readHealthRows: ConfigItem[] = [
    {
      id: 'config-refreshed',
      title: 'Config Refreshed',
      helper: 'Last successful vault account refresh',
      value: formatDateTime(liveConfig?.refreshedAt),
    },
    {
      id: 'vault-last-checked',
      title: 'Vault Last Checked',
      helper: 'Latest RPC account check',
      value: formatDateTime(curator.contract.lastCheckedAt),
    },
  ];

  const startEditing = (field: EditableConfigField) => {
    setEditingDraft(baseDraft);
    setEditingField(field);
  };

  return (
    <section className='grid gap-16'>
      <div className='grid gap-7'>
        {sections.map((section) => (
          <ConfigSection
            key={section.title}
            onUpdate={canUpdateVaultConfig ? startEditing : undefined}
            title={section.title}
            updateDisabled={!hasProgramState}
            rows={section.rows}
          />
        ))}
      </div>

      <div className='grid gap-7'>
        <ConfigSection title='Indexed Activity' rows={indexedRows} />
        <ConfigSection title='Product Details' rows={metadataRows} />
        <ConfigSection title='Read Health' rows={readHealthRows} />
      </div>

      {canUpdateVaultConfig && (
        <ContractSimulationCard
          curator={curator}
          instructionName='update_vault_config'
          operation='update-vault-config'
          title='Vault config change'
          description='Check whether a fee, compliance authority, destination, or oracle change maps to the live vault contract.'
          isSubmitting={isSubmitting}
        />
      )}

      <CuratorFooter />

      {canUpdateVaultConfig && editingField ? (
        <ConfigEditModal
          currentDraft={baseDraft}
          draft={editingDraft ?? baseDraft}
          field={editingField}
          tokens={tokens}
          onClose={() => {
            setEditingField(null);
            setEditingDraft(null);
          }}
          onContinue={(nextDraft) => {
            setConfirmingUpdate({ field: editingField, draft: nextDraft });
            setEditingField(null);
            setEditingDraft(null);
          }}
        />
      ) : null}

      {canUpdateVaultConfig && confirmingUpdate ? (
        <ConfigConfirmationModal
          currentDraft={baseDraft}
          field={confirmingUpdate.field}
          tokens={tokens}
          nextDraft={confirmingUpdate.draft}
          onBack={() => {
            setEditingDraft(confirmingUpdate.draft);
            setEditingField(confirmingUpdate.field);
            setConfirmingUpdate(null);
          }}
          onClose={() => setConfirmingUpdate(null)}
          onConfirmed={() => {
            revalidator.revalidate();
            setConfirmingUpdate(null);
          }}
          onWalletAddressChange={setWalletAddress}
          simulation={simulation}
        />
      ) : null}
    </section>
  );
}
