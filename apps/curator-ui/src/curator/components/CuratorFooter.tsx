import { useEffect, useState } from 'react';
import { fetchBuildVersion } from '@/lib/buildVersion';

export default function CuratorFooter() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void fetchBuildVersion().then((v) => {
      if (active) setVersion(v);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <footer className='-mx-5 -mb-12 mt-4 bg-[#1b1a1a] px-5 pb-6 pt-12 text-[#fbfbfb] md:-mx-10 md:px-10'>
      <div className='grid gap-10 lg:grid-cols-[minmax(0,1fr)_560px]'>
        <div className='max-w-[560px]'>
          <p className='m-0 text-[14px] font-semibold text-[#888888]'>Disclosures</p>
          <div className='mt-4 grid gap-3 text-[12px] leading-4 text-[#c4c4c4]'>
            <p className='m-0'>
              * This material is intended for informational purposes only. This is not an offer or solicitation to buy or sell securities and is not intended as
              investment advice or recommendation.
            </p>
            <p className='m-0'>* Liquidity and transferability vary by offering. Not all securities are tradable.</p>
            <p className='m-0'>
              * Total dollar amount (USD) invested through the Corda platform since inception, across broker-dealer and transfer agent entities. Data as of
              April 2026.
            </p>
            <p className='m-0'>* Vault operations shown here are prepared for approval and dry-run review before any wallet signs a final transaction.</p>
          </div>
        </div>

        <div className='grid gap-16'>
          <div className='grid gap-8'>
            <img src='/corda-logo.svg' alt='Corda' width={86} height={20} className='brightness-0 invert' />
            <p className='m-0 max-w-[420px] text-[14px] leading-5 text-[#9e9e9e]'>
              Curator tooling for vault approvals, contract operations, NAV publication, and restricted investor access.
            </p>
            <div className='flex gap-3'>
              <span className='grid size-10 place-items-center rounded-[12px] bg-[#333333] text-[12px]'>in</span>
              <span className='grid size-10 place-items-center rounded-[12px] bg-[#333333] text-[12px]'>x</span>
            </div>
          </div>

          <div className='grid gap-8 text-[14px] lg:grid-cols-2'>
            <div>
              <p className='m-0 text-[#777777]'>Resources</p>
              <div className='mt-6 grid gap-4 text-white'>
                <span>Documentation</span>
                <span>Audit</span>
                <span>Terms of Service</span>
                <span>GDPR Policy</span>
                <span>Privacy Policy</span>
                <span>Support</span>
                <span>Curator App</span>
              </div>
            </div>
            <div>
              <p className='m-0 text-[#777777]'>Company</p>
              <div className='mt-6 grid gap-4 text-white'>
                <span>About</span>
                <span>Security</span>
                <span>Compliance</span>
                <span>Contact</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <p className='m-0 mt-10 text-center text-[12px] text-[#777777]'>© 2026 — Copyright. All Rights reserved</p>
      {version ? <p className='m-0 mt-1 text-center text-[12px] text-[#777777]'>Version {version}</p> : null}
    </footer>
  );
}
