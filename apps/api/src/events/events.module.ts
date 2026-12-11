import { Module } from '@nestjs/common';
import { ExperimentsModule } from '../experiments/experiments.module';
import { PublicFunnelsModule } from '../public/public-funnels.module';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';

@Module({ imports: [PublicFunnelsModule, ExperimentsModule], controllers: [EventsController], providers: [EventsService] })
export class EventsModule {}
