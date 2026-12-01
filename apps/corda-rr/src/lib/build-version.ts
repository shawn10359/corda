import { runtimeEnv } from '@/lib/runtime-env';

/// The CI build this server was deployed from, e.g. `0.1.239-3befaae` (build number, commit).
export function buildVersion(): string {
  return runtimeEnv('BUILD_VERSION') ?? '0.0.0-dev';
}
