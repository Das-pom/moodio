import { RefObject, useEffect } from 'react';

export function useOutsideClick(
  active: boolean,
  refs: Array<RefObject<HTMLElement>>,
  onOutsideClick: () => void,
): void {
  useEffect(() => {
    if (!active) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const clickedInside = refs.some((ref) => ref.current?.contains(target));
      if (!clickedInside) onOutsideClick();
    };

    const timer = window.setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [active, refs, onOutsideClick]);
}
