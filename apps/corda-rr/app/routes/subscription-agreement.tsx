import type { Route } from './+types/subscription-agreement';
import { LegalDocumentPage } from '@/components/legal/LegalDocumentPage';
import { LEGAL_DOCUMENTS, NOT_INDEXED } from '@/lib/legal-documents';
import { renderLegalDocument } from '@/lib/legal-documents.server';
import { GATED_DOCUMENT_HEADERS, requireApprovedInvestor } from '@/lib/approved-investor.server';

const DOCUMENT = LEGAL_DOCUMENTS['subscription-agreement'];

export const meta: Route.MetaFunction = () => [
  { title: `${DOCUMENT.title} — Corda Protocol` },
  { name: 'robots', content: NOT_INDEXED },
  {
    name: 'description',
    content: '[SAMPLE] Subscription Agreement for the Corda Equity Premium Income (EPIC) Tokenized Loan Note, to be read with the Base Offering Memorandum.',
  },
];

// Read in a loader so the document text stays on the server and out of the
// client bundle.
export async function loader({ request }: Route.LoaderArgs) {
  await requireApprovedInvestor(request);
  const { content } = renderLegalDocument('subscription-agreement');
  return { content };
}

export const headers: Route.HeadersFunction = () => GATED_DOCUMENT_HEADERS;

export default function SubscriptionAgreementRoute({ loaderData }: Route.ComponentProps) {
  return <LegalDocumentPage title={DOCUMENT.title} content={loaderData.content} issuer={DOCUMENT.issuer} downloadHref={DOCUMENT.downloadHref} />;
}
