import { Body, Controller, DefaultValuePipe, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CreateFunnelRequest, PublishRequest, UpdateFunnelRequest } from '@funnel-lab/contracts';
import { CurrentWorkspace, type WorkspaceContext } from '../common/http';
import { ZodPipe } from '../common/zod.pipe';
import { WorkspaceGuard } from '../workspaces/workspace.guard';
import { FunnelsService } from './funnels.service';

@Controller('workspaces/:ws/funnels')
@UseGuards(WorkspaceGuard)
export class FunnelsController {
  constructor(private readonly funnels: FunnelsService) {}

  @Get()
  list(@CurrentWorkspace() ws: WorkspaceContext) {
    return this.funnels.list(ws.id);
  }

  @Post()
  create(@CurrentWorkspace() ws: WorkspaceContext, @Body(new ZodPipe(CreateFunnelRequest)) body: CreateFunnelRequest) {
    return this.funnels.create(ws.id, body);
  }

  @Get(':id')
  get(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.funnels.get(ws.id, id);
  }

  @Get(':id/stats')
  stats(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('days', new DefaultValuePipe(7), ParseIntPipe) days: number,
  ) {
    return this.funnels.stats(ws.id, id, Math.min(Math.max(days, 1), 90));
  }

  @Get(':id/daily')
  daily(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('days', new DefaultValuePipe(14), ParseIntPipe) days: number,
  ) {
    return this.funnels.daily(ws.id, id, Math.min(Math.max(days, 1), 90));
  }

  @Patch(':id')
  update(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(UpdateFunnelRequest)) body: UpdateFunnelRequest,
  ) {
    return this.funnels.update(ws.id, id, body);
  }

  @Post(':id/duplicate')
  @HttpCode(201)
  duplicate(@CurrentWorkspace() ws: WorkspaceContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.funnels.duplicate(ws.id, id);
  }

  @Post(':id/publish')
  @HttpCode(201)
  publish(
    @CurrentWorkspace() ws: WorkspaceContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(PublishRequest)) body: PublishRequest,
  ) {
    return this.funnels.publish(ws, id, body.revision);
  }
}
