import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { EventBatch, type EventBatchResult } from '@funnel-lab/contracts';
import { Public } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { EventsService } from './events.service';

/**
 * Reached through the web app's same-origin `/e` rewrite: first-party, no CORS, not blocked like third-party trackers.
 * 202: accepted for storage; the browser (sendBeacon) never reads the answer anyway.
 */
@Public()
@Controller('public/events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post()
  @HttpCode(202)
  // Per IP, and many visitors can share one (mobile carrier or office NAT). A visitor sends ~1 batch per step.
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  ingest(@Body(new ZodPipe(EventBatch)) batch: EventBatch): Promise<EventBatchResult> {
    return this.events.ingest(batch);
  }
}
