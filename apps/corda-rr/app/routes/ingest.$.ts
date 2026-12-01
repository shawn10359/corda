import type { Route } from './+types/ingest.$';
import { proxyToPostHog } from '@/lib/analytics-proxy.server';

export function loader({ request, params }: Route.LoaderArgs) {
  return proxyToPostHog(request, params['*'] ?? '');
}

export function action({ request, params }: Route.ActionArgs) {
  return proxyToPostHog(request, params['*'] ?? '');
}
