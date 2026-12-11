import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { CheckoutCreated, CheckoutRequest, CheckoutState } from '@funnel-lab/contracts';
import { ENV, type Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { PublicFunnelsService } from '../public/public-funnels.service';
import { IdempotencyService } from './idempotency.service';
import { PAYMENT_PROVIDER, type PaymentProvider } from './provider';
import { hasAccess } from './subscription-state';

@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publicFunnels: PublicFunnelsService,
    private readonly idempotency: IdempotencyService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Paywall → provider's checkout page. The plan and its price come from the published version the visitor saw,
   * never from the browser: a visitor cannot pay $1 for the yearly plan by editing the request.
   */
  create(key: string, req: CheckoutRequest): Promise<CheckoutCreated> {
    return this.idempotency.run('checkout', key, req, async () => {
      const funnel = await this.prisma.funnel.findUnique({
        where: { id: req.funnelId },
        select: { slug: true, workspace: { select: { slug: true } } },
      });
      const config = funnel && (await this.publicFunnels.versionConfig(req.funnelId, req.version)).value;
      if (!funnel || !config) throw new NotFoundException('Funnel version not found');
      const paywall = config.steps.find((s) => s.type === 'paywall');
      const plan = paywall?.type === 'paywall' ? paywall.plans.find((p) => p.id === req.planId) : undefined;
      if (!paywall || !plan) throw new UnprocessableEntityException('This plan is not offered by this funnel version');

      const checkoutId = randomUUID();
      const base = `${this.env.APP_URL}/${funnel.workspace.slug}/${funnel.slug}`;
      const session = await this.provider.createCheckout({
        checkoutId,
        email: req.email,
        plan,
        successUrl: `${base}/thanks?checkout=${checkoutId}`,
        cancelUrl: `${base}/v/${req.version}/${paywall.id}`,
      });
      await this.prisma.checkout.create({
        data: {
          id: checkoutId,
          funnelId: req.funnelId,
          version: req.version,
          planId: plan.id,
          email: req.email,
          visitorId: req.visitorId,
          provider: this.provider.name,
          providerRef: session.ref,
          url: session.url,
        },
      });
      return { checkoutId, url: session.url };
    });
  }

  /** For the thank-you page. "completed" only once the provider's webhook said so, never because the browser came back. */
  async state(id: string): Promise<CheckoutState> {
    const checkout = await this.prisma.checkout.findUnique({ where: { id }, include: { subscription: true } });
    if (!checkout) throw new NotFoundException('Checkout not found');
    const sub = checkout.subscription;
    return {
      status: checkout.status,
      planId: checkout.planId,
      subscription: sub && { status: sub.status, currentPeriodEnd: sub.currentPeriodEnd.toISOString(), access: hasAccess(sub) },
    };
  }
}
