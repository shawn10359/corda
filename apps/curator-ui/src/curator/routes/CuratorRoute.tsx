import { useActionData, useLoaderData } from 'react-router';

import type { CuratorLoaderData, RouteActionResult } from '../../app/types';
import ActionResultBanner from '../components/ActionResultBanner';
import CuratorFooter from '../components/CuratorFooter';
import OverviewDashboard from '../components/OverviewDashboard';
import CuratorWorkspace from '../layout/CuratorWorkspace';

export default function CuratorRoute() {
  const { curator, fund } = useLoaderData() as CuratorLoaderData;
  const actionResult = useActionData() as RouteActionResult | undefined;

  return (
    <CuratorWorkspace
      section='Overview'
      title='Overview'
      description='Monitor vault health, primary queues, NAV, and settlement workflows.'
      showPageHeader={false}
    >
      <div className='grid gap-4'>
        <ActionResultBanner result={actionResult} />
        <OverviewDashboard curator={curator} fund={fund} />
        <CuratorFooter />
      </div>
    </CuratorWorkspace>
  );
}
