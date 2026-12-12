import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const source = dirname(require.resolve('swagger-ui-dist/package.json'));
const target = new URL('../.wrangler/assets/docs/', import.meta.url);
await mkdir(target, { recursive: true });
for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
  await copyFile(join(source, file), new URL(file, target));
}
await writeFile(new URL('index.html', target), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Odivon Main API</title><link rel="stylesheet" href="/docs/swagger-ui.css"></head>
<body><div id="swagger-ui"></div><script src="/docs/swagger-ui-bundle.js"></script>
<script src="/docs/init.js"></script></body></html>`);
await writeFile(new URL('init.js', target),
  'window.onload = () => SwaggerUIBundle({url:"/docs-json",dom_id:"#swagger-ui",deepLinking:true});\n');
// Files kept in the repo and served as-is (exercise illustrations, see system-exercise-media.ts).
await cp(new URL('../static/', import.meta.url), new URL('../', target), { recursive: true });
await writeFile(new URL('../_headers', target),
  '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: default-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data:; frame-ancestors \'none\'\n/docs-json\n  Content-Type: application/json; charset=utf-8\n/exercise-media/*\n  Cache-Control: public, max-age=31536000, immutable\n  Access-Control-Allow-Origin: *\n/widget/*\n  Cache-Control: public, max-age=300\n  Access-Control-Allow-Origin: *\n  Cross-Origin-Resource-Policy: cross-origin\n');
