import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Equals, IsIn, IsISO8601, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { APPOINTMENT_REQUEST_STATUSES, AppointmentRequestStatus } from './vet-portal.entity';

export class ListSlotsQueryDto {
  @ApiProperty({ example: '2027-01-15', description: 'Klinik saatiyle gün' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  date!: string;
}

export class CreateAppointmentRequestDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  patientId!: string;

  @ApiProperty({ description: 'GET /vet/portal/slots yanıtındaki beginAt' })
  @IsISO8601()
  beginAt!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RegisterVetDeviceDto {
  @ApiProperty({ description: 'FCM cihaz jetonu' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  token!: string;

  @ApiProperty({ enum: ['ios', 'android'] })
  @IsIn(['ios', 'android'])
  platform!: 'ios' | 'android';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersion?: string;
}

export class RemoveVetDeviceDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  token!: string;
}

export class DeleteOwnerAccountDto {
  @ApiProperty({ description: 'Yanlışlıkla silmeye karşı true olmalı' })
  @Equals(true)
  confirm!: boolean;
}

export class ListAppointmentRequestsQueryDto {
  @ApiPropertyOptional({ enum: APPOINTMENT_REQUEST_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(APPOINTMENT_REQUEST_STATUSES)
  status?: AppointmentRequestStatus;
}

export class ApproveAppointmentRequestDto {
  @ApiProperty({ description: 'Randevunun yazılacağı hekim' })
  @IsString()
  @IsNotEmpty()
  doctorId!: string;

  @ApiProperty({ example: 'checkup' })
  @IsString()
  @IsNotEmpty()
  type!: string;

  @ApiPropertyOptional({ description: 'Saat değişecekse; endAt ile birlikte gönderilir' })
  @IsOptional()
  @IsISO8601()
  beginAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  endAt?: string;
}

export class RejectAppointmentRequestDto {
  @ApiPropertyOptional({ description: 'Müşteriye gösterilir' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
