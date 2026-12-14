import { Global, Module } from '@nestjs/common';
import { RateLimiter } from './rate-limiter';
import { Turnstile } from './turnstile';

@Global()
@Module({ providers: [RateLimiter, Turnstile], exports: [RateLimiter, Turnstile] })
export class SecurityModule {}
