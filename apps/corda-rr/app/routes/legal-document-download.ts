import type { Route } from "./+types/legal-document-download";
import { LEGAL_DOCUMENTS, type LegalDocumentKey } from "@/lib/legal-documents";
import { renderLegalDocument } from "@/lib/legal-documents.server";
import { GATED_DOCUMENT_HEADERS, requireApprovedInvestor } from "@/lib/approved-investor.server";

function isLegalDocumentKey(value: string | undefined): value is LegalDocumentKey {
  return value !== undefined && Object.hasOwn(LEGAL_DOCUMENTS, value);
}

export async function loader({ params, request }: Route.LoaderArgs) {
  if (!isLegalDocumentKey(params.document)) {
    throw new Response("Not Found", { status: 404 });
  }
  const gated = LEGAL_DOCUMENTS[params.document].gated === true;
  if (gated) {
    await requireApprovedInvestor(request);
  }

  const document = renderLegalDocument(params.document);
  return new Response(document.content, {
    headers: {
      ...(gated ? GATED_DOCUMENT_HEADERS : {}),
      "Content-Disposition": `attachment; filename="${document.filename}"`,
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
