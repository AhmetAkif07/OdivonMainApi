import { Body, Controller, Get, HttpCode, HttpException, Injectable, Logger, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { PRODUCT_MODULES, ProductModule } from '../authorization/constants';
import { ClientThrottlerGuard } from '../http/client-throttler.guard';
import { productBrand } from './password-apps';
import { PasswordLinkService } from './password-link.service';
import { passwordPageHtml, PasswordPageState } from './password-page';

export class PasswordRequestDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty({ enum: PRODUCT_MODULES, description: 'İsteğin yapıldığı ürün' }) @IsIn(PRODUCT_MODULES) product!: ProductModule;
}

export class PasswordCheckDto {
  @ApiProperty({ description: 'E-postadaki bağlantının `kod` değeri' }) @IsString() @MaxLength(128) token!: string;
}

export class PasswordCompleteDto extends PasswordCheckDto {
  @ApiProperty({ minLength: 8, maxLength: 128 }) @IsString() @MinLength(8) @MaxLength(128) password!: string;
}

/** Form fields of the shared page; lengths are checked by hand so the page can show the message. */
export class PasswordPageFormDto extends PasswordCheckDto {
  @IsString() @MaxLength(1024) password!: string;
  /** Read-only field for password managers; ignored. */
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(254) email?: string;
}

/** Limits per caller address also outside production, where the global guard is off. */
@Injectable()
export class PasswordLinkThrottlerGuard extends ClientThrottlerGuard {}

/** Password links of the products: asking for one, and setting the password with it. No sign-in. */
@ApiTags('identity')
@UseGuards(PasswordLinkThrottlerGuard)
@Controller('identity/password')
export class PasswordLinksController {
  private readonly logger = new Logger(PasswordLinksController.name);

  constructor(private readonly passwords: PasswordLinkService) {}

  @Post('request')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 900_000 } })
  @ApiOperation({ summary: 'Şifre yenileme e-postası iste (yanıt her adres için aynı)' })
  request(@Body() dto: PasswordRequestDto) {
    return this.passwords.request(dto.email, dto.product);
  }

  @Post('check')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Şifre bağlantısı geçerli mi?' })
  check(@Body() dto: PasswordCheckDto) {
    return this.passwords.check(dto.token);
  }

  @Post('complete')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  @ApiOperation({ summary: 'Bağlantıyla şifre belirle (bağlantı bir kez kullanılır)' })
  complete(@Body() dto: PasswordCompleteDto) {
    return this.passwords.complete(dto.token, dto.password);
  }

  /** Shared page. Opening it does not use up the link, so mail scanners cannot spend it. */
  @Get()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiExcludeEndpoint()
  async page(@Query('kod') token: unknown, @Res() response: Response) {
    return this.render(response, () => this.form(token));
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  @ApiExcludeEndpoint()
  async submit(@Body() dto: PasswordPageFormDto, @Res() response: Response) {
    return this.render(response, async () => {
      if (dto.password.length < 8 || dto.password.length > 128) {
        return this.form(dto.token, 'Şifre 8 ile 128 karakter arasında olmalı.');
      }
      const { product, loginUrl } = await this.passwords.complete(dto.token, dto.password);
      return { kind: 'done', brand: productBrand(product), loginUrl };
    });
  }

  private async form(token: unknown, error?: string): Promise<PasswordPageState> {
    const link = typeof token === 'string' ? await this.passwords.check(token) : ({ valid: false } as const);
    if (!link.valid) return { kind: 'invalid' };
    return {
      kind: 'form',
      token: token as string,
      setup: link.purpose === 'setup',
      brand: productBrand(link.product),
      name: link.name,
      email: link.email,
      error,
    };
  }

  private async render(response: Response, build: () => Promise<PasswordPageState>) {
    let status = 200;
    let state: PasswordPageState;
    try {
      state = await build();
      if (state.kind === 'invalid') status = 410;
    } catch (error) {
      status = error instanceof HttpException ? error.getStatus() : 500;
      state = { kind: status === 410 ? 'invalid' : 'unavailable' };
      if (status >= 500) this.logger.error(`Şifre sayfası tamamlanamadı: ${(error as Error).message}`);
    }
    response.set('Cache-Control', 'no-store');
    response.set('Referrer-Policy', 'no-referrer');
    return response.status(status).type('html').send(passwordPageHtml(state));
  }
}
