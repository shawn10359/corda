import type { Route } from './+types/pricing-supplement';
import { LegalDocumentPage } from '@/components/legal/LegalDocumentPage';
import { LEGAL_DOCUMENTS, NOT_INDEXED } from '@/lib/legal-documents';
import { renderLegalDocument } from '@/lib/legal-documents.server';
import { GATED_DOCUMENT_HEADERS, requireApprovedInvestor } from '@/lib/approved-investor.server';

const DOCUMENT = LEGAL_DOCUMENTS['pricing-supplement'];

export const meta: Route.MetaFunction = () => [
  { title: `${DOCUMENT.title} — Corda Protocol` },
  { name: 'robots', content: NOT_INDEXED },
  {
    name: 'description',
    content: 'Pricing Supplement for the Corda Equity Premium Income (EPIC) Tokenized Loan Note, to be read with the Base Offering Memorandum.',
  },
];

// Read in a loader so the document text stays on the server and out of the
// client bundle.
export async function loader({ request }: Route.LoaderArgs) {
  await requireApprovedInvestor(request);
  const { content } = renderLegalDocument('pricing-supplement');
  return { content };
}

export const headers: Route.HeadersFunction = () => GATED_DOCUMENT_HEADERS;

export default function PricingSupplementRoute({ loaderData }: Route.ComponentProps) {
  return <LegalDocumentPage title={DOCUMENT.title} content={loaderData.content} issuer={DOCUMENT.issuer} downloadHref={DOCUMENT.downloadHref} />;
}
