import { Controller, Get } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseService } from '../firebase/firebase.service';

/** How long one Firestore readiness result is reused per isolate (uptime monitors poll often). */
export const READY_CACHE_MS = 60_000;

@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  private ready: { at: number; check: Promise<void> } | null = null;

  constructor(private readonly firebase: FirebaseService) {}

  /**
   * Liveness only: no Firestore call. Uptime monitors hit this many times an hour, and each
   * listCollections() was a billed read against the shared daily quota.
   */
  @Get()
  @ApiOperation({ summary: 'Public liveness probe (no Firestore call)' })
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Firestore connectivity, one real call per isolate per READY_CACHE_MS; failures are not cached. */
  @Get('ready')
  @ApiOperation({ summary: 'Firestore readiness probe (cached for 60 s)' })
  async readiness(): Promise<{ status: 'ok' }> {
    const now = Date.now();
    if (!this.ready || now - this.ready.at >= READY_CACHE_MS) {
      const check = this.firebase.db.listCollections().then(() => undefined);
      this.ready = { at: now, check };
      check.catch(() => {
        if (this.ready?.check === check) this.ready = null;
      });
    }
    await this.ready.check;
    return { status: 'ok' };
  }
}
