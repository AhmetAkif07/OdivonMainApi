import { Body, Controller, Get, Patch, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { HairGuards } from '../shared/hair-guards';
import { HairListQueryDto } from '../shared/hair-list.dto';
import { HairReviewsService } from './hair-reviews.service';
import { RequestReviewDto, UpdateReviewDto } from './review.dto';

@ApiTags('hair-reviews')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairGuards)
@Controller('hair/reviews')
export class HairReviewsController {
  constructor(private readonly reviews: HairReviewsService) {}

  @Get()
  @RequirePermission('hairCustomers', 'view')
  @ApiOperation({ summary: 'Submitted reviews, newest first; branchId, staffId, status=requested|submitted' })
  list(@Query() query: HairListQueryDto) {
    return this.reviews.list(query);
  }

  @Get('summary')
  @RequirePermission('hairCustomers', 'view')
  @ApiOperation({ summary: '{ count, average, counts[1..5], byStaff }' })
  summary(@Query('branchId') branchId?: string) {
    return this.reviews.summary(branchId);
  }

  @Post('request')
  @RequirePermission('hairAppointments', 'update')
  @ApiOperation({ summary: 'Review link for a completed appointment; texted unless sendSms=false' })
  request(@Body() dto: RequestReviewDto) {
    return this.reviews.request(dto.appointmentId, dto.sendSms !== false);
  }

  @Patch(':id')
  @RequirePermission('hairCustomers', 'update')
  @ApiOperation({ summary: 'Hide / show a review on the booking page' })
  update(@Param('id') id: string, @Body() dto: UpdateReviewDto) {
    return this.reviews.setHidden(id, dto.hidden);
  }
}
