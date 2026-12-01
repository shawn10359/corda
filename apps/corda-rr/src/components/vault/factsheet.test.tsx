// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentsTab } from '@/components/vault/DocumentsTab';
import { FactsheetCard } from '@/components/vault/FactsheetCard';

const URL = '/documents/epic-vault-factsheet-2026-10.pdf';

afterEach(() => {
  cleanup();
  delete window.ENV;
  vi.unstubAllEnvs();
});

describe('EPIC Vault Factsheet', () => {
  describe('with a URL configured', () => {
    it('lists the factsheet after the deposit documents, opening and downloading the PDF', () => {
      window.ENV = { PUBLIC_EPIC_FACTSHEET_URL: URL };
      render(<DocumentsTab />);

      const titles = screen.getAllByRole('link').filter((a) => !a.getAttribute('aria-label')?.startsWith('Download'));
      expect(titles.map((a) => a.textContent)).toEqual([
        'Offering Memorandum',
        'Pricing Supplement',
        'Subscription Agreement',
        'Tokenized Loan Note',
        'EPIC Vault Factsheet',
      ]);

      const open = screen.getByRole('link', { name: 'EPIC Vault Factsheet' });
      expect(open.getAttribute('href')).toBe(URL);
      expect(open.getAttribute('target')).toBe('_blank');

      const download = screen.getByRole('link', { name: 'Download EPIC Vault Factsheet' });
      expect(download.getAttribute('href')).toBe(URL);
      expect(download.getAttribute('download')).toBe('EPIC Vault Factsheet.pdf');
    });

    it('shows the factsheet card with a PDF download', () => {
      window.ENV = { PUBLIC_EPIC_FACTSHEET_URL: URL };
      render(<FactsheetCard />);

      expect(screen.getByText('EPIC Vault Factsheet')).toBeTruthy();
      const link = screen.getByRole('link', { name: 'Download EPIC Vault Factsheet (PDF)' });
      expect(link.getAttribute('href')).toBe(URL);
      expect(link.getAttribute('download')).toBe('EPIC Vault Factsheet.pdf');
    });
  });

  describe('with no URL configured', () => {
    it('leaves the factsheet out of the Documents tab', () => {
      vi.stubEnv('PUBLIC_EPIC_FACTSHEET_URL', '');
      const { container } = render(<DocumentsTab />);
      expect(container.textContent).not.toContain('Factsheet');
      expect(screen.getByRole('link', { name: 'Tokenized Loan Note' })).toBeTruthy();
    });

    it('renders no factsheet card', () => {
      vi.stubEnv('PUBLIC_EPIC_FACTSHEET_URL', '');
      const { container } = render(<FactsheetCard />);
      expect(container.innerHTML).toBe('');
    });
  });
});
