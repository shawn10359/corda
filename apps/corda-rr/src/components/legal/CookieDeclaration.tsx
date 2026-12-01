import { useEffect, useRef, useState } from 'react';
import { cookiebotCbid, loadCookieDeclaration, openCookieSettings } from '@/lib/cookie-consent';

/** The cookies the site sets, as Cookiebot's scanner last found them. Renders nothing
 *  without a CBID; decided after mount, like the footer's Cookie Settings link. */
export function CookieDeclaration() {
  const [cbid, setCbid] = useState<string>();
  const tableRef = useRef<HTMLDivElement>(null);

  useEffect(() => setCbid(cookiebotCbid()), []);
  useEffect(() => {
    if (!cbid || !tableRef.current) return;
    return loadCookieDeclaration(tableRef.current, cbid);
  }, [cbid]);

  if (!cbid) return null;
  return (
    <section id='cookie-declaration' className='legal-document mt-12'>
      <h2>COOKIE DECLARATION</h2>
      <p>
        <button type='button' onClick={openCookieSettings} className='font-display font-medium text-brand-orange hover:underline'>
          Change your cookie settings
        </button>
      </p>
      <div ref={tableRef} />
    </section>
  );
}
