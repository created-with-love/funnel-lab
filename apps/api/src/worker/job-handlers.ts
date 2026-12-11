import { Injectable } from '@nestjs/common';
import { EmailSender } from '../email/email.sender';
import { PublicFunnelsService } from '../public/public-funnels.service';
import type { JobName, JobPayload } from '../queue/jobs';
import { OutboxRelay } from './outbox.relay';
import { funnelTag } from '@funnel-lab/contracts';
import { WebRevalidator } from './web-revalidator';
import { FakeProviderService } from '../payments/fake/fake-provider.service';
import { WebhookProcessor } from '../payments/webhook-processor';
import { RollupService } from '../analytics/rollup.service';

/** Which attempt this is, and whether it is the last one (a failure now sends the job to the dead-letter set). */
export interface JobContext {
  attempt: number;
  final: boolean;
}
type Handlers = { [N in JobName]: (payload: JobPayload<N>, ctx: JobContext) => Promise<unknown> };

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
    private readonly web: WebRevalidator,
    private readonly webhooks: WebhookProcessor,
    private readonly fakeProvider: FakeProviderService,
    private readonly rollup: RollupService,
  ) {}

  readonly handlers: Handlers = {
    // Deleting a key twice is harmless. This second delete runs one relay poll after publish (≤ OUTBOX_POLL_MS,
    // 500 ms by default) and narrows the classic cache-aside race: a reader that loaded the old pointer just before
    // the commit and wrote it back after the first delete. A reader slower than that can still re-cache the old
    // pointer until its TTL (5 min); the authoritative fix would be a version check on write.
    // Then the web app re-renders the funnel's entry page; the version pages never change, so they need nothing.
    'funnel.published': async (p) => {
      await this.publicFunnels.invalidateOrThrow(p.workspace, p.slug, p.funnelId, p.version);
      await this.web.revalidate(funnelTag(p.workspace, p.slug));
    },
    'email.magic-link': (p) => this.email.sendMagicLink(p.to, p.link),
    'webhook.process': (p, ctx) => this.webhooks.process(p.inboxId, ctx),
    'webhook.sweep': () => this.webhooks.sweep(),
    'fake-provider.deliver': (p) => this.fakeProvider.deliver(p.event),
    'analytics.rollup': () => this.rollup.run(),
    'outbox.cleanup': () => this.relay.cleanup(),
  };
}
