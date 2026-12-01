import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchVtokenNavSeries } from '@/lib/indexer/prices';

const ORIGINAL_URL = process.env.INDEXER_URL;
const MINT = 'vault-mint-pubkey';

afterEach(() => {
  if (ORIGINAL_URL === undefined) delete process.env.INDEXER_URL;
  else process.env.INDEXER_URL = ORIGINAL_URL;
  vi.unstubAllGlobals();
});

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('fetchVtokenNavSeries', () => {
  it("requests the mint's daily NAV and returns it oldest first, scaled", async () => {
    process.env.INDEXER_URL = 'http://indexer.test/';
    const fetchMock = stubFetch(
      Response.json({
        mint: MINT,
        items: [
          {
            date: '2026-10-05',
            price_raw: 1_022_593,
            source_event_type: 'UpdateChainlinkStreamCache',
            timestamp: '2026-10-05T09:43:20Z',
          },
          {
            date: '2026-10-02',
            price_raw: 1_021_891,
            source_event_type: 'UpdateChainlinkStreamCache',
            timestamp: '2026-10-02T16:39:17Z',
          },
        ],
      })
    );

    const series = await fetchVtokenNavSeries(MINT, 6);

    expect(fetchMock.mock.calls[0][0]).toBe(`http://indexer.test/api/vtoken/nav?mint=${MINT}`);
    expect(series).toEqual([
      { timestamp: Date.parse('2026-10-02T16:39:17Z'), price: 1.021891 },
      { timestamp: Date.parse('2026-10-05T09:43:20Z'), price: 1.022593 },
    ]);
  });

  it('returns null when the indexer fails or is not configured', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    stubFetch(new Response('boom', { status: 500 }));
    expect(await fetchVtokenNavSeries(MINT, 6)).toBeNull();

    delete process.env.INDEXER_URL;
    expect(await fetchVtokenNavSeries(MINT, 6)).toBeNull();
  });
});
