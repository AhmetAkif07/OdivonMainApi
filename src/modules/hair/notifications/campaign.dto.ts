import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Length } from 'class-validator';

export const CAMPAIGN_AUDIENCES = ['all', 'lapsed', 'selected'] as const;
export type CampaignAudience = (typeof CAMPAIGN_AUDIENCES)[number];

export class SmsCampaignDto {
  @ApiProperty({ enum: CAMPAIGN_AUDIENCES, description: 'all = every customer with İYS consent; lapsed = not seen for reengagementDays' })
  @IsIn(CAMPAIGN_AUDIENCES)
  audience!: CampaignAudience;

  @ApiPropertyOptional({ type: [String], description: 'audience=selected' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  customerIds?: string[];

  @ApiPropertyOptional({ description: 'Message; required unless dryRun' })
  @IsOptional()
  @IsString()
  @Length(1, 900)
  text?: string;

  @ApiPropertyOptional({ description: 'true: only count the recipients' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
