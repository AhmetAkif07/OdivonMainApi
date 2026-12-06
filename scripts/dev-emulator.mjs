// Yerel geliştirme: API'yi canlı Firestore yerine Firestore emülatörüne bağlar (kota harcamaz).
//
//   npm run start:emu
//
// Firestore emülatörünü başlatır (çalışmıyorsa), `.emulator-data/` varsa onu yükler, sonra
// `nest start --watch`'ı FIRESTORE_EMULATOR_HOST ile açar. Giriş canlı Firebase Auth ile çalışmaya
// devam eder: frontend'ler değişmez, ID token'ları doğrulanır, ama tüm Firestore okuma/yazmaları
// emülatöre gider. Emülatöre veri koymak için: npm run emu:seed -- --email <siz@ornek.com>
//
// Uyarı: personel/üye oluşturma gibi Auth'a yazan akışlar yine CANLI Auth'a yazar.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const HOST = '127.0.0.1:8080';
const HUB = 'http://127.0.0.1:4400';
const DATA_DIR = resolve(root, '.emulator-data');
const children = [];

async function up(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** firebase-tools needs Java 21+; JAVA_HOME/PATH may point at an older JDK while a newer one is installed. */
function javaMajor(javaHome) {
  const bin = javaHome ? join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : 'java';
  if (javaHome && !existsSync(bin)) return 0;
  const out = spawnSync(bin, ['-version'], { encoding: 'utf8' });
  const match = /version "(\d+)/.exec(`${out.stderr ?? ''}${out.stdout ?? ''}`);
  return match ? Number(match[1]) : 0;
}

function java21Env() {
  if (javaMajor(null) >= 21) return {};
  const roots =
    process.platform === 'win32'
      ? ['C:/Program Files/Eclipse Adoptium', 'C:/Program Files/Microsoft', 'C:/Program Files/Java', 'C:/Program Files/Zulu']
      : ['/usr/lib/jvm', '/Library/Java/JavaVirtualMachines'];
  const homes = [process.env.JAVA_HOME, 'C:/Program Files/Android/Android Studio/jbr'];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const d of readdirSync(r)) homes.push(join(r, d), join(r, d, 'Contents', 'Home'));
  }
  const home = homes.filter(Boolean).find((h) => javaMajor(h) >= 21);
  if (!home) {
    console.error('[emu] Java 21+ bulunamadı (firebase-tools 15 gerektirir). Kurulum: winget install EclipseAdoptium.Temurin.21.JDK');
    return {};
  }
  console.log(`[emu] emülatör için Java: ${home}`);
  return { JAVA_HOME: home, PATH: `${join(home, 'bin')}${delimiter}${process.env.PATH ?? process.env.Path ?? ''}` };
}

/** Windows keeps PATH as "Path": drop every spelling before setting it, or two copies race. */
function mergeEnv(extra) {
  const out = { ...process.env };
  if (extra.PATH) for (const key of Object.keys(out)) if (key.toUpperCase() === 'PATH') delete out[key];
  return { ...out, ...extra };
}

function run(command, args, env = {}) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: mergeEnv(env),
  });
  children.push(child);
  return child;
}

async function exportData() {
  // The hub writes the emulator's data to disk, so it survives even when export-on-exit is skipped.
  try {
    const res = await fetch(`${HUB}/_admin/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: DATA_DIR, initiatedBy: 'dev-emulator' }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) console.log(`[emu] veri kaydedildi: ${DATA_DIR}`);
  } catch {
    // Emulator already gone.
  }
}

let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  await exportData();
  for (const child of children) child.kill('SIGINT');
  setTimeout(() => process.exit(code), 3000).unref();
}
process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));

if (!(await up(`http://${HOST}/`))) {
  const hasData = existsSync(DATA_DIR) && readdirSync(DATA_DIR).length > 0;
  const args = ['emulators:start', '--only', 'firestore', '--export-on-exit', DATA_DIR];
  if (hasData) args.push('--import', DATA_DIR);
  console.log(`[emu] Firestore emülatörü başlatılıyor${hasData ? ' (.emulator-data yükleniyor)' : ' (boş)'}…`);
  run('firebase', args, java21Env()).on('exit', (code) => {
    if (!stopping) {
      console.error(`[emu] emülatör kapandı (kod ${code}).`);
      void stop(code ?? 1);
    }
  });
  const deadline = Date.now() + 90_000;
  while (!(await up(`http://${HOST}/`))) {
    if (Date.now() > deadline) {
      console.error('[emu] Firestore emülatörü 90 sn içinde açılmadı (Java 11+ ve firebase-tools gerekli).');
      await stop(1);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
} else {
  console.log(`[emu] çalışan Firestore emülatörü kullanılıyor: ${HOST}`);
}

console.log(`[emu] API başlatılıyor: Firestore → ${HOST} (emülatör arayüzü: http://127.0.0.1:4000/firestore)`);
run('npx', ['nest', 'start', '--watch'], { FIRESTORE_EMULATOR_HOST: HOST }).on('exit', (code) => {
  if (!stopping) void stop(code ?? 0);
});
