import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AssignRequest, CreateExperimentRequest, EndExperimentRequest, UpdateExperimentRequest } from '@funnel-lab/contracts';
import { CurrentWorkspace, Public, type WorkspaceContext } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { VISITOR_LIMIT_PER_MINUTE } from '../events/events.controller';
import { WorkspaceGuard } from '../workspaces/workspace.guard';
import { ExperimentsService } from './experiments.service';

/** A/B tests belong to the workspace: one test can span several of its funnels. */
@Controller('workspaces/:ws/experiments')
@UseGuards(WorkspaceGuard)
export class ExperimentsController {
  constructor(private readonly experiments: ExperimentsService) {}

  @Get()
  list(@CurrentWorkspace() ws: WorkspaceContext) {
    return this.experiments.list(ws.id);
  }

  @Post()
  create(@CurrentWorkspace() ws: WorkspaceContext, @Body(new ZodPipe(CreateExperimentRequest)) body: CreateExperimentRequest) {
    return this.experiments.create(ws.id, body);
  }

  @Get(':id')
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.experiments.get(ws.id, id);
  }

  @Patch(':id')
  update(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpdateExperimentRequest)) body: UpdateExperimentRequest) {
    return this.experiments.update(ws.id, id, body);
  }

  @Post(':id/start')
  @HttpCode(200)
  start(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.experiments.start(ws.id, id);
  }

  @Post(':id/pause')
  @HttpCode(200)
  pause(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.experiments.pause(ws.id, id);
  }

  @Post(':id/end')
  @HttpCode(200)
  end(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(EndExperimentRequest)) body: EndExperimentRequest) {
    return this.experiments.end(ws.id, id, body.winner);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.experiments.remove(ws.id, id);
  }
}

/** Country code set by the web app's proxy from the platform's geo lookup (it overwrites anything a browser sent). */
const COUNTRY_HEADER = 'x-visitor-country';

@Public()
@Controller('public/experiments')
export class AssignController {
  constructor(private readonly experiments: ExperimentsService) {}

  /** Asked on the entry funnel's first step view: is there a test to join? No visitor data involved. */
  @Get('running')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  running(@Query('funnelId', ParseUUIDPipe) funnelId: string) {
    return this.experiments.isRunning(funnelId);
  }

  /**
   * After the first step: the visitor's group, decided once and stored. Same limit as events: a 429 here used to push
   * returning visitors behind one NAT out of their group (the browser now also remembers it, see experiment-client).
   */
  @Post('assign')
  @HttpCode(200)
  @Throttle({ default: { limit: VISITOR_LIMIT_PER_MINUTE, ttl: 60_000 } })
  assign(@Body(new ZodPipe(AssignRequest)) body: AssignRequest, @Headers(COUNTRY_HEADER) country?: string) {
    return this.experiments.assign(body, country && /^[A-Z]{2}$/.test(country) ? country : null);
  }
}
