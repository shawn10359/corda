import { Buffer as NodeBuffer } from 'buffer';

declare global {
  interface Window {
    Buffer: typeof NodeBuffer;
  }
}

window.Buffer = NodeBuffer;
(globalThis as typeof globalThis & { Buffer: typeof NodeBuffer }).Buffer = NodeBuffer;
