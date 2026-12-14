'use client';

import { useEffect } from 'react';
import { ensureAwake, useServerWake } from '@/lib/server-wake';

/** Shown on admin pages while the sleeping demo API boots, so a slow first request does not look like a hang. */
export function ServerWakeNotice() {
  const { status, seconds } = useServerWake();
  useEffect(() => {
    void ensureAwake();
  }, []);

  if (status === 'waking') {
    return (
      <div className="notice wake-notice" role="status" aria-live="polite">
        <b>Waking up the server… {seconds} s</b>
        <br />
        This demo runs on free hosting that puts the API to sleep after 15 minutes without visitors. Starting it again
        usually takes 30–60 seconds. Anything you click now goes through as soon as it is up.
      </div>
    );
  }
  if (status === 'down') {
    return (
      <div className="notice wake-notice" role="alert">
        <b>The server has not started after 3 minutes.</b> The hosting may be having trouble.{' '}
        <button type="button" className="link-button" onClick={() => void ensureAwake()}>Try again</button>
      </div>
    );
  }
  return null;
}
