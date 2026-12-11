import { Controller, Get, NotFoundException, Param, Req, Res } from '@nestjs/common';
import type { PublicFunnel } from '@funnel-lab/contracts';
import type { Request, Response } from 'express';
import { Public } from '../common/http';
import { PublicFunnelsService } from './public-funnels.service';

const SLUG = /^[a-z0-9][a-z0-9-]{1,47}$/;

/** What visitors' browsers (and later the Next.js renderer) read. No session, no cookies needed. */
@Public()
@Controller('public/funnels')
export class PublicFunnelsController {
  constructor(private readonly funnels: PublicFunnelsService) {}

  @Get(':ws/:slug')
  async get(
    @Param('ws') ws: string,
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicFunnel | undefined> {
    // Reject junk before it reaches the cache or the database.
    if (!SLUG.test(ws) || !SLUG.test(slug)) throw new NotFoundException('Funnel not found');

    const result = await this.funnels.getPublished(ws, slug);
    if (!result) throw new NotFoundException('Funnel not found');

    const { funnel } = result;
    // A published version never changes, so (funnel, version) is a perfect validator.
    const etag = `"${funnel.funnelId}.${funnel.version}"`;
    res.setHeader('ETag', etag);
    res.setHeader('X-Cache', result.cache);
    // Shared caches (CDN) may keep it for a minute and serve stale while refreshing; browsers revalidate.
    // Same answer for everyone, so drop the global `Vary: Cookie` that would split the CDN cache per visitor.
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
    res.removeHeader('Vary');
    if (req.headers['if-none-match'] === etag) {
      res.status(304);
      return undefined;
    }
    return funnel;
  }
}
