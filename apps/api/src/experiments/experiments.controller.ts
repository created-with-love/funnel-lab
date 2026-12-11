import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AssignRequest, CreateExperimentRequest } from '@funnel-lab/contracts';
import { CurrentWorkspace, Public, type WorkspaceContext } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { WorkspaceGuard } from '../workspaces/workspace.guard';
import { ExperimentsService } from './experiments.service';

@Controller('workspaces/:ws/funnels/:funnelId/experiments')
@UseGuards(WorkspaceGuard)
export class ExperimentsController {
  constructor(private readonly experiments: ExperimentsService) {}

  @Get()
  list(@CurrentWorkspace() ws: WorkspaceContext, @Param('funnelId', ParseUUIDPipe) funnelId: string) {
    return this.experiments.list(ws.id, funnelId);
  }

  @Post()
  create(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('funnelId', ParseUUIDPipe) funnelId: string,
    @Body(new ZodPipe(CreateExperimentRequest)) body: CreateExperimentRequest,
  ) {
    return this.experiments.create(ws.id, funnelId, body);
  }

  @Post(':id/start')
  @HttpCode(200)
  start(@CurrentWorkspace() ws: WorkspaceContext, @Param('funnelId', ParseUUIDPipe) funnelId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.experiments.start(ws.id, funnelId, id);
  }

  @Post(':id/stop')
  @HttpCode(200)
  stop(@CurrentWorkspace() ws: WorkspaceContext, @Param('funnelId', ParseUUIDPipe) funnelId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.experiments.stop(ws.id, funnelId, id);
  }
}

/** The paywall asks once per view which variant to show. Pure computation, nothing stored. */
@Public()
@Controller('public/assign')
export class AssignController {
  constructor(private readonly experiments: ExperimentsService) {}

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  assign(@Body(new ZodPipe(AssignRequest)) body: AssignRequest) {
    return this.experiments.assign(body.funnelId, body.visitorId);
  }
}
