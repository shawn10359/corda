export interface PublicPrivyRuntimeConfig {
  appId: string;
  clientId: string;
  source: 'backend' | 'public-env' | 'vite';
}

const envValue = (name: string) => {
  const env = import.meta.env as Record<string, string | undefined>;
  return (env[name] ?? '').trim();
};

const cleanConfigValue = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

// Privy treats the app ID and client ID as different identifiers. Some local
// setups only provide the app ID; never send a duplicated app ID as a client
// ID because the Privy API rejects it as an invalid app client ID.
const cleanPrivyClientId = (appId: string, clientId: unknown) => {
  const cleaned = cleanConfigValue(clientId);
  return cleaned && cleaned !== appId ? cleaned : '';
};

const buildTimePrivyConfig = (): PublicPrivyRuntimeConfig | null => {
  const publicAppId = envValue('PUBLIC_PRIVY_APP_ID');
  if (publicAppId) {
    return {
      appId: publicAppId,
      clientId: cleanPrivyClientId(publicAppId, envValue('PUBLIC_PRIVY_CLIENT_ID')),
      source: 'public-env',
    };
  }

  const legacyAppId = envValue('VITE_PRIVY_APP_ID');
  if (!legacyAppId) return null;
  return {
    appId: legacyAppId,
    clientId: cleanPrivyClientId(legacyAppId, envValue('VITE_PRIVY_CLIENT_ID')),
    source: 'vite',
  };
};

let privyRuntimeConfig: PublicPrivyRuntimeConfig | null = buildTimePrivyConfig();
let privyRuntimeConfigRequest: Promise<PublicPrivyRuntimeConfig | null> | null = null;

function curatorBackendPath(path: string) {
  return `${envValue('VITE_CURATOR_BACKEND_URL').replace(/\/$/, '')}${path}`;
}

export function getPrivyRuntimeConfig(): PublicPrivyRuntimeConfig | null {
  return privyRuntimeConfig;
}

export function getPrivyAppId(): string {
  return privyRuntimeConfig?.appId ?? '';
}

export function getPrivyClientId(): string {
  return privyRuntimeConfig?.clientId ?? '';
}

export function isPrivyConfigured(): boolean {
  return Boolean(privyRuntimeConfig?.appId);
}

export async function loadPrivyRuntimeConfig(): Promise<PublicPrivyRuntimeConfig | null> {
  if (privyRuntimeConfig?.source === 'public-env') return privyRuntimeConfig;
  if (privyRuntimeConfig?.source === 'backend') return privyRuntimeConfig;
  if (privyRuntimeConfigRequest) return privyRuntimeConfigRequest;

  privyRuntimeConfigRequest = fetch(curatorBackendPath('/api/curator/config'), {
    headers: { Accept: 'application/json' },
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(`Curator config unavailable (${response.status})`);
      const payload = (await response.json()) as Record<string, unknown>;
      const appId = cleanConfigValue(payload.privyAppId);
      if (!appId) return privyRuntimeConfig;

      privyRuntimeConfig = {
        appId,
        clientId: cleanPrivyClientId(appId, payload.privyClientId),
        source: 'backend',
      };
      return privyRuntimeConfig;
    })
    .catch(() => privyRuntimeConfig)
    .finally(() => {
      privyRuntimeConfigRequest = null;
    });

  return privyRuntimeConfigRequest;
}
