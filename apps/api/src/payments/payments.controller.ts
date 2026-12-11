import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CheckoutRequest, IdempotencyKeyHeader, type CheckoutCreated, type CheckoutState } from '@funnel-lab/contracts';
import { Public, SkipOriginCheck } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { CheckoutService } from './checkout.service';
import { WebhookReceiver } from './webhook-receiver.service';

@Public()
@Controller()
export class PaymentsController {
  constructor(
    private readonly checkouts: CheckoutService,
    private readonly webhooks: WebhookReceiver,
  ) {}

  /** From the paywall, through the same-origin rewrite (so the Origin check applies). */
  @Post('public/checkout')
  @HttpCode(201)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  create(@Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(CheckoutRequest)) body: CheckoutRequest): Promise<CheckoutCreated> {
    const parsed = IdempotencyKeyHeader.safeParse(key);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]!.message);
    return this.checkouts.create(parsed.data, body);
  }

  @Get('public/checkouts/:id')
  @Throttle({ default: { limit: 120, ttl: 60_000 } }) // the thank-you page polls once a second for a while
  state(@Param('id', ParseUUIDPipe) id: string): Promise<CheckoutState> {
    return this.checkouts.state(id);
  }

  /**
   * Payment provider → us. No session, no Origin (server to server): the signature is the authentication.
   * Its own, generous limit: a provider replaying a backlog must not be throttled into giving up.
   */
  @Post('webhooks/:provider')
  @HttpCode(200)
  @SkipOriginCheck()
  @Throttle({ default: { limit: 1200, ttl: 60_000 } })
  receive(@Param('provider') provider: string, @Req() req: Request & { rawBody?: Buffer }) {
    return this.webhooks.receive(provider, req.rawBody, req.headers);
  }
}
