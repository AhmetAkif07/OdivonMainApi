// Firestore emülatörüne canlıdan SINIRLI bir kopya alır: verdiğiniz hesapların users profili,
// işletmesi (tenants/{id}) ve işletmenin alt koleksiyonlarından koleksiyon başına en fazla N belge.
// Canlı tarafta yalnızca OKUR, okuma sayısı --max-reads ile sınırlıdır; yazma yalnızca emülatöre.
//
//   npm run emu:seed -- --email siz@ornek.com --dry-run    (yalnızca tahmin: count() ile, çok ucuz)
//   npm run emu:seed -- --email siz@ornek.com              (kopyala, varsayılan en fazla 3000 okuma)
//   npm run emu:seed -- --tenant <tenantId> --per-collection 100 --max-reads 1500
//
// Seçenekler:
//   --email <e-posta>        (tekrarlanabilir) hesabın users/{uid} + işletmesi kopyalanır
//   --tenant <id>            (tekrarlanabilir) işletmeyi doğrudan kopyalar
//   --per-collection <n>     alt koleksiyon başına en fazla belge (varsayılan 200)
//   --max-reads <n>          canlıdan en fazla okuma (varsayılan 3000; Spark günlük kotası 50.000)
//   --include <a,b>          varsayılan olarak atlanan log koleksiyonlarını yine de kopyala
//   --dry-run                kopyalamadan önce ne kadar okuma gerektiğini göster
//
// Önce emülatör açık olmalı (npm run start:emu ya da firebase emulators:start --only firestore).
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Firestore as RawFirestore } from '@google-cloud/firestore';
import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { DocumentReference, getFirestore } from 'firebase-admin/firestore';

const EMULATOR = { host: '127.0.0.1', port: 8080 };
const HUB = 'http://127.0.0.1:4400';
const DATA_DIR = resolve(import.meta.dirname, '..', '.emulator-data');
/** Logs and history: large, rarely needed locally. --include brings them back. */
const SKIP_BY_DEFAULT = new Set([
  'auditLogs',
  'communicationLogs',
  'versionHistory',
  'gymAccessLogs',
  'gymNotifications',
  'notifications',
  'smsLogs',
  'mailLogs',
  'stockMovements',
  'cashMovements',
]);
const ROOT_SMALL = ['platformSettings', 'platformBackends'];

function loadEnv(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 0) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnv(resolve(import.meta.dirname, '..', '.env'));
// The source must be production: an emulator host here would make the SDK read the emulator.
delete process.env.FIRESTORE_EMULATOR_HOST;
delete process.env.FIREBASE_AUTH_EMULATOR_HOST;

const args = process.argv.slice(2);
const many = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const one = (name, fallback) => many(name)[0] ?? fallback;
const emails = many('--email').map((e) => e.trim().toLowerCase());
const tenantArgs = many('--tenant');
const perCollection = Number(one('--per-collection', 200));
const maxReads = Number(one('--max-reads', 3000));
const include = new Set(one('--include', '').split(',').filter(Boolean));
const dryRun = args.includes('--dry-run');

if (!emails.length && !tenantArgs.length) {
  console.error('Kullanım: npm run emu:seed -- --email <e-posta> [--tenant <id>] [--per-collection 200] [--max-reads 3000] [--dry-run]');
  process.exit(1);
}
const projectId = process.env.FIREBASE_PROJECT_ID;
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
if (!projectId || !clientEmail || !privateKey) {
  console.error('.env içinde FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL ve FIREBASE_PRIVATE_KEY gerekli (kaynak: canlı).');
  process.exit(1);
}

try {
  await fetch(`http://${EMULATOR.host}:${EMULATOR.port}/`, { signal: AbortSignal.timeout(2000) });
} catch {
  console.error(`Firestore emülatörü ${EMULATOR.host}:${EMULATOR.port} adresinde açık değil. Önce: npm run start:emu`);
  process.exit(1);
}

const app = initializeApp({ projectId, credential: cert({ projectId, clientEmail, privateKey }) });
const prod = getFirestore(app);
const auth = getAuth(app);
// ssl:false + host: the SDK talks to the emulator as admin ("Bearer owner"), never to production.
const emu = new RawFirestore({ projectId, host: `${EMULATOR.host}:${EMULATOR.port}`, ssl: false });

let reads = 0;
let writes = 0;
const writer = emu.bulkWriter();

function budget(n) {
  if (reads + n > maxReads) {
    throw new Error(`--max-reads ${maxReads} aşılacaktı (şu ana kadar ${reads}). Daha küçük --per-collection deneyin.`);
  }
}

/** Document references inside data point at the production client; re-point them at the emulator. */
function remap(value) {
  if (value instanceof DocumentReference) return emu.doc(value.path);
  if (Array.isArray(value)) return value.map(remap);
  if (value && typeof value === 'object' && value.constructor === Object) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remap(v)]));
  }
  return value;
}

function put(snap) {
  if (!snap.exists) return;
  if (!dryRun) writer.set(emu.doc(snap.ref.path), remap(snap.data()));
  writes++;
}

async function getDoc(path) {
  budget(1);
  const snap = await prod.doc(path).get();
  reads += 1;
  put(snap);
  return snap;
}

/** count() first (1 read per 1000 entries), so the budget is checked before the real read. */
async function copyCollection(col, limit) {
  budget(1);
  const total = (await col.count().get()).data().count;
  reads += Math.max(1, Math.ceil(total / 1000));
  const n = Math.min(total, limit);
  const label = col.path ?? `${col._queryOptions?.collectionId ?? 'sorgu'} (filtreli)`;
  if (dryRun || n === 0) {
    console.log(`  ${label}: ${total} belge${dryRun ? `, ${n} kopyalanacak` : ''}`);
    return n;
  }
  budget(n);
  const snap = await col.limit(n).get();
  reads += Math.max(1, snap.size);
  snap.forEach(put);
  console.log(`  ${label}: ${snap.size}/${total}`);
  return snap.size;
}

async function copyTenant(tenantId) {
  console.log(`İşletme ${tenantId}`);
  const tenant = await getDoc(`tenants/${tenantId}`);
  if (!tenant.exists) {
    console.log('  (bulunamadı)');
    return;
  }
  budget(1);
  const subs = await prod.doc(`tenants/${tenantId}`).listCollections();
  reads += 1;
  let estimate = 0;
  for (const col of subs) {
    if (SKIP_BY_DEFAULT.has(col.id) && !include.has(col.id)) {
      console.log(`  ${col.path}: atlandı (log; --include ${col.id})`);
      continue;
    }
    estimate += await copyCollection(col, perCollection);
  }
  // Staff and members who sign in to this tenant.
  estimate += await copyCollection(prod.collection('users').where('tenantId', '==', tenantId), perCollection);
  if (dryRun) console.log(`  → kopyalama yaklaşık ${estimate} okuma`);
}

try {
  const tenantIds = new Set(tenantArgs);
  for (const email of emails) {
    const user = await auth.getUserByEmail(email).catch(() => null);
    if (!user) {
      console.log(`Hesap bulunamadı: ${email}`);
      continue;
    }
    const profile = await getDoc(`users/${user.uid}`);
    await getDoc(`platformAdmins/${user.uid}`);
    const tenantId = profile.exists ? profile.get('tenantId') : null;
    console.log(`${email}: uid=${user.uid} tenantId=${tenantId ?? '-'}`);
    if (tenantId) tenantIds.add(tenantId);
  }
  console.log('Platform ayarları');
  for (const name of ROOT_SMALL) await copyCollection(prod.collection(name), 50);
  for (const tenantId of tenantIds) await copyTenant(tenantId);
  await writer.close();
  console.log(`${dryRun ? '[DRY-RUN] ' : ''}canlıdan ${reads} okuma, emülatöre ${dryRun ? 0 : writes} yazma.`);
  if (!dryRun) {
    const res = await fetch(`${HUB}/_admin/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: DATA_DIR, initiatedBy: 'emu-seed' }),
    }).catch(() => null);
    console.log(res?.ok ? `Emülatör verisi kaydedildi: ${DATA_DIR}` : 'Emülatör verisi diske yazılamadı (emülatör kapanırken kaydeder).');
  }
} catch (error) {
  await writer.close().catch(() => {});
  console.error(`Durdu: ${error.message} (canlıdan ${reads} okuma yapıldı)`);
  process.exit(1);
} finally {
  await emu.terminate().catch(() => {});
}
