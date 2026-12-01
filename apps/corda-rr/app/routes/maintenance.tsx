import { useNavigate } from 'react-router';
import { Wrench } from 'lucide-react';
import { Navbar } from '@/components/layout/Navbar';
import { SplitButton } from '@/components/ui/SplitButton';
import { SUPPORT_CONTACT_EMAIL } from '@/lib/legal-config';

export default function MaintenancePage() {
  const navigate = useNavigate();

  return (
    <div className='min-h-screen bg-surface-warm-white flex flex-col'>
      <Navbar />

      <main className='flex-1 flex flex-col items-center justify-center px-6 py-24'>
        <div className='w-[120px] h-[120px] rounded-full bg-brand-orange/10 flex items-center justify-center mb-8'>
          <Wrench className='w-10 h-10 text-brand-orange' />
        </div>

        <h1 className='font-sans text-2xl font-bold text-text-black mb-4 text-center'>Website Under Maintenance</h1>

        <p className='font-sans text-base text-text-gray text-center leading-normal max-w-[420px] mb-6'>
          The Corda Protocol is currently undergoing scheduled maintenance to improve performance and security. We&apos;ll be back shortly.
        </p>

        <p className='font-sans text-sm text-text-light-gray mb-8 text-center'>
          Questions? Contact{' '}
          <a href={`mailto:${SUPPORT_CONTACT_EMAIL}`} className='text-brand-orange underline hover:text-brand-orange-hover transition-colors'>
            {SUPPORT_CONTACT_EMAIL}
          </a>
        </p>

        <SplitButton label='Back to Home' onClick={() => navigate('/vault')} />
      </main>
    </div>
  );
}
