import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { AssignController, ExperimentsController } from './experiments.controller';
import { ExperimentsService } from './experiments.service';

@Module({ imports: [WorkspacesModule], controllers: [ExperimentsController, AssignController], providers: [ExperimentsService], exports: [ExperimentsService] })
export class ExperimentsModule {}
