import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    return el.getClientRects().length > 0;
  });
}

export interface UseModalFocusOptions {
  /** Whether the trap & Escape handler are currently active (pause when a nested modal opens). */
  active?: boolean;
  /** Called when user presses Escape while trap is active. */
  onEscape?: () => void;
}

/**
 * Accessible modal focus management:
 * - Saves opener element when `open` becomes true and restores focus when `open` becomes false.
 * - Moves focus into the dialog container on open.
 * - Traps Tab / Shift+Tab within the dialog while `active` is true (defaults to `open`).
 * - Handles Escape key when `onEscape` is provided.
 */
export function useModalFocus<T extends HTMLElement>(
  open: boolean,
  options: UseModalFocusOptions = {},
): RefObject<T | null> {
  const { active = open, onEscape } = options;
  const containerRef = useRef<T | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onEscapeRef = useRef(onEscape);

  useEffect(() => {
    onEscapeRef.current = onEscape;
  }, [onEscape]);

  // Save opener & move initial focus when transitioning closed -> open; restore on open -> closed.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      openerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;

      const raf = window.requestAnimationFrame(() => {
        const container = containerRef.current;
        if (!container) return;
        const focusables = getFocusableElements(container);
        if (focusables.length > 0) {
          focusables[0].focus();
        } else {
          if (!container.hasAttribute('tabindex')) {
            container.setAttribute('tabindex', '-1');
          }
          container.focus();
        }
      });
      return () => window.cancelAnimationFrame(raf);
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) {
        window.requestAnimationFrame(() => {
          opener.focus();
        });
      }
    }
    return undefined;
  }, [open]);

  // Restore focus on unmount if modal unmounts while open.
  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const opener = openerRef.current;
        openerRef.current = null;
        if (opener && opener.isConnected) {
          opener.focus();
        }
      }
    };
  }, []);

  // Trap Tab / Shift+Tab and handle Escape while active.
  useEffect(() => {
    if (!open || !active) return undefined;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (onEscapeRef.current) {
          onEscapeRef.current();
        }
        return;
      }

      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement;

      if (event.shiftKey) {
        if (current === first || !container.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (current === last || !container.contains(current)) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, active]);

  return containerRef;
}
