import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import type { OrderReadyDetailDto, ScheduleDto, ScheduleSettings } from '@printforge/types';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { StaffGuard } from '../auth/guards/staff.guard';
import { ScheduleService } from './schedule.service';

/**
 * Production schedule (v2.20.0). Staff read it as they read the production
 * queue; only an admin changes the settings. The PUT body is `unknown` and
 * parsed by an allowlist (schedule-settings.ts).
 */
@Controller()
@UseGuards(JwtAuthGuard)
export class ScheduleController {
  constructor(private readonly schedule: ScheduleService) {}

  @Get('settings/production-schedule')
  @UseGuards(StaffGuard)
  getSettings(): Promise<ScheduleSettings> {
    return this.schedule.getSettings();
  }

  @Put('settings/production-schedule')
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  updateSettings(@Body() body: unknown): Promise<ScheduleSettings> {
    return this.schedule.updateSettings(body);
  }

  @Get('schedule')
  @UseGuards(StaffGuard)
  getSchedule(): Promise<ScheduleDto> {
    return this.schedule.getSchedule();
  }

  @Get('orders/:id/ready-by')
  @UseGuards(StaffGuard)
  getOrderReady(@Param('id') id: string): Promise<OrderReadyDetailDto> {
    return this.schedule.getOrderReady(id);
  }
}
