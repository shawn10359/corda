import type { Route } from './+types/terms-of-service';
import { LegalDocumentPage } from '@/components/legal/LegalDocumentPage';
import { renderLegalDocument } from '@/lib/legal-documents.server';

export const meta: Route.MetaFunction = () => [
  { title: 'Terms of Service — Corda Protocol' },
  {
    name: 'description',
    content: 'R3 SPC Terms of Service.',
  },
];

// Rendered in a loader, not at module scope: the site URL comes from the
// deployment environment (SITE_URL), so the image bakes no per-environment copy.
export async function loader(_args: Route.LoaderArgs) {
  const { content, title } = renderLegalDocument('terms');
  return { content, title };
}

export default function TermsOfServiceRoute({ loaderData }: Route.ComponentProps) {
  return <LegalDocumentPage title={loaderData.title} content={loaderData.content} downloadHref='/legal/terms/download' />;
}
