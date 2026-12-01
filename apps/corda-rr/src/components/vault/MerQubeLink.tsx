export const MQAUTOR3_INDEX_URL = 'https://merqube.com/indices/MQAUTOR3';
export const MERQUBE_URL = 'https://merqube.com/';
export const R3_URL = 'https://r3.com/';

export function MerQubeLink({ href = MQAUTOR3_INDEX_URL, children }: { href?: string; children: React.ReactNode }) {
  return (
    <a href={href} target='_blank' rel='noopener noreferrer' className='text-brand-orange hover:underline'>
      {children}
    </a>
  );
}

/// MerQube's names in plain copy. Each one links to merqube.com; only the
/// full index name links to the MQAUTOR3 page (PROT-4114).
const MERQUBE_NAME = /(MerQube(?:, Inc\.| UK Limited)?)/;

export function linkMerQubeNames(text: string): React.ReactNode {
  const parts = text.split(MERQUBE_NAME);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <MerQubeLink key={i} href={MERQUBE_URL}>
        {part}
      </MerQubeLink>
    ) : (
      part
    )
  );
}
