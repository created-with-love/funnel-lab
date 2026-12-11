import { Controller, Get, NotFoundException, Param, ParseIntPipe, Req, Res } from '@nestjs/common';
import { MAX_INT4, type PublicFunnel } from '@funnel-lab/contracts';
import type { Request, Response } from 'express';
import { Public } from '../common/http';
import { PublicFunnelsService } from './public-funnels.service';

const SLUG = /^[a-z0-9][a-z0-9-]{1,47}$/;

/** What visitors' browsers (and later the Next.js renderer) read. No session, no cookies needed. */
@Public()
@Controller('public/funnels')
export class PublicFunnelsController {
  constructor(private readonly funnels: PublicFunnelsService) {}

  /** The live version: what a new visitor gets. Mutable, so short shared caching. */
  @Get(':ws/:slug')
  get(@Param('ws') ws: string, @Param('slug') slug: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.respond(ws, slug, undefined, req, res);
  }

  /** One published version. Never changes, so browsers and CDNs may keep it for a year. */
  @Get(':ws/:slug/versions/:version')
  getVersion(
    @Param('ws') ws: string,
    @Param('slug') slug: string,
    @Param('version', ParseIntPipe) version: number,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(ws, slug, version, req, res);
  }

  private async respond(ws: string, slug: string, version: number | undefined, req: Request, res: Response): Promise<PublicFunnel | undefined> {
    // Reject junk before it reaches the cache or the database.
    if (!SLUG.test(ws) || !SLUG.test(slug) || (version !== undefined && (version < 1 || version > MAX_INT4))) {
      throw new NotFoundException('Funnel not found');
    }

    const result = await this.funnels.getPublished(ws, slug, version);
    if (!result) throw new NotFoundException('Funnel not found');

    const { funnel } = result;
    // A published version never changes, so (funnel, version) is a perfect validator.
    const etag = `"${funnel.funnelId}.${funnel.version}"`;
    res.setHeader('ETag', etag);
    res.setHeader('X-Cache', result.cache);
    // Live pointer: shared caches (CDN) may keep it for a minute and serve stale while refreshing; browsers revalidate.
    // Pinned version: immutable. Same answer for everyone, so drop the global `Vary: Cookie` that would split the CDN cache.
    res.setHeader(
      'Cache-Control',
      version === undefined ? 'public, max-age=0, s-maxage=60, stale-while-revalidate=300' : 'public, max-age=31536000, immutable',
    );
    res.removeHeader('Vary');
    if (req.headers['if-none-match'] === etag) {
      res.status(304);
      return undefined;
    }
    return funnel;
  }
}
