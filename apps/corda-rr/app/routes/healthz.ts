/**
 * Probe target for the Kubernetes liveness and readiness checks: 200 as soon as the server can
 * accept a request, with no loader work behind it.
 */
export function loader() {
  return new Response('ok', {
    status: 200,
    headers: { 'content-type': 'text/plain' },
  });
}
