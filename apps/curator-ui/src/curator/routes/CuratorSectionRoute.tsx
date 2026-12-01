import { Navigate, useActionData, useLoaderData, useNavigation, useParams, useSearchParams } from 'react-router';

import { Button } from '@/components/ui/button';
import { useSession } from '../../app/auth/SessionContext';
import { canSeeModule } from '../../app/auth/moduleAccess';
import type { CuratorLoaderData, RouteActionResult } from '../../app/types';
import ActionResultBanner from '../components/ActionResultBanner';
import AdditionalScreensHub from '../components/AdditionalScreensHub';
import InvestorsScreen from '../components/InvestorsScreen';
import RolesScreen from '../components/RolesScreen';
import SpcSettlementScreen from '../components/SpcSettlementScreen';
import VaultConfigScreen from '../components/VaultConfigScreen';
import VaultManagementScreen from '../components/VaultManagementScreen';
import NavPublicationScreen from '../components/NavPublicationScreen';
import CuratorWorkspace from '../layout/CuratorWorkspace';

export default function CuratorSectionRoute() {
  const { curator } = useLoaderData() as CuratorLoaderData;
  const actionResult = useActionData() as RouteActionResult | undefined;
  const { section = 'info' } = useParams();
  const session = useSession();
  const [searchParams] = useSearchParams();
  const navigation = useNavigation();
  const isSubmitting = navigation.state !== 'idle';
  const isInvestorDetail = section === 'investors' && searchParams.has('investor');
  const sectionCopy: Record<string, { section: string; title: string; description: string }> = {
    management: {
      section: 'Treasury management',
      title: 'Treasury management',
      description: 'Manage investor flows, emergency response, asset security, and RBAC administration.',
    },
    config: {
      section: 'Vault',
      title: 'Vault',
      description: 'Review live vault information, metadata, and editable contract configuration.',
    },
    nav: {
      section: 'NAV',
      title: 'NAV',
      description: 'Manage Net Asset Value inputs, oracle sources, and view derived vault metrics',
    },
    settlements: {
      section: 'SPC',
      title: 'Settlements',
      description: 'Review individual requests or prepare the current-cycle settlement batch.',
    },
    investors: {
      section: 'Investors',
      title: 'Investors',
      description: 'Review investor status, subscriptions, redemptions, and wallet eligibility.',
    },
    roles: {
      section: 'Roles',
      title: 'Roles',
      description: 'Read vault authorities, backend signers, and configured permission targets.',
    },
    additional: {
      section: 'Operations',
      title: 'Operational Shortcuts',
      description: 'Jump into treasury management and configuration workflows.',
    },
  };
  const copy = sectionCopy[section] ?? sectionCopy.additional;

  // Keep KYC unavailable to every role while the page is hidden.
  if (section === 'kyc') {
    return <Navigate to='/curator' replace />;
  }

  if (section === 'info' || section === 'fees') {
    return <Navigate to='/curator/config' replace />;
  }

  if (section === 'security' || section === 'transactions') {
    return <Navigate to='/curator/management' replace />;
  }

  if (section === 'queue') {
    return <Navigate to='/curator/management' replace />;
  }

  // The nav hides what the operator cannot use, but the path is still typeable
  // and bookmarkable. The backend refuses the requests either way; this stops
  // the screen rendering rather than showing controls that all fail.
  if (!canSeeModule(session, `/curator/${section}`)) {
    return (
      <CuratorWorkspace section={copy.section} title={copy.title} description={copy.description}>
        <div className='grid gap-2 rounded-[12px] border border-[#E5E5E5] bg-white p-6'>
          <h2 className='text-[16px] font-semibold text-[#111111]'>You do not have access to {copy.title}</h2>
          <p className='text-[14px] text-[#666666]'>Your role does not cover this section. Ask an administrator if you need it.</p>
        </div>
      </CuratorWorkspace>
    );
  }

  return (
    <CuratorWorkspace
      section={copy.section}
      title={copy.title}
      description={copy.description}
      showPageHeader={!isInvestorDetail}
      pageAction={
        section === 'investors' && !isInvestorDetail ? (
          <Button
            variant='outline'
            type='button'
            className='h-10 rounded-[8px] border-[#111111] bg-transparent px-7 text-[14px] font-semibold text-[#111111] hover:bg-white'
          >
            Export
          </Button>
        ) : undefined
      }
    >
      <div className='grid gap-4'>
        <ActionResultBanner result={actionResult} />

        {section === 'management' && <VaultManagementScreen curator={curator} isSubmitting={isSubmitting} />}

        {section === 'config' && <VaultConfigScreen curator={curator} isSubmitting={isSubmitting} />}

        {section === 'nav' && <NavPublicationScreen curator={curator} isSubmitting={isSubmitting} />}

        {section === 'settlements' && <SpcSettlementScreen curator={curator} isSubmitting={isSubmitting} />}

        {section === 'investors' && <InvestorsScreen curator={curator} isSubmitting={isSubmitting} />}

        {section === 'roles' && <RolesScreen curator={curator} isSubmitting={isSubmitting} />}

        {!['management', 'config', 'nav', 'settlements', 'investors', 'roles'].includes(section) && <AdditionalScreensHub />}
      </div>
    </CuratorWorkspace>
  );
}
