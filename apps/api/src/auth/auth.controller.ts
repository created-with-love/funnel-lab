import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MagicLinkRequest, MagicLinkVerify, type Me } from '@funnel-lab/contracts';
import type { Response } from 'express';
import { ENV, type Env } from '../config/env';
import { CurrentUser, Public, SESSION_COOKIE, type AppRequest, type AuthUser } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { AuthService } from './auth.service';

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/magic-link')
  @HttpCode(202)
  async requestLink(@Body(new ZodPipe(MagicLinkRequest)) body: MagicLinkRequest) {
    const { link } = await this.auth.requestMagicLink(body.email);
    // Until email delivery exists, non-production environments hand the link back so the flow is testable.
    return this.env.NODE_ENV === 'production' ? { sent: true } : { sent: true, devLink: link };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/verify')
  @HttpCode(204)
  async verify(@Body(new ZodPipe(MagicLinkVerify)) body: MagicLinkVerify, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.verifyMagicLink(body.token);
    this.setCookie(res, session.sessionToken, session.expiresAt);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/demo')
  @HttpCode(204)
  async demo(@Res({ passthrough: true }) res: Response) {
    const session = await this.auth.demoSession();
    this.setCookie(res, session.sessionToken, session.expiresAt);
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) await this.auth.destroySession(token);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser): Promise<Me> {
    return this.auth.me(user.id);
  }

  private setCookie(res: Response, token: string, expires: Date) {
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.env.NODE_ENV === 'production',
      path: '/',
      expires,
    });
  }
}
