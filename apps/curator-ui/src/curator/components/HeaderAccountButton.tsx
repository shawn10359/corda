import { LogOut } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useSession } from '../../app/auth/SessionContext';
import { LOGOUT_PATH } from '../../app/auth/session';

/**
 * Who is signed in, and how to stop being. The roles are shown because a
 * permission refusal is otherwise hard to explain to the person hitting it —
 * seeing "Viewer" makes a greyed-out action self-explanatory.
 *
 * A plain link rather than a fetch: sign-out ends at Entra, so the browser has to
 * follow the redirect chain itself.
 */
export default function HeaderAccountButton() {
  const session = useSession();
  // Nothing to show, and nowhere to sign out to: /api/auth/logout answers 503
  // where the backend has no Entra config.
  if (!session.ssoEnabled) return null;

  const who = session.displayName ?? session.username ?? 'Signed in';

  return (
    <div className='flex items-center gap-2'>
      <div className='hidden text-right leading-tight sm:block'>
        <p className='m-0 text-[12px] font-semibold text-white'>{who}</p>
        {session.roles.length > 0 && <p className='m-0 text-[11px] font-medium text-white/45'>{session.roles.join(', ')}</p>}
      </div>
      <Button
        asChild
        variant='outline'
        size='sm'
        className='h-8 justify-center rounded-[8px] border-white/55 bg-transparent px-3 text-[12px] font-semibold text-white hover:bg-white hover:text-[#111111]'
      >
        <a href={LOGOUT_PATH}>
          <LogOut size={15} aria-hidden='true' />
          <span className='sr-only sm:not-sr-only'>Sign out</span>
        </a>
      </Button>
    </div>
  );
}
