import type { ActionFunctionArgs } from 'react-router';

import { buildCuratorOperationSimulation, submitCuratorSimulation } from '../chain/contracts/operationReview';
import { getCuratorNetwork } from '../chain/contracts/runtime';
import { loadCuratorContractState } from '../chain/contracts/vaultState';
import {
  appendActivity,
  createOrderId,
  isCuratorDemoMode,
  readProductState,
  resetProductState,
  stampOrder,
  updateAccessStep,
  updateOnboardingStep,
  writeProductState,
} from './productData';
import type { RouteActionResult } from './types';

const readNumber = (formData: FormData, name: string) => {
  const value = Number(formData.get(name));
  return Number.isFinite(value) ? value : 0;
};

const readString = (formData: FormData, name: string) => String(formData.get(name) || '').trim();

const readStringRecord = (formData: FormData, name: string): Record<string, string> | undefined => {
  const raw = readString(formData, name);
  if (!raw) return undefined;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;

    const entries = Object.entries(parsed)
      .filter(([, value]) => typeof value === 'string')
      .map(([key, value]) => [key.trim(), value.trim()] as const)
      .filter(([key, value]) => key && value);

    return entries.length ? Object.fromEntries(entries) : undefined;
  } catch {
    return undefined;
  }
};

const readStringList = (formData: FormData, name: string): string[] | undefined => {
  const raw = readString(formData, name);
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const values = parsed
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim())
      .filter(Boolean);
    return values.length ? values : undefined;
  } catch {
    return undefined;
  }
};

export async function accessAction({ request }: ActionFunctionArgs): Promise<RouteActionResult> {
  const formData = await request.formData();
  const intent = readString(formData, '_intent');
  const state = readProductState();

  if (intent === 'wallet-login') {
    const walletAddress = readString(formData, 'walletAddress');
    const privyUserId = readString(formData, 'privyUserId');
    const nextWalletAddress = walletAddress || state.session.walletAddress || '9MwhqkE2q5rK8R3vRogb3Amd8D4k';

    state.access.selectedMode = 'wallet';
    state.session.walletAddress = nextWalletAddress;
    state.session.privyUserId = privyUserId || state.session.privyUserId || 'did:privy:solana-demo-user';
    state.session.role = 'Investor';
    updateAccessStep(state, 'wallet-choice', 'complete');
    updateAccessStep(state, 'wallet-proof', 'complete');
    updateAccessStep(state, 'wallet-role', 'reviewing');
    updateAccessStep(state, 'email-entry', 'reviewing');
    updateAccessStep(state, 'email-otp', 'pending');
    updateAccessStep(state, 'embedded-wallet', 'pending');
    updateAccessStep(state, 'sumsub-applicant', 'pending');
    updateOnboardingStep(state, 'privy-auth', 'complete');
    updateOnboardingStep(state, 'wallet', 'complete');
    updateOnboardingStep(state, 'identity', 'pending');
    appendActivity(state, { actor: 'Privy', event: 'Solana wallet connected; email required' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Solana wallet connected. Capture email to start KYC.' };
  }

  if (intent === 'capture-privy-session') {
    const email = readString(formData, 'email');
    const walletAddress = readString(formData, 'walletAddress') || state.session.walletAddress;
    const privyUserId = readString(formData, 'privyUserId') || state.session.privyUserId;
    const walletSignature = readString(formData, 'walletSignature');
    const walletSignatureMessage = readString(formData, 'walletSignatureMessage');

    if (!walletAddress) {
      return { intent, status: 'error', message: 'Connect a Solana wallet before capturing email.' };
    }

    if (!email) {
      return { intent, status: 'error', message: 'Enter or link an email address before KYC.' };
    }

    state.access.selectedMode = 'wallet';
    state.session.email = email;
    state.session.walletAddress = walletAddress;
    state.session.privyUserId = privyUserId;
    state.session.walletSignature = walletSignature || state.session.walletSignature;
    state.session.walletSignatureMessage = walletSignatureMessage || state.session.walletSignatureMessage;
    state.session.walletSignatureAt = walletSignature ? new Date().toISOString() : state.session.walletSignatureAt;
    state.session.role = 'Investor';
    updateAccessStep(state, 'wallet-choice', 'complete');
    updateAccessStep(state, 'wallet-proof', 'complete');
    updateAccessStep(state, 'wallet-role', 'reviewing');
    updateAccessStep(state, 'email-entry', 'complete');
    updateAccessStep(state, 'email-otp', 'complete');
    updateAccessStep(state, 'embedded-wallet', 'reviewing');
    updateAccessStep(state, 'sumsub-applicant', 'reviewing');
    updateAccessStep(state, 'gateway-check', 'pending');
    updateAccessStep(state, 'vault-session', 'pending');
    updateOnboardingStep(state, 'privy-auth', 'complete');
    updateOnboardingStep(state, 'wallet', 'complete');
    updateOnboardingStep(state, 'identity', 'reviewing');
    updateOnboardingStep(state, 'accreditation', 'pending');
    updateOnboardingStep(state, 'attestation', 'pending');
    appendActivity(state, {
      actor: walletSignature ? 'Privy' : 'Sumsub',
      event: walletSignature ? 'Solana wallet, email, and signature captured' : 'Email captured; KYC applicant queued',
      status: walletSignature ? 'ok' : 'pending',
    });
    writeProductState(state);
    return {
      intent,
      status: 'success',
      message: walletSignature ? 'Solana proof captured. Continue to KYC.' : 'Email captured. Continue to the KYC flow.',
    };
  }

  if (intent === 'sync-privy-metadata') {
    const email = readString(formData, 'email') || state.session.email;
    const walletAddress = readString(formData, 'walletAddress') || state.session.walletAddress;
    const privyUserId = readString(formData, 'privyUserId') || state.session.privyUserId;

    if (!privyUserId || !walletAddress || !email) {
      return { intent, status: 'error', message: 'Privy user, Solana wallet, and email are required before metadata sync.' };
    }

    state.session.email = email;
    state.session.walletAddress = walletAddress;
    state.session.privyUserId = privyUserId;
    updateAccessStep(state, 'wallet-choice', 'complete');
    updateAccessStep(state, 'wallet-proof', 'complete');
    updateAccessStep(state, 'wallet-role', 'complete');
    updateAccessStep(state, 'email-entry', 'complete');
    updateAccessStep(state, 'email-otp', 'complete');
    updateAccessStep(state, 'embedded-wallet', 'complete');
    updateAccessStep(state, 'sumsub-applicant', 'reviewing');
    appendActivity(state, { actor: 'Privy API', event: 'custom_metadata sync simulated for wallet, email, and vault status' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Privy custom metadata sync simulated. Backend can now start Sumsub.' };
  }

  if (intent === 'complete-onboarding-demo') {
    const walletAddress = state.session.walletAddress || '9MwhqkE2q5rK8R3vRogb3Amd8D4k';
    const email = state.session.email || 'nicholas@corda.demo';
    const privyUserId = state.session.privyUserId || 'did:privy:solana-demo-user';

    state.access.selectedMode = 'wallet';
    state.session.walletAddress = walletAddress;
    state.session.email = email;
    state.session.privyUserId = privyUserId;
    state.session.walletSignature = state.session.walletSignature || 'demo-solana-signature-corda-curator-access-proof';
    state.session.walletSignatureMessage =
      state.session.walletSignatureMessage || ['Corda Curator access proof', `Email: ${email}`, 'Issued: simulated', 'Origin: local-demo'].join('\n');
    state.session.walletSignatureAt = state.session.walletSignatureAt || new Date().toISOString();
    state.session.role = 'Investor';
    [
      'wallet-choice',
      'wallet-proof',
      'wallet-role',
      'email-entry',
      'email-otp',
      'embedded-wallet',
      'sumsub-applicant',
      'gateway-check',
      'vault-session',
    ].forEach((stepId) => updateAccessStep(state, stepId, 'complete'));
    ['privy-auth', 'wallet', 'identity', 'accreditation', 'attestation'].forEach((stepId) => updateOnboardingStep(state, stepId, 'complete'));
    appendActivity(state, { actor: 'Privy', event: 'Invite URL, Solana wallet, and email captured' });
    appendActivity(state, { actor: 'Privy API', event: 'custom_metadata mirror simulated for onboarding status' });
    appendActivity(state, { actor: 'Sumsub', event: 'KYC applicant approved and returned to Corda' });
    appendActivity(state, { actor: 'Gateway', event: 'Vault route unlocked for curator session' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Full invite onboarding simulated through vault routing.' };
  }

  if (intent === 'standard-login') {
    state.access.selectedMode = 'wallet';
    updateAccessStep(state, 'wallet-choice', 'reviewing');
    updateAccessStep(state, 'email-entry', 'pending');
    appendActivity(state, { actor: 'Privy', event: 'Email-only signup blocked; Solana wallet required', status: 'blocked' });
    writeProductState(state);
    return { intent, status: 'error', message: 'This flow is Solana-first: connect a wallet, then capture email.' };
  }

  if (intent === 'start-compliance-handoff') {
    if (!state.session.walletAddress || !state.session.email) {
      return { intent, status: 'error', message: 'Connect Solana wallet and capture email before KYC.' };
    }

    updateAccessStep(state, 'sumsub-applicant', 'complete');
    updateAccessStep(state, 'gateway-check', 'reviewing');
    updateOnboardingStep(state, 'identity', 'reviewing');
    appendActivity(state, { actor: 'Sumsub', event: 'Applicant token handoff started', status: 'pending' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Sumsub applicant handoff moved to review.' };
  }

  if (intent === 'finish-compliance-handoff') {
    updateAccessStep(state, 'gateway-check', 'complete');
    updateAccessStep(state, 'vault-session', 'complete');
    updateOnboardingStep(state, 'identity', 'complete');
    updateOnboardingStep(state, 'accreditation', 'complete');
    updateOnboardingStep(state, 'attestation', 'complete');
    appendActivity(state, { actor: 'Gateway', event: 'Vault-ready access attestation completed' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Compliance and gateway handoff completed.' };
  }

  if (intent === 'reset-demo') {
    resetProductState();
    return { intent, status: 'success', message: 'Demo state reset.' };
  }

  return { intent, status: 'error', message: 'Unknown access action.' };
}

export async function investorAction({ request }: ActionFunctionArgs): Promise<RouteActionResult> {
  const formData = await request.formData();
  const intent = readString(formData, '_intent');
  const state = readProductState();

  if (intent === 'connect-wallet') {
    state.session.walletAddress = state.session.walletAddress || '9MwhqkE2q5rK8R3vRogb3Amd8D4k';
    state.session.privyUserId = state.session.privyUserId || 'did:privy:solana-demo-user';
    state.session.role = 'Investor';
    updateOnboardingStep(state, 'privy-auth', 'complete');
    updateOnboardingStep(state, 'wallet', 'complete');
    updateAccessStep(state, 'wallet-choice', 'complete');
    updateAccessStep(state, 'wallet-proof', state.session.email ? 'complete' : 'reviewing');
    appendActivity(state, { actor: 'Privy', event: 'Solana investor wallet linked' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Solana wallet linked. Capture email before KYC.' };
  }

  if (intent === 'start-kyc') {
    if (!state.session.walletAddress || !state.session.email) {
      return { intent, status: 'error', message: 'Connect Solana wallet and capture email before KYC.' };
    }

    updateOnboardingStep(state, 'identity', 'reviewing');
    updateAccessStep(state, 'sumsub-applicant', 'reviewing');
    appendActivity(state, { actor: 'Sumsub', event: 'Applicant review started', status: 'pending' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Sumsub review moved to in progress.' };
  }

  if (intent === 'complete-kyc') {
    updateOnboardingStep(state, 'identity', 'complete');
    updateOnboardingStep(state, 'accreditation', 'complete');
    updateOnboardingStep(state, 'attestation', 'complete');
    appendActivity(state, { actor: 'Gateway', event: 'Compliance attestation marked ready' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Investor is ready for subscription and redemption.' };
  }

  if (intent === 'submit-subscription') {
    const amount = readNumber(formData, 'amount');
    if (amount <= 0) {
      return { intent, status: 'error', message: 'Enter a positive USDC amount.' };
    }
    const order = stampOrder({
      id: createOrderId('SUB'),
      type: 'subscription' as const,
      amount,
      asset: 'USDC',
      status: 'Pending Review',
      investor: state.session.userName,
    });
    state.investor.orders = [order, ...state.investor.orders];
    state.curator.queues.subscriptions = [
      { id: order.id, investor: order.investor, amount, status: 'Pending Review', risk: 'Low' },
      ...state.curator.queues.subscriptions,
    ];
    state.investor.balances.pendingSubscriptions += amount;
    appendActivity(state, { actor: 'Investor', event: `${order.id} subscription submitted` });
    writeProductState(state);
    return { intent, status: 'success', message: `${order.id} submitted for ${amount.toLocaleString()} USDC.` };
  }

  if (intent === 'submit-redemption') {
    const amount = readNumber(formData, 'amount');
    if (amount <= 0) {
      return { intent, status: 'error', message: 'Enter a positive EPIC token amount.' };
    }
    const order = stampOrder({
      id: createOrderId('RED'),
      type: 'redemption' as const,
      amount,
      asset: 'EPIC token',
      status: 'Pending Review',
      investor: state.session.userName,
    });
    state.investor.orders = [order, ...state.investor.orders];
    state.curator.queues.redemptions = [
      { id: order.id, investor: order.investor, amount, status: 'Ready to Batch', risk: 'Low' },
      ...state.curator.queues.redemptions,
    ];
    state.investor.balances.pendingRedemptions += amount;
    appendActivity(state, { actor: 'Investor', event: `${order.id} redemption requested` });
    writeProductState(state);
    return { intent, status: 'success', message: `${order.id} redemption requested.` };
  }

  if (intent === 'upload-document') {
    const documentId = readString(formData, 'documentId');
    state.investor.documents = state.investor.documents.map((document) => (document.id === documentId ? { ...document, status: 'ready' } : document));
    appendActivity(state, { actor: 'Investor', event: `${documentId} document uploaded`, status: 'pending' });
    writeProductState(state);
    return { intent, status: 'success', message: `${documentId} uploaded and ready for signature.` };
  }

  if (intent === 'sign-document') {
    const documentId = readString(formData, 'documentId');
    state.investor.documents = state.investor.documents.map((document) => (document.id === documentId ? { ...document, status: 'signed' } : document));
    appendActivity(state, { actor: 'Investor', event: `${documentId} document signed` });
    writeProductState(state);
    return { intent, status: 'success', message: `${documentId} signed.` };
  }

  if (intent === 'reset-demo') {
    resetProductState();
    return { intent, status: 'success', message: 'Demo state reset.' };
  }

  return { intent, status: 'error', message: 'Unknown investor action.' };
}

export async function curatorAction({ request }: ActionFunctionArgs): Promise<RouteActionResult> {
  const formData = await request.formData();
  const intent = readString(formData, '_intent');
  const state = readProductState();

  if (intent === 'simulate-contract-operation') {
    const operation = readString(formData, 'operation');
    const instructionName = readString(formData, 'instructionName');
    // The local validator is a real chain. The demo seed must not turn a
    // signed localnet operation into a browser-only simulation.
    const demoMode = isCuratorDemoMode() && getCuratorNetwork() !== 'localnet';
    const contract = demoMode ? state.curator.contract : await loadCuratorContractState(state.curator.contract);
    const curatorAddress = readString(formData, 'curatorAddress') || state.session.walletAddress || contract.vaultConfig?.authority || '';
    const simulation = buildCuratorOperationSimulation({
      operation,
      instructionName,
      curatorAddress,
      investorAddress: readString(formData, 'investorAddress') || undefined,
      proposalId: readString(formData, 'proposalId') || undefined,
      snapshotId: readString(formData, 'snapshotId') || undefined,
      amountAtomic: readString(formData, 'amountAtomic') || undefined,
      argOverrides: readStringRecord(formData, 'argOverridesJson'),
      accountOverrides: readStringRecord(formData, 'accountOverridesJson'),
      batchProposalAddresses: readStringList(formData, 'batchProposalAddressesJson'),
      vaultConfig: contract.vaultConfig,
    });
    const backend = demoMode
      ? {
          status: 'offline' as const,
          message: 'Demo review saved in this browser; no transaction was signed or submitted.',
        }
      : getCuratorNetwork() === 'localnet'
        ? {
            // The optional upstream action/audit service is not required for a
            // real local validator flow. The actual transaction is still built
            // by the curator backend and signed through Privy/DFNS below.
            status: 'accepted' as const,
            message: 'Local stack ready. The transaction will be built when the required signer approves it.',
          }
        : await submitCuratorSimulation(simulation, curatorAddress);
    const simulationWithBackend = {
      ...simulation,
      backendStatus: backend.status,
      backendMessage: backend.message,
      backendOperationId: backend.operationId,
    };

    state.curator.contract = {
      ...state.curator.contract,
      ...contract,
      lastCheckedAt: new Date().toISOString(),
      lastSimulation: simulationWithBackend,
    };

    appendActivity(state, {
      actor: backend.status === 'accepted' ? 'Curator service' : 'Operation review',
      event: `${simulation.label} operation check ${backend.status}`,
      status: simulation.status === 'blocked' || backend.status === 'error' ? 'blocked' : backend.status === 'offline' ? 'pending' : 'ok',
    });
    writeProductState(state);

    const warningSuffix = simulation.warnings.length ? ` ${simulation.warnings.length} warning${simulation.warnings.length === 1 ? '' : 's'}.` : '';
    return {
      intent,
      status: simulation.status === 'blocked' || backend.status === 'error' ? 'error' : 'success',
      message: `${simulation.label} check ready: ${simulation.accounts.length} accounts, ${simulation.args.length} inputs.${warningSuffix}`,
    };
  }

  if (intent === 'resolve-compliance') {
    const complianceId = readString(formData, 'complianceId');
    const item = state.curator.queues.compliance.find((row) => row.id === complianceId);
    state.curator.queues.compliance = state.curator.queues.compliance.filter((row) => row.id !== complianceId);
    if (item?.vendor === 'Sumsub') {
      updateOnboardingStep(state, 'identity', 'complete');
      updateOnboardingStep(state, 'accreditation', 'complete');
    }
    if (item?.vendor === 'Gateway') {
      updateOnboardingStep(state, 'attestation', 'complete');
    }
    appendActivity(state, { actor: item?.vendor || 'Compliance', event: `${complianceId} resolved` });
    writeProductState(state);
    return { intent, status: 'success', message: `${complianceId} resolved.` };
  }

  if (intent === 'assign-kyc-wallet') {
    const investorId = readString(formData, 'investorId') || 'INV-105';
    const walletAddress = readString(formData, 'walletAddress') || '4Da92sGateWayAssign49Qa';
    const applicantId = readString(formData, 'applicantId') || 'sumsub-applicant-0174';
    state.curator.investors = state.curator.investors.map((investor) =>
      investor.id === investorId ? { ...investor, wallet: walletAddress, kyc: 'Wallet Assigned', status: 'Review' } : investor
    );
    if (!state.curator.queues.compliance.some((item) => item.id === 'WAL-ASSIGN')) {
      state.curator.queues.compliance = [
        {
          id: 'WAL-ASSIGN',
          investor: state.curator.investors.find((investor) => investor.id === investorId)?.name ?? 'Aurora Capital',
          vendor: 'Gateway',
          status: 'Wallet Assigned',
          age: 'now',
        },
        ...state.curator.queues.compliance,
      ];
    }
    appendActivity(state, { actor: 'KYCCredify', event: `${applicantId} wallet assigned`, status: 'pending' });
    writeProductState(state);
    return { intent, status: 'success', message: 'Wallet address assigned and queued for gateway attestation.' };
  }

  if (intent === 'approve-kyc-wallet') {
    const investorId = readString(formData, 'investorId') || 'INV-105';
    state.curator.investors = state.curator.investors.map((investor) =>
      investor.id === investorId ? { ...investor, kyc: 'Approved', status: 'Active' } : investor
    );
    state.curator.queues.compliance = state.curator.queues.compliance.filter((item) => !['KYC-551', 'WAL-ASSIGN'].includes(item.id));
    updateOnboardingStep(state, 'identity', 'complete');
    updateOnboardingStep(state, 'accreditation', 'complete');
    updateOnboardingStep(state, 'attestation', 'complete');
    appendActivity(state, { actor: 'Sumsub', event: `${investorId} wallet and applicant approved` });
    writeProductState(state);
    return { intent, status: 'success', message: 'Applicant, wallet, and gateway attestation approved.' };
  }

  return { intent, status: 'error', message: 'Unknown curator action.' };
}
