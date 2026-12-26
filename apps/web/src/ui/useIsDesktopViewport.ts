import { useEffect, useState } from 'react';

const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';

/**
 * Returns `null` during SSR / non-browser environments so `renderToStaticMarkup`
 * preserves both responsive layouts for markup assertions, and returns a live
 * boolean (`true` >= 1024px, `false` < 1024px) in the browser to avoid
 * mounting duplicate desktop + mobile DOM trees simultaneously.
 */
export function useIsDesktopViewport(): boolean | null {
  const [isDesktop, setIsDesktop] = useState<boolean | null>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return null;
    }
    return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
    setIsDesktop(mediaQuery.matches);
    const onChange = (event: MediaQueryListEvent): void => {
      setIsDesktop(event.matches);
    };
    mediaQuery.addEventListener('change', onChange);
    return () => {
      mediaQuery.removeEventListener('change', onChange);
    };
  }, []);

  return isDesktop;
}
