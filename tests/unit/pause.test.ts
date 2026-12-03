/**
 * La pause du site : l'état dans le journal, le garde des routes, et le repli —
 * un état illisible masque le CV.
 */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {requestBlocked, sitePaused} from '@/app/_lib/visit';

const journal = vi.hoisted(() => ({
  isSitePaused: vi.fn(),
  blockVerdict: vi.fn(() => ({byIp: false, byVisitor: false})),
  isBlocked: () => false
}));
vi.mock('@/journal', () => journal);

const requete = (userAgent = 'Mozilla/5.0') => ({headers: new Headers({'user-agent': userAgent})});

beforeEach(() => {
  journal.isSitePaused.mockReset();
});

describe('le garde de la pause', () => {
  it('en ligne, les routes servent', async () => {
    journal.isSitePaused.mockReturnValue(false);
    expect(await requestBlocked(requete(), null)).toBe(false);
  });

  it('en pause, les routes refusent tout le monde — visiteur connu et test de fumée compris', async () => {
    journal.isSitePaused.mockReturnValue(true);
    expect(await requestBlocked(requete(), null)).toBe(true);
    expect(await requestBlocked(requete('cv-site-smoke/1.0'), null)).toBe(true);
    expect(await requestBlocked(requete(), {blocked: false} as never)).toBe(true);
  });

  it('un état illisible vaut la pause', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    journal.isSitePaused.mockImplementation(() => {
      throw new Error('database is locked');
    });
    expect(await sitePaused()).toBe(true);
  });
});

describe('chaque page demande lʼétat avant de lire le contenu', () => {
  it.each(['[locale]/page.tsx', '[locale]/_components/prose-page.tsx'])('%s', (fichier) => {
    const source = readFileSync(fileURLToPath(new URL(`../../src/app/(site)/${fichier}`, import.meta.url)), 'utf8');
    const garde = source.indexOf('return <StandbyMessage />');
    expect(garde).toBeGreaterThan(-1);
    expect(garde).toBeLessThan(source.indexOf("import('@/content')"));
  });
});
