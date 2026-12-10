import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { readDietMedia, verifyMediaLink } from './diet-media.service';

/**
 * Diet photos stored in R2, behind links MainAPI signs when it returns a record (meal diary,
 * site posts, consent signatures). No login: `<img>` cannot send a token, so the link itself is
 * the permission and expires in 7–14 days.
 */
@ApiExcludeController()
@Controller('diet/media')
export class DietMediaController {
  @Get()
  async get(@Query('k') k: string | undefined, @Query('e') e: string | undefined, @Query('s') s: string | undefined, @Res() res: Response) {
    const key = verifyMediaLink(k, e, s);
    const media = key ? await readDietMedia(key).catch(() => null) : null;
    if (!media) {
      res.set('Cache-Control', 'no-store');
      return res.status(404).type('text/plain').send('Not found');
    }
    res.set({
      'Content-Type': media.contentType,
      'Cache-Control': 'private, max-age=86400',
      // The panels load these from other origins (diet.odivon.com, clinic domains, the app).
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    return res.status(200).send(media.bytes);
  }
}
