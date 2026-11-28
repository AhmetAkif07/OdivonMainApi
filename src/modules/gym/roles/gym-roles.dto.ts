import { ApiProperty } from '@nestjs/swagger';
import { IsObject } from 'class-validator';

export class UpdateGymRoleDto {
  @ApiProperty({ example: { members: ['view', 'create', 'update'], shop: ['view', 'create'] } })
  @IsObject()
  permissions!: Record<string, string[]>;
}
