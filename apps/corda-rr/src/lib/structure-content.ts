/* ══════════════════════════════════════════════════════════════
   VAULT STRUCTURE TAB
   ------------------------------------------------------------
   Shapes only. The copy lives in structure-content.server.ts so
   the hedge provider's name is never compiled into a browser
   bundle: the image is shared by every environment, so a name in
   client code would ship to prod whether or not the tab shows.
   ══════════════════════════════════════════════════════════════ */

/// `STRUCTURE_TAB` values. `off` hides the tab; `generic` names no bank;
/// `named` names the hedge provider and is for UAT only until marketing
/// signs off (PROT-3925).
export type StructureTabMode = 'off' | 'generic' | 'named';

/// Icons the "Who does what" rows can show. Kept as keys so the server
/// sends data, not components.
export type StructureRoleIcon = 'issuer' | 'index' | 'nav' | 'check' | 'link' | 'screening';

export interface StructureContent {
  title: string;
  intro: string;
  holdTitle: string;
  hold: { label: string; body: string }[];
  /// Divider between what holders own and what sits behind the issuer.
  behindIssuer: string;
  hedge: { title: string; paragraphs: string[] };
  rolesTitle: string;
  roles: { icon: StructureRoleIcon; label: string; value: string }[];
}

/// Anything other than a known mode, unset included, is `off`, so a typo
/// in an environment's values hides the tab rather than showing a name.
export function parseStructureTabMode(value: string | undefined): StructureTabMode {
  return value === 'named' || value === 'generic' ? value : 'off';
}
