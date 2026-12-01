import type { Route } from './+types/privacy-policy';
import { CookieDeclaration } from '@/components/legal/CookieDeclaration';
import { LegalDocumentPage } from '@/components/legal/LegalDocumentPage';
import { renderLegalDocument } from '@/lib/legal-documents.server';

export const meta: Route.MetaFunction = () => [
  { title: 'Privacy Notice — Corda Protocol' },
  {
    name: 'description',
    content: 'R3 SPC Privacy Notice.',
  },
];

// Rendered in a loader, not at module scope: the site URL comes from the
// deployment environment (SITE_URL), so the image bakes no per-environment copy.
export async function loader(_args: Route.LoaderArgs) {
  const { content, title } = renderLegalDocument('privacy');
  return { content, title };
}

export default function PrivacyPolicyRoute({ loaderData }: Route.ComponentProps) {
  return (
    <LegalDocumentPage title={loaderData.title} content={loaderData.content} downloadHref='/legal/privacy/download'>
      <CookieDeclaration />
    </LegalDocumentPage>
  );
}
