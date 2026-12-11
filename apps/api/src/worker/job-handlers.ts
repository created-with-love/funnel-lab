import { Injectable } from '@nestjs/common';
import { EmailSender } from '../email/email.sender';
import { PublicFunnelsService } from '../public/public-funnels.service';
import type { JobName, JobPayload } from '../queue/jobs';
import { OutboxRelay } from './outbox.relay';

type Handlers = { [N in JobName]: (payload: JobPayload<N>) => Promise<unknown> };

/**
 * What each job does. Every handler must be idempotent: a job can run more than once
 * (retries, a relay re-sending a row), and running it twice must leave the same result as running it once.
 */
@Injectable()
export class JobHandlers {
  constructor(
    private readonly publicFunnels: PublicFunnelsService,
    private readonly email: EmailSender,
    private readonly relay: OutboxRelay,
  ) {}

  readonly handlers: Handlers = {
    // Deleting a key twice is harmless. This second delete runs one relay poll after publish (≤ OUTBOX_POLL_MS,
    // 500 ms by default) and narrows the classic cache-aside race: a reader that loaded the old pointer just before
    // the commit and wrote it back after the first delete. A reader slower than that can still re-cache the old
    // pointer until its TTL (5 min); the authoritative fix would be a version check on write.
    'funnel.published': (p) => this.publicFunnels.invalidateOrThrow(p.workspace, p.slug),
    'email.magic-link': (p) => this.email.sendMagicLink(p.to, p.link),
    'outbox.cleanup': () => this.relay.cleanup(),
  };
}
