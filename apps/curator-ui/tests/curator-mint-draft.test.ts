import { describe, expect, it } from 'vitest';
import { mintBatchDraftKey, readMintBatchDraft, saveMintBatchDraft } from '../src/curator/components/settlement/mintBatchDraft';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

describe('mint draft recovery', () => {
  it('restores exact input strings, including partially typed decimals, without approving them', () => {
    const tab = storage();
    const key = mintBatchDraftKey('rpc', 'vault', '7');
    const amounts = { 'proposal-a': '1,000.000001', 'proposal-b': '12.' };
    expect(saveMintBatchDraft(tab, key, amounts)).toBe(true);
    expect(readMintBatchDraft(tab, key)).toEqual(amounts);
    expect(JSON.parse(tab.getItem(key)!)).toEqual({ version: 1, amounts });
  });

  it('isolates drafts by network, vault, and snapshot', () => {
    const tab = storage();
    saveMintBatchDraft(tab, mintBatchDraftKey('rpc', 'vault', '7'), { proposal: '12.5' });
    for (const scope of [
      ['other-rpc', 'vault', '7'],
      ['rpc', 'other-vault', '7'],
      ['rpc', 'vault', '8'],
    ]) {
      expect(readMintBatchDraft(tab, mintBatchDraftKey(scope[0], scope[1], scope[2]))).toEqual({});
    }
  });

  it('removes saved amounts when no unfinished drafts remain', () => {
    const tab = storage();
    saveMintBatchDraft(tab, 'batch', { proposal: '12.5' });
    saveMintBatchDraft(tab, 'batch', {});
    expect(tab.getItem('batch')).toBeNull();
  });

  it.each(['bad json', '{"version":2,"amounts":{"proposal":"99"}}', '{"version":1,"amounts":[]}'])('ignores an invalid saved draft: %s', (saved) => {
    const tab = storage();
    tab.setItem('batch', saved);
    expect(readMintBatchDraft(tab, 'batch')).toEqual({});
  });

  it('handles unavailable browser storage without blocking the mint workflow', () => {
    const blocked = {
      getItem: () => {
        throw new Error('Storage unavailable');
      },
      setItem: () => {
        throw new Error('Storage full');
      },
      removeItem: () => {
        throw new Error('Storage unavailable');
      },
    };
    expect(readMintBatchDraft(blocked, 'batch')).toEqual({});
    expect(saveMintBatchDraft(blocked, 'batch', { proposal: '12.5' })).toBe(false);
    expect(readMintBatchDraft(undefined, 'batch')).toEqual({});
    expect(saveMintBatchDraft(undefined, 'batch', {})).toBe(false);
  });
});
