import { IsEmail, IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class ListUsersQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsString()
  tenantId?: string;

  @IsOptional()
  @IsEnum(['active', 'inactive'])
  status?: 'active' | 'inactive';

  /** exists (default): Firebase Auth accounts. missing: Firestore profiles whose Auth account is gone. */
  @IsOptional()
  @IsEnum(['exists', 'missing', 'all'])
  auth?: 'exists' | 'missing' | 'all';

  @IsOptional()
  @IsEnum(['true', 'false'])
  emailVerified?: 'true' | 'false';

  @IsOptional()
  page?: string;

  @IsOptional()
  pageSize?: string;
}

export class DeletePlatformUserDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

export class UpdatePlatformUserDto {
  @IsOptional()
  @IsEnum(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  /** Login e-mail: changed on the Firebase Auth account and the profile together. */
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  /** Empty string clears the phone. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  /** The owner role is not assigned here; an owner's role cannot be changed either. */
  @IsOptional()
  @IsIn(['admin', 'user'])
  role?: 'admin' | 'user';
}
