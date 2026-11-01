import { Controller, Delete, Get, Injectable, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { ClientThrottlerGuard } from '../../../shared/http/client-throttler.guard';
import { HairGuards } from '../shared/hair-guards';
import { HairCalendarService } from './hair-calendar.service';

/** Calendar link of the caller (or, for admins and managers, of `?staffId`). */
@ApiTags('hair-calendar')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairGuards)
@Controller('hair/calendar-feed')
export class HairCalendarController {
  constructor(private readonly calendar: HairCalendarService) {}

  @Get()
  @ApiOperation({ summary: '{ staffId, active, createdAt } of the calendar link' })
  status(@Query('staffId') staffId?: string) {
    return this.calendar.status(staffId);
  }

  @Post()
  @ApiOperation({ summary: 'New private .ics link (replaces the previous one); the URL is only returned here' })
  create(@Query('staffId') staffId?: string) {
    return this.calendar.create(staffId);
  }

  @Delete()
  @ApiOperation({ summary: 'Turn the calendar link off' })
  revoke(@Query('staffId') staffId?: string) {
    return this.calendar.revoke(staffId);
  }
}

@Injectable()
export class HairCalendarThrottlerGuard extends ClientThrottlerGuard {}

/** Public `.ics` feed polled by Google / Apple / Outlook calendars. */
@ApiTags('hair-public-calendar')
@UseGuards(HairCalendarThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60_000 } })
@Controller('hair/public/calendar')
export class HairPublicCalendarController {
  constructor(private readonly calendar: HairCalendarService) {}

  @Get(':token')
  @ApiOperation({ summary: 'iCalendar feed of a staff member (token from the calendar link)' })
  async feed(@Param('token') token: string, @Res() response: Response) {
    try {
      const body = await this.calendar.feed(token);
      response
        .status(200)
        .setHeader('Content-Type', 'text/calendar; charset=utf-8')
        .setHeader('Cache-Control', 'private, max-age=900')
        .setHeader('Content-Disposition', 'inline; filename="randevular.ics"')
        .send(body);
    } catch {
      response.status(404).setHeader('Content-Type', 'text/plain; charset=utf-8').send('Takvim bulunamadı.');
    }
  }
}
