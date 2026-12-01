import { BorshAccountsCoder, convertIdlToCamelCase, type IdlAccounts } from '@anchor-lang/core';
import { Buffer } from 'buffer';
import type { Vault } from '../../../../../target/types/vault';
import type { Rbac } from '../../../../../target/types/rbac';
import type { OracleWrapper } from '../../../../../target/types/oracle_wrapper';
import { vaultIdl, rbacIdl, oracleWrapperIdl } from './schema';

// The zero-copy Vault and VaultAuthority layouts include explicit padding in
// their IDLs. Anchor can decode them without maintaining byte offsets here.
const vaultSchema = convertIdlToCamelCase(vaultIdl);
const vaultCoder = new BorshAccountsCoder(vaultSchema);
const rbacCoder = new BorshAccountsCoder(convertIdlToCamelCase(rbacIdl));
const oracleCoder = new BorshAccountsCoder(convertIdlToCamelCase(oracleWrapperIdl));

export function decodeVaultAccount<Name extends keyof IdlAccounts<Vault>>(name: Name, data: Buffer): IdlAccounts<Vault>[Name] {
  return vaultCoder.decode(name, data);
}

export function decodeVaultAuthority(data: Buffer): IdlAccounts<Rbac>['vaultAuthority'] {
  return rbacCoder.decode('vaultAuthority', data);
}

export function decodePriceFeed(data: Buffer): IdlAccounts<OracleWrapper>['priceFeed'] {
  return oracleCoder.decode('priceFeed', data);
}

export function isVaultAccount(name: keyof IdlAccounts<Vault>, data: Buffer): boolean {
  const discriminator = vaultCoder.accountDiscriminator(name);
  return data.subarray(0, discriminator.length).equals(discriminator);
}

/** Offset of a field after its fixed-size prefix, including the discriminator. */
function vaultAccountFieldOffset(account: keyof IdlAccounts<Vault>, field: string): number {
  const definition = vaultSchema.types?.find((type) => type.name === account);
  if (definition?.type.kind !== 'struct') throw new Error(`Unknown account: ${account}`);
  const fields = definition.type.fields;
  const index = fields?.findIndex((candidate) => typeof candidate === 'object' && 'name' in candidate && candidate.name === field) ?? -1;
  if (!fields || index < 0) throw new Error(`Unknown field: ${account}.${field}`);
  // Ask Anchor to size the prefix; a filter must follow the same layout as the decoder.
  const prefixCoder = new BorshAccountsCoder({
    ...vaultSchema,
    accounts: vaultSchema.accounts?.filter((item) => item.name === account),
    types: vaultSchema.types?.map((type) => (type === definition ? { ...definition, type: { kind: 'struct', fields: fields.slice(0, index) } } : type)),
  });
  return prefixCoder.size(account);
}

export function vaultAccountFilters(account: keyof IdlAccounts<Vault>, vault: string) {
  return [{ memcmp: vaultCoder.memcmp(account) }, { memcmp: { offset: vaultAccountFieldOffset(account, 'vault'), bytes: vault } }];
}
