/**
 * Le schéma de `usage.db` — les trois entités du squelette d'architecture
 * (`erDiagram` de l'`ARCHITECTURE-SPINE`), créées ensemble dès la première
 * ouverture, plus `ip_label`, l'étiquette qu'un administrateur pose sur une
 * adresse (story 8). `exchange` reçoit les questions du premier écran
 * (`kind = 'hero'`, coût nul) et les appels au modèle (`chat`, puis `match`) :
 * réservés en `pending` avant l'appel, finalisés après (AD-6).
 *
 * Conventions (AD-7 et « Identifiants & dates ») :
 *  - tables et colonnes en `snake_case`, identifiants ULID en texte ;
 *  - horodatages ISO 8601 UTC (`2026-09-15T10:00:00.000Z`), donc triables et
 *    comparables tels quels ;
 *  - coûts en micro-USD entiers ;
 *  - tables `STRICT` : SQLite refuse une valeur d'un autre type que celui
 *    déclaré, au lieu de la convertir en silence.
 *
 * Aucune suppression, aucune purge, aucune table d'agrégat : statistiques et
 * cumul de dépense se calculent à la lecture — d'où les index sur `exchange(at)`
 * et `exchange(session_id, at)`. `tests/unit/journal.test.ts` relit ce fichier
 * et refuse toute instruction destructive.
 */
import {LABEL_MAX} from '@/lib/visit-cookies';

/**
 * Version du schéma, portée par `PRAGMA user_version`. Le code refuse d'ouvrir
 * une base plus récente que ce qu'il connaît ; une base plus **ancienne** est
 * migrée à l'ouverture (`./migrations.ts`), précédée d'une copie de la base
 * telle qu'elle était. Il n'en a pas toujours été ainsi : jusqu'à la story 11,
 * une base d'avant la mise en ligne se recréait, faute de données à garder.
 *
 * Une version de plus, c'est donc trois choses à tenir ensemble : la ligne
 * d'historique ci-dessous, le DDL — ce qu'une base **neuve** reçoit — et le pas
 * de migration — ce qu'une base **existante** reçoit. Les deux doivent mener au
 * même schéma.
 *
 * Historique :
 *  - 1 : les trois tables, `exchange.kind` limité à `chat` et `match` ;
 *  - 2 : `exchange.kind` admet `hero` — les questions du premier écran, servies
 *    sans appel au modèle ;
 *  - 3 : `exchange.status` admet `cap_reached` — une question refusée au
 *    plafond de dépense, journalisée « dans tous les cas » (AD-16), coût nul ;
 *  - 4 : l'étiquette d'une adresse quitte `session.ip_label` pour une table
 *    `ip_label(ip, label, at)` — une étiquette suit l'adresse, sessions passées
 *    et futures comprises, au lieu d'être recopiée sur N lignes (story 8).
 *  - 5 : `session.label` — l'étiquette d'un lien envoyé, posée à la création de
 *    la session d'après le paramètre `?l=` relayé par un cookie (story 12) ;
 *    première migration du projet, sur une base qui porte de vraies données.
 *  - 6 : la table `block(kind, value, at, from_session, lifted_at)` — un visiteur
 *    écarté du site par son adresse et par son cookie, en insertion seule : un
 *    blocage se **lève** (`lifted_at`), il ne s'efface pas (story 13).
 *  - 7 : la table `site_state(id, paused, at)` — le CV en ligne ou en pause,
 *    basculé depuis l'admin, une ligne par bascule.
 */
export const SCHEMA_VERSION = 7;

/**
 * La contrainte qui borne `session.label` — **une seule vérité**, posée par le
 * DDL d'une base neuve et par l'`ALTER TABLE` du pas de migration d'une base
 * existante, au mot près : les deux chemins doivent mener au même schéma, et
 * c'est la seule garde qui protège la colonne d'un appelant futur qui ne
 * validerait rien. Les bornes sont celles du proxy
 * (`src/lib/visit-cookies.ts`), pas une seconde liste à tenir à la main.
 *
 * `NOT GLOB` plutôt que `LIKE` : `GLOB` distingue les casses et accepte une
 * classe de caractères, donc elle dit exactement le jeu autorisé. `NULL` passe
 * — c'est ce que vaut une session arrivée par une adresse nue, et ce que les
 * lignes d'avant la version 5 ont reçu.
 */
export const SESSION_LABEL_CHECK = `label IS NULL OR (length(label) BETWEEN 1 AND ${LABEL_MAX} AND label NOT GLOB '*[^A-Za-z0-9_-]*')`;

/**
 * Les sortes d'échange, liste close. `hero` : une des questions du premier
 * écran, servie sans appel au modèle ; `chat` et `match` : les deux routes qui
 * l'appellent (AD-16). Le `CHECK` du DDL est **dérivé** de cette liste : une
 * seule vérité, pas deux à tenir à la main.
 */
export const EXCHANGE_KINDS = ['chat', 'match', 'hero'] as const;
export type ExchangeKind = (typeof EXCHANGE_KINDS)[number];

/**
 * Les états d'un échange (AD-6, AD-16) — même règle. `pending` : réservé
 * avant l'appel, `cost_micro_usd` vaut la réservation ; `done` : répondu ;
 * `model_error` : l'appel a échoué, avant ou pendant le flux ; `cap_reached` :
 * refusé au plafond, sans appel, coût nul. Les refus de débit, eux, ne
 * s'écrivent pas — ce serait un vecteur de croissance de la base.
 */
export const EXCHANGE_STATUSES = ['pending', 'done', 'model_error', 'cap_reached'] as const;
export type ExchangeStatus = (typeof EXCHANGE_STATUSES)[number];

/**
 * Les deux clés par lesquelles un visiteur se bloque (story 13), liste close —
 * `CHECK` dérivé, comme ci-dessus. `ip` : la clé d'adresse rendue par
 * `ipBlockKey()` (une IPv4, ou un préfixe `/64` en IPv6), jamais l'adresse
 * brute du journal ; `visitor` : l'identifiant du cookie `cv_visitor`.
 *
 * Les deux sont posées d'un même geste depuis l'admin, et **se lèvent
 * séparément** : une adresse partagée — opérateur mobile, entreprise, VPN —
 * emporte des innocents, et il faut pouvoir la rouvrir en gardant le cookie
 * fermé.
 */
export const BLOCK_KINDS = ['ip', 'visitor'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/*
 * `exchange.citation_ok` — un booléen (`1` / `0`), `NULL` sans réponse. Ce
 * qu'il veut dire dépend de la sorte (AD-4, AD-17) :
 *  - `chat` : toutes les sources déclarées dans le bloc `<sources>` existent et
 *    se citent — donc aussi `1` sans bloc du tout, un refus ;
 *  - `match` : « tout en ordre » — les quatre parties présentes et dans
 *    l'ordre, chaque point des deux premières marqué, aucune marque sous les
 *    écarts, chaque marque et chaque source du bloc valide. Sinon `0`, la
 *    réponse servie et journalisée quand même ; les raisons ne vivent pas
 *    ici — seule la ligne applicative `agent.match_structure` les porte.
 * `sources` reçoit dans les deux cas les seules clés valides.
 */

/** `'a', 'b'` — la liste telle qu'un `CHECK (x IN (…))` l'attend. */
function sqlList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

/**
 * Réglages de connexion, appliqués à **chaque** ouverture, dans cet ordre :
 *  - `busy_timeout` d'abord : le passage en WAL prend lui-même un verrou, et
 *    une base tenue par un autre processus au démarrage (sauvegarde, outil
 *    `sqlite3`) échouerait en `SQLITE_BUSY` avant d'avoir posé l'attente.
 *    Une seconde, pas plus : `DatabaseSync` attend **en bloquant la boucle
 *    Node**, donc toutes les requêtes du site avec elle. Le site n'a qu'une
 *    connexion par processus, seul un outil externe peut tenir le verrou ;
 *  - `journal_mode = WAL` : lecteurs et écrivain ne se bloquent pas ;
 *    persistant dans le fichier, la réexécution est sans effet ;
 *  - `foreign_keys = ON` : une session sans visiteur, un échange sans session
 *    sont refusés par la base, pas seulement par le code.
 */
export const BUSY_TIMEOUT_MS = 1000;
export const PRAGMAS = [
  `PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`,
  'PRAGMA journal_mode = WAL',
  'PRAGMA foreign_keys = ON'
] as const;

/**
 * La table des blocages — **une seule vérité**, comme `SESSION_LABEL_CHECK` :
 * ce bloc est posé par le DDL d'une base neuve **et** par le pas de migration
 * vers la version 6 d'une base existante, au mot près. Les deux chemins doivent
 * mener au même schéma, et c'est un test qui le vérifie en les comparant.
 *
 * En insertion seule, comme tout ce que le journal écrit (AD-7). Lever un
 * blocage n'efface pas sa ligne : `lifted_at` la date. Ce n'est pas un
 * effacement déguisé — la distinction compte, et elle est l'inverse de celle
 * que le droit à l'oubli impose : ici rien de personnel n'est masqué sous une
 * apparence de suppression, c'est une mesure de sécurité qui garde son
 * historique. Rebloquer la même clé écrit une **nouvelle** ligne ; la
 * précédente garde sa levée, et la suite des décisions se relit.
 *
 * `from_session` : la session depuis laquelle Jérémie a cliqué « Bloquer » —
 * de quoi retrouver ce qu'il avait sous les yeux. Sans `NOT NULL` : une session
 * peut avoir été posée par une clé saisie à la main, et la contrainte de clé
 * étrangère (`foreign_keys = ON`) n'accepterait pas une session inconnue.
 */
export const BLOCK_DDL = `
CREATE TABLE IF NOT EXISTS block (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN (${sqlList(BLOCK_KINDS)})),
  value         TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 64),
  at            TEXT NOT NULL,
  from_session  TEXT REFERENCES session(id),
  lifted_at     TEXT
) STRICT;

-- La lecture chaude : à chaque visite, « cette adresse ou ce visiteur est-il
-- bloqué, et pas encore levé ? ». Les blocages levés restent dans la table et
-- n'ont pas à être parcourus.
CREATE INDEX IF NOT EXISTS block_kind_value ON block(kind, value) WHERE lifted_at IS NULL;`;

/**
 * L'état du site — en ligne ou en pause —, posé par le DDL d'une base neuve et
 * par le pas vers la version 7, au mot près. En insertion seule : chaque bascule
 * est une ligne datée, la dernière fait foi, et l'historique dit pendant quelles
 * périodes une visite n'a vu que le message de pause. Une base sans ligne est
 * en ligne.
 */
export const SITE_STATE_DDL = `
CREATE TABLE IF NOT EXISTS site_state (
  id      INTEGER PRIMARY KEY,
  paused  INTEGER NOT NULL CHECK (paused IN (0, 1)),
  at      TEXT NOT NULL
) STRICT;`;

/** Le DDL, idempotent : `IF NOT EXISTS` partout, un redémarrage ne touche à rien. */
export const DDL = `
CREATE TABLE IF NOT EXISTS visitor (
  id          TEXT PRIMARY KEY,
  name        TEXT,
  note        TEXT,
  first_seen  TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS session (
  id            TEXT PRIMARY KEY,
  visitor_id    TEXT NOT NULL REFERENCES visitor(id),
  ip            TEXT NOT NULL,
  user_agent    TEXT,
  referer       TEXT,
  lang          TEXT NOT NULL,
  started_at    TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  -- L'étiquette du lien par lequel la session est arrivée (story 12) : le
  -- paramètre « ?l= » d'une adresse envoyée à une personne nommée, borné et
  -- restreint par src/lib/visit-cookies.ts avant d'arriver ici. NULL pour une
  -- arrivée par une adresse nue. Posée à la création de la session, jamais
  -- écrasée ensuite, jamais recopiée sur le visiteur : elle dit par où cette
  -- visite-là est entrée, pas qui elle est. Déclarée en dernier, et avec le
  -- même CHECK, que l'ALTER TABLE du pas de migration pose sur une base
  -- existante : les deux chemins mènent au même schéma.
  label         TEXT CHECK (${SESSION_LABEL_CHECK})
) STRICT;

CREATE INDEX IF NOT EXISTS session_visitor_id ON session(visitor_id);
-- Pour l'admin : joindre l'étiquette d'une adresse, lister par activité récente.
CREATE INDEX IF NOT EXISTS session_ip ON session(ip);
CREATE INDEX IF NOT EXISTS session_last_seen_at ON session(last_seen_at);

-- L'étiquette d'une adresse (AD-7 : l'une des trois choses que l'admin écrit).
-- Une ligne par adresse, jamais supprimée : « retirer » écrit une chaîne vide.
-- at : l'instant de la dernière pose.
CREATE TABLE IF NOT EXISTS ip_label (
  ip     TEXT PRIMARY KEY,
  label  TEXT NOT NULL,
  at     TEXT NOT NULL
) STRICT;

${BLOCK_DDL}
${SITE_STATE_DDL}

CREATE TABLE IF NOT EXISTS exchange (
  id                     TEXT PRIMARY KEY,
  session_id             TEXT NOT NULL REFERENCES session(id),
  kind                   TEXT NOT NULL CHECK (kind IN (${sqlList(EXCHANGE_KINDS)})),
  status                 TEXT NOT NULL CHECK (status IN (${sqlList(EXCHANGE_STATUSES)})),
  question               TEXT NOT NULL,
  answer                 TEXT,
  sources                TEXT,
  citation_ok            INTEGER,
  input_tokens           INTEGER,
  output_tokens          INTEGER,
  cache_read_tokens      INTEGER,
  cache_creation_tokens  INTEGER,
  cost_micro_usd         INTEGER,
  latency_ms             INTEGER,
  at                     TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS exchange_at ON exchange(at);
CREATE INDEX IF NOT EXISTS exchange_session_id_at ON exchange(session_id, at);
`;
