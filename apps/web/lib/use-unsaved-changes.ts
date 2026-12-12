'use client';

import { useEffect } from 'react';

export const LEAVE_MESSAGE = 'You have unsaved changes. Leave this page and lose them?';

/**
 * While `dirty`: the browser asks before closing, reloading or leaving the site (`beforeunload`), and in-app links ask
 * with confirm(). Next.js navigates on <Link> clicks without unloading the page, so `beforeunload` alone would miss the
 * "← Funnels" link and the header. One capture-phase listener on the document sees every link click before Next.js
 * does, so no link needs to know about the guard. Not covered: the browser's back button within the app (Next.js
 * handles popstate itself, before any listener of ours could ask).
 */
/** Whether a mounted editor has unsaved changes: for navigation that is not a link (Sign out). */
let unsaved = false;
/** True when it is fine to navigate away: nothing unsaved, or the user agreed to lose it. */
export const confirmLeave = () => !unsaved || confirm(LEAVE_MESSAGE);

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    unsaved = true;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ''; // older browsers need it set to show the prompt
    };
    const click = (e: MouseEvent) => {
      // Modified clicks open a new tab: this page stays, nothing is lost.
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download')) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin) return; // a full page load: beforeunload asks
      if (url.pathname === location.pathname && url.search === location.search) return; // same page (an anchor)
      if (!confirm(LEAVE_MESSAGE)) {
        e.preventDefault();
        e.stopPropagation(); // Next.js's own click handler must not navigate either
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', click, true);
    return () => {
      unsaved = false;
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);
}
