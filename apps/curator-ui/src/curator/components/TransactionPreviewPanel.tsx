import type { PreparedTransactionPreview } from '../../chain/transactionReview';
import SolanaAddressLink from './SolanaAddressLink';

export default function TransactionPreviewPanel({ previews }: { previews: PreparedTransactionPreview[] }) {
  if (!previews.length) return null;

  return (
    <section className='mt-4 grid gap-3 rounded-[10px] border border-[#eeeeee] bg-white p-3'>
      <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
        <div>
          <h3 className='m-0 text-[13px] font-semibold text-[#111111]'>Transaction details</h3>
        </div>
        <span className='rounded-full bg-[#111111] px-3 py-1 text-[12px] font-semibold text-white'>
          {previews.length} transaction{previews.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className='grid gap-2'>
        {previews.map((preview) => (
          <article key={`${preview.index}-${preview.label}`} className='grid gap-3 rounded-[10px] border border-[#eeeeee] bg-[#fbfbfb] p-3'>
            <div className='flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between'>
              <div className='min-w-0'>
                <strong className='block text-[13px] font-semibold text-[#111111]'>
                  {preview.index + 1}. {preview.label}
                </strong>
              </div>
            </div>

            <div className='flex flex-wrap gap-2 text-[11px] font-semibold text-[#555555]'>
              <span className='rounded-full bg-[#eeeeee] px-2 py-1'>{preview.instructionCount} ix</span>
              <span className='rounded-full bg-[#eeeeee] px-2 py-1'>
                {preview.requiredSigners} signing wallet{preview.requiredSigners === 1 ? '' : 's'}
              </span>
              <span className='rounded-full bg-[#eeeeee] px-2 py-1'>{preview.writableAccounts} writable</span>
            </div>

            <div className='grid gap-1'>
              {preview.instructions.map((instruction) => (
                <div key={`${preview.index}-${instruction.index}`} className='grid gap-2 rounded-[8px] bg-white px-3 py-2 text-[12px] text-[#555555]'>
                  <div className='grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center'>
                    <span className='min-w-0 truncate font-mono text-[#111111]'>{instruction.instruction}</span>
                    <span className='flex flex-wrap items-center gap-2 sm:justify-end'>
                      <span className='rounded-full bg-[#eeeeee] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em]'>{instruction.source}</span>
                      <span>{instruction.accounts} accounts</span>
                      <span>{instruction.writable} writable</span>
                    </span>
                  </div>

                  {instruction.details.length ? (
                    <div className='grid gap-1 rounded-[8px] border border-[#eeeeee] bg-[#fbfbfb] p-2'>
                      {instruction.details.map((detail) => (
                        <p key={detail} className='m-0 text-[12px] leading-4 text-[#555555]'>
                          {detail}
                        </p>
                      ))}
                    </div>
                  ) : null}

                  {instruction.source === 'RBAC IDL' || instruction.source === 'Vault IDL' ? (
                    <div className='grid gap-1'>
                      {instruction.accountDetails.map((account) => (
                        <div
                          key={`${instruction.index}-${account.index}`}
                          className='grid gap-1 rounded-[7px] border border-[#f0f0f0] px-2 py-1.5 sm:grid-cols-[minmax(0,126px)_minmax(0,1fr)_auto] sm:items-center'
                        >
                          <span className='min-w-0 truncate font-mono text-[11px] font-semibold text-[#111111]' title={account.name}>
                            {account.name}
                          </span>
                          <SolanaAddressLink
                            address={account.address}
                            className='min-w-0 truncate font-mono text-[11px] text-[#777777]'
                            title={account.address}
                          >
                            {`${account.address.slice(0, 8)}...${account.address.slice(-8)}`}
                          </SolanaAddressLink>
                          <span className='flex flex-wrap gap-1 sm:justify-end'>
                            {account.signer ? (
                              <span className='rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-700'>signer</span>
                            ) : null}
                            {account.writable ? (
                              <span className='rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700'>write</span>
                            ) : null}
                            {!account.signer && !account.writable ? (
                              <span className='rounded-full bg-[#eeeeee] px-2 py-0.5 text-[10px] font-semibold text-[#555555]'>read</span>
                            ) : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
