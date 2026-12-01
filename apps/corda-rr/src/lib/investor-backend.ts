import { runtimeEnv } from '@/lib/runtime-env';

function envValue(name: string): string | undefined {
  return runtimeEnv(name);
}

export class InvestorBackendUrlMissingError extends Error {
  constructor() {
    super('INVESTOR_BACKEND_URL is not set');
    this.name = 'InvestorBackendUrlMissingError';
  }
}

export function isInvestorBackendUrlMissing(error: unknown): error is InvestorBackendUrlMissingError {
  return error instanceof InvestorBackendUrlMissingError;
}

export function normalizeBaseUrl(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\/+$/, '');
}

export function joinBaseUrlPath(baseUrl: string | null | undefined, path: string): string {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!normalizedBaseUrl) return normalizedPath;
  return `${normalizedBaseUrl}${normalizedPath}`;
}

export function investorBackendBaseUrl(): string {
  const baseUrl = normalizeBaseUrl(envValue('INVESTOR_BACKEND_URL'));
  if (!baseUrl) throw new InvestorBackendUrlMissingError();
  return baseUrl;
}

export function publicInvestorBackendBaseUrl(): string {
  const runtimeBaseUrl = envValue('PUBLIC_INVESTOR_BACKEND_URL');
  const buildBaseUrl = import.meta.env.PUBLIC_INVESTOR_BACKEND_URL;
  return normalizeBaseUrl(runtimeBaseUrl ?? buildBaseUrl);
}

export function investorBackendEndpoint(path: string): string {
  return joinBaseUrlPath(investorBackendBaseUrl(), path);
}

export function publicInvestorBackendEndpoint(path: string, baseUrl: string | null | undefined): string {
  return joinBaseUrlPath(baseUrl, path);
}
