import type { Route } from './+types/uk-notice';
import { LegalDocumentPage } from '@/components/legal/LegalDocumentPage';
import { LEGAL_DOCUMENTS } from '@/lib/legal-documents';
import { renderLegalDocument } from '@/lib/legal-documents.server';

const DOCUMENT = LEGAL_DOCUMENTS['uk-notice'];

export const meta: Route.MetaFunction = () => [
  { title: `${DOCUMENT.title} — Corda Protocol` },
  {
    name: 'description',
    content: 'Notice to residents of the United Kingdom from R3 SPC.',
  },
];

export async function loader(_args: Route.LoaderArgs) {
  const { content } = renderLegalDocument('uk-notice');
  return { content };
}

export default function UkNoticeRoute({ loaderData }: Route.ComponentProps) {
  return <LegalDocumentPage title={DOCUMENT.title} content={loaderData.content} issuer={DOCUMENT.issuer} downloadHref={DOCUMENT.downloadHref} />;
}
