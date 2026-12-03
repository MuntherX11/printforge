import { Module } from '@nestjs/common';
import { CatalogCoreModule } from '../catalog-core/catalog-core.module';
import { SettingsModule } from '../settings/settings.module';
import { ScheduleController } from './schedule.controller';
import { ScheduleService } from './schedule.service';

/** Production schedule and order "Ready by" (v2.20.0). Named apart from @nestjs/schedule's ScheduleModule. */
@Module({
  imports: [SettingsModule, CatalogCoreModule],
  controllers: [ScheduleController],
  providers: [ScheduleService],
})
export class ProductionScheduleModule {}
