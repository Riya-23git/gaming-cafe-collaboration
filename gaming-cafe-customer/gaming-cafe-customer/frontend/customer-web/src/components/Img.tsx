import type { ImgHTMLAttributes } from 'react';
import { srcSetFor } from '../lib/format.js';

/** Responsive image: derives srcset from WebP variants, lazy by default, explicit size to avoid layout shift. */
export function Img({ src, sizes = '100vw', priority, alt, ...rest }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & { src: string; priority?: boolean; alt: string }) {
  const srcSet = srcSetFor(src);
  return (
    <img
      src={src}
      alt={alt}
      {...(srcSet ? { srcSet, sizes } : {})}
      loading={priority ? 'eager' : 'lazy'}
      decoding={priority ? 'sync' : 'async'}
      {...(priority ? { fetchPriority: 'high' as const } : {})}
      {...rest}
    />
  );
}
