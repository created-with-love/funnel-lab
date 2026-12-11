import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { FakePaymentOutcome, type FakeSessionView } from '@funnel-lab/contracts';
import { Public, SkipOriginCheck } from '../../common/http';
import { OpsTokenGuard } from '../../common/ops-token.guard';
import { ZodPipe } from '../../common/zod.pipe';
import { FakeProviderService } from './fake-provider.service';

const SessionId = new ZodPipe(z.string().regex(/^fps_[0-9a-f]{24}$/));
const SubscriptionId = new ZodPipe(z.string().regex(/^fsub_[0-9a-f]{24}$/));
const ActionSchema = z.enum(['renew', 'payment_failed', 'recover', 'cancel']);
const Action = new ZodPipe(ActionSchema);

/**
 * FakeProvider's own HTTP API (in real life: Paddle's servers). The hosted checkout page in apps/web calls the
 * session routes; operators and tests drive the subscription lifecycle with the ops token.
 */
@Public()
@Controller('fake-provider')
export class FakeProviderController {
  constructor(private readonly fake: FakeProviderService) {}

  @Get('sessions/:id')
  session(@Param('id', SessionId) id: string): Promise<FakeSessionView> {
    return this.fake.session(id);
  }

  @Post('sessions/:id/complete')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  complete(@Param('id', SessionId) id: string, @Body(new ZodPipe(FakePaymentOutcome)) body: FakePaymentOutcome) {
    return this.fake.complete(id, body.outcome);
  }

  @Post('subscriptions/:id/:action')
  @HttpCode(200)
  @SkipOriginCheck()
  @UseGuards(OpsTokenGuard)
  async advance(@Param('id', SubscriptionId) id: string, @Param('action', Action) action: z.infer<typeof ActionSchema>) {
    const sub = await this.fake.advance(id, action);
    return { id: sub.id, status: sub.status, currentPeriodEnd: sub.currentPeriodEnd };
  }
}
