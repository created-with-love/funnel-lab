import { Module } from '@nestjs/common';
import { PublicFunnelsModule } from '../public/public-funnels.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { AssignController, ExperimentsController } from './experiments.controller';
import { ExperimentsService } from './experiments.service';

@Module({ imports: [WorkspacesModule, PublicFunnelsModule], controllers: [ExperimentsController, AssignController], providers: [ExperimentsService], exports: [ExperimentsService] })
export class ExperimentsModule {}
