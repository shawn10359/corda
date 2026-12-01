type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function mintBatchDraftKey(rpcUrl: string, vault: string, snapshotId: string): string {
  return `curator:mint-draft:${JSON.stringify([rpcUrl, vault, snapshotId])}`;
}

export function mintDraftStorage(): DraftStorage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

export function readMintBatchDraft(storage: DraftStorage | undefined, key: string): Record<string, string> {
  try {
    const draft = JSON.parse(storage?.getItem(key) ?? 'null');
    if (draft?.version !== 1 || !draft.amounts || typeof draft.amounts !== 'object' || Array.isArray(draft.amounts)) return {};
    return Object.fromEntries(
      Object.entries(draft.amounts).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length <= 64)
    );
  } catch {
    return {};
  }
}

// Draft amounts are convenience data, never evidence of approval or settlement.
export function saveMintBatchDraft(storage: DraftStorage | undefined, key: string, amounts: Record<string, string>): boolean {
  if (!storage) return false;
  try {
    if (Object.keys(amounts).length) storage.setItem(key, JSON.stringify({ version: 1, amounts }));
    else storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
