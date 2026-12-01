// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VAULT } from '@/lib/mock-data';
import { structureContent } from '@/lib/structure-content.server';
import { StructureTab } from '@/components/vault/StructureTab';

afterEach(cleanup);

describe('StructureTab', () => {
  it('renders the copy it is given', () => {
    const content = structureContent(VAULT, 'named')!;
    const { container } = render(<StructureTab content={content} />);
    expect(screen.getByRole('heading', { name: 'Structure' })).toBeTruthy();
    expect(container.textContent).toContain('Tracks MQAUTOR3 (MerQube), less fees.');
    expect(screen.getByText('Behind the issuer · holders have no rights or interest here')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'How the issuer hedges' })).toBeTruthy();
    for (const role of content.roles) {
      expect(screen.getByText(role.label)).toBeTruthy();
      expect(screen.getByText(role.value)).toBeTruthy();
    }
    expect(screen.queryByText('Hedge provider')).toBeNull();
  });

  it('links every MerQube name to merqube.com in a new tab (PROT-4114)', () => {
    render(<StructureTab content={structureContent(VAULT, 'named')!} />);
    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['MerQube', 'MerQube, Inc.', 'MerQube UK Limited']);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('https://merqube.com/');
      expect(link.getAttribute('target')).toBe('_blank');
    }
  });

  it("shows no bank's name with the generic copy", () => {
    const { container } = render(<StructureTab content={structureContent(VAULT, 'generic')!} />);
    expect(container.textContent).toContain('including from a global bank.');
    expect(container.textContent).not.toMatch(/Morgan|JPM/i);
  });
});
