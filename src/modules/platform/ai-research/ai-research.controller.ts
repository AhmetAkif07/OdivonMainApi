import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentPlatformAdmin, RequirePlatformAdmin } from '../platform-admin.decorator';
import { PlatformAdminUser } from '../platform-admin.guard';
import { PlatformAiResearchService } from './ai-research.service';
import { BulkUpdateAiLeadProductsDto, CreateAiResearchRunDto, UpdateAiLeadDto } from './dto';

@ApiTags('platform-ai-research')
@RequirePlatformAdmin()
@Controller('platform/ai-research')
export class PlatformAiResearchController {
  constructor(private readonly service: PlatformAiResearchService) {}

  @Get('config')
  @ApiOperation({ summary: 'Araştırılabilir şehirler, ilçeler ve varsayılan anahtar kelimeler' })
  config() {
    return this.service.getConfig();
  }

  @Get('runner')
  @ApiOperation({ summary: 'OdivonAI runner çevrimiçi mi, ne yapıyor' })
  runner() {
    return this.service.getRunnerStatus();
  }

  @Post('runner/pause')
  @ApiOperation({ summary: 'Runner yeni araştırma almasın (çalışan araştırma bitene kadar sürer)' })
  pauseRunner(@CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.service.setRunnerPaused(true, admin);
  }

  @Post('runner/resume')
  @ApiOperation({ summary: 'Duraklatılmış runner kuyruktan iş almaya devam etsin' })
  resumeRunner(@CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.service.setRunnerPaused(false, admin);
  }

  @Get('runner/log')
  @ApiOperation({ summary: 'Runner\'ın son log satırları (scraper çıktısı dahil)' })
  runnerLog() {
    return this.service.getRunnerLog();
  }

  @Get('runs')
  @ApiOperation({ summary: 'Son 50 araştırma' })
  listRuns() {
    return this.service.listRuns();
  }

  @Post('runs')
  @ApiOperation({ summary: 'Yeni araştırmayı kuyruğa ekle (runner alıp çalıştırır)' })
  createRun(@Body() dto: CreateAiResearchRunDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.service.createRun(dto, admin);
  }

  @Get('runs/:id')
  @ApiOperation({ summary: 'Araştırma durumu ve ilerlemesi' })
  getRun(@Param('id') id: string) {
    return this.service.getRun(id);
  }

  @Post('runs/:id/cancel')
  @ApiOperation({ summary: 'Araştırmayı iptal et' })
  cancelRun(@Param('id') id: string, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.service.cancelRun(id, admin);
  }

  @Post('runs/:id/retry')
  @ApiOperation({ summary: 'Hatalı/iptal edilmiş araştırmayı kaldığı yerden tekrar kuyruğa al' })
  retryRun(@Param('id') id: string, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.service.retryRun(id, admin);
  }

  @Get('leads')
  @ApiOperation({ summary: 'Potansiyel müşteriler (öncelik sırasıyla, filtreli)' })
  listLeads(
    @Query('runId') runId?: string,
    @Query('priority') priority?: string,
    @Query('status') status?: string,
    @Query('city') city?: string,
    @Query('district') district?: string,
    @Query('segment') segment?: string,
    @Query('competitor') competitor?: string,
    @Query('product') product?: string,
    @Query('sector') sector?: string,
    @Query('contact') contact?: string,
    @Query('q') q?: string,
  ) {
    return this.service.listLeads({ runId, priority, status, city, district, segment, competitor, product, sector, contact, q });
  }

  @Get('products')
  @ApiOperation({ summary: 'Lead ürün kategorileri (Odivon ürün modülleri)' })
  products() {
    return this.service.getProductCatalog();
  }

  @Post('leads/bulk-products')
  @ApiOperation({ summary: 'Seçili lead\'lere toplu ürün kategorisi ata / ekle / çıkar' })
  bulkProducts(@Body() dto: BulkUpdateAiLeadProductsDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.service.bulkUpdateProducts(dto, admin);
  }

  @Get('leads/:id')
  @ApiOperation({ summary: 'Potansiyel müşteri detayı: site/uygulama analizi, yorumlar, strateji ve mesajlar' })
  getLead(@Param('id') id: string) {
    return this.service.getLead(id);
  }

  @Patch('leads/:id')
  @ApiOperation({ summary: 'Satış durumu, not, ürün kategorisi ve iletişim bilgilerini güncelle' })
  updateLead(
    @Param('id') id: string,
    @Body() dto: UpdateAiLeadDto,
    @CurrentPlatformAdmin() admin: PlatformAdminUser,
  ) {
    return this.service.updateLead(id, dto, admin);
  }
}
