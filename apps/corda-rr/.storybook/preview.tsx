import type { Preview } from '@storybook/react';
import { MemoryRouter } from 'react-router';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import type { Theme } from '@/components/providers/ThemeProvider';
import { QueryProvider } from '@/components/providers/QueryProvider';
import '../public/styles.css';

const preview: Preview = {
  parameters: {
    controls: {
      matchers: { color: /(background|color)$/i, date: /Date$/i },
    },
    backgrounds: { disable: true },
    layout: 'padded',
  },
  globalTypes: {
    theme: {
      description: 'App theme',
      defaultValue: 'dark',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  decorators: [
    (Story, context) => {
      const theme = (context.globals.theme as Theme) ?? 'dark';
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-theme', theme);
      }
      return (
        <MemoryRouter initialEntries={['/vault']}>
          <ThemeProvider>
            <QueryProvider>
              <Story />
            </QueryProvider>
          </ThemeProvider>
        </MemoryRouter>
      );
    },
  ],
};

export default preview;
