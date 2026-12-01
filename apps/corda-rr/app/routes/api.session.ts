import type { Route } from './+types/api.session';
import { readSessionFromCookies } from '@/lib/session';
import { cookieReaderFromHeader } from '~/lib/cookie-headers';

export async function loader({ request }: Route.LoaderArgs) {
  const session = await readSessionFromCookies(cookieReaderFromHeader(request.headers.get('cookie')));
  return Response.json(session);
}
