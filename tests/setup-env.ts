import {vi} from 'vitest';
/**
 * Environnement de base des tests unitaires.
 *
 * Aucune valeur réelle : la clé est factice, le contenu pointe vers les fixtures
 * fictives du dépôt et les données vers un répertoire temporaire, supprimé à la
 * fin du fichier de test. Les tests qui éprouvent une configuration incomplète
 * modifient ces variables eux-mêmes.
 */
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterAll} from 'vitest';

const fixtures = fileURLToPath(new URL('./fixtures/content', import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), 'cv-site-tests-'));

process.env.ANTHROPIC_API_KEY = 'cle-de-test-sans-valeur';
// Un port fermé : un appel au modèle qui échapperait à un simulacre échoue
// immédiatement (connexion refusée) au lieu d'atteindre l'API réelle et de coûter.
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
process.env.CONTENT_DIR = fixtures;
process.env.DATA_DIR = dataDir;
process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:3000';
process.env.HOSTNAME = '127.0.0.1';
process.env.PORT = '3000';
process.env.ADMIN_DEV = '0';

afterAll(() => {
  rmSync(dataDir, {recursive: true, force: true});
});

// `connection()` n'existe que dans une requête servie par Next ; en test
// unitaire, il n'y a rien à attendre. Que le build n'ouvre pas la base se prouve
// sur le vrai build (`tests/e2e/build-sans-base.mjs`).
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => {}
}));
