import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface MarketingSlide {
  id: string;
  imageUrl?: string;
  imageAlt?: string;
  /** Optional caption overlay. */
  caption?: string;
}

export interface InlineMarketingBannerProps {
  slides?: MarketingSlide[];
  className?: string;
  /** Height of the banner in px (Figma uses ~200). */
  height?: number;
}

export function InlineMarketingBanner({ slides = [{ id: '1' }], className, height = 200 }: InlineMarketingBannerProps) {
  const [active, setActive] = useState(0);
  const slide = slides[active] ?? slides[0];

  return (
    <section className={cn('w-full rounded-xl overflow-hidden relative', 'bg-surface-sublabel', className)} style={{ height }} aria-label='Featured content'>
      {slide?.imageUrl ? (
        <img src={slide.imageUrl} alt={slide.imageAlt ?? ''} className='absolute inset-0 w-full h-full object-cover' />
      ) : (
        <div className='absolute inset-0 flex items-center justify-center'>
          <ImageIcon className='w-10 h-10 text-text-tertiary' aria-hidden='true' />
        </div>
      )}

      {slide?.caption ? (
        <div className='absolute bottom-0 left-0 right-0 px-6 py-4 bg-gradient-to-t from-black/60 to-transparent'>
          <p className='font-display font-medium text-label-md text-white'>{slide.caption}</p>
        </div>
      ) : null}

      {slides.length > 1 ? (
        <div role='tablist' aria-label='Banner pagination' className='absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5'>
          {slides.map((s, i) => (
            <button
              key={s.id}
              type='button'
              role='tab'
              aria-selected={i === active}
              aria-label={`Slide ${i + 1}`}
              onClick={() => setActive(i)}
              className={cn('w-1.5 h-1.5 rounded-full transition-colors', i === active ? 'bg-white' : 'bg-white/40 hover:bg-white/70')}
            />
          ))}
        </div>
      ) : (
        <div className='absolute bottom-3 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-white/40' />
      )}
    </section>
  );
}
