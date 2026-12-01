import type { StorybookConfig } from '@storybook/react-vite';
import path from 'node:path';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  addons: ['@storybook/addon-essentials'],
  staticDirs: ['../public'],
  framework: {
    name: '@storybook/react-vite',
    options: {},
  },
  typescript: {
    reactDocgen: 'react-docgen-typescript',
  },
  viteFinal: async (viteConfig) => {
    viteConfig.resolve = viteConfig.resolve ?? {};
    viteConfig.resolve.alias = {
      ...((viteConfig.resolve.alias as Record<string, string> | undefined) ?? {}),
      '@': path.resolve(__dirname, '../src'),
      '~': path.resolve(__dirname, '../app'),
    };
    // React Router's Vite plugin can't run inside Storybook's builder.
    // Strip it so the rest of vite.config.ts still applies.
    if (Array.isArray(viteConfig.plugins)) {
      viteConfig.plugins = viteConfig.plugins.filter((plugin) => {
        const name = (plugin as { name?: string } | null)?.name ?? '';
        return !name.includes('react-router');
      });
    }
    return viteConfig;
  },
};

export default config;
