import { Module } from '@nestjs/common';
import { PublicFunnelsModule } from '../public/public-funnels.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { FunnelsController } from './funnels.controller';
import { FunnelsService } from './funnels.service';

@Module({ imports: [WorkspacesModule, PublicFunnelsModule], controllers: [FunnelsController], providers: [FunnelsService] })
export class FunnelsModule {}
