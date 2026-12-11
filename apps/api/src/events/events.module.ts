import { Module } from '@nestjs/common';
import { PublicFunnelsModule } from '../public/public-funnels.module';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';

@Module({ imports: [PublicFunnelsModule], controllers: [EventsController], providers: [EventsService] })
export class EventsModule {}
