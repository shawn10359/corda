/**
 * Which multisig an operation is proposed to, per instruction.
 *
 * A vault routes its operations to several multisigs — one per time lock, so that a
 * config change and an emergency stop are not gated by the same delay. The backend
 * reports them keyed by instruction and the panel looks up the one it is signing;
 * picking the wrong entry sends the operation to a multisig that does not hold its
 * permission, which fails only once someone has approved it.
 */
import { describe, expect, it } from 'vitest';

import { parseSquadsConfigMap } from '../src/chain/contracts/runtime';

const SLOW = {
  multisig: 'Squad1111111111111111111111111111111111111',
  vault: 'Vau1t111111111111111111111111111111111111',
  proposer: 'Prop1111111111111111111111111111111111111',
  vaultIndex: 0,
  threshold: 3,
};
const FAST = {
  multisig: 'Squad2222222222222222222222222222222222222',
  vault: 'Vau1t222222222222222222222222222222222222',
  proposer: 'Prop2222222222222222222222222222222222222',
  vaultIndex: 0,
  threshold: 1,
};

describe('the multisig an operation is proposed to', () => {
  it('keeps two instructions on two different multisigs apart', () => {
    const routes = parseSquadsConfigMap({ update_vault_config: SLOW, pause: FAST });

    expect(routes.update_vault_config.multisig).toBe(SLOW.multisig);
    expect(routes.pause.multisig).toBe(FAST.multisig);
    expect(routes.pause.proposer).not.toBe(routes.update_vault_config.proposer);
  });

  it('reports nothing for an instruction that is signed directly', () => {
    const routes = parseSquadsConfigMap({ pause: FAST });

    expect(routes.pause).toBeDefined();
    expect(routes.update_vault_config).toBeUndefined();
  });

  it('carries each multisig its own threshold', () => {
    const routes = parseSquadsConfigMap({ update_vault_config: SLOW, pause: FAST });

    expect(routes.update_vault_config.threshold).toBe(3);
    expect(routes.pause.threshold).toBe(1);
  });

  it('drops a partial entry rather than treating it as a usable route', () => {
    // Half a block is a misconfigured backend. Keeping it would have the panel
    // compare against an empty vault and fall through to direct signing.
    const routes = parseSquadsConfigMap({
      pause: { multisig: FAST.multisig, proposer: FAST.proposer },
    });

    expect(routes.pause).toBeUndefined();
  });

  it('leaves the other instructions usable when one entry is malformed', () => {
    const routes = parseSquadsConfigMap({ pause: { multisig: FAST.multisig }, update_vault_config: SLOW });

    expect(routes.pause).toBeUndefined();
    expect(routes.update_vault_config.multisig).toBe(SLOW.multisig);
  });

  it('reads a deployment that signs everything directly as no routes at all', () => {
    expect(parseSquadsConfigMap(undefined)).toEqual({});
    expect(parseSquadsConfigMap({})).toEqual({});
  });

  it('defaults the vault index, because most multisigs have only the one vault', () => {
    const { pause } = parseSquadsConfigMap({
      pause: { ...FAST, vaultIndex: undefined },
    });

    expect(pause.vaultIndex).toBe(0);
  });
});
