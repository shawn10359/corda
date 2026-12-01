/* ══════════════════════════════════════════════════════════════
   BROWSER SESSION TEARDOWN
   ------------------------------------------------------------
   Clears the per-investor state the app keeps in browser storage
   when a session ends (declining the agreements and leaving via
   "Back to Corda.xyz"). Leaving these behind would carry one
   investor's wallet selection, mock approvals and cached activity
   into whoever signs in next on the same browser.

   Deliberately key-scoped rather than a `clear()`: UI preferences
   that aren't session state — the theme — must survive a sign-out.
   Privy clears its own storage on logout.
   ══════════════════════════════════════════════════════════════ */

/** Exact keys holding session state. Theme (`corda-theme`) is not one. */
const EXACT_KEYS = [
  'corda_wallet_last', // WalletProvider: last selected wallet
  'corda_agreements', // AgreementsProvider: browser terms acceptance
] as const;

/** Per-investor / per-vault keys, cleared by prefix. */
const KEY_PREFIXES = [
  'corda-kyc-mock:', // EntryGate: localnet mock-KYC pass
  'corda:settled-by-vanish:', // useInvestorActivityPolling: activity cache
] as const;

function isSessionKey(key: string): boolean {
  return (EXACT_KEYS as readonly string[]).includes(key) || KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** Best-effort: storage can be blocked (private mode, embedded contexts),
 *  and a failure here must never stop the sign-out from completing. */
export function clearBrowserSessionState(): void {
  if (typeof window === 'undefined') return;
  try {
    const store = window.localStorage;
    const doomed: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key && isSessionKey(key)) doomed.push(key);
    }
    for (const key of doomed) store.removeItem(key);
  } catch {
    /* storage blocked — nothing to clear */
  }
}
