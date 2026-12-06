import { config as loadDotenv } from 'dotenv';
import { bootstrap } from './bootstrap';
import { DirectMongoBackend } from './shared/ai-data/mongo-backend';
import { SqliteOpsDatabase } from './shared/ops-db/sqlite-ops-db';

loadDotenv();
if (!process.env.FIRESTORE_EMULATOR_HOST && process.env.NODE_ENV !== 'production') {
  // Local Nest on production Firestore spends the shared daily quota (Spark: 50K reads).
  console.warn(
    '[firestore] Yerel API CANLI Firestore\'a bağlı: her okuma kotadan düşer. ' +
      'Emülatör için: npm run start:emu (veri: npm run emu:seed -- --email <e-posta>)',
  );
}
// D1 stand-in for local runs: a SQLite file with the same migrations (OPS_DB_SQLITE=off: Firestore only).
const opsFile = process.env.OPS_DB_SQLITE ?? '.ops-db/dev.sqlite';
// OdivonAI / sales data (Faz 3.2): Atlas when MONGODB_URI is set, otherwise Firestore as before.
const mongoUri = process.env.MONGODB_URI;
void bootstrap({
  opsDb: opsFile === 'off' ? null : new SqliteOpsDatabase(opsFile),
  aiData: mongoUri ? new DirectMongoBackend(mongoUri, process.env.MONGODB_DB || undefined) : null,
});
