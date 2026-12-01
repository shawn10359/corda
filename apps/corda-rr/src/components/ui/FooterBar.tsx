import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';
import { NAV_CUTOFF_SCHEDULE_LABEL } from '@/lib/cutoff';
import { LEGAL_DOCUMENTS, REQUIRED_DOCUMENTS } from '@/lib/legal-documents';
import { buildVersion } from '@/lib/build-version';
import { cookiebotCbid, openCookieSettings } from '@/lib/cookie-consent';

const RESOURCES_LINKS = [
  //{ label: "Documentation", href: "#" },
  // The offering documents come from REQUIRED_DOCUMENTS, so the footer lists the same
  // documents, under the same names, as the deposit acknowledgements.
  ...REQUIRED_DOCUMENTS.map((key) => ({ label: LEGAL_DOCUMENTS[key].title, href: LEGAL_DOCUMENTS[key].href })),
  { label: 'Terms of Service', href: '/terms-of-service' },
  { label: 'Privacy Notice', href: '/privacy-policy' },
  { label: LEGAL_DOCUMENTS['uk-notice'].title, href: LEGAL_DOCUMENTS['uk-notice'].href },
  //{ label: "Support", href: "#" },
  //{ label: "Curator App", href: "#" },
];

/* const COMPANY_LINKS = [
  { label: "Lorem ipsum", href: "#" },
  { label: "Lorem ipsum", href: "#" },
  { label: "Lorem ipsum", href: "#" },
] as const; */

/**
 * Concise top disclosures (2 short bullets) shown above the corda branding row.
 * Long legal disclaimers live in BOTTOM_DISCLAIMER below.
 */
const TOP_DISCLOSURES = [
  '<b>Target yield</b> of ~10% p.a. is indicative and not guaranteed. The figure is shown gross of platform fees and redemption fees ; the actual return on the Notes may be materially lower, including negative, and capital is at risk, including the possible loss of your entire investment. The Notes are not listed and are subject to transfer restrictions, and no secondary market may develop; any price obtained on a sale to a third party may be significantly lower than the Note value. See the applicable Offering Documents (as defined below).',
  `<b>Redemption</b> - The redemption timeline displayed in the interface (T+2; T+3 if redemptions exceed $500M in one price-update cycle) is indicative and not binding. Standard redemptions are processed in batches following the next daily price update after the 1:00 PM ET cut-off; requests received after the cut-off roll over to the next business day's price update. Orders received after the cut-off are processed on the next Scheduled Trading Day (as defined in the applicable Offering Documents). Processing may be faster or slower depending on conditions, and no timing is guaranteed. A redemption can only be completed once R3 SPC as the Administrator has set aside the corresponding funds, which may depend on the repurchase of hedge securities by their issuer; any latency in that step may extend the overall processing time and is not controlled by the Corda Foundation or R3 SPC. Because redemptions are priced on a forward basis, the price applied at processing may differ from the price displayed at the time of the request and may be higher or lower.`,
] as const;

const BOTTOM_DISCLAIMER = [
  '<b>Not for distribution to any U.S. Person or any person or address in the United States.</b> The Notes have not been and will not be registered under the U.S. Securities Act of 1933, as amended, and may not be offered or sold in the United States or to, or for the account or benefit of, U.S. Persons or for the account or benefit of U.S. Persons, and are not marketed or solicited in the U.S. or in any other prohibited jurisdiction. Access to the platform is limited to qualified, or professional investors (as defined by applicable law) who qualify under an exemption available in their jurisdiction who have completed onboarding, including identity verification and eligibility checks. Use of a virtual private network ("VPN") or any other similar means intended to circumvent platform access restrictions is prohibited. Transfers and redemptions of the Notes are recognized only where the relevant holder or transferee has completed eligibility verification, onboarding and screening and holds an approved wallet. For a full list of prohibited and restricted jurisdictions and to review the legal documentation, please refer to the Documents section of the relevant Notes and the platform Terms of Service. These materials are not an offer of, or an invitation by or on behalf of, the Corda Foundation or any of its affiliates (together, the "Company") or any other person to subscribe for or to purchase any products. These materials are for background purposes only and do not purport to be complete. Any offer of the Notes is made only by means of the Offering Documents, and only to eligible investors in jurisdictions where the offer is permitted.',
  'Any offering is made exclusively on the basis of the subscription and offering documents issued in connection with the relevant Notes (the "Offering Documents"), which are available in the Documents section of the platform interface. Any decision to invest should be based on a consideration of those documents as a whole. No regulator has approved or endorsed the Notes or the Offering Documents, and nothing herein should be understood as such an endorsement.',
  'This information is a summary only and is qualified in its entirety by the applicable Offering Documents, including the applicable Offering Memorandum and the Pricing Supplement. If anything here conflicts with the Offering Documents, the Offering Documents govern. The information in these materials is subject to change. Charts and graphs are provided for illustrative purposes. Past performance is not indicative of, and does not guarantee, future results. Investing in digital assets, including tokenized securities, is not suitable for every investor, as there is a substantial risk of loss, and losses in excess of an initial investment may under certain circumstances occur. Engaging in blockchain transactions and with DeFi protocols involves risks.',
  'The change in value of the Notes may not perfectly reflect or track the change in value of the underlying index. At any time, the value of the hedge securities held by R3 SPC may not accurately reflect the value of the Notes. Token value updates are provided periodically by a third-party administrator.',
  "Nothing in this document constitutes a representation that any investment strategy or investment is suitable or appropriate to an investor's individual circumstances or otherwise constitutes a personal recommendation. Investments involve risks (in particular market risks, including volatility, leverage and risks relating to an applicable index methodology, issuer credit risk, and potential counterparty risks), and investors should exercise prudence and their own judgment in making their investment decisions.",
  "Any statements contained in this document attributed to a third party represent the Company's interpretation of the data, information and/or opinions provided by that third party, either publicly or through a subscription service, and such use and interpretation have not been reviewed by the third party.",
] as const;

function LinkedInIcon({ className }: { className?: string }) {
  return (
    <svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='currentColor' className={className} aria-hidden='true' width='14' height='14'>
      <path d='M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5zm-11 19h-3v-11h3v11zm-1.5-12.268c-.966 0-1.75-.79-1.75-1.764s.784-1.764 1.75-1.764 1.75.79 1.75 1.764-.783 1.764-1.75 1.764zm13.5 12.268h-3v-5.604c0-3.368-4-3.113-4 0v5.604h-3v-11h3v1.765c1.396-2.586 7-2.777 7 2.476v6.759z' />
    </svg>
  );
}

function XIcon({ className }: { className?: string }) {
  return (
    <svg width='14' height='14' viewBox='0 0 24 24' fill='currentColor' className={className} aria-hidden='true'>
      <path d='M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z' />
    </svg>
  );
}

export interface FooterBarProps {
  className?: string;
}

export function FooterBar({ className }: FooterBarProps) {
  // Decided after mount: error pages render without window.ENV, so the server and the
  // browser can disagree on whether Cookiebot is configured.
  const [cookieSettings, setCookieSettings] = useState(false);
  useEffect(() => setCookieSettings(cookiebotCbid() !== undefined), []);

  return (
    <footer className={cn('bg-surface-footer-dark w-full text-white/55', className)}>
      {/* ── Upper row: Disclosures (left) + corda branding & links (right) ── */}
      <div className='max-w-content mx-auto px-8 pt-12 pb-10 grid grid-cols-1 lg:grid-cols-2 gap-10'>
        {/* Disclosures — left */}
        <section>
          <h4 className='font-display font-medium text-label-md text-white/85 mb-4'>Disclosures</h4>
          <ul className='space-y-2.5'>
            {TOP_DISCLOSURES.map((line, i) => (
              <li key={i} className='font-display text-body-sm leading-relaxed text-white/55 flex gap-2'>
                <span aria-hidden='true'>*</span>
                <span dangerouslySetInnerHTML={{ __html: line }}></span>
              </li>
            ))}
          </ul>
        </section>

        {/* Branding + link columns — right */}
        <section className='flex flex-col gap-6 lg:items-start'>
          <div className='flex flex-col gap-4 max-w-[360px]'>
            <Link to='/' className='inline-flex'>
              <img src='/icons/corda-logo.svg' alt='Corda' width={86} height={20} className='brightness-0 invert' />
            </Link>
            <div className='flex items-center gap-2'>
              <a
                target='_blank'
                href='https://www.linkedin.com/company/cordaxyz/'
                aria-label='LinkedIn'
                className='w-8 h-8 rounded-md bg-white/10 flex items-center justify-center text-white/80 hover:bg-white/20 hover:text-white transition-colors'
              >
                <LinkedInIcon />
              </a>
              <a
                target='_blank'
                href='https://x.com/Cordaxyz'
                aria-label='X (Twitter)'
                className='w-8 h-8 rounded-md bg-white/10 flex items-center justify-center text-white/80 hover:bg-white/20 hover:text-white transition-colors'
              >
                <XIcon />
              </a>
            </div>
          </div>

          <div className='grid grid-cols-2 gap-10 mt-4'>
            <div className='flex flex-col gap-3'>
              <h5 className='font-display font-medium text-label-sm text-white/85'>Resources</h5>
              <ul className='flex flex-col gap-2'>
                {RESOURCES_LINKS.map(({ label, href }) => (
                  <li key={label}>
                    <a href={href} className='font-display text-body-sm text-white/55 hover:text-white transition-colors'>
                      {label}
                    </a>
                  </li>
                ))}
                {cookieSettings && (
                  <li>
                    <button type='button' onClick={openCookieSettings} className='font-display text-body-sm text-white/55 hover:text-white transition-colors'>
                      Cookie Settings
                    </button>
                  </li>
                )}
              </ul>
            </div>
            {/* <div className="flex flex-col gap-3">
              <h5 className="font-display font-medium text-label-sm text-white/55">
                Company
              </h5>
              <ul className="flex flex-col gap-2">
                {COMPANY_LINKS.map(({ label, href }, i) => (
                  <li key={i}>
                    <a
                      href={href}
                      className="font-display text-body-sm text-white/55 hover:text-white transition-colors"
                    >
                      {label}
                    </a>
                  </li>
                ))}
              </ul>
            </div> */}
          </div>
        </section>
      </div>

      {/* ── Centered copyright + divider ── */}
      <div className='max-w-content mx-auto px-8 pb-6'>
        <div className='h-px bg-white/[0.07] mb-4' />
        <p className='font-display text-body-sm text-white/35 text-center'>&copy; {new Date().getFullYear()} &mdash; Copyright. All rights reserved.</p>
        <p className='font-display text-body-sm text-white/35 text-center mt-1'>Version {buildVersion()}</p>
      </div>

      {/* ── Bottom long-form legal disclaimer ── */}
      <div className='bg-black/40'>
        <div className='max-w-content mx-auto px-8 py-10 space-y-4'>
          {BOTTOM_DISCLAIMER.map((para, i) => (
            <p key={i} className='font-display text-body-sm leading-relaxed text-white/35' dangerouslySetInnerHTML={{ __html: para }} />
          ))}
        </div>
      </div>
    </footer>
  );
}
