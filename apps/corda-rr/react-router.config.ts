import type { Config } from '@react-router/dev/config';
import { vercelPreset } from '@vercel/react-router/vite';

// The Vercel preset rewrites the server build to a hashed dir; the standalone
// Node/Docker server (react-router-serve) needs the default build/server/index.js,
// so DOCKER_BUILD=1 opts out of the preset.
export default {
  ssr: true,
  appDirectory: 'app',
  // Page-route actions return 400 unless Origin matches request.url
  // so every public hostname must be listed here.
  allowedActionOrigins: [
    'app.corda.xyz',
    'app.preprod.mainnet.corda.xyz',
    'app.uat.devnet.corda.xyz',
    'app.demo.devnet.corda.xyz',
    'app.devtest.devnet.corda.xyz',
  ],
  presets: process.env.DOCKER_BUILD ? [] : [vercelPreset()],
  future: {
    v8_middleware: true,
  },
} satisfies Config;
