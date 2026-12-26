import { useEffect, useRef } from 'react';

import { registerEventElement, unregisterEventElement } from '@/lib/keyboard-utils';

import type { Event } from '@calley/shared';

/** Ref for the button showing an event, letting Shift+Enter pick up the focused one. */
export function useEventElement(event: Event) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    registerEventElement(el, event);
    return () => unregisterEventElement(el);
  }, [event]);
  return ref;
}
