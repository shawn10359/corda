import { afterEach, describe, expect, it } from 'vitest';
import { parseStructureTabMode } from '@/lib/structure-content';
import { structureContent, type StructureVault } from '@/lib/structure-content.server';
import { retiredWordingIn } from '@/lib/retired-wording';

const VAULT: StructureVault = { minDeposit: 1000, stablecoinName: 'USDC' };

/// Every string the tab renders, joined, so a name in any field is caught.
function allText(mode: 'named' | 'generic'): string {
  return JSON.stringify(structureContent(VAULT, mode));
}

describe('parseStructureTabMode', () => {
  it.each(['named', 'generic'] as const)('accepts %s', (mode) => {
    expect(parseStructureTabMode(mode)).toBe(mode);
  });

  it.each([undefined, '', 'off', 'Named', 'true', '1'])('treats %j as off', (value) => {
    expect(parseStructureTabMode(value)).toBe('off');
  });
});

describe('structureContent', () => {
  const previous = process.env.STRUCTURE_TAB;
  afterEach(() => {
    if (previous === undefined) delete process.env.STRUCTURE_TAB;
    else process.env.STRUCTURE_TAB = previous;
  });

  it('sends nothing when the tab is off', () => {
    expect(structureContent(VAULT, 'off')).toBeNull();
  });

  it('is off when STRUCTURE_TAB is unset', () => {
    delete process.env.STRUCTURE_TAB;
    expect(structureContent(VAULT)).toBeNull();
  });

  it('reads STRUCTURE_TAB', () => {
    process.env.STRUCTURE_TAB = 'generic';
    expect(structureContent(VAULT)?.hedge.paragraphs[0]).toContain('including from a global bank.');
  });

  it('builds the subscription line from the vault', () => {
    expect(structureContent(VAULT, 'named')?.hold[0].body).toBe('Subscribe in USDC, from 1,000');
    expect(structureContent({ minDeposit: 2500, stablecoinName: 'USDT' }, 'generic')?.hold[0].body).toBe('Subscribe in USDT, from 2,500');
    expect(structureContent({ minDeposit: 1000.5, stablecoinName: 'USDC' }, 'generic')?.hold[0].body).toBe('Subscribe in USDC, from 1,000.50');
  });

  it('names J.P. Morgan in the named copy', () => {
    const named = structureContent(VAULT, 'named');
    expect(named?.hedge.paragraphs).toEqual([
      'R3 SPC expects to hedge some or all of its exposure to the index, and may do so by buying financial instruments linked to the index, including from J.P. Morgan.',
      'J.P. Morgan is not the issuer of the notes and has no role in operating the vault. Holders have no rights in any hedge instrument and no claim against J.P. Morgan.',
    ]);
  });

  it('names no bank in the generic copy', () => {
    expect(retiredWordingIn(allText('generic'))).toEqual([]);
    expect(structureContent(VAULT, 'generic')?.hedge.paragraphs).toEqual([
      'R3 SPC expects to hedge some or all of its exposure to the index, and may do so by buying financial instruments linked to the index, including from a global bank.',
      'That bank does not issue the notes, provides no liquidity to the vault and has no control over it. Holders have no rights in any hedge instrument and no claim on it.',
    ]);
  });

  it('differs between the variants only where the hedge provider is named', () => {
    // The disclaimers are worded differently, so compare everything else.
    const withoutDisclaimer = (mode: 'named' | 'generic') => allText(mode).replace(JSON.stringify(structureContent(VAULT, mode)!.hedge.paragraphs[1]), '"X"');
    const named = withoutDisclaimer('named').replaceAll('J.P. Morgan', 'X');
    const generic = withoutDisclaimer('generic').replace('from a global bank', 'from X');
    expect(generic).toBe(named);
  });

  it('lists the seven roles, with no hedge provider row', () => {
    const roles = structureContent(VAULT, 'named')?.roles.map((role) => role.label);
    expect(roles).toEqual([
      'Issuer',
      'Index sponsor & calculation agent',
      'Index administrator',
      'Administrator',
      'Independent verification',
      'Onchain price feed',
      'Wallet screening',
    ]);
  });

  it('names MerQube UK Limited as the index administrator (PROT-4114)', () => {
    const role = structureContent(VAULT, 'named')?.roles.find((r) => r.label === 'Index administrator');
    expect(role?.value).toBe('MerQube UK Limited');
  });
});
