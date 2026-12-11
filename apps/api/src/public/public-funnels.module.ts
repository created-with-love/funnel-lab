import { Module } from '@nestjs/common';
import { PublicFunnelsService } from './public-funnels.service';

/** Service only, so the worker can use it without pulling in HTTP controllers. */
@Module({ providers: [PublicFunnelsService], exports: [PublicFunnelsService] })
export class PublicFunnelsModule {}
