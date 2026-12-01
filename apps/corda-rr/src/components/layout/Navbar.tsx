import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Bell, Mail, Menu, Unplug } from 'lucide-react';
import { cn, pickFirstDefined } from '@/lib/utils';
import { truncateAddress } from '@/lib/format';
import { SplitButton } from '@/components/ui/SplitButton';
import { ModeToggle } from '@/components/ui/ModeToggle';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { NotificationsPanel, type NotificationItem } from '@/components/layout/NotificationsPanel';
import { RightPanel } from '@/components/layout/RightPanel';
import { useNoWallet } from '@/components/providers/NoWalletProvider';
import { useVault } from '@/components/providers/VaultProvider';

export interface NavbarProps {
  walletAddress?: string;
  email?: string | null;
  onChangeEmail?: () => void;
  onDisconnect?: () => void;
  className?: string;
  notifications?: NotificationItem[];
}

export function Navbar(props: NavbarProps) {
  const [notifOpen, setNotifOpen] = useState(false);
  const [burgerMenuOpen, setBurgerMenuOpen] = useState(false);
  const closeBurgerMenu = () => setBurgerMenuOpen(false);

  return (
    <nav className={cn('bg-surface-warm-white dark:bg-surface-base', 'border-b border-border-subtle dark:border-lines-base', 'w-full h-16', props.className)}>
      <div className='max-w-[1440px] mx-auto px-10 h-full flex items-center justify-between'>
        <Link to='/' className='shrink-0'>
          <img src='/icons/corda-logo.svg' alt='Corda' width={69} height={16} className='dark:invert' />
        </Link>
        <div className='hidden sm:flex'>
          <NavbarLinks />
        </div>
        <div>
          <div className='hidden sm:flex'>
            <div className='flex items-center gap-2'>
              <NotificationsButton onClick={() => setNotifOpen(true)} />
              <ModeToggle />
              <WalletButton {...props} dropdownAlign='end' />
            </div>
          </div>
          <div className='flex flex-row gap-2 sm:hidden'>
            <NotificationsButton onClick={() => setNotifOpen(true)} />
            <BurgerButton onClick={() => setBurgerMenuOpen(true)} />
          </div>
        </div>
      </div>
      <BurgerPanel open={burgerMenuOpen} onOpenChange={setBurgerMenuOpen} closeBurgerMenu={closeBurgerMenu} walletButtonProps={props} />
      <NotificationsPanel open={notifOpen} onOpenChange={setNotifOpen} notifications={props.notifications ?? []} />
    </nav>
  );
}

function NavbarLinks({ vertical = false, onNavigate }: { vertical?: boolean; onNavigate?: () => void }) {
  const pathname = useLocation().pathname;
  const { vtokenName } = useVault();
  const navItems = [
    { label: `${vtokenName} Vault`, href: '/vault' },
    { label: 'Portfolio', href: '/portfolio' },
  ];
  return (
    <div className={cn('flex gap-1', vertical ? 'flex-col items-stretch' : 'items-center')}>
      {navItems.map((item) => {
        const isActive = pathname?.startsWith(item.href);
        return (
          <Link
            key={item.href}
            to={item.href}
            onClick={onNavigate}
            className={cn(
              'font-display text-label-md rounded-round px-4 py-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/30',
              isActive
                ? 'bg-text-black/[0.06] text-text-black dark:bg-control-surface-inverse dark:text-text-primary'
                : 'text-text-gray hover:text-text-black dark:text-text-secondary dark:hover:text-text-primary'
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </div>
  );
}

type WalletButtonProps = Omit<NavbarProps, 'className' | 'notifications'> & {
  onWalletButtonPress?: () => void;
  dropdownAlign: 'center' | 'end';
};

function WalletButton(props: WalletButtonProps) {
  const { displayAddress, displayEmail, changeEmail, connecting, canConnect, handleConnect, handleDisconnect } = useWalletButtonPropsWithBackup(props);
  return displayAddress ? (
    <WalletPill
      walletAddress={displayAddress}
      email={displayEmail}
      onChangeEmail={changeEmail}
      onDisconnect={handleDisconnect}
      dropdownAlign={props.dropdownAlign}
    />
  ) : (
    <SplitButton
      label={connecting ? 'Connecting…' : 'Connect Wallet'}
      variant='solid'
      size='small'
      onClick={handleConnect}
      disabled={!canConnect || connecting}
    />
  );
}

function useWalletButtonPropsWithBackup(props: WalletButtonProps) {
  const wallet = useOptionalWallet();
  const noWallet = useNoWallet();
  const address = pickFirstDefined(props.walletAddress, wallet?.publicKey);
  const displayAddress = address ? truncateAddress(address) : null;
  const displayEmail = pickFirstDefined(props.email, wallet?.email);
  const changeEmailHandler = pickFirstDefined(props.onChangeEmail, wallet?.changeEmail);
  const changeEmail = changeEmailHandler
    ? () => {
        props.onWalletButtonPress?.();
        changeEmailHandler();
      }
    : undefined;
  const connecting = wallet?.connecting ?? false;
  const canConnect = wallet?.kycApproved ?? false;
  const handleConnect = () => {
    props.onWalletButtonPress?.();
    void wallet?.connect().catch((error: unknown) => {
      console.warn('[navbar] wallet connect failed', error);
      noWallet?.open();
    });
  };
  const handleDisconnect = () => {
    props.onWalletButtonPress?.();
    const onDisconnect = pickFirstDefined(props.onDisconnect, wallet?.disconnect);
    onDisconnect?.();
  };
  return {
    displayAddress,
    displayEmail,
    changeEmail,
    connecting,
    canConnect,
    handleConnect,
    handleDisconnect,
  };
}

function NotificationsButton({ onClick }: { onClick?: () => void }) {
  return (
    <button
      type='button'
      onClick={onClick}
      aria-label='Notifications'
      className={cn(
        'inline-flex items-center justify-center w-9 h-9 rounded-round',
        'border border-border-subtle dark:border-lines-base',
        'text-text-gray hover:text-text-black',
        'dark:text-text-secondary dark:hover:text-text-primary',
        'transition-colors'
      )}
    >
      <Bell className='w-4 h-4' />
    </button>
  );
}

function BurgerPanel({
  open,
  onOpenChange,
  closeBurgerMenu,
  walletButtonProps,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  closeBurgerMenu: () => void;
  walletButtonProps: Omit<WalletButtonProps, 'dropdownAlign'>;
}) {
  return (
    <RightPanel
      open={open}
      onOpenChange={onOpenChange}
      title='Menu'
      className='w-[320px] bg-surface-warm-white dark:bg-surface-base'
      headerClassName='h-16 py-0 border-b border-border-subtle dark:border-lines-base'
    >
      <div className='flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-6'>
        <NavbarLinks vertical onNavigate={closeBurgerMenu} />
        <div className='flex flex-col gap-6 items-center mt-10'>
          <div className='flex items-center gap-2'>
            <ModeToggle />
          </div>
          <WalletButton {...walletButtonProps} onWalletButtonPress={closeBurgerMenu} dropdownAlign='center' />
        </div>
      </div>
    </RightPanel>
  );
}

function BurgerButton({ onClick }: { onClick?: () => void }) {
  return (
    <button
      type='button'
      onClick={onClick}
      aria-label='Open menu'
      className={cn(
        'inline-flex items-center justify-center w-9 h-9 rounded-round',
        'border border-border-subtle dark:border-lines-base',
        'text-text-gray hover:text-text-black',
        'dark:text-text-secondary dark:hover:text-text-primary',
        'transition-colors'
      )}
    >
      <Menu className='w-4 h-4' />
    </button>
  );
}

function WalletPill({
  walletAddress,
  email,
  onChangeEmail,
  onDisconnect,
  dropdownAlign,
}: {
  walletAddress: string;
  email?: string | null;
  onChangeEmail?: () => void;
  onDisconnect?: () => void;
  dropdownAlign: 'end' | 'center';
}) {
  const itemClassName = cn(
    'flex items-center gap-2 px-3 h-10 w-full font-display font-medium text-fg-12',
    'text-text-dark-gray dark:text-text-secondary cursor-pointer outline-none',
    'hover:bg-surface-warm-white data-[highlighted]:bg-surface-warm-white',
    'dark:hover:bg-surface-sublabel dark:data-[highlighted]:bg-surface-sublabel'
  );
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className={cn(
          'flex items-center gap-2 h-9 px-3.5 rounded-md cursor-pointer outline-none transition-colors',
          'bg-white border border-border-subtle hover:border-text-light-gray',
          'dark:bg-surface-popup dark:border-lines-base dark:hover:border-text-tertiary',
          'focus-visible:ring-2 focus-visible:ring-brand-orange/30'
        )}
      >
        <span className='w-2 h-2 rounded-full bg-status-success' />
        <span className='font-mono text-fg-12 text-text-dark-gray dark:text-text-secondary'>{walletAddress}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={dropdownAlign}
          sideOffset={8}
          collisionPadding={16}
          className={cn(
            'w-[240px] rounded-md py-1 z-50 overflow-hidden shadow-modal',
            'bg-white border border-border-subtle',
            'dark:bg-surface-popup dark:border-lines-base'
          )}
        >
          {email ? (
            <>
              <DropdownMenu.Label className='block px-3 pt-2 pb-1 font-display text-fg-12 text-text-gray dark:text-text-tertiary truncate'>
                {email}
              </DropdownMenu.Label>
              <DropdownMenu.Item onSelect={() => onChangeEmail?.()} className={itemClassName}>
                <Mail className='w-3.5 h-3.5 shrink-0' />
                Change email
              </DropdownMenu.Item>
              <DropdownMenu.Separator className='h-px bg-border-subtle dark:bg-lines-base' />
            </>
          ) : null}
          <DropdownMenu.Item onSelect={() => onDisconnect?.()} className={itemClassName}>
            <Unplug className='w-3.5 h-3.5 shrink-0' />
            Disconnect wallet
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
