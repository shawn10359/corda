/* ══════════════════════════════════════════════════════════════
   UPCOMING VAULTS
   ------------------------------------------------------------
   The "Coming Soon" Featured Vault cards on /explore, keyed by a
   stable id. The id — never the display name — tags a "Get notified"
   signup, so renaming a card does not split its list. These must
   match investor-records' UpcomingVault, which refuses any other.

   TODO(PROT-2448): source these from a products feed once one exists.
   ══════════════════════════════════════════════════════════════ */

export const UPCOMING_VAULTS = [
  { id: 'tbills', tagLabel: 'T-Bills Vault' },
  { id: 'private-credit', tagLabel: 'Private Credit Vault' },
] as const;

export type UpcomingVault = (typeof UPCOMING_VAULTS)[number];
export type UpcomingVaultId = UpcomingVault['id'];

export function upcomingVault(id: UpcomingVaultId): UpcomingVault {
  // Total over UpcomingVaultId, so the find always hits.
  return UPCOMING_VAULTS.find((vault) => vault.id === id)!;
}
