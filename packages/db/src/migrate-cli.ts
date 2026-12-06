import { migrate } from './migrate';

const url = process.env.DATABASE_MIGRATOR_URL;
if (!url) {
  console.error('DATABASE_MIGRATOR_URL saknas');
  process.exit(1);
}
const applied = await migrate(url);
console.log(applied.length ? `Klart: ${applied.length} migrering(ar) körda.` : 'Databasen är redan uppdaterad.');
