import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Privacy policy · Funnel Lab' };

/** Plain and short, because the product is: a portfolio demo. Required by Google for "Sign in with Google". */
export default function Privacy() {
  return (
    <main className="container stack" style={{ maxWidth: 720, paddingTop: 64, paddingBottom: 64 }}>
      <Link href="/" className="muted small">← Funnel Lab</Link>
      <h1>Privacy policy</h1>
      <p className="muted small">Last updated: 14 December 2026</p>
      <p>
        Funnel Lab is a demo product, built independently as a personal portfolio project. It is not a commercial service,
        and no real payments are taken. This page says what it stores and why.
      </p>

      <h2>If you sign in</h2>
      <ul>
        <li>
          <b>With Google:</b> we receive only your email address and the fact that Google has verified it (scopes{' '}
          <code>openid</code> and <code>email</code>). No name, photo, contacts, files or other Google data, and no access to
          your Google account afterwards.
        </li>
        <li>We store your email, the workspace created for you and what you build in it (funnels, tests, settings).</li>
        <li>
          A session cookie (<code>fl_session</code>, HttpOnly) keeps you signed in for up to 14 days. A short-lived cookie
          (<code>fl_oauth</code>, 10 minutes) protects the Google sign-in from forgery.
        </li>
      </ul>

      <h2>If you try the demo or a demo funnel</h2>
      <ul>
        <li>Demo workspaces are anonymous and are deleted, with everything in them, after 24 hours.</li>
        <li>
          Funnel pages record anonymous analytics (which steps were viewed and answered) only after you accept them, under a
          random visitor id kept in your browser. Checkout in the demo is a sandbox: any email you type is stored with that
          test order, and no card is charged.
        </li>
      </ul>

      <h2>Bot protection</h2>
      <p>
        The sign-in page uses Cloudflare Turnstile to tell people from bots. Cloudflare processes technical data about your
        browser for this; see{' '}
        <a href="https://www.cloudflare.com/turnstile-privacy-policy/">Cloudflare&apos;s Turnstile privacy addendum</a>.
      </p>

      <h2>Who else sees the data</h2>
      <p>
        Nobody, apart from the hosting providers that run the app (Vercel, Render, Neon) and Cloudflare for the bot check.
        Data is not sold, shared for advertising or used to train models.
      </p>

      <h2>Deleting your data</h2>
      <p>
        To delete your account and everything in it, write to the support email shown on Google&apos;s sign-in screen for
        Funnel Lab. Since this is a demo, the whole database may also be reset at any time.
      </p>
    </main>
  );
}
