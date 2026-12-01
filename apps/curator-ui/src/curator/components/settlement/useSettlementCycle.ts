import { useEffect, useMemo, useState } from 'react';

import { getCutoffIntervalMinutes, loadPublicCuratorRuntimeConfig } from '../../../chain/contracts/runtime';
import { getSettlementCycle } from './settlementCycle';

export function useSettlementCycle() {
  const [now, setNow] = useState(Date.now);
  const [intervalMinutes, setIntervalMinutes] = useState(getCutoffIntervalMinutes);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      // Cutoffs fall on a minute boundary; switch queues at that boundary,
      // and catch up immediately when returning to a backgrounded tab.
      timer = setTimeout(update, 60_000 - (current % 60_000));
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  useEffect(() => {
    let mounted = true;
    void loadPublicCuratorRuntimeConfig().then(() => {
      if (mounted) setIntervalMinutes(getCutoffIntervalMinutes());
    });
    return () => {
      mounted = false;
    };
  }, []);
  const cycle = useMemo(() => getSettlementCycle(now, intervalMinutes), [now, intervalMinutes]);
  return { now, cycle };
}
