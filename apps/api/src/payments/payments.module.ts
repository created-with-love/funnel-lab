import { Module } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { OutboxModule } from '../outbox/outbox.module';
import { PublicFunnelsModule } from '../public/public-funnels.module';
import { CheckoutService } from './checkout.service';
import { FakeProvider } from './fake/fake-provider';
import { FakeProviderService } from './fake/fake-provider.service';
import { IdempotencyService } from './idempotency.service';
import { PAYMENT_PROVIDER } from './provider';
import { WebhookProcessor } from './webhook-processor';
import { WebhookReceiver } from './webhook-receiver.service';

/**
 * Payments, shared by both processes: the API uses the checkout and the receiver, the worker uses the processor and
 * FakeProvider's webhook delivery. Controllers are registered by the API's AppModule only.
 */
@Module({
  imports: [OutboxModule, PublicFunnelsModule],
  providers: [
    FakeProviderService,
    FakeProvider,
    // The one switch between providers (env PAYMENT_PROVIDER). A Paddle adapter is one more entry in this map.
    {
      provide: PAYMENT_PROVIDER,
      inject: [ENV, FakeProvider],
      useFactory: (env: Env, fake: FakeProvider) => ({ fake })[env.PAYMENT_PROVIDER],
    },
    IdempotencyService,
    CheckoutService,
    WebhookReceiver,
    WebhookProcessor,
  ],
  exports: [FakeProviderService, CheckoutService, WebhookReceiver, WebhookProcessor, PAYMENT_PROVIDER],
})
export class PaymentsModule {}
