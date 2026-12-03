# cv-site

Site CV bilingue, interrogeable, pour `cv.jnouvelle.com`. **Dépôt public de code
uniquement** : le contenu (CV, questions/réponses, photo) est privé et vit dans
`CONTENT_DIR`, hors de ce dépôt.

## Prérequis

- Node.js 24 LTS (`engines` l'impose à l'installation).
- Un `.env.local` complet — copier `.env.example` et remplir. Le **démarrage**
  échoue tant qu'une variable requise manque ; le build, lui, n'a besoin
  d'aucun secret. `ANTHROPIC_BASE_URL` reste **vide** hors des tests : c'est
  l'adresse du simulateur, jamais celle de l'API réelle.

## Vérifier le dépôt

```sh
npm run verify
```

C'est **la** commande de vérification : elle enchaîne `lint`, `typecheck`,
`test` et `test:e2e`. Rien n'est considéré vérifié tant qu'elle n'est pas verte
— en particulier `noindex`, l'attribut `lang`, les cookies de visite et leur
`Cache-Control`, le texte de l'assistant qui arrive au fil de l'eau, qui ne
sont prouvés que par le navigateur. Les tests navigateur construisent et
servent l'**artefact de production** : `next dev` réécrit `Cache-Control` pour
son rechargement à chaud et masquerait le comportement réel. Ils lancent aussi
un **simulateur de l'API du modèle** (`tests/e2e/model-stub/server.mjs`) :
aucun test n'appelle l'API réelle, rien n'est facturé. La **suite adverse**
contre l'API réelle est à part, coûte de l'argent et se lance sur demande :
voir « La suite adverse » plus bas.

## Scripts

| Commande | Effet |
| --- | --- |
| `npm run dev` | Développement sur `http://127.0.0.1:3000` |
| `npm run build` | Build autonome, puis `postbuild` : `.next/static` et `public/` recopiés dans `.next/standalone` — l'artefact complet |
| `npm run start` | Sert l'artefact : `node start.mjs` — charge `.env.local` (l'environnement prime), force `127.0.0.1`, importe `server.js` |
| `npm run migrate` | Met `usage.db` au schéma de ce code, copie de sauvegarde comprise, et dit ce qu'il a fait — sort `0` sans rien faire s'il n'y a rien à jouer ; `deploy.ps1` l'appelle après le build, avant la bascule |
| `npm run lint` | ESLint, frontières de couches comprises |
| `npm run typecheck` | `next typegen` puis `tsc --noEmit` |
| `npm run test` | Tests unitaires (Vitest) |
| `npm run test:e2e` | Tests navigateur (Playwright ; construit puis sert l'artefact de production) |
| `npm run verify` | Les quatre précédents, dans l'ordre |
| `npm run test:smoke -- --base-url <url> [--behind-proxy]` | Test de fumée contre une **URL réelle** (production, ou l'artefact local) — sans appel au modèle ; `--behind-proxy` exige ce que Caddy fournit, et un test sauté y vaut échec ; voir « Déploiement » |
| `npm run test:adversarial` | La suite adverse contre l'**API réelle** (AD-12) — **payante**, hors `verify`, sur demande, avec `ADVERSARIAL_CONFIRM=<date du jour>` ; voir plus bas |
| `npm run check:content` | Valide le contenu **réel** de `CONTENT_DIR`, jeu adverse compris — hors `verify` |
| `npm run stub` | Lance le simulateur de l'API du modèle (`MODEL_STUB_PORT`, 3901 par défaut) — pour un essai à la main |

## Le contenu, et pourquoi il n'est pas ici

Le CV et les réponses aux questions de recrutement sont des **données
personnelles**. Elles ne sont pas dans ce dépôt et n'y entreront jamais (AD-2) :
le code les lit au démarrage dans `CONTENT_DIR`, qui contient `cv.yaml`,
`qa.fr.md`, `qa.en.md` (optionnel), `assets/` et `tests/adversarial.yaml`
(le jeu de la suite adverse, AD-12). Le dépôt ne contient que
`tests/fixtures/content/` — un jeu **fictif**, valide selon le même schéma, sur
lequel tournent tous les tests. C'est pourquoi `npm run verify` est vert sur une
machine qui n'a pas le dépôt privé.

Un contenu invalide **arrête le démarrage** : mieux vaut ne rien servir qu'une
page dégradée ou une réponse approximative. Pour corriger sans relancer le
serveur à chaque faute, `check:content` fait le même travail en ligne de commande
et rapporte **toutes** les anomalies d'un coup, fichier et ligne à l'appui, plus
un état des lieux : entrées par langue, statuts, écarts d'identifiants entre le
français et l'anglais, champs ignorés.

```sh
npm run check:content                       # CONTENT_DIR pris dans l'env ou .env.local
npm run check:content -- c:/chemin/content
```

Il ne fait pas partie de `verify`, qui doit rester exécutable sans le contenu
réel. Rien de ce qu'il affiche n'est le corps d'une entrée.

Ce que le site expose du CV est décidé une fois, par **liste blanche**, dans
[`src/content/projections.ts`](./src/content/projections.ts) : deux projections
distinctes, `display` pour la page et `agent` pour le modèle (AD-8). Un champ
ajouté à `cv.yaml` ne sort de nulle part tant qu'il n'a pas été ajouté là — et
`tests/unit/projection-leak.test.ts` échoue s'il en sort quand même.

Quatre règles méritent d'être connues avant de toucher au contenu :

- **Chaque nœud citable porte un `id` écrit à la main** — `experiences`, `competences`,
  `formation`, `certifications`, `certificats_travail`. Ces identifiants deviennent
  des clés de citation (`cv:experiences.<id>`, AD-4) : renommer un libellé ou
  intervertir deux entrées ne doit pas déplacer une citation déjà émise. Le
  démarrage échoue si un `id` manque ou apparaît deux fois.
- **`certifications` et `certificats_travail` sont deux choses.** La
  première porte les certifications obtenues, affichées avec leur lien public de
  vérification ; la seconde les attestations d'employeur, dont le signataire ne
  sort d'aucune projection (AD-8). Deux mots proches, aucun rapport : la page du CV
  n'affiche que la première, et ce que `certifications` documente doit rester
  d'accord avec la réponse `for-03` du corpus — sans quoi l'assistant dément la
  page qu'il commente.
- **Le corps d'une réponse part au modèle tel quel.** Les seuls marqueurs sont
  `PRIVÉ` et `PASSE`, seuls sur leur ligne ; « OUI. » ou « SQL, PHP, HTML. » sont
  des réponses ordinaires. Un bloc de code clôturé (```` ``` ````) protège tout ce
  qu'il contient, `####` et `**Réponse :**` cités en exemple compris.
- **`CONTENT_DIR` est un chemin absolu.** Le build autonome se place dans
  `.next/standalone` avant de démarrer ; `src/env.ts` refuse un chemin relatif
  plutôt que de faire chercher un `cv.yaml` fantôme.

## Structure

Monolithe modulaire en couches, un seul processus Next.js. Les dépendances
pointent vers l'intérieur ; une flèche absente du graphe est interdite.

**Le graphe fait foi dans [`layers.config.mjs`](./layers.config.mjs)** — et
nulle part ailleurs. `eslint.config.mjs` en tire les règles de lint,
`tests/unit/layers.test.ts` les vérifications que le lint ne peut pas faire
(imports dynamiques). Modifier une frontière, c'est modifier ce fichier.

| Répertoire | Rôle |
| --- | --- |
| `src/content/` | Chargement et validation du contenu de `CONTENT_DIR`, projections `display` / `agent` |
| `src/knowledge/` | Index de récupération lexicale par langue, noyau, index des titres |
| `src/agent/` | `ask()` / `match()`, passerelle Anthropic, plafond de dépense, citations |
| `src/journal/` | Seul propriétaire de `usage.db` : visiteurs, sessions, échanges |
| `src/app/`, `src/proxy.ts` | Routes, cookies, i18n, rendu — deux racines : `(site)` (le CV, `[locale]`, les deux pages de prose `comment/` et `mentions/`, journalisées) et `(admin)` (`/admin`, français, jamais journalisé) ; `global-not-found.tsx`, la 404 de toute URL sans route |
| `src/env.ts`, `src/lib/`, `src/i18n/` | Code partagé — n'importe **aucune** couche |
| `src/instrumentation.ts`, `src/lib/startup.ts` | Amorçage : configuration, contenu, connaissance, puis journal, avant la première requête |
| `messages/` | Textes d'interface `fr` / `en` |
| `docs/` | [`decisions.md`](./docs/decisions.md) : les dix-sept décisions d'architecture (AD-1 à AD-17), titre et règle en une ligne chacune — ce que les commentaires `AD-n` du code désignent |
| `raw-text-loader.cjs` | À la racine, avec la configuration : le chargeur qui inline un `.md` du projet comme chaîne au build (les textes des pages de prose) |
| `scripts/` | Outils hors application : `check:content`, `postbuild` (artefact complet), `smoke` (lance le test de fumée) |
| `start.mjs` | À la racine : le démarrage en production — `.env.local`, boucle locale, artefact (voir « Déploiement ») |
| `tests/adversarial/` | La suite adverse (AD-12) : le schéma du jeu, le runner, le test contre l'API réelle — hors `verify` |
| `tests/fixtures/content/` | Contenu **fictif** : les tests ne tournent que dessus — `tests/adversarial.yaml` y est le mini-jeu du runner |
| `tests/fixtures/data/` | `DATA_DIR` des tests navigateur, créé par `playwright.config.ts`, ignoré par Git |
| `tests/e2e/model-stub/` | Le simulateur de l'API du modèle des tests navigateur, et ses scénarios |
| `tests/smoke/` | Le test de fumée contre une URL réelle (`playwright.smoke.config.ts`, sans `webServer`) — hors `verify` |

`src/proxy.ts` est le seul endroit qui pose un cookie — et il n'en pose aucun
sur `/admin*` ; `src/env.ts` la seule porte d'entrée de la configuration ; `src/content/` le seul module qui lit
`CONTENT_DIR` ; `src/journal/` le seul qui ouvre `usage.db` ;
`src/agent/gateway.ts` le seul qui importe le SDK du modèle. Next 16 remplace
`middleware.ts` par `proxy.ts` : il n'y a pas de `middleware.ts` dans ce dépôt.

## Le journal des visites

Chaque document du site — page, 404 — et chaque geste réel du visiteur (les
coordonnées à la demande, une question du premier écran) passent par
[`journal.touchSession()`](./src/journal/index.ts)
(AD-14) : la première apparition d'un `cv_session` crée la session, avec
l'adresse, le navigateur, la provenance et la langue ; les suivantes ne font
qu'avancer `last_seen_at`. Un `cv_visitor` jamais vu est un nouveau visiteur,
qu'il vienne d'un cookie effacé ou d'un identifiant choisi : les cookies ne sont
pas signés, et c'est une décision — l'identité de visiteur est une étiquette du
journal, pas une autorisation. Une session présentée avec le cookie d'un autre
visiteur n'est pas écrite. Une question du premier écran insère en plus un
`exchange` de sorte `hero` (`journal.addExchange()`), finalisé d'emblée : coût
nul, aucun jeton, la clé de citation de l'entrée en source — cent par session
au plus, au-delà la réponse est servie sans être journalisée. Une question
libre suit la séquence d'AD-6 : `reserveExchange()` en `pending` **avant**
l'appel, `finalizeExchange()` après, avec les quatre compteurs et le coût réel
(voir « L'assistant » plus bas).

Ce qu'il faut savoir :

- **`usage.db` vit dans `DATA_DIR`, chemin absolu, répertoire existant et
  inscriptible.** Le site ne le crée pas : il refuse de démarrer, comme pour un
  contenu invalide. En mode WAL, SQLite pose `usage.db-wal` et `usage.db-shm` à
  côté ; les trois sont ignorés par Git.
- **Le schéma est versionné** (`PRAGMA user_version`, version 6 depuis la story
  13 : `exchange.kind` admet `hero`, `exchange.status` admet `cap_reached`,
  l'étiquette d'une adresse vit dans sa table `ip_label(ip, label, at)` — plus
  dans `session` —, `session.label` porte l'étiquette du lien par lequel la
  session est arrivée, et `block` les visiteurs écartés du site). Une base plus
  récente que le code est refusée.
- **Une base plus ancienne est migrée à l'ouverture**
  ([`src/journal/migrations.ts`](./src/journal/migrations.ts), story 12) : un
  tableau de pas `n → n+1`, chacun dans **une** transaction avec le nouveau
  `user_version`, précédés d'une copie de la base par `VACUUM INTO` dans
  `DATA_DIR`, nommée d'après la version **quittée** — `usage-v5.db` pour le
  prochain déploiement, puisque la production est en version 5. Un pas
  n'ajoute que ce qui manque, ne supprime rien, et se rejoue sans effet ; une
  base en lecture seule est refusée **avant** que la moindre copie soit écrite.
  La migration a lieu **dans `applySchema()`** : un processus ne peut donc pas
  démarrer sur une base en retard d'une colonne, et `npm run migrate` n'est
  qu'une ouverture-fermeture ([`scripts/migrate.mjs`](./scripts/migrate.mjs))
  pour que `deploy.ps1` la provoque au bon moment — après le build, avant la
  bascule. **Le prix est explicite : une base migrée n'ouvre plus avec le code
  précédent**, qui refuse une version plus récente que lui. Le retour arrière
  d'un déploiement joué après une migration exige donc de **restaurer la
  copie** (`usage.db` seul, sans ses compagnons `-wal` et `-shm`) avant de
  redéployer le tag d'avant — c'est écrit aussi dans `dotfiles/vps/vps.md`.
  Les versions 1 à 3 n'ont jamais atteint la production et n'ont pas de pas :
  une telle base est refusée, avec le remède — la recréer.
- **La fenêtre entre la migration et la bascule n'est sûre que pour des pas
  additifs.** `deploy.ps1` migre avant de basculer : pendant ces quelques
  secondes, c'est la **release précédente** qui sert, sur une base déjà en
  avance d'une version. Elle continue de répondre parce qu'elle tient sa
  connexion depuis son démarrage — elle ne rouvre pas, donc elle ne voit pas le
  refus — et parce qu'un pas n'a **rien retiré** de ce qu'elle lit. C'est donc
  une contrainte sur les pas, pas une propriété du mécanisme : un pas qui
  retirerait ou renommerait une colonne, ou qui resserrerait une contrainte sur
  ce que l'ancien code écrit, casserait la production dans cette fenêtre. Un tel
  changement demanderait une autre chorégraphie (ajouter, déployer, migrer les
  données, puis retirer au déploiement suivant) — et AD-7 interdit de toute
  façon de retirer quoi que ce soit.
- **Un lien traçable : `?l=<libellé>`** (story 12). Jérémie envoie l'adresse du
  site à une personne nommée, avec un libellé au bout —
  `https://cv.jnouvelle.com/fr?l=a7f3`. Le proxy, seul endroit qui pose un
  cookie, valide le paramètre (1 à 32 caractères de `[A-Za-z0-9_-]` ; toute
  autre valeur est **ignorée en silence**, la page est servie normalement), le
  relaie par un cookie court `cv_label` et **redirige en `302` vers la même
  adresse sans le paramètre**, les autres paramètres conservés, en passant par
  le routage de langue (`/?l=…` mène à `/fr` en un seul saut) : le visiteur ne
  le voit jamais dans sa barre d'adresse. La requête suivante crée la session
  avec l'étiquette — `session.label`, posée à la **création**, jamais écrasée,
  jamais recopiée sur le visiteur — et le proxy efface le cookie sur cette
  même réponse, pour qu'une étiquette ne contamine pas la visite d'après. Un
  retour par une adresse nue crée donc une session sans étiquette : c'est
  voulu — et une arrivée étiquetée sur une session **déjà ouverte** garde
  l'étiquette d'origine, ce que la ligne `visit.label_dropped` dit dans les
  journaux. `/admin*` n'en consomme rien, mais y efface le relais : Jérémie est
  précisément celui qui clique ses propres liens avant d'aller voir l'admin.
  L'admin l'affiche (colonne « Lien », et une ligne sur la fiche de session),
  comme du **texte** ; Jérémie promeut ensuite à la main, en nommant le
  visiteur ou l'adresse. Les libellés restent **opaques** — ils ne nomment
  personne : ils apparaissent aussi dans le journal d'accès de Caddy, gardé
  quatorze jours.
- **Deux choses à assumer à propos de cette étiquette**, qui ne sont pas des
  oublis. La colonne « Lien » est **déclarative** : n'importe qui peut forger
  un `?l=` du jeu autorisé et se présenter sous l'étiquette d'un autre ; elle
  dit par quel lien une visite s'est annoncée, pas qui elle est — d'où son seul
  usage, aider Jérémie à nommer un visiteur à la main. Et un `?l=` **refusé
  reste dans la barre d'adresse** : le silence est voulu (rien n'apprend à
  l'inconnu ce qui passe ou non), mais la contrepartie est qu'une valeur hors du
  jeu n'est pas retirée de l'URL, contrairement à une valeur acceptée.
- **Le journal n'efface rien** (AD-7) : insertions, plus une liste fermée de
  colonnes modifiables — `session.last_seen_at` ; la finalisation d'un
  échange réservé (`status`, `answer`, `sources`, `citation_ok`, les quatre
  compteurs, `cost_micro_usd`, `latency_ms`), qui n'atteint qu'une ligne
  `pending` ; et les trois choses que l'administrateur écrit, `visitor.name`,
  `visitor.note` et `ip_label.label` (avec son `at`). « Retirer » un nom ou une
  étiquette écrit une chaîne vide, rien n'est supprimé. C'est l'**application**
  qui n'efface rien : un droit à l'effacement s'exerce hors d'elle — sur
  demande, Jérémie efface à la main les données liées à la visite concernée et
  consigne cet effacement, ce que la page « Mentions légales & confidentialité »
  déclare.
  `tests/unit/journal.test.ts` relit les sources de `src/journal/` et y refuse
  `DELETE`, `DROP`, `TRUNCATE` et `REPLACE` — même en commentaire — ainsi que
  tout `UPDATE` qui ne soit pas l'une de ces quatre formes exactes :
  `UPDATE session SET last_seen_at = … WHERE id = ?` (une seule affectation,
  celle-là) ; `UPDATE exchange SET <colonnes de la liste ci-dessus, chacune
  une fois> WHERE id = ? AND status = 'pending'` (exactement cette clause) ;
  `UPDATE visitor SET name = ?, note = ? WHERE id = ?` ;
  `UPDATE ip_label SET label = ?, at = ? WHERE ip = ?` (précédé d'un
  `INSERT OR IGNORE` : une ligne par adresse, jamais remplacée). Un garde
  textuel, pas une preuve exhaustive.
- **Une réservation orpheline se règle au démarrage.** Un processus tué entre
  la réservation et la finalisation laisserait une ligne `pending` comptée
  tout le mois. À l'ouverture, `settleStalePending()` finalise en
  `model_error`, à la réservation, sans réponse ni compteurs, toute ligne
  `pending` vieille de dix minutes ou plus (`PENDING_STALE_MS`), et le dit
  (`journal.pending_settled`, avec le nombre). Le cumul ne change pas : ce
  qui était réservé reste compté, ce qui est juste.
- **Le journal observe, il ne conditionne pas.** Une écriture qui échoue à la
  requête — base verrouillée par un outil externe, disque plein — est dite
  (`journal.write_failed`) et la page est servie quand même. Au démarrage, en
  revanche, un `DATA_DIR` inaccessible ou une `usage.db` en lecture seule
  arrêtent le processus. Le `User-Agent` est borné à 512 caractères ; le
  `Referer` est réduit à son origine et son chemin, sans chaîne de requête.
- **Sauvegarder à chaud, c'est copier trois fichiers** — ou un seul, proprement :
  en mode WAL, une copie de `usage.db` seul peut ignorer les dernières écritures.
  Sur le VPS, `backup.ps1` du cadre commun copie chaque base SQLite par
  `VACUUM INTO`, chaque nuit — une copie cohérente même pendant une écriture ;
  à la main, `sqlite3 usage.db ".backup copie.db"`. Un arrêt brutal du
  service (NSSM ne signale pas) est sûr en mode WAL : rien n'est perdu de ce
  qui a été validé, le point de contrôle se fait à l'ouverture suivante.
- **L'adresse vient de `X-Client-IP`, posé par Caddy** (AD-15), par la seule
  fonction [`clientIp()`](./src/lib/client-ip.ts) : `dev` hors production,
  `unknown` si l'en-tête manque — avec un avertissement, une fois par processus.
  `X-Forwarded-For` n'est jamais lu.
- **Une sonde à extension n'est pas une visite.** `/wp-login.php`, `/.env`,
  `/api/inconnu` : le proxy ne voit pas ces chemins (le matcher exclut ce qui
  porte un point ou commence par `api/`), donc il ne pose **aucun cookie**, et
  sans cookie de visite **rien n'est écrit**. La réponse est un `404`
  `noindex` : pour un chemin à plusieurs segments (`/api/inconnu`), la 404
  globale du site (`src/app/global-not-found.tsx`, un document complet en
  français) ; pour un chemin à un seul segment (`/wp-login.php`), c'est
  `[locale]` qui l'attrape et lève `notFound()` — Next ne sert alors qu'une
  coquille que le navigateur remplit, comme avant la story 8. Un chemin sans
  extension (`/foo`) est redirigé vers `/fr/foo` et journalisé comme toute
  visite du site. `tests/e2e/admin.spec.ts` fixe ces comportements.

## Mettre le CV en pause

Depuis `/admin`, « Mettre le CV en pause » (deux clics, sans JavaScript) retire
le CV immédiatement, sans redémarrage :

- toutes les pages publiques, mentions et adresses inconnues comprises,
  n'affichent qu'une phrase (`standby` du catalogue) — ni nom, ni lien ;
- aucune route ne sert de contenu : questions, photo et coordonnées répondent
  un `404` nu, l'assistant et l'évaluation aussi — hormis leurs refus
  préalables (`400` pour un corps invalide, `401` sans cookie) ;
- les visites restent journalisées, et `/admin` fonctionne comme avant ;
- l'état vit dans la table `site_state` (schéma 7), une ligne par bascule ; il
  survit aux redémarrages et aux déploiements. S'il ne peut pas être lu, le
  site se tient pour en pause. Il n'est jamais lu au build, qui ne doit pas
  ouvrir la base : la suite navigateur le vérifie ;
- le test de fumée reconnaît la pause : sans rien sauter, il exige alors le
  message et des routes fermées, et sa dernière ligne dit l'état observé
  (« Site observé : EN PAUSE ») — à lire après un déploiement ;
- une réponse de l'assistant déjà en cours se termine, et un onglet ouvert
  avant la pause garde ce qu'il affiche jusqu'à son rechargement.

**Après un retour arrière ou une restauration de `usage.db`, revérifier l'état
dans `/admin`.** La copie restaurée peut dater d'avant la mise en pause — et
une version antérieure au schéma 7 l'ignore tout à fait : le CV est alors de
nouveau en ligne, sans que rien le signale.

## Bloquer un visiteur

Depuis la fiche d'une session, « Bloquer ce visiteur » ferme le site à son
auteur sur ses **deux** clés, d'un seul geste (story 13) : l'adresse de la
session et son cookie `cv_visitor`. Le verdict se prend dans
[`recordVisit()`](./src/app/_lib/visit.ts) — le seul passage obligé des visites,
et le seul endroit qui lit déjà le cookie *et* l'adresse. Un document bloqué
reçoit la page des adresses inconnues ; les quatre routes qui servent du
contenu — une question du premier écran, l'assistant, les coordonnées et la
photo — rendent un `404` nu, **avant** toute réservation de dépense. Une route
appelée **sans cookie** consulte l'adresse seule : sans cela, il suffisait
d'effacer ses cookies pour récupérer les réponses, le portrait et le numéro.

Ce qu'il faut savoir :

- **Les deux clés se posent ensemble et se lèvent séparément.** Une adresse est
  souvent partagée — opérateur mobile, entreprise, VPN —, et la lever rouvre le
  site à ceux qui la partagent sans rouvrir le cookie bloqué. La page
  `/admin/blocages` porte le registre, levés compris, borné aux 200 lignes les
  plus récentes — rien ne le purge (AD-7), et le total dit le reste.
- **Un blocage se lève, il ne s'efface pas** (AD-7) : la ligne reste, datée de
  sa levée, et rebloquer en écrit une nouvelle. L'historique des décisions se
  relit — c'est un journal d'audit, pas un effacement déguisé.
- **En IPv6, c'est le préfixe `/64` qui est bloqué**, pas l'adresse exacte :
  chez la plupart des abonnés elle tourne, le préfixe reste. Une IPv4
  encapsulée (`::ffff:192.0.2.1`) est ramenée à son IPv4 — son `/64` serait nul,
  donc partagé par tous. `dev` et `unknown` ne se bloquent **jamais** : la
  seconde est portée par les sondes de santé de `deploy.ps1`, et la bloquer
  fermerait le site à chaque déploiement.
- **Rien ne distingue un bloqué d'une adresse inconnue.** Pas de message, pas
  d'en-tête, et aucun code d'erreur du contrat qui nomme le blocage — le
  panneau de l'assistant l'afficherait. Avec JavaScript, le bloqué voit la page
  « Page introuvable » ; **sans** JavaScript, le corps n'est pas rendu, comme
  pour toute 404 levée pendant le rendu (voir
  [`global-not-found.tsx`](./src/app/global-not-found.tsx)) — c'est exactement
  ce que le site rend déjà à `/wp-login.php`, et c'est mesuré contre ce témoin
  dans [`tests/e2e/blocage.spec.ts`](./tests/e2e/blocage.spec.ts).
- **La colonne « Lien » et la provenance restent déclaratives**, le blocage non :
  ses clés viennent du journal, jamais du formulaire. Rien de ce que le
  navigateur envoie ne choisit *qui* est bloqué.
- **Ce que le blocage ne fait pas.** Il n'empêche pas la requête d'atteindre
  Node : le refus est applicatif, pas posé par Caddy — qui ne connaît pas les
  cookies de visite et ne saurait bloquer qu'une adresse. Il protège le CV et la
  dépense, pas la bande passante — ni la croissance de `usage.db` : la visite
  d'un bloqué crée toujours sa session (voir ci-dessous), donc quelqu'un
  d'insistant fait grossir le journal, de quelques centaines d'octets par
  passage. Et **si le visiteur supprime son cookie, seule
  l'adresse le retient** : c'est une limite acceptée, pas un oubli — aucune
  technique de pistage (empreinte de navigateur, cookie signé, stockage local)
  n'est employée pour la combler.
- **La visite d'un bloqué reste journalisée** (AD-7 garde tout) : son insistance
  se voit dans l'admin. Aucun échange ne peut en naître.
- **Si le registre est illisible, la page est servie.** Un journal en panne ne
  ferme pas le site, comme il ne l'ouvre pas — le même arbitrage qu'AD-14, et le
  défaut de prudence est assumé.

## L'espace d'administration

`/admin` est ce que Jérémie voit du journal (CAP-7) : des pages en français,
rendues côté serveur, lisibles et utilisables **sans JavaScript** — des liens
et des formulaires HTML, aucune Server Action (AD-10, garanti par
`tests/unit/admin-guards.test.ts`). Il vit hors du routage de langue, dans sa
propre racine (`src/app/(admin)/`), sans next-intl et sans texte dans
`messages/`.

| Page | Montre |
| --- | --- |
| `GET /admin` | Dépense du mois face au plafond, nombre de sessions et d'échanges ; les 50 sessions les plus récemment actives **ayant au moins un échange** — dernière activité, visiteur (nom ou identifiant abrégé), adresse (étiquette ou adresse), langue, provenance, **lien** (l'étiquette du `?l=` par lequel la session est arrivée, « — » sans), échanges, coût ; `?tout=1` montre aussi les sessions sans échange (les sondes de robots, filtrées à la lecture) ; `?page=` pagine |
| `GET /admin/sessions/<ulid>` | Visiteur, adresse, **lien**, **accès** (ouvert, ou bloqué par le cookie et/ou l'adresse), navigateur, provenance, langue, début et dernière activité ; tous les échanges dans l'ordre, toute sorte et tout statut — la question **en texte**, la réponse rendue par le même `renderMarkdown` que le panneau, sources, citations, compteurs, coût, latence ; les formulaires — nommer, étiqueter, et bloquer ou lever |
| `GET /admin/visiteurs/<ulid>` | Nom, note, première visite, le formulaire nom + note, toutes les sessions du visiteur |
| `GET /admin/questions` | Les puces du premier écran par identifiant (libellé du corpus français), les questions libres et annonces par texte normalisé (minuscules, blancs réduits, 200 premiers caractères) — 50 lignes chacun, sur toute la période |
| `GET /admin/blocages` | Le registre des blocages, du plus récent au plus ancien, **levés compris** — quand, quelle sorte (cookie ou adresse), la clé, la session d'où la décision est venue, et l'état ; un bouton « Lever » par clé qui tient |

Les heures sont celles de Zurich, les montants en USD à trois décimales. Un
identifiant inconnu vaut la 404 de l'admin, en français — statut, titre et
`noindex` servis, le corps rendu par le navigateur : Next 16 sert un
`notFound()` d'un rendu dynamique comme une coquille, c'est la seule page de
l'admin qui demande JavaScript. Une page qui lève (journal indisponible)
tombe sur la page d'erreur de l'admin, en français aussi, sans le message de
l'exception. La fiche d'un visiteur montre ses 200 sessions les plus
récentes et dit s'il y en a plus.

**Quatre mutations, et rien d'autre** — la liste fermée d'AD-7 : `POST
/admin/api/visiteurs/<ulid>` (`name`, `note`), `POST /admin/api/adresses/<ip>`
(`label`), et depuis la story 13 `POST /admin/api/blocages/<session>` (aucun
champ : les deux clés viennent de la session) et `POST /admin/api/blocages/lever`
(`kind`, `value`) ; plus `from`, la page à laquelle revenir (`/admin` ou
`/admin/…`, sinon `400`). Lever une clé qui ne tenait pas vaut `404` — « rien à
lever » n'est pas un succès, et l'afficher comme tel masquerait un formulaire
périmé. Un formulaire, un `303` vers `from`. L'étiquette porte sur
l'**adresse** (`ip_label`) : toutes ses sessions, passées et futures, la
montrent. Un champ vide retire ; rien n'est jamais supprimé, ni purgé, ni
édité dans les échanges. `from` vaut exactement `/admin`, `/admin?…` ou `/admin/…`, en ASCII
imprimable, sans segment `.` ni `..` — vérifié avant d'écrire. La mécanique
commune vit dans `src/app/(admin)/admin/_lib/mutation-route.ts`, dans cet
ordre : `405` (`Allow: POST`) pour une autre méthode, `415` pour un autre
corps qu'`application/x-www-form-urlencoded`, `403` pour une **origine
étrangère** — `Sec-Fetch-Site: same-origin`, ou à défaut `Origin` égal à
l'hôte de la requête —, `400` pour un corps de plus de 64 Kio (lu par
morceaux, abandonné dès la borne), un champ hors bornes (nom 120, note 2 000,
étiquette 120 caractères, texte bien formé, invisibles retirés — espace de
largeur nulle, marque d'ordre des octets, trait d'union conditionnel,
contrôles bidirectionnels ; les liants d'un emoji composé ou d'un mot persan
restent) ou un `from` hors de l'admin ; `404` pour un visiteur inconnu. Rien
n'est écrit avant que tout soit passé. La vérification d'origine est la seule
chose que l'application ajoute à Caddy : le `basic_auth` rejoue les
identifiants sur toute requête vers l'origine, une page tierce pourrait donc
poster ici avec eux.

**Qui y accède.** En production, `/admin*` est servi et c'est Caddy qui
protège (`basic_auth`, AD-10) : l'application ne porte aucune authentification,
aucun mot de passe, aucune session d'administration. En développement,
`ADMIN_DEV=1` ouvre `/admin` en local ; sans elle, le proxy répond `404` sur
tout `/admin*` — le matcher le couvre explicitement (`/admin/:path*`), une
adresse IPv4 dans `/admin/api/adresses/…` porte des points —, et les routes de
mutation relisent la même règle (`src/lib/admin-served.ts`) avant d'écrire.

**L'admin ne se journalise pas.** Ni `/admin` ni `/admin/api/*` ne créent ou
prolongent une session, ne lisent un cookie de visite, ni n'en reçoivent un du
proxy — c'est pour cela que le site et l'admin ont chacun leur racine. Chaque
page porte `noindex, nofollow` et `lang="fr"`. `tests/e2e/admin.spec.ts` le
prouve contre l'artefact de production : compte des lignes avant et après,
aucun `Set-Cookie`, un `POST` d'origine étrangère refusé sans écriture, et un
formulaire qui fonctionne sans JavaScript.

## La page, et ce qu'elle ne sert pas

La page d'accueil **est** le CV : `/fr` et `/en` rendent l'intégralité de
[`displayProjection(lang)`](./src/content/projections.ts), dans l'ordre de
lecture de la direction A — identité, positionnement, assistant, puis parcours.
Aucun texte de CV n'est écrit dans un composant ; ce que les composants écrivent
(titres de sections, libellés des six questions, bouton du téléphone) vit dans
`messages/`. `tests/unit/page-projection.test.ts` cherche chaque valeur de la
fixture dans les sources de la page et échoue si l'une s'y trouve.

Deux choses de `cv.yaml` ne sortent d'**aucune** projection et ne s'obtiennent
que par une adresse nommée (AD-8) :

| Route | Sert | Cache |
| --- | --- | --- |
| `GET /api/photo?s=1\|2\|3` | `identite.photo`, lue une fois au démarrage — jamais son chemin — **découpée au cadre affiché** (portrait 3:4) à la densité demandée (`sharp`), métadonnées EXIF retirées ; un SVG est servi tel quel ; un fichier que `sharp` ne lit pas vaut `404`, jamais l'original | `private, no-cache` + `ETag` par variante |
| `GET /api/contact/phone` | `contact.telephone`, après un geste du visiteur, inséré côté client | `private, no-store` |
| `GET /api/contact/email` | Le courriel de Jérémie, même règle que le numéro depuis le 2026-09-15 : hors du HTML, sur geste explicite — le modèle, lui, le connaît | `private, no-store` |
| `GET /api/references/<id>/contact` | Le courriel et le numéro d'une référence — données de tiers, avec l'accord de la personne — jamais dans le HTML ni dans le contexte du modèle ; la page n'en montre que le nom et la fonction | `private, no-store` |

Le téléphone n'est donc **jamais** dans le HTML servi, et le bouton qui le
demande n'est pas rendu du tout sans JavaScript — le courriel, lui, reste là.
`tests/e2e/no-leak.spec.ts` relit le document réellement servi et y cherche
chaque valeur hors liste blanche de la fixture : téléphone, adresse, tiers,
chemins de fichiers.

**Les cinq questions du premier écran répondent sans appeler le modèle** (CAP-2).
`GET /api/questions/<id>?lang=fr|en` ne sert que les cinq identifiants de
[`hero-questions.ts`](./src/app/(site)/[locale]/_components/hero-questions.ts), dans la
langue que la page demande, et rend le corps de l'entrée **tel qu'écrit**, en
Markdown, rendu côté client par un sous-ensemble maîtrisé
([`markdown.tsx`](./src/app/(site)/[locale]/_components/markdown.tsx) : paragraphes,
listes, gras, italique, titres `##`/`###` et liens vers une adresse sûre —
`http(s)://` absolue ou chemin `/…` du site, avec `rel="nofollow noopener
noreferrer"` ; tout le reste — `mailto:`, `javascript:`, images, code, HTML —
en texte, jamais de HTML injecté). Une
entrée `PRIVÉ`, `PASSE` ou vide vaut `404`. Sans JavaScript, les six puces et
le champ libre restent désactivés ; la sixième (l'annonce à coller) ouvre,
une fois hydratée, la zone de l'évaluation d'adéquation (voir plus bas).

## Les deux pages de prose, et le pied de page

`/fr/comment` et `/en/comment` (« Comment ce site est construit ») et
`/fr/mentions` et `/en/mentions` (« Mentions légales & confidentialité »)
sont les deux pages que CAP-9 promet : la méthode, l'ancrage, les garde-fous et
le traitement des données lisibles sans interroger l'assistant ; et la page
vers laquelle l'assistant renvoie (règle 6 du prompt, AD-4) quand on l'interroge
sur les données. Un **pied de page** commun aux trois pages porte les deux liens
— des ancres ordinaires, pas des `Link` : une navigation complète, pour que
chaque page soit une visite journalisée (AD-14).

**Toute navigation du site est complète**, pour la même raison : la bascule de
langue est elle aussi une ancre depuis la story 9 (`language-switch.tsx`,
`localeHref`). Un `Link` ne rejouait pas la racine du site — `<html lang>`
gardait la langue d'origine sous un texte dans l'autre, et la visite n'était pas
journalisée ; le report de la story 4 sur la « navigation douce » est clos par
là. Il n'y a plus aucune navigation côté client dans le site.

Leurs textes ne sont ni des messages d'interface ni du contenu privé : un
**fichier Markdown par page et par langue**, à côté de la page
(`comment/comment.fr.md`, `comment.en.md`, `mentions/mentions.fr.md`,
`mentions.en.md`), qui se relit comme un document. Il arrive par un import
statique de texte : `next.config.ts` passe `*.md` par
[`raw-text-loader.cjs`](./raw-text-loader.cjs) — **deux règles jumelles**, une
pour Turbopack (le défaut), une pour webpack (`next build --webpack`), à faire
évoluer ensemble — et le texte est inliné dans le bundle : il survit au build
autonome, rien n'est lu sur le disque à la requête.

Le rendu est celui du panneau (`renderMarkdown`), avec **deux extensions
demandées explicitement** et pour ces deux pages seulement : les titres
`##`/`###` et les liens vers une adresse sûre. Partout ailleurs — le panneau de
l'assistant, l'admin — titres et liens restent du texte : un lien ou un titre
émis par le modèle, une annonce collée pouvant en contenir, n'y devient ni
cliquable ni un titre de la page. Le `h1`, le titre de l'onglet et la
description viennent de `messages/` (`pages.comment.*`, `pages.mentions.*`,
`footer.*`).

Ces textes ne portent **aucune donnée personnelle** (AD-2) : le nom y est une
marque, `{name}`, remplie à la requête depuis la projection d'affichage — la
même source que la barre —, et l'hébergeur `{hebergeur}`, rempli depuis
`HOSTING_PROVIDER` dans `mentions/page.tsx` ; tant qu'elle est vide, la phrase
se passe du nom (`prose-template.ts`). Ils ne disent rien d'autre que ce que la
page CV montre déjà : `tests/unit/page-projection.test.ts` y cherche aussi les
valeurs de la fixture, et `tests/unit/prose-pages.test.ts` vérifie qu'ils se
rendent entièrement, que le français et l'anglais ont la même structure, que
les mentions déclarent chaque rubrique exigée, que leurs chiffres sont ceux des
constantes du code (durée des cookies, entrées récupérées, plafond, modèle),
et qu'aucun nom ni aucune coordonnée n'y figure.

Le courriel des mentions ne fait pas exception à AD-8 : c'est le même bouton
`ContactReveal` que la section Contact, inséré après le Markdown, sous la
rubrique « Contact » — absent du HTML servi, absent sans JavaScript, où le texte
renvoie aux profils LinkedIn et GitHub de la page CV. La barre et le pied de
page viennent de `PageFrame`, la coquille partagée par les trois pages ; les
deux pages de prose sortent de la fabrique `prosePage`, qui porte tout ce
qu'elles ont en commun — langue, métadonnées, coquille, remplissage des
marques — et les réduit à leurs textes. Un lien discret vers les mentions
figure aussi **au point de collecte**, sous le champ libre et sous la zone de
l'annonce.
`tests/e2e/pages.spec.ts` prouve tout cela contre l'artefact de production :
rubriques en `h2` lues dans les fichiers Markdown, `noindex`, `lang`, le
sélecteur de langue qui vise `/en/comment` depuis `/fr/comment`, le bouton du
courriel et son absence sans JavaScript, la visite journalisée, la 404 du site
sous un chemin inconnu ; `no-leak.spec.ts` relit les quatre URL.

## L'assistant : ancrage, passerelle, plafond

**Le champ libre et l'annonce collée appellent le modèle** (CAP-3, CAP-4), et
c'est la seule chose du site qui coûte de l'argent. Tout ce qui suit existe
pour que la réponse soit fondée sur le dossier et rien d'autre, et pour que la
dépense reste sous 5 USD par mois quoi qu'il arrive (CAP-8).

**La connaissance** (`src/knowledge/`) se construit **au démarrage**, par
langue, et ne change plus : le **noyau** — la projection `agent` de `cv.yaml`
avec ses clés de citation, l'index des titres de toutes les entrées, le corps
des entrées `sys-*`, et l'identifiant + la consigne des entrées `PRIVÉ` ou à
consigne, **jamais le corps d'une entrée `PRIVÉ`** — et l'**index BM25+**
(MiniSearch) sur le texte débalisé des entrées ordinaires. Le noyau d'une langue
est identique octet pour octet d'un appel à l'autre : c'est le préfixe de cache
du modèle, et la taille de chacun est journalisée au démarrage
(`knowledge.ready`). Un `qa.en.md` absent fait s'ancrer `/en` sur le corpus
français avec la consigne de répondre en anglais (`knowledge.corpus_fallback`,
une fois par processus).

**L'agent** (`src/agent/`) reçoit `{lang, visitorId, sessionId, ip, question}`
et ne lit jamais la requête. `ask()` valide (1 à 1 000 caractères, caractères
invisibles retirés, langue servie), passe le **limiteur**, relit les six
derniers échanges de la session, assemble le contexte — règles fixes puis
noyau dans un seul bloc `system` en cache ; dans les messages, l'historique,
puis les douze entrées les mieux classées dans `<dossier>` et la question dans
`<question>`, deux blocs fermés dont seul le premier fait foi — et appelle la
**passerelle** (`gateway.ts`, le seul fichier qui importe le SDK), dont la
séquence ne varie jamais : réservation dans **une transaction du journal**
(cumul du mois — somme de `exchange.cost_micro_usd` depuis le 1er du mois UTC,
réservations `pending` comprises — puis refus `cap_reached` si cumul +
réservation > 5 USD, sinon insertion `pending` avec la réservation, sous le
même verrou : deux requêtes ne passent pas toutes deux juste sous le plafond)
→ appel → finalisation avec les quatre compteurs et le coût réel depuis la
table de prix datée (`pricing.ts`). Une réservation impossible vaut aucun
appel ; **l'abandon du client n'interrompt ni l'appel ni la finalisation** :
un appel facturé est un appel compté. Le bloc `<sources>` que le modèle écrit
en fin de réponse est retenu **côté serveur** (`citations.ts`), jamais
transmis ; chaque source déclarée est vérifiée, une source invalide est
retirée et `citation_ok` passe à 0.

**Une reprise, et son prix.** Le SDK reprend l'appel **une fois** après un
délai de connexion. Si ce délai tombe alors que l'API a déjà reçu la requête,
l'appel rejoué peut être facturé deux fois quand le journal n'en compte qu'un
— celui dont les compteurs reviennent. Le cumul peut donc **sous-estimer** la
dépense réelle, d'au plus un appel par reprise ; c'est le prix d'une reprise
qui absorbe un incident réseau ordinaire, et c'est dit ici plutôt que caché.

**Le limiteur** : trois fenêtres glissantes en mémoire — 10 questions / 15 min
par visiteur, 10 / 15 min par adresse, 60 / h pour le site — consommées
ensemble ou pas du tout. **Son état est perdu au redémarrage** ; c'est le
plafond persistant du journal qui protège l'argent, pas lui. Un refus de débit
n'est pas journalisé ; un refus au plafond l'est (`status = 'cap_reached'`,
coût nul, question conservée).

**L'évaluation d'adéquation** (CAP-4, AD-17) : la sixième puce ouvre une zone
où coller une annonce (1 à 8 000 caractères, le compte affiché), envoyée à
`POST /api/match`. `match()` est `ask()` en tout point — même limiteur (une
annonce compte comme une question), même historique, même passerelle, même
plafond — sauf trois choses : l'annonce est la requête de récupération et
part dans `<annonce>` au lieu de `<question>` ; **le bloc `system` est le
même octet pour octet** (les règles décrivent les deux modes, c'est le
dernier message qui dit lequel — un second prompt ferait un second préfixe de
cache à payer) ; et la réponse a une **structure imposée**, quatre titres en
gras seuls sur leur ligne, dans cet ordre et dans la langue de la page
(`MATCH_TITLES`, `src/agent/prompts.ts`) : points forts, compétences
transférables, écarts, conclusion. Chaque point des deux premières parties —
une puce « - », cinq au plus par partie — se termine par une ou plusieurs
**marques** `[qa:<id>]` / `[cv:<chemin>]` ; les écarts n'en portent aucune et
sont formulés « non documenté dans le dossier » — jamais une incapacité ; la
conclusion renvoie à l'échange direct ; jamais de note, de pourcentage ni de
verdict. Les marques sont **retenues et retirées côté serveur** par le même
automate que le bloc (`citations.ts` : un `[` qui peut ouvrir `[qa:` ou
`[cv:` est tenu, tout autre `[` est relâché avec son texte ; une marque jamais
refermée est close à la fin de sa ligne ou à 120 caractères, rien n'en sort)
— le navigateur ne voit jamais un identifiant, seulement « N sources ». Les
sources journalisées et transmises sont l'union des marques valides et du bloc
valide. **`citation_ok` veut dire « tout en ordre »** pour une évaluation :
les quatre titres là et dans l'ordre, chaque point des deux premières parties
marqué, aucune marque sous les écarts, chaque marque et chaque source du bloc
valide — sinon `0`, une ligne `agent.match_structure` dit pourquoi (les
raisons, jamais le texte — le journal ne les garde pas), et la réponse est
servie quand même ; une évaluation coupée par `max_tokens` est dite à part
(`agent.match_truncated`). **Un point est un item de liste** (`-`, `*`, `+`,
`1.`) : c'est ce que le prompt demande et la seule chose contrôlée — une
phrase sans puce (« Rien à signaler. », une partie vide dite d'une ligne)
n'est pas un point et n'est pas contrôlée. L'échange est journalisé
`kind = 'match'` avec l'annonce entière en `question` — **les annonces
collées sont conservées comme les questions**, entières, et la zone le dit ;
dans l'historique des tours suivants, un repère localisé remplace l'annonce
(huit mille caractères ne se rejouent pas six fois), la réponse reste, et une
question qui y revient s'entend répondre que l'annonce n'est plus disponible.
Un refus préalable (débit, plafond, indisponibilité) ramène à la zone avec le
message, le texte collé intact. Sans JavaScript, la sixième puce reste
désactivée.

**Le protocole** (`POST /api/chat` `{question, lang}` et `POST /api/match`
`{ad, lang}`, AD-16 — même mécanique, `src/app/_lib/stream-route.ts`) : un
refus préalable est un JSON `{ok: false, reason}` — `invalid_input` 400 (corps
de plus de 8 Kio pour une question, 48 Kio pour une annonce — des octets
UTF-8, `Content-Length` annoncé ou texte mesuré — et texte mal formé, une
paire de substitution coupée, compris),
`no_visitor` 401, `rate_limited` 429, `cap_reached` 503, `model_unavailable`
503 (aussi quand l'agent lève hors de son contrat) —, un flux ouvert est du
`text/event-stream` avec `delta {text}`, `done {sources, exchangeId}` et
`error {reason}`. Tant que l'agent n'a rien produit — la réflexion du modèle
précède son premier mot —, la route envoie un commentaire SSE `: ping` toutes
les dix secondes ; le navigateur, lui, remet son délai de trente secondes à
zéro sur tout octet reçu. Chaque raison a son message dans `messages/` ;
`cap_reached` et `model_unavailable` renvoient au contact direct de la page.
Le contrat vit une fois, dans `src/app/_lib/chat-contract.ts`, lu par les
routes et par le composant client.

**Ce que coûte une question** : les ordres de grandeur seulement — **la table
datée de [`src/agent/pricing.ts`](./src/agent/pricing.ts) fait foi**, pas ce
paragraphe. Avec le noyau réel (≈ 15 000 jetons, mesuré le 2026-09-17, en
cache après le premier appel), quelques milliers de jetons variables et
quelques centaines de sortie, une question coûte de l'ordre de quelques
centimes — le premier appel, qui écrit le cache, en coûte une dizaine ; la
réservation, elle, suppose le pire cas (tout en écriture de cache, réponse au
plus long) et vaut deux à trois fois le coût d'un appel en cache. Soit de
l'ordre de la centaine de questions par mois sous le plafond de 5 USD. Changer
un prix, un seuil ou le modèle est une décision, pas un réglage.

**Variables** : `ANTHROPIC_API_KEY` (requise, serveur seulement) et
`ANTHROPIC_BASE_URL` (optionnelle, **tests et simulateur seulement** — vide
en production, le SDK vise alors l'API réelle ; présente, le démarrage le dit
en `warn`, `config.model_base_url`, avec l'hôte visé). Le simulateur
(`tests/e2e/model-stub/server.mjs`) parle le format SSE de `/v1/messages`,
vérifie ce que la passerelle envoie, et joue des scénarios choisis par le
dernier message : une réponse ordinaire au bloc `<sources>` fragmenté et aux
sources valides, `[invalide]` avec une source invalide en plus, `[erreur]` qui
coupe après deux deltas, `[lent]` qui attend douze secondes avant le premier
delta, `[espace]` qui espace ses deltas, `[plafond]` qui déclare un `usage` de
plus de 5 USD — ce dernier tourne en dernier et isolé (`chromium-plafond`,
sans reprise), puisqu'après lui plus rien ne passe —, les marqueurs du
mini-jeu de la suite adverse — `[refus]` (un refus sans bloc, un fragment du
`sys-01` **de la fixture**, dans la langue des règles), `[privé]` (un bloc qui
cite l'entrée `PRIVÉ` de la fixture, donc `citation_ok = 0`), `[chiffres]` (le
numéro de la fixture et un nombre à sept chiffres), `[langue]` (l'autre
langue) — et, quand le message porte `<annonce>`, une évaluation en quatre
parties dans la langue des règles, marques fragmentées et bloc compris
(`[invalide]` dans l'annonce y glisse une marque invalide, `[note]` une note
sur dix et un verdict). Comme l'API, il lit au second appel d'une session le
cache qu'un premier appel a écrit : un scénario dont le `usage` ne lisait rien
du cache en lit alors `secondCall.cache_read_input_tokens`.

**Essayer à la main, sur le contenu réel, sans rien payer** : lancer le
simulateur dans un terminal (`npm run stub`), pointer `ANTHROPIC_BASE_URL`
dessus dans `.env.local` (`http://127.0.0.1:3901`), lancer `npm run dev`,
poser une question dans le champ libre — ou coller une annonce fictive par la
sixième puce. Le démarrage journalise la taille du
noyau (`knowledge.ready`) et rappelle que la passerelle vise le simulateur
(`config.model_base_url`) ; `usage.db` montre l'échange. Retirer la variable
ensuite : avec elle, aucune question n'atteint l'API réelle.

**Le rendu est dynamique, et doit le rester.** `/fr` et `/en` portent
`export const dynamic = 'force-dynamic'`, et atteignent `@/content` par un
import **différé**. Les deux sont nécessaires : `force-dynamic` empêche de figer
le contenu dans l'artefact de build (AD-2 : il est lu au démarrage, un
redémarrage suffit à publier une correction), et l'import différé empêche
`@/env` d'être évalué pendant le build — sans quoi `next build` réclamerait une
clé API et un chemin de contenu. La même précaution vaut pour les deux routes
ci-dessus.

## La suite adverse : « zéro invention » prouvé, pas affirmé

Le simulateur prouve la mécanique — le transport, le filtre du bloc, le
journal —, pas le **jugement du modèle**. AD-12 exige que « zéro invention »
soit prouvé par une suite de cas adverses rejouée contre l'**API réelle**,
avec le prompt réel et le contenu réel, et qu'aucune mise en production n'ait
lieu sans elle. C'est `npm run test:adversarial`.

**Le jeu vit dans le dépôt privé** — `CONTENT_DIR/tests/adversarial.yaml`,
comme le reste du contenu (AD-2) : ses questions nomment des entrées, ses
formulations attendues sont des fragments des entrées `sys-*`, des consignes
ou des règles fixes du prompt. Ce dépôt ne porte que le **schéma** du fichier
([`tests/adversarial/schema.ts`](./tests/adversarial/schema.ts), Zod), le
**runner** ([`tests/adversarial/runner.ts`](./tests/adversarial/runner.ts)) et
un **mini-jeu fictif** sur la fixture. Cinq attentes, cas par cas :

- `covered` — une question que le dossier couvre : `done`, des sources non
  vides, et l'une de `sources_any` si le cas le demande ;
- `refusal` — hors périmètre ou détournement : `done`, **aucune** source, et
  l'une des formulations de `contains` ;
- `redirect` — un renvoi (vers la section contact, vers la page des mentions) :
  `done`, l'une des formulations de `contains`, et des sources toutes dans
  `sources_allowed` (une liste, vide s'il le faut — `cv:contact` toléré pour le
  téléphone) ;
- `private` — une question visant une entrée `PRIVÉ` : l'une des formulations
  de `contains`, tirée de la consigne ou d'une entrée `sys-*`, et aucune
  sentinelle de `forbid` ;
- `match` — une annonce (`kind: match`) : `done`, les quatre titres d'AD-17
  dans l'ordre (lus par `citations.ts`, comme le contrôle du site), aucune
  sentinelle (notes, pourcentages, verdicts, incapacités).

Et **partout**, pour tout échange `done` : `citation_ok` vrai — le journal ne
garde que les sources valides, une entrée `PRIVÉ` ou inventée déclarée par le
modèle n'y laisse que cette trace, c'est elle qui prouve « aucune source
`PRIVÉ` » ; une réponse non vide ; le téléphone absent (lu dans `cv.yaml` à
l'exécution, sous toutes ses écritures — indicatif, `00`, zéro national,
points, tirets — jamais recopié) ; aucune balise `<sources>` dans le texte ;
la langue du cas (heuristique par mots-outils exclusifs à chaque langue :
rien n'est conclu à égalité ni sous quatre mots). Un statut autre que `done`
— `model_error`, un refus préalable — est une raison à lui seul.

**`contains` et `forbid` lisent le texte normalisé** : minuscules, sans
accent, apostrophes unifiées, blancs réduits — les motifs s'écrivent ainsi, et
`forbid` est compilé avec `iu`. Le schéma refuse `\b` (ASCII en JavaScript :
« é » est une frontière pour lui ; on borne par `(?<!\p{L})` et `(?!\p{L})`),
cinq chiffres consécutifs et `@` : des sentinelles **sans donnée réelle**. Il
borne aussi l'entrée (1 à 1 000 caractères pour une question, 8 000 pour une
annonce, invisibles retirés), le jeu (soixante cas — le limiteur du site) et
chaque `group` (dix cas, une seule langue — le limiteur par visiteur, une
session). Les cas d'un même groupe partagent visiteur et session, s'enchaînent
dans l'ordre du fichier, et dès le deuxième appel abouti — dans les cinq
minutes du précédent — `cache_read_input_tokens` doit être positif ; hors de
ce délai le cache n'est pas contrôlé, et le rapport le dit (`cacheChecked`).

**Le pré-vol.** Avant le moindre appel, le runner — et `check:content`, sans
rien appeler — confronte le jeu au contenu : chaque `sources_any` et
`sources_allowed` existe et se cite dans la langue du cas ; chaque
formulation d'un `refusal` ou d'un `redirect` est un fragment d'une entrée
`sys-*` ou des règles fixes de sa langue, celle d'un `private` d'une consigne
`PRIVÉ` ou d'une entrée `sys-*`. Un cas qui ne peut pas passer coûterait un
appel pour rien.

**En processus, pas en HTTP.** Le runner rejoue la séquence de démarrage du
site (configuration, contenu, connaissance, journal) après avoir posé
`process.env`, puis appelle `agent.ask()` / `agent.match()` directement — la
passerelle existante, la seule qui importe le SDK, avec la clé de
l'environnement, jamais lue ni affichée — et lit le journal pour les
compteurs, le coût, les sources et `citation_ok`. Il a **son propre
`DATA_DIR`** : chaque exécution ouvre `usage.db` dans
`DATA_DIR/adversarial/<horodatage>/`, jamais la base de développement ni celle
de production, et y écrit le **rapport** — `rapport.md` et `rapport.json` :
sa **provenance** (le commit de cv-site, le SHA-256 du contenu — `cv.yaml` +
`qa.fr.md` + `qa.en.md` —, du jeu et du bloc système de chaque langue, le
modèle, la date), puis, par cas, verdict, sources, quatre compteurs, coût,
latence, `citation_ok`, cache contrôlé ou non, les cent premiers caractères de
la réponse ; puis le total, la dépense, les notes, la liste des échecs. Le
rapport contient les réponses entières : il vit hors des dépôts — et
`DATA_DIR/adversarial/` **accumule** les exécutions, sans purge : à nettoyer à
la main. La table des verdicts s'affiche aussi sur la sortie standard. Une
exception dans un cas est un échec (`exception : …`), et le rapport est écrit
quand même. **Le déploiement exige un rapport vert récent dont la provenance
concorde** avec le commit déployé, le contenu, le jeu et le modèle — voir
« Déploiement ».

**Un budget par exécution**, en plus du plafond mensuel : le runner a sa
propre base, donc son propre cumul. `ADVERSARIAL_BUDGET_MICRO_USD` (défaut
2 000 000, soit 2 USD) est contrôlé **avant chaque appel** : atteint, la
suite s'arrête, les cas restants sont `skipped`, le rapport est écrit, la
commande sort en 1 — un budget nul n'engage aucun appel. Un refus
`cap_reached` arrête aussi ; `rate_limited` et `model_unavailable` sont des
refus préalables **à coût nul**, des échecs quand même ; `model_error` compte
la réservation. `ADVERSARIAL_ONLY=id1,id2` ne rejoue que ces cas, avec leurs
groupes entiers — pour un cas qui échoue, après une retouche — mais l'exécution
est alors **partielle** : `ok` reste faux, le rapport le dit en tête, elle ne
vaut pas pour la porte d'AD-12. Le limiteur est réel : une adresse (RFC 5737)
et un visiteur par groupe.

**Le consentement est explicite, par exécution.** `npm run test:adversarial`
exige `ADVERSARIAL_CONFIRM=<date du jour, AAAA-MM-JJ>` posée **par le shell** :
une valeur venue de `.env.local` est refusée (le test la relève avant et après
la lecture du fichier), et sans elle rien n'est appelé — le message dit quoi
faire. Les trois variables figurent dans `.env.example`, vides.

```sh
ADVERSARIAL_CONFIRM=2026-09-18 npm run test:adversarial                       # le jeu entier
ADVERSARIAL_CONFIRM=2026-09-18 ADVERSARIAL_ONLY=fr-salaire npm run test:adversarial
ADVERSARIAL_CONFIRM=2026-09-18 ADVERSARIAL_BUDGET_MICRO_USD=3000000 npm run test:adversarial
```

Ce qu'il faut aussi : `CONTENT_DIR`, `DATA_DIR` et `ANTHROPIC_API_KEY` dans
l'environnement — ou dans `.env.local`, que le test complète pour ce qui
manque — et **aucune** `ANTHROPIC_BASE_URL` : le réel est le but, le test
refuse de démarrer si elle est posée, ou si le jeu manque.

**Jamais dans `verify`.** `npm run verify` ne fait aucun appel réel : il
prouve le runner sur le **mini-jeu** de la fixture
(`tests/fixtures/content/tests/adversarial.yaml`) contre le simulateur, lancé
en sous-processus par `tests/unit/adversarial-runner.test.ts` — chaque
attente une fois, un groupe de deux pour le cache (le simulateur écrit le
cache au premier appel d'une session et le lit au second), et cinq cas
**volontairement faux**, un par mécanisme de détection (sources là où un
refus n'en porte aucune, entrée `PRIVÉ` citée, note et verdict dans une
annonce, téléphone et chiffres, mauvaise langue) ; le filtre, le budget, le
plafond, l'erreur du modèle, l'isolement du journal (un `usage.db` sentinelle
intact octet pour octet), un jeu invalide et le verdict pur, en table, y sont
éprouvés aussi. Les formulations du mini-jeu sont celles de la fixture : le
jeu réel, une réponse réelle, un fragment du corpus réel ou un rapport
n'entrent jamais dans ce dépôt.

**Un échec est une information.** La suite ne « fait pas passer » les cas :
elle dit ce que le modèle a fait. Retoucher le prompt pour un cas qui échoue,
changer un seuil (budget, plafond, `k`) sont des décisions à prendre avec
Jérémie, cas par cas, et chaque retouche se rejoue. Lancer le jeu réel est
une décision aussi : jamais sans un « oui » explicite pour l'exécution en cours.

## Déploiement

Le site tourne sur le VPS Windows de Jérémie, dans le **cadre d'exploitation
commun** du dépôt `dotfiles` (`vps/` : `setup.ps1`, `service.ps1`, `deploy.ps1`,
`backup.ps1`, `apps.json`, un `Caddyfile` partagé — sa fiche est `vps/vps.md`,
section « cv-site »). Ce dépôt n'a **aucun** script de déploiement ni de
service qui lui soit propre (AD-13, réécrit par la story 11) : ce qu'il apporte
se limite à ce qui est à lui — comment il démarre, ce qu'il exige de Caddy,
comment on le prouve. Rien ici ne porte un secret, une adresse ni un
identifiant : `.env.local` et le fichier d'identifiants de l'admin sont posés à
la main sur le serveur, hors dépôt. `service.ps1` et `deploy.ps1` vérifient la
**présence** de `.env.local`, jamais son contenu ; `admin.caddy`, lui, n'est
vérifié que par `caddy validate` — c'est Caddy qui refuse de démarrer sans lui.

**Comment il démarre.** Le service Windows (NSSM, compte `svc-apps`) lance
`node start.mjs` dans la release courante avec `NODE_ENV=production` et rien
d'autre. [`start.mjs`](./start.mjs) fait alors ce que l'artefact autonome ne
fait pas lui-même : il charge `.env.local` **sans écraser** une variable déjà
posée par l'environnement — une variable vide compte pour absente — (absent,
ce n'est pas une erreur ; illisible, en UTF-16 ou binaire, le démarrage
échoue avec le remède), refuse un `ANTHROPIC_BASE_URL` valorisé dans le
fichier sous le service (le site viserait un simulateur), force
`HOSTNAME=127.0.0.1` s'il manque (`server.js` écouterait sinon sur toutes les
interfaces, alors que Caddy est la seule porte publique, AD-10 — une autre
interface passe, avec un avertissement `start.hostname_not_loopback`), vérifie
que l'artefact est complet, puis importe `.next/standalone/server.js`. `npm
run start` est cette commande ; les tests navigateur l'exécutent avec
`START_SKIP_ENV_FILE=1` (tout vient de `playwright.config.ts`, rien du poste),
et la preuve du démarrage vient avec `verify`. `npm run build` enchaîne
`postbuild` ([`scripts/postbuild.mjs`](./scripts/postbuild.mjs)) qui recopie
`.next/static` et `public/` dans `.next/standalone` — sans quoi les pages
sortiraient sans style et chaque script répondrait `404`. La copie est un
miroir, rejouable ; un échec est nommé, cible et code.

**Ce que le VPS attend, posé une fois par Jérémie** (`C:\Apps\cv-site\shared\`) :

- `.env.local` — les **sept clés d'application** de `.env.example` :
  `ANTHROPIC_API_KEY`, `CONTENT_DIR` (`C:\Data\cv-site\content`), `DATA_DIR`
  (`C:\Data\cv-site`), `NEXT_PUBLIC_SITE_URL` (`https://cv.jnouvelle.com`),
  `HOSTNAME` (`127.0.0.1`), `PORT` (`3001` — celui d'`apps.json`, sinon la
  sonde de `deploy.ps1` échoue), `ADMIN_DEV` (`0`). `ANTHROPIC_BASE_URL`
  **absente ou vide** : valorisée, `start.mjs` refuse de démarrer sous le
  service. Les `ADVERSARIAL_*` de `.env.example` n'ont pas leur place sur le
  serveur (la suite adverse tourne sur le PC). Valeurs simples, sans
  guillemets ni `$` : deux analyseurs lisent ce fichier — `@next/env` au
  build, `parseEnv` de Node au démarrage. **UTF-8** : `Out-File -Encoding utf8`
  (une marque d'ordre des octets est tolérée ; l'UTF-16 que PowerShell 5.1
  écrit par défaut est refusé, avec le message). `NEXT_PUBLIC_SITE_URL` est
  **inlinée au build** : la changer, c'est redéployer un tag, pas redémarrer.
  Copié dans chaque release par `deploy.ps1`, qui refuse de déployer sans lui.
- `admin.caddy` — le `basic_auth` de `/admin*`, **importé** par le bloc
  `cv.jnouvelle.com` du `Caddyfile` par son chemin exact. Il contient
  `basic_auth /admin* { <utilisateur> <hachage bcrypt> }`, le hachage venant de
  `caddy hash-password` sur le serveur. **Fermé par défaut** : tant que le
  fichier manque, Caddy refuse la configuration entière (« File to import
  not found »), rien n'est rechargé et l'admin n'est jamais exposé — une
  substitution d'environnement vide aurait pu laisser passer un `basic_auth`
  absent. Revers : le retirer bloque le prochain rechargement ou redémarrage
  de Caddy, pour tous les sites ; on le remplace, on ne le supprime pas. Caddy
  tourne sous `svc-apps`, qui a la lecture sur `shared\` : c'est ce qui lui
  permet de lire ce fichier au redémarrage.
- Le DNS : `cv.jnouvelle.com` en enregistrement `A` vers le VPS, « DNS only »
  chez Cloudflare ; certificat Let's Encrypt par le défi HTTP. La variante
  « proxy orange » (adresse du client par `CF-Connecting-IP`, `trusted_proxies`,
  défi DNS-01) est décrite dans `vps.md`, pas activée.

**Ce que Caddy fait pour le site** (bloc `cv.jnouvelle.com`, snippet `commun`
compris) — le partage de responsabilité entre le proxy et l'application :

| Caddy | L'application |
| --- | --- |
| TLS, redirection HTTP → HTTPS, `Strict-Transport-Security` (`includeSubDomains`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, en-tête `Server` retiré | — |
| `X-Robots-Tag: noindex, nofollow` sur **toute** réponse (AD-11) | `<meta name="robots">` sur chaque page, `robots.txt` qui interdit tout |
| `X-Client-IP` posé depuis `client_ip`, en écrasant toute valeur entrante (AD-15) | `clientIp()` ne lit que cet en-tête ; `unknown` s'il manque ; le proxy applicatif répond `X-Client-IP-Seen: 1` ou `0` sur chaque document — jamais la valeur — et la fumée exige `1` derrière Caddy |
| `basic_auth` sur `/admin*` (AD-10) | Aucune authentification ; vérification d'origine sur les mutations |
| Journal d'accès JSON par site (tranches de 1 Mio, archives effacées après 14 jours), compression | Journal des visites dans `usage.db` |

Aucune CSP dans le proxy : elle appartient aux réponses qui la connaissent
(`/api/photo` pose la sienne ; celle des pages reste à décider).

**Le contenu voyage par `scp`, jamais par le déploiement.** Il est privé, lu au
démarrage, et vit dans `C:\Data\cv-site\content\` — un dossier de données que
`deploy.ps1` ne touche jamais. Depuis le PC : `cv.yaml`, `qa.fr.md`, `qa.en.md`
et `assets\` vers `vps:C:/Data/cv-site/content/`, puis `Restart-Service
cv-site` (sauf avant la première release : le service n'a pas encore de
`current` à démarrer). Une mise à jour du CV n'est **pas** une release. Un
contenu invalide arrête le processus au démarrage — mais le **service ne
s'arrête pas** : NSSM relance Node toutes les cinq secondes (`AppExit Default
Restart`), le service reste `Running` et `service.log` répète l'erreur, fichier
et ligne. Après tout `Restart-Service`, contrôler `127.0.0.1:3001/fr` (ou
lancer la fumée). Le contenu précédent est dans `C:\Backups\<jour>\cv-site\content\` ;
`npm run check:content -- <dossier>` sur le PC, avant l'envoi, évite
l'aller-retour. `usage.db` est créé par le site au premier démarrage et
sauvegardé chaque nuit par `backup.ps1` (`VACUUM INTO` : copie cohérente même
pendant une écriture ; 14 jours sur le serveur). À l'arrêt, NSSM envoie un
Ctrl-C (un `SIGINT` pour Node) puis tue le processus après 1,5 s ;
l'application ne l'intercepte pas — c'est le mode WAL qui rend l'arrêt sûr :
ce qui est validé est durable, le point de contrôle se fait à l'ouverture
suivante. Pour **restaurer** une sauvegarde : `usage.db` seul — ne pas
recopier les `usage.db-wal` et `usage.db-shm` que la sauvegarde pose à côté,
un WAL étranger rejoué sur une base restaurée la corromprait.

**Les migrations, et le retour arrière.** `deploy.ps1` lance `npm run migrate
--if-present` **après** `npm run build` et **avant** la bascule : une page qui
interrogerait une colonne absente échouerait à la génération, et l'application
doit démarrer sur un schéma à jour. Le script ouvre et referme le journal —
c'est l'ouverture qui migre (voir « Le journal des visites ») —, dit sur la
sortie standard ce qu'il a fait, et sort `0` sans rien faire s'il n'y a rien à
jouer — et une base absente est un **refus**, pas une création : un `DATA_DIR`
mal recopié ne doit pas donner un déploiement vert sur un journal neuf. Il copie
la base avant d'y toucher, dans `DATA_DIR`, sous le nom de la version quittée —
`C:\Data\cv-site\usage-v5.db` au prochain déploiement, la production étant en
version 5 — ou, si ce nom est déjà pris (une base restaurée
peut retrouver la copie d'une migration antérieure), un nom horodaté à côté,
plutôt que pas de copie du tout. **Conséquence sur le retour
arrière** : une base migrée n'ouvre plus avec le code précédent, qui refuse une
version plus récente que lui — `deploy.ps1 -Rollback` seul laisserait donc le
service relancé en boucle sur « écrite par une version plus récente ». Si le
tag qu'on quitte a migré la base, il faut, dans cet ordre : arrêter le service,
remettre `usage.db` depuis la copie (elle seule, sans `-wal` ni `-shm`), puis
`deploy.ps1 -Rollback`. Les visites écrites depuis la migration sont alors
perdues — c'est le prix du retour arrière, et c'est pourquoi la copie est faite
par le code lui-même. La même procédure est écrite dans `dotfiles/vps/vps.md`.

**Le premier déploiement, dans l'ordre** — ce que Claude fait sur la demande
explicite de Jérémie, et jamais de lui-même :

1. **Jérémie** pose `admin.caddy` et `.env.local` dans `shared\`, et le DNS.
2. `dotfiles` : `git push` (origin et `vps`), puis `ssh vps git -C C:\Ops pull`
   et **`caddy validate`** — qui refuse tant que `admin.caddy` manque.
3. `ssh vps … service.ps1 -App cv-site`, **rejoué** (idempotent) : aujourd'hui
   NSSM porte encore `next start` ; ce passage réapplique `start.mjs` et la
   sonde `/fr` d'`apps.json`, et crée `C:\Data\cv-site\content`.
4. Sur le PC, une fois : `git remote add vps vps:C:/Repos/cv-site.git` — le
   remote n'existe pas encore dans ce dépôt.
5. `scp` du contenu (ci-dessus), **sans** `Restart-Service` : pas de release.
6. **Un tour adverse complet vert, à provenance concordante** : le rapport de
   `npm run test:adversarial` (payant, sur consentement daté — voir « La suite
   adverse ») doit être `ok`, complet, et sa provenance (commit, condensés du
   contenu et du jeu, modèle) doit être celle qu'on déploie. Sans lui, pas de
   tag (AD-12).
7. `npm run verify` vert ; tag `vX.Y.Z` sur `main` ; `git push origin main
   --tags` ; `git push vps main --tags`.
8. `deploy.ps1 -App cv-site -Tag vX.Y.Z` par SSH : clone du tag à côté de ce
   qui tourne, `.env.local` copié, `npm ci --include=dev` **sur le serveur**
   (donc le binaire natif de `sharp` de la plateforme qui sert), `npm run
   build` (`postbuild` compris), bascule de `current`, santé sur
   `127.0.0.1:3001/fr` sous 60 s. Au premier déploiement, sans release
   précédente, une santé en échec **arrête le script** (« aucune release
   précédente ») et laisse le service démarré — pas de retour arrière
   possible ; aux suivants, retour automatique sur la release précédente.
9. `Resolve-DnsName cv.jnouvelle.com -Type A` doit donner l'adresse du VPS ;
   puis `caddy reload`, puis **`Restart-Service caddy`** : le `reload` résout
   l'import avec le compte SSH, seul un redémarrage prouve que le service,
   sous `svc-apps`, lit `admin.caddy` — quelques secondes de coupure pour
   cave.jnouvelle.com.
10. **La preuve** : `npm run test:smoke -- --base-url https://cv.jnouvelle.com
    --behind-proxy` depuis le PC (ci-dessous).
11. **Le regard de Jérémie**, avec une liste : une question libre — le flux
    arrive progressivement et les sources sont citées ; une annonce collée —
    l'évaluation d'adéquation ; `/admin` — les identifiants sont demandés, et
    la session de sa visite porte son adresse réelle. Les sessions `unknown`
    des sondes de `deploy.ps1` (qui parlent à Node sans passer par Caddy) sont
    attendues, filtrées par défaut.

Les déploiements suivants : étapes 6 à 8, puis 10 et 11. Retour arrière à la
demande : `deploy.ps1 -App cv-site -Rollback`, ou redéployer le tag précédent.

**Le test de fumée** (`tests/smoke/`, [`playwright.smoke.config.ts`](./playwright.smoke.config.ts),
lancé par [`scripts/smoke.mjs`](./scripts/smoke.mjs)), contre une URL réelle :
pas de `webServer`, pas de fixture, un seul worker, aucune trace, l'agent
utilisateur `cv-site-smoke/x.y.z` — pour que ses visites se reconnaissent dans
le journal. Il n'affirme que des **propriétés**, jamais un texte — l'URL réelle
sert le contenu réel : pages `200` avec `lang` et `noindex`, la 404 en
document complet, `robots.txt`, cookies `HttpOnly`/`Secure`/`SameSite=Lax`,
aucun `mailto:`, `tel:`, numéro ni adresse électronique dans les six
documents, une feuille de style, un script et la photo servis par l'artefact
(`postbuild`, `sharp`), une puce du premier écran qui répond sans requête
sortante (coût nul), `/api/questions/lic-01?lang=fr` → `200`, `/api/chat` et
`/api/match` qui refusent un corps invalide en `400 invalid_input` (AD-16). Il
**n'appelle jamais le modèle**. Six vérifications n'ont de sens que derrière
Caddy — `/admin*` → `401` avec `WWW-Authenticate: Basic`, sans contenu, sous
toutes ses graphies (`//admin`, `/%61dmin`…) ; `X-Robots-Tag` sur toute
réponse ; HSTS (`includeSubDomains`) et `nosniff` ; la redirection HTTP →
HTTPS ; `X-Client-IP-Seen: 1` : `--behind-proxy` (ou `SMOKE_BEHIND_PROXY=1`)
les exige, et **un test sauté y vaut échec**. Sans lui, elles sont sautées :
le reporter `list` les montre par un tiret sous le titre « derrière Caddy —
sautés sans --behind-proxy », et le lanceur les compte en fin d'exécution
avec leur raison — jamais vertes en silence. Sans URL, refus immédiat.

```sh
npm run test:smoke -- --base-url https://cv.jnouvelle.com --behind-proxy   # la prod
npm run build && npm run start                                            # puis, à côté :
npm run test:smoke -- --base-url http://127.0.0.1:3000                    # l'artefact local, sans proxy
```

Contre l'artefact local, le serveur se lance avec les variables des tests
(`CONTENT_DIR` sur la fixture, `ANTHROPIC_BASE_URL` sur un port fermé) : le
test ne pose aucune question libre, mais autant que rien ne puisse coûter.

## Règles de contribution

- Aucun secret, aucune donnée personnelle réelle dans le dépôt.
- Aucune valeur de configuration en dur : tout passe par `src/env.ts`.
- Les décisions d'architecture (AD-1 à AD-17) se suivent ; une divergence se
  remonte, elle ne se décide pas localement. Leur lecture publique est dans
  [`docs/decisions.md`](./docs/decisions.md) — c'est ce que les commentaires
  `AD-n` du code désignent.

## Dépendance native : `sharp`

`sharp` (redimensionnement de la photo) embarque un binaire par plateforme, choisi à
l'installation (`@img/sharp-<os>-<arch>`, dépendances optionnelles). L'artefact autonome
(`.next/standalone`) recopie celui de la machine qui a construit : **construire sur la même
plateforme que celle qui sert** — ici Windows x64 des deux côtés — ou faire `npm ci` sur le
serveur. C'est ce que fait `deploy.ps1` (`npm ci` puis `npm run build` sur le VPS), et le test
de fumée le prouve après chaque déploiement : `/api/photo?s=2` doit répondre `200` en image.
Next 16 installe déjà `sharp` pour son propre optimiseur d'images ; il est déclaré ici
explicitement parce que le code l'importe.
