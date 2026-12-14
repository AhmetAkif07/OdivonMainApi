import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CreateDemoRequestDto, PublicPreRegisterDto } from './driving-school.dto';
import { DrivingSchoolService } from './driving-school.service';

@ApiTags('driving-school-public')
@Controller('driving-school/public')
export class DrivingSchoolPublicController {
  constructor(private readonly service: DrivingSchoolService) {}

  @Post('demo-request')
  submitDemo(@Body() dto: CreateDemoRequestDto) {
    return this.service.submitDemoRequest(dto);
  }

  @Get('school/:code')
  resolveSchool(@Param('code') code: string) {
    return this.service.resolvePublicSchool(code);
  }

  @Post('pre-register')
  preRegister(@Body() dto: PublicPreRegisterDto) {
    return this.service.submitPublicPreRegister(dto);
  }
}
