/**
 * Joué entre `build` et `start` (`playwright.config.ts`) : **le build n'ouvre
 * pas la base**. `usage.db` vient d'être effacée par la configuration ; si elle
 * existe ici, un rendu au build l'a ouverte. Sur le serveur, ce serait la base
 * de production, migrée avant `npm run migrate` — donc sans que `deploy.ps1`
 * sache quelle copie restaurer en cas de retour arrière (arrivé en v1.7.0).
 */
import {existsSync} from 'node:fs';
import {join} from 'node:path';

const base = join(process.env.DATA_DIR, 'usage.db');
if (existsSync(base)) {
  console.error(`Le build a ouvert la base : ${base} existe avant le démarrage.`);
  process.exit(1);
}
