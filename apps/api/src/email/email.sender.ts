import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env';

/**
 * Delivery is behind an interface so a real provider (Resend, SES) is a one-class change.
 * Until then the link is logged in development, and only a masked address in production.
 */
export abstract class EmailSender {
  abstract sendMagicLink(to: string, link: string): Promise<void>;
}

export const maskEmail = (email: string) => email.replace(/^(.).*(@.*)$/, '$1***$2');

@Injectable()
export class LogEmailSender extends EmailSender {
  private readonly logger = new Logger('Email');

  constructor(@Inject(ENV) private readonly env: Env) {
    super();
  }

  async sendMagicLink(to: string, link: string) {
    if (this.env.NODE_ENV === 'production') this.logger.log(`Magic link email queued for ${maskEmail(to)} (no provider configured)`);
    else this.logger.log(`Magic link for ${to}: ${link}`);
  }
}
