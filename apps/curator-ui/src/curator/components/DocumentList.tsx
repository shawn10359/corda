import { FileCheck2, PenLine, UploadCloud } from 'lucide-react';
import { Form, useNavigation } from 'react-router';

import { Button } from '@/components/ui/button';
import type { InvestorState } from '../../app/types';
import StatusPill from './StatusPill';

export default function DocumentList({ investor }: { investor: InvestorState }) {
  const navigation = useNavigation();

  return (
    <section className='rounded-lg border border-slate-200 bg-white p-4 shadow-[0_18px_50px_rgba(15,23,42,0.10)]'>
      <div className='mb-3 flex items-start justify-between gap-3'>
        <div>
          <p className='mb-1 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500'>Records</p>
          <h2 className='m-0 text-lg font-extrabold leading-tight text-slate-950'>Documents</h2>
        </div>
      </div>
      <div className='grid gap-2'>
        {investor.documents.map((document) => (
          <article
            key={document.id}
            className='grid min-h-14 grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3'
          >
            <FileCheck2 size={18} aria-hidden='true' className='text-slate-600' />
            <div>
              <strong className='block text-sm text-slate-950'>{document.name}</strong>
              <StatusPill status={document.status} />
            </div>
            {document.status === 'signed' ? null : (
              <Form method='post'>
                <input type='hidden' name='_intent' value={document.status === 'requested' ? 'upload-document' : 'sign-document'} />
                <input type='hidden' name='documentId' value={document.id} />
                <Button
                  variant='secondary'
                  size='icon'
                  type='submit'
                  disabled={navigation.state !== 'idle'}
                  aria-label={`${document.status === 'requested' ? 'Upload' : 'Sign'} ${document.name}`}
                >
                  {document.status === 'requested' ? <UploadCloud size={16} aria-hidden='true' /> : <PenLine size={16} aria-hidden='true' />}
                </Button>
              </Form>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
