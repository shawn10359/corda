import { Links, Meta, Outlet, Scripts, ScrollRestoration, isRouteErrorResponse, redirect, useNavigate, useRouteError, useRouteLoaderData } from 'react-router';
import { useEffect } from 'react';
import * as Sentry from '@sentry/react-router';
import type { Route } from './+types/root';
import { readSessionFromCookies } from '@/lib/session';
import { SessionProvider } from '@/components/providers/SessionProvider';
import { PrivyWalletProvider } from '@/components/providers/PrivyWalletProvider';
import { useNonce } from '@/lib/nonce';
import { NoWalletProvider } from '@/components/providers/NoWalletProvider';
import { ThemeProvider, themeBootstrapScript } from '@/components/providers/ThemeProvider';
import { QueryProvider } from '@/components/providers/QueryProvider';
import { Navbar } from '@/components/layout/Navbar';
import { FooterBar } from '@/components/ui/FooterBar';
import { SplitButton } from '@/components/ui/SplitButton';
import { cookieReaderFromHeader } from '~/lib/cookie-headers';
import { investorBackendEndpoint, publicInvestorBackendBaseUrl } from '@/lib/investor-backend';
import { deriveVaultPda } from '@/lib/chain/pdas';
import { collectRuntimeEnv, serializeRuntimeEnv } from '@/lib/runtime-env';
import { loadCookiebot } from '@/lib/cookie-consent';
import { captureError } from '@/lib/analytics';
import { trackVisualViewport } from '@/lib/visual-viewport';
import { buildUkGatePath } from '@/lib/uk-notice-gate.server';

export const middleware: Route.MiddlewareFunction[] = [
  ({ request }) => {
    const gate = buildUkGatePath(request);
    if (gate) {
      throw redirect(gate);
    }
  },
];

/** The configured vault's PDA, derived server-side (VAULT_ID is a runtime
 *  env, not a baked PUBLIC_* value, so the browser can't derive this). Handed
 *  to the client via publicConfig so the entry gate can match it against the
 *  investor profile's whitelisted vaults. Null when VAULT_ID is unset. */
function activeVaultAddress(): string | null {
  try {
    return deriveVaultPda().toBase58();
  } catch {
    return null;
  }
}

export const meta: Route.MetaFunction = () => [
  { title: 'Corda Protocol – Wall Street Yield on Internet Capital Markets' },
  {
    name: 'description',
    content: "Corda sources, tokenises, and distributes the world's best institutional assets to onchain investors, through a Solana-native experience.",
  },
];

export const links: Route.LinksFunction = () => [
  { rel: 'icon', href: '/favicon.ico', sizes: 'any' },
  { rel: 'icon', href: '/icon.svg', type: 'image/svg+xml' },
  { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
  { rel: 'manifest', href: '/site.webmanifest' },
  // Tailwind builds /public/styles.css via the `dev:css` and `build:css`
  // scripts. CSS is not imported through Vite — the browser refreshes to
  // pick up rebuilds. The version (a hash of the build, see vite.config.ts)
  // stops Cloudflare serving a previous deploy's CSS.
  { rel: 'stylesheet', href: `/styles.css?v=${__STYLES_VERSION__}` },
  { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
  {
    rel: 'preconnect',
    href: 'https://fonts.gstatic.com',
    crossOrigin: 'anonymous',
  },
  {
    rel: 'stylesheet',
    href: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&display=swap',
  },
];

type BackendPublicConfig = {
  privy?: {
    enabled?: boolean;
    appId?: string | null;
  };
};

function isProductionRuntime(): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  return import.meta.env.PROD;
}

function publicPrivyAppId(): string {
  const runtimeAppId = typeof process !== 'undefined' ? process.env?.PUBLIC_PRIVY_APP_ID : undefined;
  return (runtimeAppId ?? import.meta.env.PUBLIC_PRIVY_APP_ID ?? '').trim();
}

async function fetchBackendPublicConfig(): Promise<BackendPublicConfig | null> {
  try {
    const configUrl = investorBackendEndpoint('/v1/config');
    const res = await fetch(configUrl, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`GET ${configUrl} returned ${res.status}`);
    }
    return (await res.json()) as BackendPublicConfig;
  } catch (error) {
    if (isProductionRuntime()) {
      // The cause names INVESTOR_BACKEND_URL, so it goes to the log rather than the thrown message.
      console.error('[root] investor-backend public config failed', error);
      throw new Error('Failed to load investor-backend public config');
    }
    return null;
  }
}

export async function loader({ request }: Route.LoaderArgs) {
  const session = await readSessionFromCookies(cookieReaderFromHeader(request.headers.get('cookie')));
  const configuredPrivyAppId = publicPrivyAppId();
  const backendConfig = configuredPrivyAppId ? null : await fetchBackendPublicConfig();
  const backendPrivyAppId = backendConfig?.privy?.enabled === true ? backendConfig.privy.appId?.trim() : '';
  const privyAppId = configuredPrivyAppId || backendPrivyAppId;
  if (isProductionRuntime() && !privyAppId) {
    throw new Error('No Privy app ID configured. Set PUBLIC_PRIVY_APP_ID or configure investor-backend /v1/config.');
  }
  return {
    session,
    // Deploy-time public config, serialized into window.ENV by Layout so browser
    // code reads it at runtime instead of values frozen into the bundle at build.
    env: collectRuntimeEnv(),
    publicConfig: {
      privyAppId,
      investorBackendUrl: publicInvestorBackendBaseUrl(),
      vaultAddress: activeVaultAddress(),
    },
  };
}

export function Layout({ children }: { children: React.ReactNode }) {
  const nonce = useNonce();
  // window.ENV must be set before the client bundle runs, so inject it in <head>
  // ahead of <Scripts>. Undefined when the root loader threw (error pages), where
  // browser runtime config isn't needed anyway.
  const rootData = useRouteLoaderData<typeof loader>('root');
  return (
    <html lang='en' data-theme='dark'>
      <head>
        <meta charSet='utf-8' />
        <meta name='viewport' content='width=device-width, initial-scale=1' />
        <Meta />
        <Links />
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
        {rootData?.env && (
          <script
            nonce={nonce}
            dangerouslySetInnerHTML={{
              __html: serializeRuntimeEnv(rootData.env),
            }}
          />
        )}
      </head>
      <body>
        {children}
        <ScrollRestoration nonce={nonce} />
        <Scripts nonce={nonce} />
      </body>
    </html>
  );
}

export default function Root({ loaderData }: Route.ComponentProps) {
  // After hydration: the banner adds nodes to <body> that SSR never rendered.
  useEffect(() => loadCookiebot(), []);
  // Keeps Privy's mobile login sheet above the iOS keyboard (see globals.css).
  useEffect(() => trackVisualViewport(), []);

  return (
    <ThemeProvider>
      <QueryProvider>
        <SessionProvider initial={loaderData.session}>
          <PrivyWalletProvider
            appId={loaderData.publicConfig.privyAppId}
            investorBackendUrl={loaderData.publicConfig.investorBackendUrl}
            vaultAddress={loaderData.publicConfig.vaultAddress ?? undefined}
          >
            <NoWalletProvider>
              <Outlet />
            </NoWalletProvider>
          </PrivyWalletProvider>
        </SessionProvider>
      </QueryProvider>
    </ThemeProvider>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const navigate = useNavigate();

  useEffect(() => {
    const is404 = isRouteErrorResponse(error) && error.status === 404;
    if (!is404) {
      Sentry.captureException(error);
      captureError(error);
    }
    if (!import.meta.env.PROD) {
      console.error('[route-error]', error);
    }
  }, [error]);

  // The ErrorBoundary renders outside <Root>'s ThemeProvider, but Navbar
  // (via ModeToggle) calls useTheme — wrap so the error page itself can't
  // crash on a missing provider and mask the real error.
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <ThemeProvider>
        <div className='min-h-screen bg-surface-warm-white flex flex-col'>
          <Navbar />
          <main className='flex-1 flex flex-col items-center justify-center px-8 py-24'>
            <h1 className='font-display font-bold text-[120px] leading-none text-text-black tracking-tight'>404</h1>
            <h2 className='font-display font-bold text-2xl text-text-black mt-6'>Page Not Found</h2>
            <p className='font-display text-base text-text-gray text-center leading-normal max-w-[460px] mt-3'>
              The page you&apos;re looking for doesn&apos;t exist or has been moved. Check the URL or navigate back to the home page.
            </p>
            <div className='mt-10'>
              <SplitButton label='Back to Home' onClick={() => navigate('/vault')} />
            </div>
          </main>
          <FooterBar />
        </div>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <div className='min-h-screen bg-surface-warm-white flex flex-col'>
        <Navbar />
        <main className='flex-1 flex flex-col items-center justify-center px-8 py-24'>
          <h1 className='font-display font-bold text-[64px] leading-none text-text-black tracking-tight'>Something went wrong</h1>
          <p className='font-display text-base text-text-gray text-center leading-normal max-w-[460px] mt-6'>
            We hit an unexpected error. Your funds and balance are safe - no transactions are processed by this page. Try again, or contact support if the
            problem persists.
          </p>
          <div className='mt-10 flex gap-3'>
            <SplitButton label='Back to Home' variant='outlined' onClick={() => navigate('/vault')} />
            <SplitButton label='Try Again' onClick={() => navigate(0)} />
          </div>
        </main>
        <FooterBar />
      </div>
    </ThemeProvider>
  );
}
