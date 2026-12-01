import { createContext, useContext } from 'react';

/** Undefined in the browser: only the server renders the scripts that carry it. */
export const NonceContext = createContext<string | undefined>(undefined);

export function useNonce(): string | undefined {
  return useContext(NonceContext);
}
