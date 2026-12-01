// Curator role display and approval requirements for operation reviews.
import { configuredValue } from './runtime';
import { rbacVaultAuthorityAddress } from './addresses';

export type ContractPolicyKind = 'bootstrap' | 'authority-handoff' | 'vault-config' | 'access-review' | 'batch-operations' | 'settlement' | 'emergency';

export interface CuratorRoleDefinition {
  id: string;
  label: string;
  scope: string;
  addresses: string[];
  threshold?: string;
}

function roleAddress(envName: string, fallback = ''): string {
  return configuredValue(envName, fallback);
}

export function getCuratorRoleDefinitions(): CuratorRoleDefinition[] {
  const curatorAuthority = roleAddress('VITE_CURATOR_AUTHORITY');
  const rbacAdmin = roleAddress('VITE_RBAC_ADMIN_ADDRESS', curatorAuthority);
  const rbacPermissionAuthority = roleAddress('VITE_RBAC_PERMISSION_AUTHORITY', rbacAdmin);
  const protocolManager = roleAddress('VITE_PROTOCOL_MANAGER_ADDRESS', rbacAdmin);
  const operator = roleAddress('VITE_OPERATOR_ADDRESS');
  const compliance = roleAddress('VITE_KYC_MANAGER_ADDRESS');
  const freezeAuthority = roleAddress('VITE_FREEZE_AUTHORITY_ADDRESS', protocolManager);

  return [
    { id: 'curator', label: 'Bootstrap Authority', scope: 'Owns the vault before RBAC handoff.', threshold: '1/1', addresses: [curatorAuthority] },
    {
      id: 'rbac-admin',
      label: 'RBAC Admin',
      scope: 'Owns the VaultAuthority admin key and grants per-instruction permissions.',
      threshold: '1/1',
      addresses: [rbacAdmin],
    },
    {
      id: 'rbac-signer',
      label: 'Admin Signer',
      scope: 'Signer granted permission to approve privileged vault instructions through RBAC.',
      threshold: '1/1',
      addresses: [rbacPermissionAuthority],
    },
    { id: 'manager', label: 'Vault Manager', scope: 'Config, pause/resume, settlement preparation.', threshold: '1/1', addresses: [rbacPermissionAuthority] },
    {
      id: 'protocol-manager',
      label: 'Protocol Manager',
      scope: 'Config, authority handoff, emergency actions.',
      threshold: '1/1',
      addresses: [protocolManager],
    },
    { id: 'operator', label: 'Operator', scope: 'Batch creation, settlement execution, reconciliation.', threshold: '1/2', addresses: [operator] },
    { id: 'kyc-manager', label: 'KYC Manager', scope: 'Whitelist and compliance-gated wallet approvals.', threshold: '1/2', addresses: [compliance] },
    { id: 'freeze', label: 'Freeze Authority', scope: 'Emergency stop and guarded resume operations.', addresses: [freezeAuthority] },
  ];
}

export function getCuratorRoleAddress(roleId: string, fallback = ''): string {
  const role = getCuratorRoleDefinitions().find((definition) => definition.id === roleId);
  return role?.addresses.find(Boolean) || fallback;
}

function roleById(id: string): CuratorRoleDefinition {
  return getCuratorRoleDefinitions().find((role) => role.id === id) ?? getCuratorRoleDefinitions()[0];
}

function policyRoles(policy: ContractPolicyKind): string[] {
  if (policy === 'bootstrap') return ['curator'];
  if (policy === 'authority-handoff') return ['curator', 'rbac-admin'];
  return ['rbac-signer'];
}

function policyThreshold(policy: ContractPolicyKind): string {
  if (policy === 'authority-handoff') return '2 of 2';
  return '1 of 1';
}

function policyTimelock(_policy: ContractPolicyKind): string {
  return 'none';
}

export function buildAuthorization(policy: ContractPolicyKind, authorityFallback: string) {
  const mode = policy === 'bootstrap' ? ('bootstrap-signer' as const) : ('rbac-pda' as const);
  const authority = mode === 'rbac-pda' ? rbacVaultAuthorityAddress(authorityFallback) : authorityFallback;
  const roles = policyRoles(policy).map(roleById);
  const approvals = roles.map((role) => ({
    role: role.label,
    wallet: role.addresses[0],
    status: 'required' as const,
  }));

  return {
    mode,
    authority,
    executor: mode === 'rbac-pda' ? 'RBAC proxy executor' : 'Direct vault instruction',
    threshold: policyThreshold(policy),
    timelock: policyTimelock(policy),
    approvals,
    notes:
      mode === 'rbac-pda'
        ? ['The vault authority is the RBAC VaultAuthority PDA. The connected Privy wallet must match the granted signer for this instruction.']
        : ['The vault is still in bootstrap authority mode; final submission uses the configured bootstrap signer directly.'],
  };
}
