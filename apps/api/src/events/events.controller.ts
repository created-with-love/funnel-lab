import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { EventBatch, type EventBatchResult } from '@funnel-lab/contracts';
import { Public } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { EventsService } from './events.service';

/**
 * Per IP per minute for endpoints every visitor hits (events, A/B assignment). Generous because many visitors share
 * one IP (mobile carrier or office NAT); a visitor sends ~1 event batch per step and one assignment per funnel.
 */
export const VISITOR_LIMIT_PER_MINUTE = 300;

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
  @Throttle({ default: { limit: VISITOR_LIMIT_PER_MINUTE, ttl: 60_000 } })
  ingest(@Body(new ZodPipe(EventBatch)) batch: EventBatch): Promise<EventBatchResult> {
    return this.events.ingest(batch);
  }
}
