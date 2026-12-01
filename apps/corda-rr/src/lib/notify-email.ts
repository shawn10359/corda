/* ══════════════════════════════════════════════════════════════
   "GET NOTIFIED" EMAIL RULES
   ------------------------------------------------------------
   The modal's check, so an obvious typo is caught before the
   captcha is spent. The investor records database is the one that
   decides (V7's email_address domain); keep these rules matching it.

   Normalisation is trim + lowercase only. Gmail dots and "+tags"
   are kept: they are real, distinct addresses to every other mail
   provider.
   ══════════════════════════════════════════════════════════════ */

/** RFC 5321 path limit. */
export const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;

/** A syntax check, not a deliverability one: one "@", no whitespace, a dotted domain. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Expects an already-normalised address. */
export function isValidEmail(email: string): boolean {
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return false;
  if (!EMAIL_PATTERN.test(email)) return false;
  return email.indexOf('@') <= MAX_LOCAL_PART_LENGTH;
}
