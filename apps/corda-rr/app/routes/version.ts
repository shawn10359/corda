import { buildVersion } from '@/lib/build-version';

export function loader() {
  return Response.json({ service: 'corda-rr', version: buildVersion() }, { headers: { 'cache-control': 'no-store' } });
}
