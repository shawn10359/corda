import { CircleDollarSign, ShieldCheck, Timer, WalletCards } from 'lucide-react';
import { useActionData, useLoaderData } from 'react-router';

import { toToken, toUsd } from '../../app/productData';
import type { InvestorLoaderData, RouteActionResult } from '../../app/types';
import ActionResultBanner from '../components/ActionResultBanner';
import DocumentList from '../components/DocumentList';
import FundHero from '../components/FundHero';
import MetricCard from '../components/MetricCard';
import NavSparkline from '../components/NavSparkline';
import OrderTable from '../components/OrderTable';
import TradeTicket from '../components/TradeTicket';

export default function InvestorRoute() {
  const { fund, investor, session } = useLoaderData() as InvestorLoaderData;
  const actionResult = useActionData() as RouteActionResult | undefined;

  return (
    <div className='grid gap-4'>
      <ActionResultBanner result={actionResult} />
      <FundHero fund={fund} />

      <div className='grid gap-2 sm:grid-cols-2 2xl:grid-cols-4'>
        <MetricCard icon={CircleDollarSign} label='USD balance' value={toUsd(investor.balances.usdc)} detail='Privy-linked wallet' />
        <MetricCard
          icon={WalletCards}
          label={`${fund.ticker} token balance`}
          value={toToken(investor.balances.vtokens)}
          detail={toUsd(investor.balances.valueUsd)}
          tone='green'
        />
        <MetricCard
          icon={Timer}
          label='Pending subscribe'
          value={toUsd(investor.balances.pendingSubscriptions)}
          detail='Awaiting curator review'
          tone='orange'
        />
        <MetricCard icon={ShieldCheck} label='Wallet' value={session.walletAddress} detail={session.privyUserId} tone='blue' />
      </div>

      <NavSparkline investor={investor} />

      <div className='grid gap-4 lg:grid-cols-2'>
        <TradeTicket
          title='Subscribe'
          intent='submit-subscription'
          amountName='amount'
          asset={`${fund.stablecoinTicker} to ${fund.ticker} token`}
          submitLabel='Submit subscription'
          estimate={`NAV ${fund.nav === null ? '—' : `$${fund.nav.toFixed(4)}`} / gateway attestation`}
          direction='in'
        />
        <TradeTicket
          title='Redeem'
          intent='submit-redemption'
          amountName='amount'
          asset={`${fund.ticker} token to ${fund.stablecoinTicker}`}
          submitLabel='Request redemption'
          estimate={`${fund.redemptionCutoff} batch window`}
          direction='out'
        />
      </div>

      <div className='grid items-start gap-4 lg:grid-cols-[1.45fr_0.8fr]'>
        <OrderTable orders={investor.orders} />
        <DocumentList investor={investor} />
      </div>
    </div>
  );
}
