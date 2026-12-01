import type { Route } from './+types/api.transactions.$kind.build';
import { investorBackendEndpoint, isInvestorBackendUrlMissing } from '@/lib/investor-backend';
import { apiError } from '~/lib/api-error.server';

export async function action({ request, params }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const kind = params.kind;
  if (kind !== 'deposit' && kind !== 'redemption') {
    return Response.json({ error: 'unknown_transaction_kind' }, { status: 404 });
  }

  const idempotencyKey = request.headers.get('Idempotency-Key');
  const authorization = request.headers.get('Authorization');
  if (!idempotencyKey) {
    return Response.json({ error: 'missing_idempotency_key' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'bad_request' }, { status: 400 });
  }

  try {
    const endpoint = investorBackendEndpoint(`/v1/transactions/${kind}/build`);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        ...(authorization ? { Authorization: authorization } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    // Safe because investor-backend's own error bodies are generic.
    const text = await res.text();
    return new Response(text, {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (isInvestorBackendUrlMissing(err)) {
      return Response.json({ error: 'investor_backend_unavailable' }, { status: 503 });
    }
    return apiError('investor_backend_unreachable', 502, `POST /api/transactions/${kind}/build`, err);
  }
}

export async function loader() {
  return new Response('Method Not Allowed', { status: 405 });
}
