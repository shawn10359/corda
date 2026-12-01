import { cloneElement, isValidElement, type ReactNode } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const W = 600;
const H = 280;

// ResponsiveContainer measures its parent, which is always 0×0 in jsdom,
// so nothing inside the chart renders. Replace it with a fixed-size
// stand-in that injects width/height into its child the same way the real
// container does — that's what lets the produced SVG be asserted on.
vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) =>
      isValidElement(children)
        ? cloneElement(children as React.ReactElement, {
            width: W,
            height: H,
          })
        : children,
  };
});

const { Chart } = await import('@/components/ui/Chart');

interface Row {
  date: string;
  amount: number;
}

const rows = (values: number[]): Row[] => values.map((amount, i) => ({ date: `d${i}`, amount }));

function renderChart(values: number[], allowNegative: boolean) {
  return render(
    <div>
      <Chart<Row>
        data={rows(values)}
        dataKey='amount'
        xKey='date'
        tooltipLabel='PnL'
        tooltipValueFormat={(v) => `${v}`}
        gradientId='testFill'
        allowNegative={allowNegative}
      />
    </div>
  );
}

describe('Chart negative-series handling', () => {
  it('splits the fill gradient at the zero crossing', () => {
    // max 6, min -2 → span 8 → zero sits 75% down the filled path.
    const { container } = renderChart([-2, 1, 6], true);
    const stops = Array.from(container.querySelectorAll('#testFill stop')).map((s) => s.getAttribute('offset'));

    expect(stops).toEqual(['0%', '75%', '100%']);
  });

  it('leaves the two-stop gradient alone for an all-positive series', () => {
    const { container } = renderChart([1, 2, 3], true);
    const stops = Array.from(container.querySelectorAll('#testFill stop')).map((s) => s.getAttribute('offset'));

    expect(stops).toEqual(['0%', '100%']);
  });

  it('does not split the gradient when allowNegative is off', () => {
    const { container } = renderChart([-2, 1, 6], false);
    const stops = Array.from(container.querySelectorAll('#testFill stop')).map((s) => s.getAttribute('offset'));

    expect(stops).toEqual(['0%', '100%']);
  });

  it('draws a zero reference line only for a series that crosses zero', () => {
    const crossing = renderChart([-2, 1, 6], true);
    expect(crossing.container.querySelectorAll('.recharts-reference-line').length).toBe(1);
    crossing.unmount();

    const positive = renderChart([1, 2, 3], true);
    expect(positive.container.querySelectorAll('.recharts-reference-line').length).toBe(0);
  });
});

describe('Chart x-axis tick density', () => {
  it("thins tick labels so a long daily series doesn't collide", () => {
    const { container } = renderChart(
      Array.from({ length: 40 }, (_, i) => i),
      false
    );
    const ticks = container.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick');

    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.length).toBeLessThanOrEqual(8);
  });
});
