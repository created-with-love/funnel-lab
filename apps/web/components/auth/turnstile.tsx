'use client';

import { useEffect, useRef, useState } from 'react';

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let script: Promise<TurnstileApi> | null = null;

function loadScript(): Promise<TurnstileApi> {
  script ??= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SCRIPT_URL;
    el.async = true;
    el.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not load')));
    el.onerror = () => {
      script = null;
      reject(new Error('Turnstile did not load'));
    };
    document.head.append(el);
  });
  return script;
}

/**
 * Cloudflare Turnstile, the bot check in front of every way in. Usually invisible: Cloudflare decides from the browser
 * alone and hands over a token; only a suspicious visitor sees a checkbox (`interaction-only`). A token works once, so
 * `take()` hands it over and asks for a fresh one. With no site key (development, tests) it is off: `ready` is true.
 */
export function useTurnstile(siteKey: string | null | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  // Read at send time, not from a click's render: a slow wake-up can outlive a token, and Cloudflare replaces it.
  const tokenRef = useRef<string | null>(null);
  const setToken = (t: string | null) => {
    tokenRef.current = t;
    setTokenState(t);
  };
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!siteKey || !ref.current) return;
    let cancelled = false;
    loadScript()
      .then((turnstile) => {
        if (cancelled || !ref.current) return;
        widget.current = turnstile.render(ref.current, {
          sitekey: siteKey,
          appearance: 'interaction-only',
          callback: (t: string) => {
            setFailed(false);
            setToken(t);
          },
          'expired-callback': () => setToken(null),
          'error-callback': () => {
            setToken(null);
            setFailed(true);
          },
        });
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey]);

  function take(): string | undefined {
    const current = tokenRef.current;
    if (!current) return undefined;
    setToken(null);
    if (widget.current) window.turnstile?.reset(widget.current);
    return current;
  }

  return { ref, enabled: Boolean(siteKey), ready: !siteKey || token !== null, failed, take };
}
