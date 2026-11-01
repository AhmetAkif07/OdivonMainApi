import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { HairGuards } from '../shared/hair-guards';
import { HairListQueryDto } from '../shared/hair-list.dto';
import { HairLoyaltyService } from './hair-loyalty.service';
import { AdjustPointsDto, SellGiftCardDto } from './loyalty.dto';

@ApiTags('hair-loyalty')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairGuards)
@Controller('hair')
export class HairLoyaltyController {
  constructor(private readonly loyalty: HairLoyaltyService) {}

  @Get('gift-cards')
  @RequirePermission('hairSessions', 'view')
  @ApiOperation({ summary: 'Gift cards, newest first; status=active|used|cancelled' })
  giftCards(@Query() query: HairListQueryDto) {
    return this.loyalty.listGiftCards(query);
  }

  @Get('gift-cards/:code')
  @RequirePermission('hairSessions', 'view')
  giftCard(@Param('code') code: string) {
    return this.loyalty.giftCard(code);
  }

  @Post('gift-cards')
  @RequirePermission('hairSessions', 'create')
  @ApiOperation({ summary: 'Sell a gift card; payments must add up to the amount' })
  sell(@Body() dto: SellGiftCardDto) {
    return this.loyalty.sellGiftCard(dto);
  }

  @Post('gift-cards/:code/cancel')
  @RequirePermission('hairSessions', 'delete')
  cancel(@Param('code') code: string) {
    return this.loyalty.cancelGiftCard(code);
  }

  @Get('loyalty/ledger')
  @RequirePermission('hairCustomers', 'view')
  @ApiOperation({ summary: "A customer's points and gift card movements (?customerId=)" })
  ledger(@Query() query: HairListQueryDto) {
    return this.loyalty.ledger(query);
  }

  @Post('customers/:id/loyalty-adjust')
  @RequirePermission('hairCustomers', 'update')
  @ApiOperation({ summary: 'Add or remove loyalty points by hand, with a reason' })
  adjust(@Param('id') id: string, @Body() dto: AdjustPointsDto) {
    return this.loyalty.adjustPoints(id, dto);
  }
}
