import { Body, Controller, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CreateDemoRequestDto } from './driving-school.dto';
import { DrivingSchoolService } from './driving-school.service';

@ApiTags('driving-school-public')
@Controller('driving-school/public')
export class DrivingSchoolPublicController {
  constructor(private readonly service: DrivingSchoolService) {}

  @Post('demo-request')
  submitDemo(@Body() dto: CreateDemoRequestDto) {
    return this.service.submitDemoRequest(dto);
  }
}
