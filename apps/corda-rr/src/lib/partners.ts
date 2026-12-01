/* ══════════════════════════════════════════════════════════════
   PARTNERS
   ------------------------------------------------------------
   Third-party apps the investor UI links out to, with the brand
   bits the partner cards and the leave-site notice use. Logos are
   the partners' own marks, served from public/logos.
   ══════════════════════════════════════════════════════════════ */

export interface Partner {
  name: string;
  /** Square app-icon logo, rendered on a rounded tile. */
  logo: string;
  /** The partner's main brand colour, for its call to action. */
  brand: string;
  /** A lighter accent from the same brand, for highlights. */
  accent: string;
}

export const MULTILIQUID: Partner = {
  name: 'Multiliquid',
  logo: '/logos/multiliquid.png',
  brand: '#0B0A26',
  accent: '#0A9DFF',
};

export const LOOPSCALE: Partner = {
  name: 'Loopscale',
  logo: '/logos/loopscale.svg',
  brand: '#276ED6',
  accent: '#5B9BF0',
};
