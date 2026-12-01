// Generated schemas are the source of instruction names, arguments, and account order.
// Deployment addresses always come from runtime configuration, never these IDLs.
import type { Idl, IdlField, IdlInstruction as AnchorInstruction, IdlInstructionAccount, IdlInstructionAccountItem, IdlType } from '@anchor-lang/core';
import vaultSource from '../../../../../target/idl/vault.json';
import rbacSource from '../../../../../target/idl/rbac.json';
import oracleSource from '../../../../../target/idl/oracle_wrapper.json';

export type { IdlType };
export type IdlArg = IdlField;
export type IdlAccount = IdlInstructionAccount;
export type IdlInstruction = Omit<AnchorInstruction, 'accounts'> & { accounts: IdlAccount[] };
export interface ProgramIdl extends Omit<Idl, 'instructions'> {
  instructions: IdlInstruction[];
}

function flattenAccounts(accounts: IdlInstructionAccountItem[]): IdlAccount[] {
  return accounts.flatMap((account) => ('accounts' in account ? flattenAccounts(account.accounts) : [account]));
}

function schema(source: Idl): ProgramIdl {
  return {
    ...source,
    instructions: source.instructions.map((instruction) => ({
      ...instruction,
      accounts: flattenAccounts(instruction.accounts),
    })),
    types: source.types,
  };
}

export const vaultIdl = schema(vaultSource as Idl);
export const rbacIdl = schema(rbacSource as Idl);
export const oracleWrapperIdl = schema(oracleSource as Idl);

export function getIdlInstruction(name: string): IdlInstruction | undefined {
  return vaultIdl.instructions.find((instruction) => instruction.name === name);
}

export function displayType(type: IdlType): string {
  if (typeof type === 'string') return type;
  if ('defined' in type) return type.defined.name;
  if ('option' in type) return `Option<${displayType(type.option)}>`;
  if ('array' in type) return `[${displayType(type.array[0])}; ${type.array[1]}]`;
  if ('vec' in type) return `Vec<${displayType(type.vec)}>`;
  return 'unknown';
}

export function definedTypeFields(type: IdlType): IdlArg[] | null {
  if (typeof type === 'string') return null;
  if ('option' in type) return definedTypeFields(type.option);
  if (!('defined' in type)) return null;
  const definition = vaultIdl.types?.find((definedType) => definedType.name === type.defined.name);
  if (definition?.type.kind !== 'struct') return null;
  const fields = definition.type.fields;
  if (!fields?.every((field): field is IdlArg => typeof field === 'object' && 'name' in field)) return null;
  return fields;
}
