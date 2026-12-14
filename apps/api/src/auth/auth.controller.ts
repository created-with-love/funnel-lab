import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Post, Query, Req, Res, ServiceUnavailableException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { GoogleStartRequest, MagicLinkRequest, PasswordLoginRequest, RegisterRequest, MagicLinkVerify, SandboxRequest, type AuthOptions, type Me } from '@funnel-lab/contracts';
import type { Response } from 'express';
import { ENV, type Env } from '../config/env';
import { CurrentUser, Public, SESSION_COOKIE, type AppRequest, type AuthUser } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { Turnstile } from '../security/turnstile';
import { AuthService } from './auth.service';
import { GoogleAuth, GoogleSignInError, OAUTH_COOKIE, OAUTH_COOKIE_TTL_MS } from './google';
import { isTokenShaped } from './tokens';

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly google: GoogleAuth,
    private readonly turnstile: Turnstile,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** What the sign-in page should offer: only ways in that work on this deployment. */
  @Public()
  @Get('auth/options')
  options(): AuthOptions {
    return { email: this.env.EMAIL_SIGN_IN, google: this.google.enabled, turnstileSiteKey: this.turnstile.enabled ? this.env.TURNSTILE_SITE_KEY! : null };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/register')
  @HttpCode(204)
  async register(@Body(new ZodPipe(RegisterRequest)) body: RegisterRequest, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.turnstile.check(body.turnstileToken, req.ip ?? 'unknown');
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    const session = await this.auth.register(body.email, body.password, req.ip ?? 'unknown', isTokenShaped(token) ? token : undefined);
    this.setCookie(res, session.sessionToken, session.expiresAt);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(204)
  async login(@Body(new ZodPipe(PasswordLoginRequest)) body: PasswordLoginRequest, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.turnstile.check(body.turnstileToken, req.ip ?? 'unknown');
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    const session = await this.auth.passwordLogin(body.email, body.password, isTokenShaped(token) ? token : undefined);
    this.setCookie(res, session.sessionToken, session.expiresAt);
  }

  /** Step 1 of Google sign-in: answers with Google's URL; the browser goes there. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/google')
  @HttpCode(200)
  async googleStart(@Body(new ZodPipe(GoogleStartRequest)) body: GoogleStartRequest, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    if (!this.google.enabled) throw new NotFoundException('Google sign-in is not set up on this deployment');
    await this.turnstile.check(body.turnstileToken, req.ip ?? 'unknown');
    const { url, cookie } = this.google.start(body.next);
    res.cookie(OAUTH_COOKIE, cookie, {
      httpOnly: true,
      // Lax is sent on Google's top-level redirect back to us; Strict would not be.
      sameSite: 'lax',
      secure: this.env.NODE_ENV === 'production',
      path: '/api/auth/google',
      maxAge: OAUTH_COOKIE_TTL_MS,
    });
    return { url };
  }

  /** Step 2: Google sends the browser back here. Always ends in a redirect: into the admin, or to sign-in with a reason. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('auth/google/callback')
  async googleCallback(@Query() query: Record<string, unknown>, @Req() req: AppRequest, @Res() res: Response) {
    res.clearCookie(OAUTH_COOKIE, { path: '/api/auth/google' });
    try {
      if (!this.google.enabled) throw new GoogleSignInError('failed', 'Google sign-in is not set up');
      const { email, next } = await this.google.finish(query, req.cookies?.[OAUTH_COOKIE]);
      const token: unknown = req.cookies?.[SESSION_COOKIE];
      const session = await this.auth.googleSession(email, isTokenShaped(token) ? token : undefined);
      this.setCookie(res, session.sessionToken, session.expiresAt);
      res.redirect(302, `${this.env.APP_URL}${next}`);
    } catch (err) {
      this.google.logFailure(err);
      const reason = err instanceof GoogleSignInError && err.code === 'cancelled' ? 'google-cancelled' : 'google-failed';
      res.redirect(302, `${this.env.APP_URL}/admin/login?error=${reason}`);
    }
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/magic-link')
  @HttpCode(202)
  async requestLink(@Body(new ZodPipe(MagicLinkRequest)) body: MagicLinkRequest, @Req() req: AppRequest) {
    if (!this.env.EMAIL_SIGN_IN) {
      throw new ServiceUnavailableException('Email sign-in is not available on this demo yet. Try the demo below.');
    }
    await this.turnstile.check(body.turnstileToken, req.ip ?? 'unknown');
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
  async demo(@Body(new ZodPipe(SandboxRequest)) body: SandboxRequest, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.turnstile.check(body.turnstileToken, req.ip ?? 'unknown');
    const session = await this.auth.demoSession();
    this.setCookie(res, session.sessionToken, session.expiresAt);
  }

  /** A personal sandbox copy of the demo, owned by a throwaway user: everything can be changed there. */
  @Public()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post('auth/sandbox')
  @HttpCode(200)
  async sandbox(@Body(new ZodPipe(SandboxRequest)) body: SandboxRequest, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    // Someone already signed in (say, a viewer of the shared demo asking for an editable copy) passed the bot check
    // when that session was made: every way to a session goes through it.
    const signedIn = isTokenShaped(token) && (await this.auth.userForSession(token)) !== null;
    if (!signedIn) await this.turnstile.check(body.turnstileToken, req.ip ?? 'unknown');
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
