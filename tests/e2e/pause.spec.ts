import {expect, test, type APIResponse} from '@playwright/test';
import en from '../../messages/en.json';
import fr from '../../messages/fr.json';
import {lire, ULID} from './chat-helpers';

/**
 * Preuve navigateur de la pause du site, contre l'artefact de production. La
 * pause est **globale** : ce fichier tourne seul, après tous les autres
 * (`playwright.config.ts`), et remet le site en ligne quoi qu'il arrive.
 */
const NOM = /Camille|Durand/;
const DOCUMENTS = [
  ['/fr', fr, 200],
  ['/en', en, 200],
  ['/fr/comment', fr, 200],
  ['/en/mentions', en, 200],
  ['/fr/chemin-inexistant', fr, 404]
] as const;

function cookiesRecus(response: APIResponse): {sessionId: string; cookie: string} {
  const recus = response
    .headersArray()
    .filter(({name}) => name.toLowerCase() === 'set-cookie')
    .map(({value}) => value.split(';')[0]!);
  const sessionId = recus.find((c) => c.startsWith('cv_session='))?.slice('cv_session='.length).split('.')[0];
  expect(sessionId).toMatch(ULID);
  return {sessionId: sessionId!, cookie: recus.join('; ')};
}

// Un seul à la fois : l'état est le même pour tous.
test.describe.configure({mode: 'serial'});

test.afterEach(async ({request}) => {
  await request.post('/admin/api/pause', {
    headers: {'sec-fetch-site': 'same-origin'},
    form: {etat: 'en-ligne', from: '/admin'},
    maxRedirects: 0
  });
});

test('mettre en pause depuis /admin : un message et rien dʼautre, visites journalisées, routes fermées, puis remise en ligne', async ({
  page,
  browser,
  request
}, testInfo) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', {name: 'CV en ligne'})).toBeVisible();
  await page.getByText('Mettre le CV en pause…').click();
  await page.getByRole('button', {name: 'Confirmer la mise en pause'}).click();
  await expect(page.getByRole('heading', {name: 'CV en pause'})).toBeVisible();
  await page.screenshot({path: testInfo.outputPath('admin-pause.png'), fullPage: true});

  for (const javaScriptEnabled of [true, false]) {
    const userAgent = `pause-spec/${testInfo.testId}/${javaScriptEnabled}`;
    const contexte = await browser.newContext({javaScriptEnabled, userAgent});
    const visiteur = await contexte.newPage();
    for (const [chemin, messages, statut] of DOCUMENTS) {
      const response = await visiteur.goto(chemin);
      expect(response!.status(), chemin).toBe(statut);
      await expect(visiteur.locator('body'), chemin).toHaveText(messages.standby.message, {useInnerText: true});
      await expect(visiteur, chemin).toHaveTitle(messages.standby.title);
      await expect(visiteur.locator('a, button, img, input, textarea'), chemin).toHaveCount(0);
      const html = await response!.text();
      expect(html, chemin).not.toMatch(NOM);
      // La marque que le test de fumée cherche (sur une 404, le corps est rendu par le navigateur).
      if (statut === 200) expect(html, chemin).toContain('<main data-standby');
    }
    // La sonde à un segment : son corps est rendu par le navigateur, rien sans
    // script. Dans les deux cas, ni titre ni corps ne nomment personne.
    const sonde = await visiteur.goto('/wp-login.php');
    expect(sonde!.status()).toBe(404);
    expect(await sonde!.text()).not.toMatch(NOM);
    await expect(visiteur.locator('body')).toHaveText(javaScriptEnabled ? fr.standby.message : '', {useInnerText: true});
    await visiteur.goto('/fr');
    await visiteur.screenshot({path: testInfo.outputPath(`pause-js-${javaScriptEnabled}.png`)});
    // La visite est journalisée, comme avant.
    expect(lire<{n: number}>('SELECT count(*) AS n FROM session WHERE user_agent = ?', userAgent)[0]!.n).toBe(1);
    await contexte.close();
  }

  // La requête de flux de l'App Router, qui peut sauter le layout.
  const flux = await request.get('/fr', {headers: {rsc: '1'}});
  expect(await flux.text()).not.toMatch(NOM);

  // Les routes : un `404` nu, pour un visiteur pourvu de cookies comme sans.
  const visite = await request.get('/fr', {headers: {'user-agent': `pause-spec/${testInfo.testId}/api`}});
  const {sessionId, cookie} = cookiesRecus(visite);
  const avec = {cookie, 'user-agent': `pause-spec/${testInfo.testId}/api`};
  for (const headers of [avec, {'user-agent': 'pause-spec/nu', cookie: ''}]) {
    for (const chemin of ['/api/questions/lic-01?lang=fr', '/api/contact/phone', '/api/contact/email', '/api/references/reference-fictive/contact', '/api/photo?s=2']) {
      const response = await request.get(chemin, {headers});
      expect(response.status(), chemin).toBe(404);
      expect(await response.text(), chemin).toBe('');
    }
  }
  for (const [chemin, data] of [
    ['/api/chat', {question: 'Quel est son parcours ?', lang: 'fr'}],
    ['/api/match', {ad: 'Poste fictif, dix ans demandés, disponibilité immédiate.', lang: 'fr'}]
  ] as const) {
    expect((await request.post(chemin, {headers: avec, data})).status(), chemin).toBe(404);
  }
  expect(lire<{n: number}>('SELECT count(*) AS n FROM exchange WHERE session_id = ?', sessionId)[0]!.n).toBe(0);

  await page.goto('/admin');
  await page.getByText('Remettre le CV en ligne…').click();
  await page.getByRole('button', {name: 'Confirmer la remise en ligne'}).click();
  await expect(page.getByRole('heading', {name: 'CV en ligne'})).toBeVisible();

  await page.goto('/fr');
  await expect(page.locator('body')).toContainText(NOM);
  await expect(page.getByRole('region', {name: fr.assistant.eyebrow})).toBeVisible();
  expect((await request.get('/api/questions/lic-01?lang=fr')).status()).toBe(200);
});

test('une origine étrangère ne met pas le site en pause', async ({request}) => {
  const response = await request.post('/admin/api/pause', {
    headers: {'sec-fetch-site': 'cross-site'},
    form: {etat: 'pause', from: '/admin'},
    maxRedirects: 0
  });
  expect(response.status()).toBe(403);
  expect(await (await request.get('/fr')).text()).not.toContain('<main data-standby');
});
