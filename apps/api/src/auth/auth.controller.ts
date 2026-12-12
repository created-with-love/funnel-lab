import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, ServiceUnavailableException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MagicLinkRequest, MagicLinkVerify, type Me } from '@funnel-lab/contracts';
import type { Response } from 'express';
import { ENV, type Env } from '../config/env';
import { CurrentUser, Public, SESSION_COOKIE, type AppRequest, type AuthUser } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { AuthService } from './auth.service';
import { isTokenShaped } from './tokens';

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
    if (!this.env.EMAIL_SIGN_IN) {
      throw new ServiceUnavailableException('Email sign-in is not available on this demo yet. Try the demo below.');
    }
    const { link } = await this.auth.requestMagicLink(body.email);
    // Until email delivery exists, development and test hand the link back so the flow is testable.
    // NODE_ENV has no default (config/env.ts), so this cannot switch on by accident in a deploy.
    const exposeLink = this.env.NODE_ENV === 'development' || this.env.NODE_ENV === 'test';
    return exposeLink && link ? { sent: true, devLink: link } : { sent: true };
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

  /** A personal sandbox copy of the demo, owned by a throwaway user: everything can be changed there. */
  @Public()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('auth/sandbox')
  @HttpCode(200)
  async sandbox(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    const session = await this.auth.sandboxSession(req.ip ?? 'unknown', isTokenShaped(token) ? token : undefined);
    this.setCookie(res, session.sessionToken, session.expiresAt);
    return { workspace: session.workspace };
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (isTokenShaped(token)) await this.auth.destroySession(token);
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
