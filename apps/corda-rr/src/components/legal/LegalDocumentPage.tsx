import type { MouseEvent, ReactNode } from 'react';
import { ArrowDownToLine, ArrowLeft } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Navbar } from '@/components/layout/Navbar';
import { FooterBar } from '@/components/ui/FooterBar';

export interface LegalDocumentPageProps {
  title: string;
  content: string;
  downloadHref: string;
  /** Entity that issued the document. Shown above the title. */
  issuer?: string;
  /** Rendered after the document text. */
  children?: ReactNode;
}

const SMOOTH_SCROLL_FALLBACK_MS = 1500;

/**
 * Make the next viewport scroll smooth, then go back to instant scrolling.
 *
 * <ScrollRestoration> calls `scrollIntoView()`, which follows the root's
 * `scroll-behavior`. A global `scroll-behavior: smooth` would also animate the
 * router's scroll-to-top on every page change, so turn it on only for the
 * section jump. `scrollend` is not in every browser and does not fire if the
 * page does not move, so a timeout also resets it.
 */
function enableSmoothScrollOnce() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const root = document.documentElement;
  root.style.scrollBehavior = 'smooth';
  const reset = () => {
    window.removeEventListener('scrollend', reset);
    window.clearTimeout(timeout);
    root.style.scrollBehavior = '';
  };
  window.addEventListener('scrollend', reset);
  const timeout = window.setTimeout(reset, SMOOTH_SCROLL_FALLBACK_MS);
}

export function LegalDocumentPage({ title, content, downloadHref, issuer = 'Corda Foundation', children }: LegalDocumentPageProps) {
  const navigate = useNavigate();

  // The document's table of contents uses plain `#section` links. Left to the
  // browser, a fragment click fires a POP with the same location key as the
  // page load, so <ScrollRestoration> restores the saved position and undoes
  // the jump. Route the click through the router instead: the PUSH gets a new
  // key and <ScrollRestoration> scrolls to the element with that id.
  const handleContentClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    const anchor = (event.target as Element).closest('a');
    const hash = anchor?.getAttribute('href');
    if (!hash?.startsWith('#') || hash.length < 2) return;
    event.preventDefault();
    enableSmoothScrollOnce();
    navigate({ hash });
  };

  return (
    <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base flex flex-col'>
      <Navbar />
      <main className='flex-1 px-6 py-12 md:px-10 md:py-16'>
        <article className='max-w-[920px] mx-auto'>
          <Link
            to='/vault'
            className='inline-flex items-center gap-2 font-display text-label-md text-text-gray dark:text-text-secondary hover:text-brand-orange transition-colors mb-8'
          >
            <ArrowLeft className='w-4 h-4' />
            Back to vault
          </Link>

          <header className='mb-10 pb-8 border-b border-border-subtle dark:border-lines-base'>
            <div className='flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between'>
              <div>
                <p className='font-display font-medium text-label-md uppercase tracking-[0.12em] text-brand-orange mb-3'>R3 SPC</p>
                <h1 className='font-display font-medium text-[40px] leading-tight text-text-black dark:text-text-primary md:text-[52px]'>{title}</h1>
              </div>
              <a
                href={downloadHref}
                className='inline-flex w-fit items-center gap-2 rounded-md border border-border-med px-4 py-2.5 font-display font-medium text-label-md text-text-charcoal transition-colors hover:bg-surface-warm-white dark:border-lines-base dark:text-text-primary dark:hover:bg-surface-sublabel'
              >
                <ArrowDownToLine className='w-4 h-4' />
                Download a copy
              </a>
            </div>
          </header>

          <div className='legal-document' onClick={handleContentClick} dangerouslySetInnerHTML={{ __html: content }} />
          {children}
        </article>
      </main>
      <FooterBar />
    </div>
  );
}
