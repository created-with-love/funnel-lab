import { ForbiddenException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ENV, type Env } from '../config/env';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Cloudflare Turnstile: the sign-in page gets a token from Cloudflare's widget (usually without any click), and every way
 * in (Google, email link, demo sandbox) sends it along. The token is checked here, server to server, once: Cloudflare
 * rejects a reused one. Off when the keys are not set (development, tests).
 *
 * Fails closed: if Cloudflare cannot be reached, nobody gets in for that minute, rather than every bot.
 */
@Injectable()
export class Turnstile {
  private readonly logger = new Logger('Turnstile');
  private readonly hostname: string;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.hostname = new URL(env.APP_URL).hostname;
  }

  get enabled() {
    return Boolean(this.env.TURNSTILE_SECRET_KEY);
  }

  async check(token: string | undefined, ip: string): Promise<void> {
    const secret = this.env.TURNSTILE_SECRET_KEY;
    if (!secret) return;
    if (!token) throw new ForbiddenException('The bot check has not finished. Wait a second and try again.');
    let result: { success?: boolean; hostname?: string; 'error-codes'?: string[] };
    try {
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body: new URLSearchParams({ secret, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(5_000),
      });
      result = (await res.json()) as typeof result;
    } catch (err) {
      this.logger.error(`Turnstile is unreachable: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Could not run the bot check. Try again in a minute.');
    }
    // The hostname check stops a token solved on someone else's page that embeds our (public) site key.
    if (result.success !== true || result.hostname !== this.hostname) {
      this.logger.warn(`Turnstile rejected a token: ${(result['error-codes'] ?? []).join(', ') || `hostname ${result.hostname}`}`);
      throw new ForbiddenException('The bot check failed or expired. Reload the page and try again.');
    }
  }
}
