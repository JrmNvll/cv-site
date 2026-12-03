/**
 * AD-6 / AD-7 / AD-14 — le journal : ce que `touchSession()` écrit, ce qu'il
 * refuse d'écrire, ce qu'`addExchange()` insère (story 5 : un échange à coût
 * nul), la séquence réservation → finalisation d'un appel au modèle et le
 * cumul du mois (story 6), et ce que le module ne peut pas faire du tout.
 *
 * Chaque ligne de la matrice de la story est rejouée sur une base temporaire,
 * ouverte par la même fonction que l'application (`openJournal`) et fermée
 * après chaque cas — sur Windows, un répertoire dont un fichier est encore
 * ouvert ne se supprime pas. Aucune requête HTTP ici : le journal reçoit
 * visiteur, session, adresse, navigateur, provenance et langue en paramètres,
 * c'est précisément ce qui le rend testable sans monter Next.
 */
import {chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {afterAll, afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {closeJournal, JOURNAL_FILE, openJournal} from '@/journal/db';
import {
  assertMigrationChain,
  backupFile,
  FIRST_MIGRATABLE_VERSION,
  MIGRATIONS,
  runMigrations,
  type Migration
} from '@/journal/migrations';
import {BLOCK_DDL, BLOCK_KINDS, BUSY_TIMEOUT_MS, DDL, SCHEMA_VERSION, SESSION_LABEL_CHECK, SITE_STATE_DDL} from '@/journal/schema';
import {
  addExchange,
  EXCHANGE_KINDS,
  EXCHANGE_STATUSES,
  finalizeExchange,
  findExchange,
  findSession,
  findVisitor,
  FREE_QUESTION_KEY_CHARS,
  freeQuestionKey,
  HERO_EXCHANGES_PER_SESSION,
  IP_LABEL_MAX,
  ipLabel,
  isJournalIp,
  journalStats,
  listSessions,
  monthSpendMicroUsd,
  monthStart,
  PENDING_STALE_MS,
  recentExchanges,
  recordCapRefusal,
  reserveExchange,
  SESSIONS_PER_PAGE,
  sessionExchanges,
  setIpLabel,
  settleStalePending,
  setVisitor,
  TOP_QUESTIONS,
  topQuestions,
  touchSession,
  block,
  blockVerdict,
  isBlocked,
  liftBlock,
  listBlocks,
  VISITOR_NAME_MAX,
  VISITOR_NOTE_MAX,
  VISITOR_SESSIONS_MAX,
  visitorSessions,
  type AddExchangeInput,
  type FinalizeExchangeInput,
  type ReserveExchangeInput,
  type TouchSessionInput
} from '@/journal';
import {isUlid, ulid, ulidTime} from '@/lib/ulid';
import {DDL_V4, DDL_V4_EST_DERIVE} from './journal-v4';
import {DDL_V5, DDL_V5_EST_DERIVE} from './journal-v5';
import {LABEL_MAX} from '@/lib/visit-cookies';

const JOURNAL_SOURCES = fileURLToPath(new URL('../../src/journal', import.meta.url));
const NOW = new Date('2026-09-15T10:00:00.000Z');
const LATER = new Date('2026-09-15T10:05:00.000Z');
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const temporaires: string[] = [];
let db: DatabaseSync;
let path: string;

/** Une base neuve par cas, dans un répertoire jetable. */
function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cv-journal-'));
  temporaires.push(dir);
  return dir;
}

/** Une visite complète, à retoucher : identifiants neufs à chaque appel. */
function visite(overrides: Partial<TouchSessionInput> = {}): TouchSessionInput {
  return {
    visitorId: ulid(NOW.getTime()),
    sessionId: ulid(NOW.getTime()),
    ip: '203.0.113.7',
    userAgent: 'Navigateur/1.0 (test)',
    referer: 'https://exemple.invalid/offre',
    lang: 'fr',
    now: NOW,
    ...overrides
  };
}

/** Une réservation qui doit passer : l'identifiant, ou l'échec du test. */
function reserved(input: ReserveExchangeInput): string {
  const outcome = reserveExchange(input);
  if (outcome.capReached) throw new Error(`réservation refusée au plafond (${outcome.spentMicroUsd})`);
  return outcome.id;
}

function count(table: 'visitor' | 'session' | 'exchange'): number {
  return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as {n: number}).n;
}


/** Les noms de colonnes d'une table, dans l'ordre du schéma. */
function colonnes(connexion: DatabaseSync, table: string): string[] {
  return (connexion.prepare('SELECT name FROM pragma_table_info(?)').all(table) as {name: string}[]).map(
    (row) => row.name
  );
}

/**
 * Le schéma complet d'une base, lu des pragmas : chaque table avec ses colonnes
 * (nom, type, nullité, valeur par défaut, clé primaire) et ses index.
 *
 * Pas le texte de `sqlite_master` : un `ALTER TABLE ADD COLUMN` l'allonge à sa
 * façon, alors qu'une base neuve porte le DDL d'origine — les deux décrivent le
 * même schéma sans s'écrire pareil. Ceci compare ce qui compte, et attrape un
 * pas qui se tromperait de type ou de nullité.
 */
function schemaDe(connexion: DatabaseSync): unknown {
  const tables = (
    connexion
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as {name: string}[]
  ).map((row) => row.name);
  return tables.map((table) => ({
    table,
    colonnes: connexion.prepare('SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)').all(table),
    index: connexion
      .prepare('SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY name')
      .all(table)
  }));
}

/**
 * Une base en version 4 — le schéma d'avant `session.label` — peuplée de `n`
 * visiteurs, sessions et échanges. Rendue **ouverte** : l'appelant la referme.
 */
function baseV4Peuplee(chemin: string, n: number): DatabaseSync {
  // Le garde de la découpe : sans lui, un DDL qui change de forme donnerait une
  // « base v4 » déjà pourvue de la colonne, et les tests de migration ne
  // prouveraient plus rien.
  expect(DDL_V4_EST_DERIVE, 'le DDL v4 doit être dérivé du DDL courant').toBe(true);
  const base = new DatabaseSync(chemin);
  base.exec('PRAGMA journal_mode = WAL');
  base.exec(DDL_V4);
  for (let index = 0; index < n; index++) {
    const visiteur = ulid(NOW.getTime() + index);
    const session = ulid(NOW.getTime() + index);
    base.prepare('INSERT INTO visitor (id, first_seen) VALUES (?, ?)').run(visiteur, NOW.toISOString());
    base
      .prepare(
        `INSERT INTO session (id, visitor_id, ip, user_agent, referer, lang, started_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(session, visiteur, '203.0.113.7', 'Navigateur/1.0 (test)', null, 'fr', NOW.toISOString(), NOW.toISOString());
    base
      .prepare(
        `INSERT INTO exchange (id, session_id, kind, status, question, at)
         VALUES (?, ?, 'hero', 'done', ?, ?)`
      )
      .run(ulid(NOW.getTime() + index), session, `Question ${index}`, NOW.toISOString());
  }
  base.exec('PRAGMA user_version = 4');
  return base;
}

/**
 * Pose une étiquette directement en base, sans passer par `touchSession` — la
 * seule façon d'éprouver le `CHECK` de la colonne, qui est là pour l'appelant
 * futur qui ne validerait rien.
 */
function insereEtiquette(connexion: DatabaseSync, label: string): void {
  const visiteur = ulid(NOW.getTime());
  const session = ulid(NOW.getTime() + 1);
  connexion.prepare('INSERT INTO visitor (id, first_seen) VALUES (?, ?)').run(visiteur, NOW.toISOString());
  connexion
    .prepare(
      `INSERT INTO session (id, visitor_id, ip, user_agent, referer, lang, started_at, last_seen_at, label)
       VALUES (?, ?, '203.0.113.7', NULL, NULL, 'fr', ?, ?, ?)`
    )
    .run(session, visiteur, NOW.toISOString(), NOW.toISOString(), label);
}

/**
 * Tout ce que la base contient des trois entités, trié : de quoi prouver
 * qu'une migration n'a touché à aucune ligne. Les colonnes sont nommées une à
 * une — `SELECT *` rendrait la colonne ajoutée et ne comparerait plus rien.
 */
function inventaire(connexion: DatabaseSync): unknown {
  const all = (sql: string) => connexion.prepare(sql).all();
  return {
    visitor: all('SELECT id, name, note, first_seen FROM visitor ORDER BY id'),
    session: all(
      `SELECT id, visitor_id, ip, user_agent, referer, lang, started_at, last_seen_at
       FROM session ORDER BY id`
    ),
    ip_label: all('SELECT ip, label, at FROM ip_label ORDER BY ip'),
    exchange: all(`SELECT ${EXCHANGE_COLUMNS_TEST} FROM exchange ORDER BY id`)
  };
}

/** Les colonnes d'un échange, nommées : voir `inventaire()`. */
const EXCHANGE_COLUMNS_TEST = [
  'id',
  'session_id',
  'kind',
  'status',
  'question',
  'answer',
  'sources',
  'citation_ok',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_creation_tokens',
  'cost_micro_usd',
  'latency_ms',
  'at'
].join(', ');

/** La valeur d'un pragma — la colonne rendue ne porte pas toujours son nom. */
function pragma(name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>;
  return Object.values(row)[0];
}

beforeEach(() => {
  path = join(dataDir(), JOURNAL_FILE);
  db = openJournal(path);
});

afterEach(() => {
  closeJournal();
  vi.restoreAllMocks();
});

afterAll(() => {
  for (const dir of temporaires) rmSync(dir, {recursive: true, force: true});
});

describe('première visite', () => {
  it('crée le visiteur puis la session, avec adresse, navigateur, provenance, langue et horodatages', () => {
    const entree = visite();

    const result = touchSession(entree);

    expect(result).toEqual({outcome: 'created', visitorCreated: true});
    expect(findVisitor(entree.visitorId)).toEqual({
      id: entree.visitorId,
      name: null,
      note: null,
      firstSeen: NOW.toISOString()
    });
    expect(findSession(entree.sessionId)).toEqual({
      id: entree.sessionId,
      visitorId: entree.visitorId,
      ip: '203.0.113.7',
      userAgent: 'Navigateur/1.0 (test)',
      referer: 'https://exemple.invalid/offre',
      lang: 'fr',
      startedAt: NOW.toISOString(),
      lastSeenAt: NOW.toISOString(),
      // Une visite par une adresse nue n'a pas d'étiquette de lien (story 12).
      label: null
    });
    expect(count('visitor')).toBe(1);
    expect(count('session')).toBe(1);
    expect(count('exchange')).toBe(0);
  });

  it('accepte une visite sans provenance ni navigateur, et les garde nuls', () => {
    const entree = visite({userAgent: null, referer: null});

    touchSession(entree);

    const session = findSession(entree.sessionId)!;
    expect(session.userAgent).toBeNull();
    expect(session.referer).toBeNull();
  });

  it('horodate en ISO 8601 UTC, à la milliseconde, par défaut à lʼinstant courant', () => {
    vi.useFakeTimers();
    vi.setSystemTime(LATER);
    const entree = visite({now: undefined});

    touchSession(entree);
    vi.useRealTimers();

    const session = findSession(entree.sessionId)!;
    expect(session.startedAt).toMatch(ISO_UTC);
    expect(session.startedAt).toBe(LATER.toISOString());
    expect(findVisitor(entree.visitorId)!.firstSeen).toBe(LATER.toISOString());
  });
});

describe('les blocages (story 13)', () => {
  /** Une visite journalisée, dont on rend les deux clés — ce que l'admin a sous les yeux. */
  function visiteBloquable(ip = '203.0.113.7'): {visitorId: string; sessionId: string; ip: string} {
    const entree = visite({ip});
    touchSession(entree);
    return {visitorId: entree.visitorId, sessionId: entree.sessionId, ip};
  }

  it('pose les deux clés dʼun seul geste, et les rend toutes les deux au verdict', () => {
    const v = visiteBloquable();

    const pose = block({ip: v.ip, visitorId: v.visitorId, fromSession: v.sessionId, now: NOW});

    expect(pose).toEqual({
      ipBlockable: true,
      ipKey: '203.0.113.7',
      ipBlocked: true,
      visitorBlocked: true
    });
    expect(blockVerdict({ip: v.ip, visitorId: v.visitorId})).toEqual({byIp: true, byVisitor: true});
    expect(isBlocked({byIp: true, byVisitor: true})).toBe(true);
    // Les deux lignes portent la session dʼoù la décision est venue.
    const lignes = listBlocks().blocks;
    expect(lignes).toHaveLength(2);
    expect(lignes.map(({kind}) => kind).sort()).toEqual(['ip', 'visitor']);
    for (const ligne of lignes) {
      expect(ligne.fromSession).toBe(v.sessionId);
      expect(ligne.liftedAt).toBeNull();
      expect(ligne.at).toMatch(ISO_UTC);
    }
  });

  it('écarte chaque clé séparément : lʼune bloquée, lʼautre libre', () => {
    const v = visiteBloquable();
    block({ip: v.ip, visitorId: v.visitorId, now: NOW});

    // Le même cookie depuis une autre adresse : pris par le cookie.
    expect(blockVerdict({ip: '198.51.100.9', visitorId: v.visitorId})).toEqual({
      byIp: false,
      byVisitor: true
    });
    // Un autre cookie depuis la même adresse : pris par lʼadresse — cʼest ce
    // qui tient quand quelqu'un efface ses cookies.
    expect(blockVerdict({ip: v.ip, visitorId: ulid(NOW.getTime())})).toEqual({
      byIp: true,
      byVisitor: false
    });
    // Un voisin de rien : libre.
    expect(blockVerdict({ip: '198.51.100.9', visitorId: ulid(NOW.getTime())})).toEqual({
      byIp: false,
      byVisitor: false
    });
  });

  it('ne bloque pas une adresse qui ne désigne personne, et le dit — le cookie, lui, est posé', () => {
    // `unknown` est porté par les sondes de santé de `deploy.ps1` : la bloquer
    // fermerait le site à chaque déploiement.
    for (const ip of ['unknown', 'dev']) {
      const v = visiteBloquable(ip);

      const pose = block({ip, visitorId: v.visitorId, now: NOW});

      expect(pose).toEqual({ipBlockable: false, ipKey: null, ipBlocked: false, visitorBlocked: true});
      expect(blockVerdict({ip, visitorId: v.visitorId})).toEqual({byIp: false, byVisitor: true});
      // Et aucune ligne dʼadresse nʼexiste pour cette valeur.
      expect(listBlocks().blocks.filter(({kind}) => kind === 'ip')).toEqual([]);
    }
  });

  it('bloque un abonné IPv6 par son préfixe /64, pas par lʼadresse du jour', () => {
    const v = visiteBloquable('2001:db8:1:2::5');

    const pose = block({ip: v.ip, visitorId: v.visitorId, now: NOW});

    expect(pose.ipKey).toBe('2001:db8:1:2::/64');
    // Lʼadresse a changé dans la nuit : le blocage tient.
    expect(blockVerdict({ip: '2001:db8:1:2:abcd::1', visitorId: ulid(NOW.getTime())})).toEqual({
      byIp: true,
      byVisitor: false
    });
    // Le /64 voisin nʼest pas pris.
    expect(blockVerdict({ip: '2001:db8:1:3::5', visitorId: ulid(NOW.getTime())})).toEqual({
      byIp: false,
      byVisitor: false
    });
  });

  it('nʼinscrit pas deux fois une clé déjà bloquée', () => {
    const v = visiteBloquable();
    block({ip: v.ip, visitorId: v.visitorId, now: NOW});

    const encore = block({ip: v.ip, visitorId: v.visitorId, now: LATER});

    // Aucune des deux clés n'a été réinscrite, et chaque champ le dit pour
    // **sa** clé : avant la revue de la story 13, `visitorBlocked` valait vrai
    // dès que l'une des deux avait été écrite.
    expect(encore).toEqual({
      ipBlockable: true,
      ipKey: '203.0.113.7',
      ipBlocked: false,
      visitorBlocked: false
    });
    expect(listBlocks().blocks).toHaveLength(2);

    // Et après la levée de la seule adresse, rebloquer n'écrit **que** l'adresse.
    expect(liftBlock('ip', '203.0.113.7', LATER)).toBe(1);
    const apresLevee = block({ip: v.ip, visitorId: v.visitorId, now: LATER});
    expect(apresLevee).toMatchObject({ipBlocked: true, visitorBlocked: false});
  });

  it('lève une clé sans effacer sa ligne, et laisse lʼautre fermée', () => {
    const v = visiteBloquable();
    block({ip: v.ip, visitorId: v.visitorId, now: NOW});

    expect(liftBlock('ip', '203.0.113.7', LATER)).toBe(1);

    expect(blockVerdict({ip: v.ip, visitorId: v.visitorId})).toEqual({byIp: false, byVisitor: true});
    const levee = listBlocks().blocks.find(({kind}) => kind === 'ip')!;
    expect(levee.liftedAt).toMatch(ISO_UTC);
    expect(levee.at).toBe(NOW.toISOString());
    // Rien nʼa disparu : les deux lignes sont toujours là (AD-7).
    expect(listBlocks().blocks).toHaveLength(2);
  });

  it('ne lève rien quand rien ne tient — « rien à lever » nʼest pas un succès', () => {
    expect(liftBlock('ip', '203.0.113.7', NOW)).toBe(0);
    const v = visiteBloquable();
    block({ip: v.ip, visitorId: v.visitorId, now: NOW});
    expect(liftBlock('ip', '203.0.113.7', LATER)).toBe(1);
    // Déjà levée : plus rien à lever, et la levée dʼorigine nʼest pas refaite.
    expect(liftBlock('ip', '203.0.113.7', new Date('2026-09-15T11:00:00.000Z'))).toBe(0);
    expect(listBlocks().blocks.find(({kind}) => kind === 'ip')!.liftedAt).toBe(LATER.toISOString());
  });

  it('rebloque par une nouvelle ligne : la suite des décisions se relit', () => {
    const v = visiteBloquable();
    block({ip: v.ip, visitorId: v.visitorId, now: NOW});
    liftBlock('visitor', v.visitorId, LATER);

    const rebloque = block({ip: v.ip, visitorId: v.visitorId, now: new Date('2026-09-15T12:00:00.000Z')});

    expect(rebloque.visitorBlocked).toBe(true);
    expect(blockVerdict({ip: v.ip, visitorId: v.visitorId}).byVisitor).toBe(true);
    const duCookie = listBlocks().blocks.filter(({kind}) => kind === 'visitor');
    expect(duCookie).toHaveLength(2);
    // La plus ancienne garde sa levée ; la nouvelle tient.
    expect(duCookie.map(({liftedAt}) => liftedAt === null)).toEqual([true, false]);
  });

  it('refuse un identifiant de visiteur qui nʼest pas un ULID', () => {
    expect(() => block({ip: '203.0.113.7', visitorId: 'pas-un-ulid', now: NOW})).toThrow(TypeError);
    expect(listBlocks().blocks).toEqual([]);
  });

  it('la table refuse une sorte inconnue et une clé hors borne : le CHECK, pas seulement le code', () => {
    const insere = (kind: string, value: string) =>
      db
        .prepare('INSERT INTO block (id, kind, value, at, from_session, lifted_at) VALUES (?, ?, ?, ?, NULL, NULL)')
        .run(ulid(NOW.getTime()), kind, value, NOW.toISOString());

    expect(() => insere('courriel', 'quelqu-un@exemple.invalid')).toThrow();
    expect(() => insere('ip', '')).toThrow();
    expect(() => insere('ip', 'x'.repeat(65))).toThrow();
    expect(() => insere('ip', 'x'.repeat(64))).not.toThrow();
  });

  it('survit au redémarrage : le registre vit dans la base, pas en mémoire', () => {
    const v = visiteBloquable();
    block({ip: v.ip, visitorId: v.visitorId, now: NOW});

    closeJournal();
    db = openJournal(path);

    expect(blockVerdict({ip: v.ip, visitorId: v.visitorId})).toEqual({byIp: true, byVisitor: true});
  });

  it('migre une base v5 peuplée : la table apparaît, les lignes sont gardées, rejouée sans effet', () => {
    expect(DDL_V5_EST_DERIVE, 'le DDL v5 doit être dérivé du DDL courant').toBe(true);
    const neuve = schemaDe(db);
    closeJournal();

    const dir = dataDir();
    const ancienne = join(dir, JOURNAL_FILE);
    const base = new DatabaseSync(ancienne);
    base.exec('PRAGMA journal_mode = WAL');
    base.exec(DDL_V5);
    const visiteur = ulid(NOW.getTime());
    const session = ulid(NOW.getTime());
    base.prepare('INSERT INTO visitor (id, first_seen) VALUES (?, ?)').run(visiteur, NOW.toISOString());
    base
      .prepare(
        `INSERT INTO session (id, visitor_id, ip, user_agent, referer, lang, started_at, last_seen_at, label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(session, visiteur, '203.0.113.7', null, null, 'fr', NOW.toISOString(), NOW.toISOString(), 'a7f3');
    base.exec('PRAGMA user_version = 5');
    base.close();

    const migree = openJournal(ancienne);

    // Le schéma dʼune base migrée et celui dʼune base neuve ne diffèrent pas.
    expect(schemaDe(migree)).toEqual(neuve);
    // La session dʼavant est intacte, étiquette comprise.
    expect(findSession(session)).toMatchObject({id: session, ip: '203.0.113.7', label: 'a7f3'});
    // Et le blocage fonctionne sur la base convertie, pas seulement sur une neuve.
    block({ip: '203.0.113.7', visitorId: visiteur, fromSession: session, now: NOW});
    expect(blockVerdict({ip: '203.0.113.7', visitorId: visiteur})).toEqual({byIp: true, byVisitor: true});

    // La copie dʼavant la migration est là, en version 5.
    const copies = readdirSync(dir).filter((nom) => nom.startsWith('usage-v'));
    expect(copies).toEqual(['usage-v5.db']);

    // Rejouée : la version ne bouge plus, et rien nʼest recopié.
    closeJournal();
    db = openJournal(ancienne);
    expect((db.prepare('PRAGMA user_version').get() as {user_version: number}).user_version).toBe(SCHEMA_VERSION);
    expect(readdirSync(dir).filter((nom) => nom.startsWith('usage-v'))).toEqual(['usage-v5.db']);
  });
});

describe('lʼétiquette dʼun lien (story 12)', () => {
  it('est posée à la création de la session, et nulle part ailleurs', () => {
    const entree = visite({label: 'a7f3'});

    touchSession(entree);

    expect(findSession(entree.sessionId)!.label).toBe('a7f3');
    // Jamais sur le visiteur : elle dit par où une visite est entrée, pas qui
    // elle est. Deux liens, deux sessions, deux étiquettes.
    expect(findVisitor(entree.visitorId)).toEqual({
      id: entree.visitorId,
      name: null,
      note: null,
      firstSeen: NOW.toISOString()
    });
    const autre = visite({visitorId: entree.visitorId, label: 'zz9'});
    touchSession(autre);
    expect(findSession(autre.sessionId)!.label).toBe('zz9');
    expect(findSession(entree.sessionId)!.label).toBe('a7f3');
  });

  it('nʼest jamais écrasée sur une session existante : une prolongation ne la touche pas', () => {
    const entree = visite({label: 'a7f3'});
    touchSession(entree);

    // Une seconde arrivée étiquetée autrement, puis une visite sans étiquette :
    // ni l'une ni l'autre ne change ce que la session porte.
    expect(touchSession({...entree, label: 'zz9', now: LATER}).outcome).toBe('prolonged');
    expect(findSession(entree.sessionId)!.label).toBe('a7f3');
    touchSession({...entree, label: null, now: LATER});
    expect(findSession(entree.sessionId)!.label).toBe('a7f3');
  });

  it('vaut null sans étiquette, et une session nue reste nue', () => {
    const nue = visite();
    touchSession(nue);
    expect(findSession(nue.sessionId)!.label).toBeNull();

    // Même geste, avec `label` explicitement nul ou absent.
    const explicite = visite({label: null});
    touchSession(explicite);
    expect(findSession(explicite.sessionId)!.label).toBeNull();
  });

  it('se lit dans les listes de lʼadmin, sur la ligne de sa session', () => {
    const etiquetee = visite({label: 'a7f3', now: LATER});
    const nue = visite({now: NOW});
    touchSession(etiquetee);
    touchSession(nue);

    const page = listSessions({withExchanges: false, page: 1});

    expect(page.sessions.map((session) => [session.id, session.label])).toEqual([
      [etiquetee.sessionId, 'a7f3'],
      [nue.sessionId, null]
    ]);
    expect(visitorSessions(etiquetee.visitorId).sessions[0]!.label).toBe('a7f3');
  });
});

describe('visite qui revient (session encore active)', () => {
  it('nʼinsère rien, prolonge last_seen_at et laisse provenance, navigateur et adresse inchangés', () => {
    const entree = visite();
    touchSession(entree);

    const result = touchSession({
      ...entree,
      ip: '198.51.100.9',
      userAgent: 'Autre/2.0',
      referer: 'https://autre.invalid/',
      lang: 'en',
      now: LATER
    });

    expect(result).toEqual({outcome: 'prolonged', visitorCreated: false});
    expect(count('visitor')).toBe(1);
    expect(count('session')).toBe(1);
    const session = findSession(entree.sessionId)!;
    expect(session.lastSeenAt).toBe(LATER.toISOString());
    expect(session.startedAt).toBe(NOW.toISOString());
    expect(session.ip).toBe('203.0.113.7');
    expect(session.userAgent).toBe('Navigateur/1.0 (test)');
    expect(session.referer).toBe('https://exemple.invalid/offre');
    expect(session.lang).toBe('fr');
  });

  it('ne fait jamais reculer last_seen_at : deux requêtes arrivées dans le désordre', () => {
    const entree = visite();
    touchSession({...entree, now: LATER});

    touchSession({...entree, now: NOW});

    expect(findSession(entree.sessionId)!.lastSeenAt).toBe(LATER.toISOString());
  });

  it('deux requêtes pour la même visite dans la même seconde nʼouvrent quʼune session', () => {
    const entree = visite();

    const premiere = touchSession(entree);
    const seconde = touchSession(entree);

    expect(premiere.outcome).toBe('created');
    expect(seconde.outcome).toBe('prolonged');
    expect(count('session')).toBe(1);
    // Une autre connexion — un second processus — attendrait le verrou au lieu
    // d'échouer en `SQLITE_BUSY`.
    expect(pragma('busy_timeout')).toBe(BUSY_TIMEOUT_MS);
  });
});

describe('retour après trente minutes', () => {
  it('rattache une nouvelle session au même visiteur', () => {
    const premiere = visite();
    touchSession(premiere);
    const seconde = visite({visitorId: premiere.visitorId, now: LATER});

    const result = touchSession(seconde);

    expect(result).toEqual({outcome: 'created', visitorCreated: false});
    expect(count('visitor')).toBe(1);
    expect(count('session')).toBe(2);
    expect(findSession(seconde.sessionId)!.visitorId).toBe(premiere.visitorId);
    expect(findVisitor(premiere.visitorId)!.firstSeen).toBe(NOW.toISOString());
  });
});

describe('identifiant de visiteur inconnu', () => {
  it('le traite comme une première visite : le visiteur est créé avec cet identifiant', () => {
    // Cookie forgé mais bien formé, ou base neuve devant un cookie ancien : le
    // journal n'a aucun moyen de faire la différence, et n'en a pas besoin.
    const choisi = '01K4EXAMPVSTR0000000000000';
    const entree = visite({visitorId: choisi});

    const result = touchSession(entree);

    expect(result).toEqual({outcome: 'created', visitorCreated: true});
    expect(findVisitor(choisi)).toBeDefined();
    expect(findSession(entree.sessionId)!.visitorId).toBe(choisi);
  });
});

describe('session connue dʼun autre visiteur', () => {
  it('nʼécrit rien, rend mismatch et journalise un avertissement', () => {
    const avertit = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const legitime = visite();
    touchSession(legitime);
    const intrus = visite({sessionId: legitime.sessionId, now: LATER});

    const result = touchSession(intrus);

    expect(result).toEqual({outcome: 'mismatch', visitorCreated: false});
    expect(count('visitor')).toBe(1);
    expect(count('session')).toBe(1);
    expect(findVisitor(intrus.visitorId)).toBeUndefined();
    // Rien ne bouge, pas même `last_seen_at`.
    expect(findSession(legitime.sessionId)!.lastSeenAt).toBe(NOW.toISOString());
    expect(avertit).toHaveBeenCalledTimes(1);
    const ligne = JSON.parse(avertit.mock.calls[0]![0] as string) as Record<string, unknown>;
    expect(ligne.level).toBe('warn');
    expect(ligne.event).toBe('journal.session_mismatch');

    // Présentée en boucle, la même session n'est signalée qu'une fois : un
    // cookie forgé n'inonde pas le journal applicatif.
    touchSession(intrus);
    touchSession(intrus);
    expect(avertit).toHaveBeenCalledTimes(1);
    expect(count('session')).toBe(1);
  });
});

describe('identifiants invalides', () => {
  it.each([
    ['visiteur', {visitorId: 'pas-un-ulid'}],
    ['session', {sessionId: 'pas-un-ulid'}],
    ['session avec son horodatage', {sessionId: `${ulid()}.1757930400000`}]
  ])('refuse un %s qui nʼest pas un ULID, sans rien écrire', (_label, overrides) => {
    expect(() => touchSession(visite(overrides))).toThrowError(TypeError);
    expect(count('visitor')).toBe(0);
    expect(count('session')).toBe(0);
  });
});

describe('lecture', () => {
  it('rend undefined pour un visiteur, une session ou un échange inconnus', () => {
    expect(findVisitor(ulid())).toBeUndefined();
    expect(findSession(ulid())).toBeUndefined();
    expect(findExchange(ulid())).toBeUndefined();
  });
});

describe('échange servi sans appel au modèle (story 5)', () => {
  /** Une session ouverte, puis un échange `hero` à y rattacher. */
  function echange(overrides: Partial<AddExchangeInput> = {}): AddExchangeInput {
    const session = visite();
    touchSession(session);
    return {
      sessionId: session.sessionId,
      kind: 'hero',
      question: 'Question fictive du corpus ?',
      answer: 'Corps **fictif**, tel quel.',
      sources: ['qa:lic-01'],
      citationOk: true,
      latencyMs: 3.6,
      now: LATER,
      ...overrides
    };
  }

  it('refuse ce qui nʼest pas une mesure ni un texte', () => {
    expect(() => addExchange(echange({question: '  '}))).toThrowError(/vides/);
    expect(() => addExchange(echange({answer: ''}))).toThrowError(/vides/);
    expect(() => addExchange(echange({now: new Date('pas une date')}))).toThrowError(/date valide/);
    // Une latence qui n'est pas un nombre fini vaut zéro, pas NULL ni Infinity.
    const {id} = addExchange(echange({latencyMs: Number.NaN}))!;
    expect(findExchange(id)!.latencyMs).toBe(0);
  });
  it('insère une ligne done, à coût nul, sans jetons, avec ses sources en JSON', () => {
    const entree = echange();

    const {id} = addExchange(entree)!;

    expect(isUlid(id)).toBe(true);
    // L'identifiant est daté de l'instant de l'échange, comme les autres.
    expect(ulidTime(id)).toBe(LATER.getTime());
    expect(count('exchange')).toBe(1);
    expect(findExchange(id)).toEqual({
      id,
      sessionId: entree.sessionId,
      kind: 'hero',
      status: 'done',
      question: 'Question fictive du corpus ?',
      answer: 'Corps **fictif**, tel quel.',
      sources: ['qa:lic-01'],
      citationOk: true,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheCreationTokens: null,
      costMicroUsd: 0,
      latencyMs: 4,
      at: LATER.toISOString()
    });
    // En base, `sources` est un tableau JSON de chaînes (AD-7), `citation_ok` un entier.
    const brut = db
      .prepare('SELECT sources, citation_ok, cost_micro_usd FROM exchange WHERE id = ?')
      .get(id) as {sources: string; citation_ok: number; cost_micro_usd: number};
    expect(JSON.parse(brut.sources)).toEqual(['qa:lic-01']);
    expect(brut.citation_ok).toBe(1);
    expect(brut.cost_micro_usd).toBe(0);
  });

  it('horodate à lʼinstant courant par défaut', () => {
    vi.useFakeTimers();
    vi.setSystemTime(LATER);
    const {id} = addExchange(echange({now: undefined}))!;
    vi.useRealTimers();

    expect(findExchange(id)!.at).toBe(LATER.toISOString());
  });

  it('refuse un échange sans session : la clé étrangère est appliquée par la base', () => {
    expect(() => addExchange(echange({sessionId: ulid()}))).toThrowError(/FOREIGN KEY/);
    expect(count('exchange')).toBe(0);
  });

  it('refuse un identifiant de session qui nʼest pas un ULID, sans rien écrire', () => {
    expect(() => addExchange(echange({sessionId: 'pas-un-ulid'}))).toThrowError(TypeError);
    expect(count('exchange')).toBe(0);
  });

  it('nʼadmet que les trois sortes du schéma : chat, match, hero — et nʼinsère déjà répondu que hero', () => {
    expect([...EXCHANGE_KINDS].sort()).toEqual(['chat', 'hero', 'match']);
    expect(() => addExchange(echange({kind: 'autre' as 'hero'}))).toThrowError(/seul hero/);
    // Un échange `chat` inséré `done` sans jetons ferait passer un appel au
    // modèle pour gratuit : c'est la séquence d'AD-6 qui l'écrira (story 6).
    expect(() => addExchange(echange({kind: 'chat' as 'hero'}))).toThrowError(/seul hero/);
    // Et la base elle-même refuse une sorte inconnue : la contrainte est en base, pas seulement en code.
    const session = visite();
    touchSession(session);
    expect(() =>
      db
        .prepare(
          `INSERT INTO exchange (id, session_id, kind, status, question, at)
           VALUES (?, ?, 'autre', 'done', 'q', ?)`
        )
        .run(ulid(), session.sessionId, NOW.toISOString())
    ).toThrowError(/CHECK/);
    expect(count('exchange')).toBe(0);
  });

  it('accepte plusieurs échanges sur une même session, et une réponse sans citation', () => {
    const entree = echange();
    const premier = addExchange(entree)!;
    const second = addExchange({...entree, sources: [], citationOk: false, now: NOW})!;

    expect(premier.id).not.toBe(second.id);
    expect(count('exchange')).toBe(2);
    expect(findExchange(second.id)).toMatchObject({sources: [], citationOk: false, at: NOW.toISOString()});
  });

  it(`nʼinsère plus au-delà de ${HERO_EXCHANGES_PER_SESSION} échanges hero par session : null, rien écrit`, () => {
    const entree = echange();
    for (let n = 0; n < HERO_EXCHANGES_PER_SESSION; n += 1) {
      expect(addExchange({...entree, now: new Date(NOW.getTime() + n)})).not.toBeNull();
    }
    expect(count('exchange')).toBe(HERO_EXCHANGES_PER_SESSION);

    expect(addExchange({...entree, now: LATER})).toBeNull();

    expect(count('exchange')).toBe(HERO_EXCHANGES_PER_SESSION);
    // Une autre session du même visiteur repart de zéro : la borne est par session.
    const autre = visite({now: LATER});
    touchSession(autre);
    expect(addExchange({...entree, sessionId: autre.sessionId})).not.toBeNull();
  });
});

describe('un appel au modèle : réservation, puis finalisation (story 6)', () => {
  /** Une session ouverte, puis une réservation à y rattacher. */
  function reservation(overrides: Partial<ReserveExchangeInput> = {}): ReserveExchangeInput {
    const session = visite();
    touchSession(session);
    return {
      sessionId: session.sessionId,
      kind: 'chat',
      question: 'Question libre fictive ?',
      reservationMicroUsd: 85_000,
      capMicroUsd: 5_000_000,
      now: NOW,
      ...overrides
    };
  }


  function finalisation(id: string, overrides: Partial<FinalizeExchangeInput> = {}): FinalizeExchangeInput {
    return {
      id,
      status: 'done',
      answer: 'Réponse **fictive** du modèle.',
      sources: ['qa:lic-01', 'cv:profil'],
      citationOk: true,
      usage: {inputTokens: 8000, outputTokens: 400, cacheReadTokens: 7000, cacheCreationTokens: 0},
      costMicroUsd: 53_500,
      latencyMs: 1234.4,
      ...overrides
    };
  }

  it('réserve une ligne pending qui porte la réservation en coût, sans réponse ni compteurs', () => {
    const entree = reservation();

    const id = reserved(entree);

    expect(isUlid(id)).toBe(true);
    expect(ulidTime(id)).toBe(NOW.getTime());
    expect(findExchange(id)).toEqual({
      id,
      sessionId: entree.sessionId,
      kind: 'chat',
      status: 'pending',
      question: 'Question libre fictive ?',
      answer: null,
      sources: null,
      citationOk: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheCreationTokens: null,
      costMicroUsd: 85_000,
      latencyMs: null,
      at: NOW.toISOString()
    });
  });

  it('refuse de réserver hero, une question vide, une réservation non entière, une session absente', () => {
    expect(() => reserveExchange(reservation({kind: 'hero' as 'chat'}))).toThrowError(/hero/);
    expect(() => reserveExchange(reservation({question: ' '}))).toThrowError(/vide/);
    expect(() => reserveExchange(reservation({reservationMicroUsd: 12.5}))).toThrowError(/entier/);
    expect(() => reserveExchange(reservation({reservationMicroUsd: -1}))).toThrowError(/entier/);
    expect(() => reserveExchange(reservation({capMicroUsd: 0.5}))).toThrowError(/entier/);
    expect(() => reserveExchange(reservation({sessionId: 'pas-un-ulid'}))).toThrowError(TypeError);
    expect(() => reserveExchange(reservation({sessionId: ulid()}))).toThrowError(/FOREIGN KEY/);
    expect(count('exchange')).toBe(0);
  });

  it('finalise en done avec les quatre compteurs, le coût réel, les sources et la latence', () => {
    const id = reserved(reservation());

    finalizeExchange(finalisation(id));

    expect(findExchange(id)).toMatchObject({
      status: 'done',
      answer: 'Réponse **fictive** du modèle.',
      sources: ['qa:lic-01', 'cv:profil'],
      citationOk: true,
      inputTokens: 8000,
      outputTokens: 400,
      cacheReadTokens: 7000,
      cacheCreationTokens: 0,
      costMicroUsd: 53_500,
      latencyMs: 1234,
      // Ce qui a été réservé ne bouge pas : question et instant sont ceux de la réservation.
      question: 'Question libre fictive ?',
      at: NOW.toISOString()
    });
  });

  it('finalise en model_error avec le texte partiel, sans sources ni contrôle, la réservation en coût', () => {
    const id = reserved(reservation());

    finalizeExchange(
      finalisation(id, {
        status: 'model_error',
        answer: 'Début de rép',
        sources: [],
        citationOk: null,
        usage: null,
        costMicroUsd: 85_000
      })
    );

    expect(findExchange(id)).toMatchObject({
      status: 'model_error',
      answer: 'Début de rép',
      sources: [],
      citationOk: null,
      inputTokens: null,
      outputTokens: null,
      costMicroUsd: 85_000
    });
  });

  it('refuse une seconde finalisation : une ligne finalisée nʼest plus pending', () => {
    const id = reserved(reservation());
    finalizeExchange(finalisation(id));

    expect(() => finalizeExchange(finalisation(id, {costMicroUsd: 1}))).toThrowError(/pending/);

    // Le coût réel de la première finalisation est intact.
    expect(findExchange(id)!.costMicroUsd).toBe(53_500);
  });

  it('refuse de finaliser un échange inconnu, ou un hero déjà répondu', () => {
    expect(() => finalizeExchange(finalisation(ulid()))).toThrowError(/pending/);
    const session = visite();
    touchSession(session);
    const hero = addExchange({
      sessionId: session.sessionId,
      kind: 'hero',
      question: 'Q ?',
      answer: 'R.',
      sources: ['qa:lic-01'],
      citationOk: true,
      latencyMs: 1
    })!;
    expect(() => finalizeExchange(finalisation(hero.id))).toThrowError(/pending/);
    expect(findExchange(hero.id)!.costMicroUsd).toBe(0);
  });

  it('refuse une finalisation mal formée : statut hors liste, coût ou compteur non entier', () => {
    const id = reserved(reservation());
    expect(() => finalizeExchange(finalisation(id, {status: 'pending' as 'done'}))).toThrowError(/statut/);
    expect(() => finalizeExchange(finalisation(id, {costMicroUsd: 0.5}))).toThrowError(/entier/);
    expect(() =>
      finalizeExchange(
        finalisation(id, {usage: {inputTokens: -1, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0}})
      )
    ).toThrowError(/usage\.inputTokens/);
    expect(findExchange(id)!.status).toBe('pending');
  });

  it('refuse au plafond dans sa propre transaction : deux réservations juste en dessous, la seconde est refusée', () => {
    // Le plafond se décide sous le verrou d'écriture, somme et insertion
    // ensemble : la première réservation compte pour la seconde, quel que soit
    // le code appelant. Ici, 5 USD de plafond, deux réservations de 3 USD.
    const entree = reservation({reservationMicroUsd: 3_000_000, capMicroUsd: 5_000_000});

    const premiere = reserveExchange(entree);
    const seconde = reserveExchange({...entree, now: LATER});

    expect(premiere.capReached).toBeUndefined();
    expect(seconde).toEqual({capReached: true, spentMicroUsd: 3_000_000});
    // Rien n'a été écrit pour la seconde : une seule ligne, la première.
    expect(count('exchange')).toBe(1);
    // Exactement au plafond, ça passe ; un micro-USD de plus, non.
    expect(reserveExchange({...entree, reservationMicroUsd: 2_000_000, now: LATER}).capReached).toBeUndefined();
    expect(reserveExchange({...entree, reservationMicroUsd: 1, now: LATER})).toEqual({
      capReached: true,
      spentMicroUsd: 5_000_000
    });
    expect(count('exchange')).toBe(2);
  });

  it('journalise un refus au plafond : cap_reached, coût nul, question conservée, rien dʼautre', () => {
    const session = visite();
    touchSession(session);

    const {id} = recordCapRefusal({
      sessionId: session.sessionId,
      kind: 'chat',
      question: 'Question refusée au plafond ?',
      now: LATER
    });

    expect(findExchange(id)).toEqual({
      id,
      sessionId: session.sessionId,
      kind: 'chat',
      status: 'cap_reached',
      question: 'Question refusée au plafond ?',
      answer: null,
      sources: null,
      citationOk: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheCreationTokens: null,
      costMicroUsd: 0,
      latencyMs: null,
      at: LATER.toISOString()
    });
    expect(() => recordCapRefusal({sessionId: session.sessionId, kind: 'hero' as 'chat', question: 'Q'})).toThrowError(/hero/);
    expect(() => recordCapRefusal({sessionId: session.sessionId, kind: 'chat', question: ' '})).toThrowError(/vide/);
  });

  it('une évaluation dʼannonce (kind match, story 7) : réservée, finalisée, refusée au plafond — lʼannonce entière en question', () => {
    const annonce = `Poste fictif.\n${'Exigence fictive. '.repeat(400)}`.trim();
    expect(annonce.length).toBeGreaterThan(7000);
    const entree = reservation({kind: 'match', question: annonce});

    // Réservée en `match`, comme une question.
    const id = reserved(entree);
    expect(findExchange(id)).toMatchObject({kind: 'match', status: 'pending', question: annonce, costMicroUsd: 85_000});

    // Finalisée avec ses sources — l'union des marques et du bloc, telle que la passerelle la rend.
    finalizeExchange(finalisation(id, {answer: '**Points forts**\n- Un point.', sources: ['cv:profil', 'qa:lic-01'], citationOk: false}));
    expect(findExchange(id)).toMatchObject({
      kind: 'match',
      status: 'done',
      answer: '**Points forts**\n- Un point.',
      sources: ['cv:profil', 'qa:lic-01'],
      citationOk: false
    });
    // Rejouée dans l'historique avec sa sorte : c'est le contexte qui remplacera l'annonce par un repère.
    expect(recentExchanges(entree.sessionId, 6).map((exchange) => [exchange.kind, exchange.question])).toEqual([['match', annonce]]);

    // Refusée au plafond : la ligne dit `match`, l'annonce conservée, coût nul.
    const refus = recordCapRefusal({sessionId: entree.sessionId, kind: 'match', question: annonce, now: LATER});
    expect(findExchange(refus.id)).toMatchObject({kind: 'match', status: 'cap_reached', question: annonce, costMicroUsd: 0});
    // Et le plafond compte une réservation `match` comme une autre : le cumul
    // vaut le coût réel finalisé (53 500), et un micro-USD de trop refuse.
    const outcome = reserveExchange({...entree, reservationMicroUsd: 5_000_000 - 53_500 + 1, now: LATER});
    expect(outcome).toEqual({capReached: true, spentMicroUsd: 53_500});
  });
});

describe('le cumul du mois (AD-6)', () => {
  it('commence au premier du mois, à minuit UTC', () => {
    expect(monthStart(new Date('2026-09-15T23:59:59.999Z'))).toBe('2026-09-01T00:00:00.000Z');
    expect(monthStart(new Date('2026-01-01T00:00:00.000Z'))).toBe('2026-01-01T00:00:00.000Z');
    // Un instant local du 30 septembre au soir peut déjà être le 1er octobre en UTC : UTC fait foi.
    expect(monthStart(new Date('2026-10-01T00:30:00.000Z'))).toBe('2026-10-01T00:00:00.000Z');
  });

  it('somme les coûts du mois, réservations pending comprises, et ignore le mois précédent', () => {
    const session = visite();
    touchSession(session);
    const base = {sessionId: session.sessionId, kind: 'chat' as const, question: 'Q ?', capMicroUsd: 5_000_000};
    // Le mois précédent : ignoré, quel que soit le montant.
    reserveExchange({...base, reservationMicroUsd: 4_000_000, now: new Date('2026-08-31T23:59:59.999Z')});
    // Ce mois : une réservation en cours, un échange finalisé, une erreur, un refus, un hero.
    reserveExchange({...base, reservationMicroUsd: 85_000, now: new Date('2026-09-01T00:00:00.000Z')});
    const done = reserved({...base, reservationMicroUsd: 85_000, now: NOW});
    finalizeExchange({
      id: done,
      status: 'done',
      answer: 'R.',
      sources: [],
      citationOk: true,
      usage: {inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0},
      costMicroUsd: 30,
      latencyMs: 1
    });
    const failed = reserved({...base, reservationMicroUsd: 85_000, now: NOW});
    finalizeExchange({
      id: failed,
      status: 'model_error',
      answer: '',
      sources: [],
      citationOk: null,
      usage: null,
      costMicroUsd: 85_000,
      latencyMs: 1
    });
    recordCapRefusal({...base, now: NOW});
    addExchange({...base, kind: 'hero', answer: 'R.', sources: [], citationOk: true, latencyMs: 1, now: NOW});

    expect(monthSpendMicroUsd(NOW)).toBe(85_000 + 30 + 85_000);
    // Le mois suivant repart de zéro — sans rien effacer.
    expect(monthSpendMicroUsd(new Date('2026-10-02T00:00:00.000Z'))).toBe(0);
    expect(count('exchange')).toBe(6);
  });

  it('vaut zéro sur une base vide', () => {
    expect(monthSpendMicroUsd(NOW)).toBe(0);
  });
});

describe('les réservations orphelines (arrêt brutal entre réservation et finalisation)', () => {
  it('règle en model_error, à la réservation, toute ligne pending plus vieille que dix minutes — et rien dʼautre', () => {
    const session = visite();
    touchSession(session);
    const base = {sessionId: session.sessionId, kind: 'chat' as const, question: 'Q ?', capMicroUsd: 5_000_000};
    const vieille = reserveExchange({...base, reservationMicroUsd: 85_000, now: new Date(NOW.getTime() - PENDING_STALE_MS - 1)});
    const limite = reserveExchange({...base, reservationMicroUsd: 70_000, now: new Date(NOW.getTime() - PENDING_STALE_MS)});
    const recente = reserveExchange({...base, reservationMicroUsd: 60_000, now: new Date(NOW.getTime() - PENDING_STALE_MS + 1)});
    const finalisee = reserveExchange({...base, reservationMicroUsd: 50_000, now: new Date(NOW.getTime() - PENDING_STALE_MS - 1)});
    if (vieille.capReached || limite.capReached || recente.capReached || finalisee.capReached) throw new Error('plafond');
    finalizeExchange({id: finalisee.id, status: 'done', answer: 'R.', sources: [], citationOk: true, usage: null, costMicroUsd: 10, latencyMs: 1});
    expect(PENDING_STALE_MS).toBe(10 * 60_000);

    expect(settleStalePending(NOW)).toBe(2);

    // La vieille et celle pile à la limite : réglées, à la réservation, sans rien d'autre.
    for (const [id, reservation] of [[vieille.id, 85_000], [limite.id, 70_000]] as const) {
      expect(findExchange(id)).toMatchObject({
        status: 'model_error',
        answer: '',
        sources: [],
        citationOk: null,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheCreationTokens: null,
        costMicroUsd: reservation,
        latencyMs: 0,
        question: 'Q ?'
      });
    }
    // La récente attend encore ; la finalisée n'a pas bougé.
    expect(findExchange(recente.id)!.status).toBe('pending');
    expect(findExchange(finalisee.id)).toMatchObject({status: 'done', costMicroUsd: 10});
    // Le cumul n'a pas changé : une réservation réglée à la réservation coûte ce qu'elle coûtait.
    expect(monthSpendMicroUsd(NOW)).toBe(85_000 + 70_000 + 60_000 + 10);
    // Un second passage ne trouve plus rien.
    expect(settleStalePending(NOW)).toBe(0);
    expect(() => settleStalePending(new Date('pas une date'))).toThrowError(TypeError);
  });

  it('est joué à lʼouverture par ensureJournal, et le dit une fois, avec le nombre', async () => {
    const session = visite();
    touchSession(session);
    reserveExchange({sessionId: session.sessionId, kind: 'chat', question: 'Q ?', reservationMicroUsd: 1, capMicroUsd: 5, now: new Date(Date.now() - PENDING_STALE_MS - 1000)});
    const avertit = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const {ensureJournal} = await import('@/journal');

    ensureJournal();

    const lignes = avertit.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);
    expect(lignes).toEqual([expect.objectContaining({level: 'warn', event: 'journal.pending_settled', count: 1})]);
    // Rien à régler : rien à dire.
    ensureJournal();
    expect(avertit).toHaveBeenCalledTimes(1);
  });
});

describe('lʼhistorique dʼune session (AD-3)', () => {
  it('rend les derniers échanges done, toute sorte confondue, du plus ancien au plus récent', () => {
    const session = visite();
    touchSession(session);
    const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
    const base = {sessionId: session.sessionId, kind: 'chat' as const, capMicroUsd: 5_000_000};
    addExchange({sessionId: session.sessionId, kind: 'hero', question: 'Q1', answer: 'R1', sources: [], citationOk: true, latencyMs: 1, now: at(1)});
    const second = reserved({...base, question: 'Q2', reservationMicroUsd: 1, now: at(2)});
    finalizeExchange({id: second, status: 'done', answer: 'R2', sources: [], citationOk: true, usage: null, costMicroUsd: 1, latencyMs: 1});
    // Une erreur, une réservation en cours et un refus n'ont rien à reprendre.
    const third = reserved({...base, question: 'Q3', reservationMicroUsd: 1, now: at(3)});
    finalizeExchange({id: third, status: 'model_error', answer: 'partiel', sources: [], citationOk: null, usage: null, costMicroUsd: 1, latencyMs: 1});
    reserveExchange({...base, question: 'Q4', reservationMicroUsd: 1, now: at(4)});
    recordCapRefusal({sessionId: session.sessionId, kind: 'chat', question: 'Q5', now: at(5)});
    const sixth = reserved({...base, question: 'Q6', reservationMicroUsd: 1, now: at(6)});
    finalizeExchange({id: sixth, status: 'done', answer: 'R6', sources: [], citationOk: true, usage: null, costMicroUsd: 1, latencyMs: 1});
    // Une autre session : invisible.
    const autre = visite();
    touchSession(autre);
    addExchange({sessionId: autre.sessionId, kind: 'hero', question: 'Qx', answer: 'Rx', sources: [], citationOk: true, latencyMs: 1, now: at(7)});

    const tous = recentExchanges(session.sessionId, 10);
    expect(tous.map((exchange) => [exchange.kind, exchange.question, exchange.answer])).toEqual([
      ['hero', 'Q1', 'R1'],
      ['chat', 'Q2', 'R2'],
      ['chat', 'Q6', 'R6']
    ]);
    // La limite garde les plus récents, toujours rendus du plus ancien au plus récent.
    expect(recentExchanges(session.sessionId, 2).map((exchange) => exchange.question)).toEqual(['Q2', 'Q6']);
    expect(recentExchanges(session.sessionId, 0)).toEqual([]);
    expect(recentExchanges(ulid(), 6)).toEqual([]);
    expect(() => recentExchanges('pas-un-ulid', 6)).toThrowError(TypeError);
    expect(() => recentExchanges(session.sessionId, 1.5)).toThrowError(TypeError);
  });
});

describe('lʼadmin (story 8) — lectures agrégées', () => {
  /** Une session avec `n` puces, à `at`. */
  function sessionAvecPuces(n: number, at: Date, overrides: Partial<TouchSessionInput> = {}): TouchSessionInput {
    const entree = visite({now: at, ...overrides});
    touchSession(entree);
    for (let i = 0; i < n; i++) {
      addExchange({
        sessionId: entree.sessionId,
        kind: 'hero',
        question: `Puce ${i}`,
        answer: 'Corps',
        sources: [`qa:lic-0${(i % 2) + 1}`],
        citationOk: true,
        latencyMs: 1,
        now: new Date(at.getTime() + i * 1000)
      });
    }
    return entree;
  }

  const minute = (n: number) => new Date(NOW.getTime() + n * 60_000);

  it('journalStats : cumul du mois, sessions et échanges, comptés à la lecture', () => {
    expect(journalStats(NOW)).toEqual({monthSpendMicroUsd: 0, sessions: 0, exchanges: 0});

    const s = sessionAvecPuces(2, NOW);
    sessionAvecPuces(0, NOW);
    const id = reserved({sessionId: s.sessionId, kind: 'chat', question: 'Q', reservationMicroUsd: 700, capMicroUsd: 5_000_000, now: NOW});
    finalizeExchange({id, status: 'done', answer: 'R', sources: [], citationOk: true, usage: null, costMicroUsd: 300, latencyMs: 1});
    // Un échange du mois précédent ne compte pas dans le cumul, mais dans le total.
    const avant = new Date('2026-08-31T23:59:59.000Z');
    const t = sessionAvecPuces(0, avant);
    const ancien = reserved({sessionId: t.sessionId, kind: 'chat', question: 'Q', reservationMicroUsd: 900, capMicroUsd: 5_000_000, now: avant});
    finalizeExchange({id: ancien, status: 'done', answer: 'R', sources: [], citationOk: true, usage: null, costMicroUsd: 900, latencyMs: 1});

    expect(journalStats(NOW)).toEqual({monthSpendMicroUsd: 300, sessions: 3, exchanges: 4});
    expect(() => journalStats(new Date('x'))).toThrowError(TypeError);
  });

  it('listSessions : du plus récent au plus ancien, jointure visiteur + étiquette, compte et coût des échanges', () => {
    const vieille = sessionAvecPuces(1, minute(0), {ip: '198.51.100.9'});
    const recente = sessionAvecPuces(3, minute(1), {ip: '203.0.113.7'});
    const id = reserved({sessionId: recente.sessionId, kind: 'match', question: 'Annonce', reservationMicroUsd: 500, capMicroUsd: 5_000_000, now: minute(2)});
    finalizeExchange({id, status: 'done', answer: 'R', sources: [], citationOk: true, usage: null, costMicroUsd: 250, latencyMs: 1});
    // Prolongée après : c'est `last_seen_at` qui ordonne, pas le début.
    touchSession({...vieille, now: minute(5)});
    setVisitor({id: recente.visitorId, name: 'Recruteuse fictive', note: ''});
    setIpLabel({ip: '203.0.113.7', label: 'Bureau fictif', now: NOW});

    const page = listSessions({withExchanges: true, page: 1});

    expect(page).toMatchObject({page: 1, total: 2, pageCount: 1});
    expect(page.sessions.map((session) => session.id)).toEqual([vieille.sessionId, recente.sessionId]);
    expect(page.sessions[1]).toEqual({
      id: recente.sessionId,
      visitorId: recente.visitorId,
      visitorName: 'Recruteuse fictive',
      ip: '203.0.113.7',
      ipLabel: 'Bureau fictif',
      userAgent: 'Navigateur/1.0 (test)',
      referer: 'https://exemple.invalid/offre',
      lang: 'fr',
      startedAt: minute(1).toISOString(),
      lastSeenAt: minute(1).toISOString(),
      label: null,
      exchanges: 4,
      costMicroUsd: 250
    });
    expect(page.sessions[0]).toMatchObject({visitorName: null, ipLabel: null, exchanges: 1, costMicroUsd: 0, lastSeenAt: minute(5).toISOString()});
  });

  it('listSessions : le filtre « avec échanges » écarte les sondes, « tout » les garde', () => {
    sessionAvecPuces(0, minute(0));
    sessionAvecPuces(0, minute(1));
    const utile = sessionAvecPuces(1, minute(2));
    // Une réservation refusée au plafond est un échange aussi : la session compte.
    const refusee = sessionAvecPuces(0, minute(3));
    recordCapRefusal({sessionId: refusee.sessionId, kind: 'chat', question: 'Q', now: minute(3)});

    expect(listSessions({withExchanges: true, page: 1}).sessions.map((s) => s.id)).toEqual([refusee.sessionId, utile.sessionId]);
    expect(listSessions({withExchanges: true, page: 1}).total).toBe(2);
    const tout = listSessions({withExchanges: false, page: 1});
    expect(tout.total).toBe(4);
    expect(tout.sessions).toHaveLength(4);
  });

  it('listSessions : pagine par 50, une page au-delà est vide, page 0 ou non entière refusée', () => {
    expect(SESSIONS_PER_PAGE).toBe(50);
    for (let i = 0; i < SESSIONS_PER_PAGE + 3; i++) sessionAvecPuces(1, minute(i));

    const premiere = listSessions({withExchanges: true, page: 1});
    const seconde = listSessions({withExchanges: true, page: 2});
    const audela = listSessions({withExchanges: true, page: 3});

    expect(premiere.sessions).toHaveLength(SESSIONS_PER_PAGE);
    expect(premiere.total).toBe(SESSIONS_PER_PAGE + 3);
    expect(premiere.pageCount).toBe(2);
    expect(seconde.sessions).toHaveLength(3);
    // Aucune session sur deux pages : la pagination ne saute ni ne double.
    const ids = new Set([...premiere.sessions, ...seconde.sessions].map((s) => s.id));
    expect(ids.size).toBe(SESSIONS_PER_PAGE + 3);
    expect(premiere.sessions[0]!.lastSeenAt > seconde.sessions.at(-1)!.lastSeenAt).toBe(true);
    expect(audela).toEqual({sessions: [], page: 3, total: SESSIONS_PER_PAGE + 3, pageCount: 2});
    expect(() => listSessions({withExchanges: true, page: 0})).toThrowError(TypeError);
    expect(() => listSessions({withExchanges: true, page: 1.5})).toThrowError(TypeError);
    expect(() => listSessions({withExchanges: true, page: Number.NaN})).toThrowError(TypeError);
  });

  it('listSessions : une base vide rend une première page vide, pageCount 1', () => {
    expect(listSessions({withExchanges: false, page: 1})).toEqual({sessions: [], page: 1, total: 0, pageCount: 1});
  });

  it('sessionExchanges : tous les échanges dʼune session, dans lʼordre, toute sorte et tout statut', () => {
    const s = sessionAvecPuces(1, minute(0));
    const pending = reserved({sessionId: s.sessionId, kind: 'chat', question: 'Q2', reservationMicroUsd: 10, capMicroUsd: 5_000_000, now: minute(1)});
    const erreur = reserved({sessionId: s.sessionId, kind: 'chat', question: 'Q3', reservationMicroUsd: 10, capMicroUsd: 5_000_000, now: minute(2)});
    finalizeExchange({id: erreur, status: 'model_error', answer: '', sources: [], citationOk: null, usage: null, costMicroUsd: 10, latencyMs: 5});
    recordCapRefusal({sessionId: s.sessionId, kind: 'match', question: 'Annonce', now: minute(3)});
    // Une autre session : invisible.
    sessionAvecPuces(2, minute(4));

    const echanges = sessionExchanges(s.sessionId);

    expect(echanges.map((e) => [e.kind, e.status, e.question])).toEqual([
      ['hero', 'done', 'Puce 0'],
      ['chat', 'pending', 'Q2'],
      ['chat', 'model_error', 'Q3'],
      ['match', 'cap_reached', 'Annonce']
    ]);
    expect(echanges[1]).toEqual(findExchange(pending));
    expect(echanges[0]!.sources).toEqual(['qa:lic-01']);
    expect(sessionExchanges(ulid())).toEqual([]);
    expect(() => sessionExchanges('pas-un-ulid')).toThrowError(TypeError);
  });

  it('visitorSessions : les sessions dʼun visiteur, de la plus récente à la plus ancienne, comptées', () => {
    const premiere = sessionAvecPuces(0, minute(0));
    const seconde = sessionAvecPuces(2, minute(1), {visitorId: premiere.visitorId, ip: '198.51.100.9'});
    sessionAvecPuces(1, minute(2));

    const {sessions, total} = visitorSessions(premiere.visitorId);

    expect(total).toBe(2);
    expect(sessions.map((s) => [s.id, s.exchanges])).toEqual([
      [seconde.sessionId, 2],
      [premiere.sessionId, 0]
    ]);
    expect(visitorSessions(ulid())).toEqual({sessions: [], total: 0});
    expect(() => visitorSessions('x')).toThrowError(TypeError);
  });

  it('visitorSessions : borné aux 200 plus récentes, le total dit le reste', () => {
    expect(VISITOR_SESSIONS_MAX).toBe(200);
    const premiere = sessionAvecPuces(0, minute(0));
    for (let i = 1; i <= VISITOR_SESSIONS_MAX; i++) {
      sessionAvecPuces(0, minute(i), {visitorId: premiere.visitorId});
    }

    const {sessions, total} = visitorSessions(premiere.visitorId);

    expect(total).toBe(VISITOR_SESSIONS_MAX + 1);
    expect(sessions).toHaveLength(VISITOR_SESSIONS_MAX);
    // La plus ancienne est celle qui manque.
    expect(sessions.some((s) => s.id === premiere.sessionId)).toBe(false);
    expect(sessions[0]!.lastSeenAt).toBe(minute(VISITOR_SESSIONS_MAX).toISOString());
  });

  it('listSessions : le compte et la page viennent dʼune même transaction de lecture, refermée', () => {
    for (let i = 0; i < 3; i++) sessionAvecPuces(1, minute(i));

    const page = listSessions({withExchanges: true, page: 1});

    expect(page.total).toBe(page.sessions.length);
    // Aucune transaction laissée ouverte : une autre peut s'ouvrir tout de suite.
    expect(() => {
      db.exec('BEGIN');
      db.exec('COMMIT');
    }).not.toThrow();
    // Et l'écriture n'est pas bloquée après une lecture.
    expect(setVisitor({id: page.sessions[0]!.visitorId, name: 'x', note: ''})).toBe(true);
  });

  it('topQuestions : les puces par identifiant, les questions libres par texte normalisé', () => {
    const s = sessionAvecPuces(0, minute(0));
    const t = sessionAvecPuces(0, minute(0), {lang: 'en'});
    const puce = (session: TouchSessionInput, id: string, question: string, at: Date) =>
      addExchange({sessionId: session.sessionId, kind: 'hero', question, answer: 'R', sources: [`qa:${id}`], citationOk: true, latencyMs: 1, now: at});
    // La même entrée dans les deux langues compte ensemble : c'est l'identifiant qui compte.
    puce(s, 'lic-01', 'Question fr', minute(1));
    puce(t, 'lic-01', 'Question en', minute(2));
    puce(s, 'sit-02', 'Autre', minute(3));
    puce(s, 'sit-02', 'Autre', minute(9));
    puce(s, 'sit-02', 'Autre', minute(4));
    const libre = (kind: 'chat' | 'match', question: string, at: Date) => {
      const id = reserved({sessionId: s.sessionId, kind, question, reservationMicroUsd: 1, capMicroUsd: 5_000_000, now: at});
      finalizeExchange({id, status: 'done', answer: 'R', sources: [], citationOk: true, usage: null, costMicroUsd: 1, latencyMs: 1});
    };
    libre('chat', 'Quel est  son parcours ?', minute(5));
    libre('chat', '  quel est son PARCOURS ?\n', minute(7));
    libre('chat', 'Autre question', minute(6));
    // Une annonce refusée au plafond compte aussi : c'est ce qu'on lui a demandé.
    recordCapRefusal({sessionId: s.sessionId, kind: 'match', question: 'Annonce fictive', now: minute(8)});
    libre('match', 'annonce   fictive', minute(2));

    const {hero, free} = topQuestions();

    expect(hero).toEqual([
      {id: 'sit-02', count: 3, lastAt: minute(9).toISOString()},
      {id: 'lic-01', count: 2, lastAt: minute(2).toISOString()}
    ]);
    // Par compte décroissant, puis par dernière date décroissante.
    expect(free).toEqual([
      {text: 'annonce fictive', kind: 'match', count: 2, lastAt: minute(8).toISOString()},
      {text: 'quel est son parcours ?', kind: 'chat', count: 2, lastAt: minute(7).toISOString()},
      {text: 'autre question', kind: 'chat', count: 1, lastAt: minute(6).toISOString()}
    ]);
  });

  it('topQuestions : la clé dʼune question libre est bornée à 200 caractères, et 50 lignes par classement', () => {
    expect(FREE_QUESTION_KEY_CHARS).toBe(200);
    expect(TOP_QUESTIONS).toBe(50);
    expect(freeQuestionKey('  A\t\tB\n\nC  ')).toBe('a b c');
    expect(freeQuestionKey('x'.repeat(300))).toHaveLength(200);
    const s = sessionAvecPuces(0, NOW);
    for (let i = 0; i < TOP_QUESTIONS + 5; i++) {
      recordCapRefusal({sessionId: s.sessionId, kind: 'chat', question: `Q${i}`, now: minute(i)});
    }
    expect(topQuestions().free).toHaveLength(TOP_QUESTIONS);
    expect(topQuestions().hero).toEqual([]);
  });
});

describe('lʼadmin (story 8) — les trois écritures dʼAD-7', () => {
  it('setVisitor : nom et note écrits, relus, retirés par une chaîne vide ; visiteur inconnu → false', () => {
    const entree = visite();
    touchSession(entree);

    expect(setVisitor({id: entree.visitorId, name: 'Recruteur fictif', note: 'Vu en entretien.'})).toBe(true);
    expect(findVisitor(entree.visitorId)).toMatchObject({name: 'Recruteur fictif', note: 'Vu en entretien.'});
    expect(listSessions({withExchanges: false, page: 1}).sessions[0]!.visitorName).toBe('Recruteur fictif');

    expect(setVisitor({id: entree.visitorId, name: '', note: ''})).toBe(true);
    expect(findVisitor(entree.visitorId)).toMatchObject({name: '', note: ''});
    // Rien d'autre n'a bougé.
    expect(findVisitor(entree.visitorId)!.firstSeen).toBe(NOW.toISOString());
    expect(count('visitor')).toBe(1);

    expect(setVisitor({id: ulid(), name: 'Personne', note: ''})).toBe(false);
    expect(count('visitor')).toBe(1);
  });

  it('setVisitor : refuse un identifiant qui nʼest pas un ULID, un texte hors bornes ou mal formé', () => {
    const entree = visite();
    touchSession(entree);
    expect(VISITOR_NAME_MAX).toBe(120);
    expect(VISITOR_NOTE_MAX).toBe(2000);

    expect(() => setVisitor({id: 'x', name: 'a', note: ''})).toThrowError(TypeError);
    expect(() => setVisitor({id: entree.visitorId, name: 'a'.repeat(121), note: ''})).toThrowError(TypeError);
    expect(() => setVisitor({id: entree.visitorId, name: '', note: 'a'.repeat(2001)})).toThrowError(TypeError);
    // Une paire de substitution coupée n'est pas un texte.
    expect(() => setVisitor({id: entree.visitorId, name: String.fromCharCode(0xd83d), note: ''})).toThrowError(TypeError);
    expect(setVisitor({id: entree.visitorId, name: 'a'.repeat(120), note: 'b'.repeat(2000)})).toBe(true);
    expect(findVisitor(entree.visitorId)!.name).toBe('a'.repeat(120));
  });

  it('setIpLabel : lʼétiquette suit lʼadresse — sessions passées et futures, dʼautres visiteurs compris', () => {
    const passee = visite({ip: '203.0.113.7', now: NOW});
    touchSession(passee);
    const autre = visite({ip: '198.51.100.9', now: NOW});
    touchSession(autre);

    setIpLabel({ip: '203.0.113.7', label: 'Bureau fictif', now: LATER});

    expect(ipLabel('203.0.113.7')).toEqual({ip: '203.0.113.7', label: 'Bureau fictif', at: LATER.toISOString()});
    expect(ipLabel('198.51.100.9')).toBeUndefined();
    const future = visite({ip: '203.0.113.7', now: LATER});
    touchSession(future);
    const parId = Object.fromEntries(
      listSessions({withExchanges: false, page: 1}).sessions.map((s) => [s.id, s.ipLabel])
    );
    expect(parId).toEqual({[passee.sessionId]: 'Bureau fictif', [future.sessionId]: 'Bureau fictif', [autre.sessionId]: null});
    // Une seule ligne par adresse, changée en place ; « retirée » = vide.
    const plusTard = new Date(LATER.getTime() + 1000);
    setIpLabel({ip: '203.0.113.7', label: '', now: plusTard});
    expect((db.prepare('SELECT count(*) AS n FROM ip_label').get() as {n: number}).n).toBe(1);
    expect(ipLabel('203.0.113.7')).toEqual({ip: '203.0.113.7', label: '', at: plusTard.toISOString()});
    expect(listSessions({withExchanges: false, page: 1}).sessions.every((s) => s.ipLabel === '' || s.ip !== '203.0.113.7')).toBe(true);
  });

  it('setIpLabel : une adresse jamais vue sʼétiquette quand même, dev et unknown aussi', () => {
    setIpLabel({ip: '2001:db8::1', label: 'IPv6 fictive', now: NOW});
    setIpLabel({ip: 'dev', label: 'Poste', now: NOW});
    setIpLabel({ip: 'unknown', label: 'Sans en-tête', now: NOW});
    expect(ipLabel('2001:db8::1')!.label).toBe('IPv6 fictive');
    expect(ipLabel('dev')!.label).toBe('Poste');
    expect(ipLabel('unknown')!.label).toBe('Sans en-tête');
  });

  it('setIpLabel : refuse ce qui nʼest pas une adresse, un texte hors bornes, une date invalide', () => {
    expect(IP_LABEL_MAX).toBe(120);
    for (const ip of ['', 'localhost', '203.0.113', '203.0.113.7, 10.0.0.1', "1' OR 1=1", 'DEV']) {
      expect(isJournalIp(ip), ip).toBe(false);
      expect(() => setIpLabel({ip, label: 'x', now: NOW})).toThrowError(TypeError);
    }
    expect(isJournalIp('203.0.113.7')).toBe(true);
    expect(isJournalIp('::1')).toBe(true);
    expect(() => setIpLabel({ip: '203.0.113.7', label: 'a'.repeat(121), now: NOW})).toThrowError(TypeError);
    expect(() => setIpLabel({ip: '203.0.113.7', label: 'x', now: new Date('x')})).toThrowError(TypeError);
    expect((db.prepare('SELECT count(*) AS n FROM ip_label').get() as {n: number}).n).toBe(0);
  });
});

describe('ouverture', () => {
  it('pose WAL, busy_timeout, foreign_keys et la version du schéma', () => {
    expect(pragma('journal_mode')).toBe('wal');
    // Une seconde, pas plus : `DatabaseSync` attend en bloquant la boucle Node.
    expect(pragma('busy_timeout')).toBe(BUSY_TIMEOUT_MS);
    expect(pragma('foreign_keys')).toBe(1);
    expect(pragma('user_version')).toBe(SCHEMA_VERSION);
  });

  it('crée les trois tables du squelette, la table des étiquettes dʼadresse, et les index de lecture', () => {
    const noms = (
      db
        .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name")
        .all() as {type: string; name: string}[]
    ).filter(({name}) => !name.startsWith('sqlite_'));

    expect(noms.filter(({type}) => type === 'table').map(({name}) => name)).toEqual([
      'block',
      'exchange',
      'ip_label',
      'session',
      'site_state',
      'visitor'
    ]);
    // `session.ip_label` a disparu en version 4 : l'étiquette suit l'adresse, pas la session.
    const colonnes = (db.prepare('PRAGMA table_info(session)').all() as {name: string}[]).map(({name}) => name);
    expect(colonnes).not.toContain('ip_label');
    expect(noms.filter(({type}) => type === 'index').map(({name}) => name)).toEqual([
      'block_kind_value',
      'exchange_at',
      'exchange_session_id_at',
      'session_ip',
      'session_last_seen_at',
      'session_visitor_id'
    ]);
  });

  it('refuse une session sans visiteur : les clés étrangères sont appliquées par la base', () => {
    expect(() =>
      db
        .prepare(
          `INSERT INTO session (id, visitor_id, ip, lang, started_at, last_seen_at)
           VALUES (?, ?, 'dev', 'fr', ?, ?)`
        )
        .run(ulid(), ulid(), NOW.toISOString(), NOW.toISOString())
    ).toThrowError(/FOREIGN KEY/);
  });

  it('rouvre une base existante sans effet : schéma inchangé, données intactes', () => {
    const entree = visite();
    touchSession(entree);
    const schema = db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all();
    closeJournal();

    db = openJournal(path);

    expect(db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all()).toEqual(schema);
    expect(pragma('user_version')).toBe(SCHEMA_VERSION);
    expect(findSession(entree.sessionId)).toBeDefined();
    expect(count('visitor')).toBe(1);
  });

  it('refuse une seconde ouverture tant que la première est en cours : une connexion par processus', () => {
    expect(() => openJournal(join(dataDir(), JOURNAL_FILE))).toThrowError(/déjà ouvert/);
  });

  it('partage la connexion entre deux copies du module : trois graphes Turbopack, une seule base', async () => {
    // Le serveur de production charge ce module trois fois (amorçage, pages,
    // routes). Une copie neuve doit retrouver la connexion déjà ouverte.
    vi.resetModules();
    const copie = await import('@/journal/db');

    expect(copie.journal()).toBe(db);
    expect(() => copie.openJournal(join(dataDir(), JOURNAL_FILE))).toThrowError(/déjà ouvert/);
  });

  it('refuse une base écrite par une version plus récente du schéma', () => {
    closeJournal();
    const autre = join(dataDir(), JOURNAL_FILE);
    const future = new DatabaseSync(autre);
    future.exec(DDL);
    future.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    future.close();

    expect(() => openJournal(autre)).toThrowError(new RegExp(`version ${SCHEMA_VERSION + 1}`));
    // La base n'est pas restée ouverte : le journal peut être rouvert ailleurs.
    db = openJournal(path);
  });

  it.each([
    [
      1,
      // Le DDL de la version 1 : `exchange.kind` sans `hero`, `status` sans `cap_reached`.
      DDL.replace("CHECK (kind IN ('chat', 'match', 'hero'))", "CHECK (kind IN ('chat', 'match'))").replace(
        "CHECK (status IN ('pending', 'done', 'model_error', 'cap_reached'))",
        "CHECK (status IN ('pending', 'done', 'model_error'))"
      )
    ],
    [
      2,
      // Le DDL de la version 2 : `status` sans `cap_reached`.
      DDL.replace(
        "CHECK (status IN ('pending', 'done', 'model_error', 'cap_reached'))",
        "CHECK (status IN ('pending', 'done', 'model_error'))"
      )
    ],
    [
      3,
      // Le DDL de la version 3 : l'étiquette sur `session`, pas de table `ip_label`.
      DDL.replace('  ip            TEXT NOT NULL,\n', '  ip            TEXT NOT NULL,\n  ip_label      TEXT,\n').replace(
        /CREATE TABLE IF NOT EXISTS ip_label[\s\S]*?STRICT;\n/,
        ''
      )
    ]
  ])(
    'refuse une base en version %i — plus ancienne que le premier pas : à recréer, et rien nʼest écrit',
    (version, ddl) => {
      // Les versions 1 à 3 n'ont jamais atteint la production : elles se
      // recréaient. Écrire des pas jamais éprouvés pour elles serait pire que
      // de dire le remède — mais le refus doit **dire ce remède**, pas laisser
      // l'exploitant devant une impasse. Rien n'est écrit : ni la base, ni une
      // copie de sauvegarde.
      expect(ddl).not.toBe(DDL);
      closeJournal();
      const dir = dataDir();
      const ancienne = join(dir, JOURNAL_FILE);
      const vieille = new DatabaseSync(ancienne);
      vieille.exec(ddl);
      vieille.exec(`PRAGMA user_version = ${version}`);
      vieille.close();

      expect(() => openJournal(ancienne)).toThrowError(new RegExp(`version ${version}`));
      // Un remède, pas seulement un constat.
      expect(() => openJournal(ancienne)).toThrowError(/recréer usage\.db/);
      expect(() => openJournal(ancienne)).toThrowError(/-wal/);
      expect(() => openJournal(ancienne)).toThrowError(/DATA_DIR/);
      // Rien n'a été tamponné ni modifié : la base reste à sa version.
      const relue = new DatabaseSync(ancienne, {readOnly: true});
      expect((relue.prepare('PRAGMA user_version').get() as {user_version: number}).user_version).toBe(version);
      relue.close();
      expect(readdirSync(dir).filter((name) => name.startsWith('usage-v'))).toEqual([]);
      db = openJournal(path);
    }
  );

  it('est en version 7 : hero, cap_reached, lʼétiquette dʼadresse, session.label, les blocages et lʼétat du site', () => {
    expect(SCHEMA_VERSION).toBe(7);
    expect(DDL).toContain(SITE_STATE_DDL);
    // Le DDL d'une base neuve et le pas de migration posent le **même** bloc.
    expect(DDL).toContain(BLOCK_DDL);
    expect(BLOCK_DDL).toContain("CHECK (kind IN ('ip', 'visitor'))");
    expect([...BLOCK_KINDS].sort()).toEqual(['ip', 'visitor']);
    // L'index de la lecture chaude ne couvre que ce qui tient encore.
    expect(BLOCK_DDL).toMatch(/CREATE INDEX IF NOT EXISTS block_kind_value ON block\(kind, value\) WHERE lifted_at IS NULL;/);
    expect(DDL).toMatch(/label\s+TEXT CHECK \(.+\)\n\) STRICT;/);
    // La borne de la colonne est celle du proxy, pas une seconde liste.
    expect(SESSION_LABEL_CHECK).toContain(`BETWEEN 1 AND ${LABEL_MAX}`);
    expect(DDL).toContain(SESSION_LABEL_CHECK);
    expect(DDL).toContain("CHECK (kind IN ('chat', 'match', 'hero'))");
    expect(DDL).toContain("CHECK (status IN ('pending', 'done', 'model_error', 'cap_reached'))");
    expect([...EXCHANGE_STATUSES].sort()).toEqual(['cap_reached', 'done', 'model_error', 'pending']);
    expect(DDL).toMatch(
      /CREATE TABLE IF NOT EXISTS ip_label \(\s*ip\s+TEXT PRIMARY KEY,\s*label\s+TEXT NOT NULL,\s*at\s+TEXT NOT NULL\s*\) STRICT;/
    );
    expect(DDL).not.toMatch(/ip_label\s+TEXT,/);
  });

  it('migre une base v4 peuplée : même schéma quʼune base neuve, lignes intactes, copie écrite, rejouée sans effet', () => {
    // La première migration du projet (story 12), sur une base qui ressemble à
    // celle de production : des visiteurs, des sessions, des échanges.
    const neuve = schemaDe(db);
    closeJournal();
    const dir = dataDir();
    const ancienne = join(dir, JOURNAL_FILE);
    const avant = baseV4Peuplee(ancienne, 3);
    const lignesAvant = inventaire(avant);
    expect(colonnes(avant, 'session')).not.toContain('label');
    avant.close();

    // Première ouverture : la migration a lieu.
    db = openJournal(ancienne);
    expect(pragma('user_version')).toBe(SCHEMA_VERSION);
    // **Le schéma entier**, pas la seule présence du nom de colonne : un pas
    // qui écrirait `INTEGER` au lieu de `TEXT`, ou qui oublierait le `CHECK`,
    // passerait tous les tests et casserait la première visite étiquetée sur
    // la seule base qui porte de vraies données.
    expect(schemaDe(db)).toEqual(neuve);
    expect(inventaire(db)).toEqual(lignesAvant);
    // Toutes les sessions d'avant sont sans étiquette, et rien n'a changé.
    expect((db.prepare('SELECT count(*) AS n FROM session WHERE label IS NULL').get() as {n: number}).n).toBe(3);

    // Et une visite étiquetée **sur la base migrée**, écrite puis relue : c'est
    // le geste que la production fera en premier.
    const entree = visite({label: 'a7f3'});
    touchSession(entree);
    expect(findSession(entree.sessionId)!.label).toBe('a7f3');
    // La contrainte est bien là, et c'est la même que sur une base neuve.
    expect(() => insereEtiquette(db, 'a b')).toThrowError(/CHECK|contrainte|constraint/i);

    // La copie de la base **avant** migration, nommée d'après la version quittée.
    const copie = join(dir, backupFile(4));
    expect(existsSync(copie)).toBe(true);
    const relue = new DatabaseSync(copie, {readOnly: true});
    expect((relue.prepare('PRAGMA user_version').get() as {user_version: number}).user_version).toBe(4);
    expect(colonnes(relue, 'session')).not.toContain('label');
    expect(inventaire(relue)).toEqual(lignesAvant);
    relue.close();

    // Rejouée : plus rien à faire, et aucune seconde copie.
    closeJournal();
    const copieAge = statSync(copie).mtimeMs;
    db = openJournal(ancienne);
    expect(pragma('user_version')).toBe(SCHEMA_VERSION);
    expect(statSync(copie).mtimeMs).toBe(copieAge);
    expect(readdirSync(dir).filter((name) => name.startsWith('usage-v'))).toEqual([backupFile(4)]);
    closeJournal();
    db = openJournal(path);
  });

  it('une base déjà à jour nʼest pas migrée : aucune copie de sauvegarde', () => {
    // `beforeEach` vient d'ouvrir une base neuve, donc à `SCHEMA_VERSION`.
    expect(pragma('user_version')).toBe(SCHEMA_VERSION);
    closeJournal();
    db = openJournal(path);
    expect(readdirSync(dirname(path)).filter((name) => name.startsWith('usage-v'))).toEqual([]);
  });

  it('reprend une migration interrompue : la copie canonique est gardée, une seconde est horodatée', () => {
    // Une base restaurée depuis la sauvegarde nocturne peut très bien retrouver
    // un `usage-v4.db` laissé par une migration antérieure : cette copie-là ne
    // porte **pas** l'état de celle-ci. On en écrit donc une autre plutôt que
    // de n'en écrire aucune — et c'est aussi ce qui règle la course entre le
    // service et `npm run migrate` ouvrant la même base en retard.
    closeJournal();
    const dir = dataDir();
    const ancienne = join(dir, JOURNAL_FILE);
    baseV4Peuplee(ancienne, 2).close();
    const canonique = join(dir, backupFile(4));
    writeFileSync(canonique, 'une copie dʼavant, dont on ne sait rien');

    db = openJournal(ancienne);

    expect(pragma('user_version')).toBe(SCHEMA_VERSION);
    // La copie déjà là n'a pas été touchée.
    expect(readFileSync(canonique, 'utf8')).toBe('une copie dʼavant, dont on ne sait rien');
    // Et une copie horodatée a été écrite à côté, qui porte bien la v4.
    const copies = readdirSync(dir).filter((name) => name.startsWith('usage-v4-'));
    expect(copies).toHaveLength(1);
    const horodatee = new DatabaseSync(join(dir, copies[0]!), {readOnly: true});
    expect((horodatee.prepare('PRAGMA user_version').get() as {user_version: number}).user_version).toBe(4);
    expect(colonnes(horodatee, 'session')).not.toContain('label');
    horodatee.close();
    closeJournal();
    db = openJournal(path);
  });

  it('refuse une base en retard et en lecture seule **avant** dʼécrire la moindre copie', () => {
    // Sans la sonde d'écriture en tête, une base en lecture seule laisserait
    // une copie orpheline derrière elle — et la tentative suivante la prendrait
    // pour l'état d'avant une migration qui n'a jamais eu lieu.
    closeJournal();
    const dir = dataDir();
    const ancienne = join(dir, JOURNAL_FILE);
    baseV4Peuplee(ancienne, 1).close();
    chmodSync(ancienne, 0o444);
    try {
      expect(() => openJournal(ancienne)).toThrowError(/inscriptible/);
      expect(() => openJournal(ancienne)).toThrowError(/rien n'a été copié ni migré/);
      expect(readdirSync(dir).filter((name) => name.startsWith('usage-v'))).toEqual([]);
    } finally {
      chmodSync(ancienne, 0o644);
    }
    // La base est intacte, et s'ouvre dès qu'elle redevient inscriptible.
    db = openJournal(ancienne);
    expect(pragma('user_version')).toBe(SCHEMA_VERSION);
    closeJournal();
    db = openJournal(path);
  });

  it('refuse de migrer quand la copie de sauvegarde est impossible : rien nʼest joué', () => {
    // Le garde-fou central du mécanisme : pas de copie, pas de migration.
    // `runMigrations` reçoit le chemin de celui qui a ouvert — ici un chemin
    // dont le répertoire n'existe pas, ce qui fait échouer le `VACUUM INTO`.
    closeJournal();
    const dir = dataDir();
    const ancienne = join(dir, JOURNAL_FILE);
    baseV4Peuplee(ancienne, 2).close();
    const brut = new DatabaseSync(ancienne);
    try {
      expect(() => runMigrations(brut, join(dir, 'absent', JOURNAL_FILE), 4)).toThrowError(
        /copie de sauvegarde impossible/
      );
      expect(() => runMigrations(brut, join(dir, 'absent', JOURNAL_FILE), 4)).toThrowError(
        /rien n'a été migré/
      );
      // La base n'a pas bougé : ni version, ni colonne.
      expect((brut.prepare('PRAGMA user_version').get() as {user_version: number}).user_version).toBe(4);
      expect(colonnes(brut, 'session')).not.toContain('label');
    } finally {
      brut.close();
    }
    expect(readdirSync(dir).filter((name) => name.startsWith('usage-v'))).toEqual([]);
  });

  it('les pas sʼenchaînent de 1 en 1 jusquʼà SCHEMA_VERSION, un par version', () => {
    // Dérivé de `SCHEMA_VERSION`, pas une liste en dur : relever la version
    // sans écrire son pas doit faire échouer **ce** test.
    const premier = SCHEMA_VERSION - MIGRATIONS.length + 1;
    expect(MIGRATIONS.map((migration) => migration.to)).toEqual(
      Array.from({length: MIGRATIONS.length}, (_, index) => premier + index)
    );
    expect(FIRST_MIGRATABLE_VERSION).toBe(premier - 1);
    expect(backupFile(4)).toBe('usage-v4.db');
    // Le nom horodaté ne porte ni deux-points ni point hors extension : Windows
    // n'en accepte pas dans un nom de fichier.
    const horodate = backupFile(4, new Date('2026-10-09T08:30:01.002Z'));
    expect(horodate).toBe('usage-v4-2026-10-09T08-30-01-002Z.db');
    expect(horodate.slice(0, -3)).not.toMatch(/[:.]/);
  });

  it('refuse au chargement un tableau de pas en double, troué, ou qui nʼatteint pas la version', () => {
    // Ce que `assertMigrationChain` tient, et qui est appelé au chargement du
    // module : une erreur de maintenance arrête le processus au démarrage, pas
    // à la première migration sur la base de production.
    const pas = (to: number): Migration => ({to, what: 'essai', up: () => {}});
    expect(() => assertMigrationChain([pas(4), pas(5)], 5)).not.toThrow();
    expect(() => assertMigrationChain([], 5)).not.toThrow();
    expect(() => assertMigrationChain([pas(5), pas(5)], 5)).toThrowError(/la même version/);
    expect(() => assertMigrationChain([pas(3), pas(5)], 5)).toThrowError(/de 1 en 1/);
    expect(() => assertMigrationChain([pas(4), pas(5)], 6)).toThrowError(/SCHEMA_VERSION/);
    // Et le tableau réel passe la même porte.
    expect(() => assertMigrationChain(MIGRATIONS, SCHEMA_VERSION)).not.toThrow();
  });

  it('dérive les CHECK du DDL des listes closes du code : une seule vérité', () => {
    const cite = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');
    expect(DDL).toContain(`CHECK (kind IN (${cite(EXCHANGE_KINDS)}))`);
    expect(DDL).toContain(`CHECK (status IN (${cite(EXCHANGE_STATUSES)}))`);
  });

  it('refuse une version de schéma négative : ce nʼest pas une base à nous', () => {
    closeJournal();
    const etrange = new DatabaseSync(path);
    etrange.exec('PRAGMA user_version = -1');
    etrange.close();
    expect(() => openJournal(path)).toThrowError(/version -1/);
    rmSync(path, {force: true});
    db = openJournal(path);
  });

  it('échoue avec un message explicite quand le répertoire nʼexiste pas', () => {
    closeJournal();
    const absent = join(tmpdir(), `cv-journal-inexistant-${ulid()}`);

    expect(() => openJournal(join(absent, JOURNAL_FILE))).toThrowError(/DATA_DIR/);
    expect(() => openJournal(join(absent, JOURNAL_FILE))).toThrowError(absent);
    db = openJournal(path);
  });

  it('refuse une base existante devenue en lecture seule — au démarrage, pas à la première visite', () => {
    // Attribut lecture seule sur `usage.db` (ce que `chmod 444` pose aussi sous
    // Windows) : SQLite l'ouvre en lecture seule, et la sonde d'écriture de
    // l'ouverture doit le dire, avec le mot que l'exploitant attend.
    closeJournal();
    chmodSync(path, 0o444);
    try {
      expect(() => openJournal(path)).toThrowError(/inscriptible/);
      expect(() => openJournal(path)).toThrowError(/DATA_DIR/);
    } finally {
      chmodSync(path, 0o644);
    }
    db = openJournal(path);
  });

  it('refuse une base non vide sans version de schéma : ce fichier nʼest pas le nôtre', () => {
    closeJournal();
    const etrangere = new DatabaseSync(path);
    etrangere.exec('PRAGMA user_version = 0; CREATE TABLE IF NOT EXISTS autre (x TEXT);');
    etrangere.close();

    expect(() => openJournal(path)).toThrowError(/pas été créé par ce site/);

    // Nettoyage : une base neuve pour l'`afterEach`.
    rmSync(path, {force: true});
    db = openJournal(path);
  });

  it('échoue avec un message explicite quand le répertoire est un fichier', () => {
    closeJournal();
    // `path` est le fichier `usage.db` déjà créé : un répertoire de ce nom n'existe pas.
    expect(() => openJournal(join(path, JOURNAL_FILE))).toThrowError(/DATA_DIR/);
    db = openJournal(path);
  });
});

describe('ce que le module ne peut pas faire', () => {
  const sources = readdirSync(JOURNAL_SOURCES)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => [name, readFileSync(join(JOURNAL_SOURCES, name), 'utf8')] as const);

  it('a bien des sources à contrôler', () => {
    expect(sources.map(([name]) => name).sort()).toEqual([
      'db.ts',
      'index.ts',
      'migrations.ts',
      'schema.ts'
    ]);
  });

  it.each(sources)('%s ne contient ni DELETE, ni DROP, ni TRUNCATE, ni REPLACE', (_name, source) => {
    // `REPLACE INTO` / `INSERT OR REPLACE` supprime la ligne en conflit avant de
    // réinsérer : une suppression déguisée, au sens d'AD-7.
    expect(source).not.toMatch(/\b(DELETE|DROP|TRUNCATE|REPLACE)\b/i);
  });

  /** La liste fermée d'AD-7 : ce qu'une finalisation peut poser sur un `exchange`. */
  const FINALISATION = [
    'status',
    'answer',
    'sources',
    'citation_ok',
    'input_tokens',
    'output_tokens',
    'cache_read_tokens',
    'cache_creation_tokens',
    'cost_micro_usd',
    'latency_ms'
  ];

  /**
   * Les deux formes de l'admin (story 8), **exactes** : la table, les colonnes
   * dans cet ordre, la clause `WHERE`. Rien d'autre n'est admis sur `visitor`
   * ni sur `ip_label`.
   */
  const ADMIN_FORMS = [
    'UPDATE visitor SET name = ?, note = ? WHERE id = ?',
    'UPDATE ip_label SET label = ?, at = ? WHERE ip = ?'
  ];

  type Update = {
    readonly instruction: string;
    readonly table: string;
    readonly colonnes: readonly string[];
    readonly condition: string;
  };

  const normalise = (clause: string) => clause.replace(/\s+/g, ' ').trim();

  /**
   * Chaque `UPDATE … SET … WHERE …` d'une source, analysé — **une seule
   * analyse**, partagée par le garde et par les sondes qui l'éprouvent. La
   * clause `WHERE` s'arrête au guillemet ou à l'accent grave qui ferme la
   * chaîne SQL, suivi d'une parenthèse ou d'un retour à la ligne. Une
   * parenthèse ne doit pas pouvoir cacher une virgule (`max(a, b)`) : retirées
   * avant de découper la liste des affectations.
   */
  function analyseUpdates(source: string): Update[] {
    return [...source.matchAll(/\bUPDATE\s+(\w+)\s+SET\s+([\s\S]*?)\s+WHERE\s+([\s\S]*?)(?=\s*['`]\s*(?:\)|\n))/gi)].map(
      ([instruction, table, affectations, condition]) => ({
        instruction: normalise(instruction),
        table: table!,
        colonnes: affectations!
          .replace(/\([^)]*\)/g, '')
          .split(',')
          .map((item) => item.split('=')[0]!.trim()),
        condition: normalise(condition!)
      })
    );
  }

  /**
   * Le verdict du garde sur une instruction : `admise`, ou la raison du refus.
   *  - `UPDATE session SET last_seen_at = … WHERE id = ?` — **une seule**
   *    affectation, et c'est `last_seen_at` ; `SET last_seen_at = ?, ip = ?`
   *    est refusé ;
   *  - `UPDATE exchange SET <colonnes> WHERE id = ? AND status = 'pending'`
   *    — chaque colonne affectée dans la liste fermée de la finalisation,
   *    aucune deux fois, et **exactement** cette clause `WHERE` : ni une
   *    autre condition, ni une ligne qui ne soit pas `pending` ;
   *  - les deux formes de `ADMIN_FORMS`, au caractère près ;
   *  - toute autre table est refusée.
   */
  function verdict(update: Update): string {
    if (update.table === 'block') {
      // Lever un blocage (story 13) : une seule affectation, `lifted_at`, et
      // cette clause `WHERE` exactement — on ne relève jamais une levée déjà
      // faite, et on ne touche à rien d'autre de la ligne.
      if (update.colonnes.join(',') !== 'lifted_at') return 'block : autre chose que lifted_at';
      return update.condition === 'kind = ? AND value = ? AND lifted_at IS NULL'
        ? 'admise'
        : 'block : autre clause WHERE';
    }
    if (update.table === 'visitor' || update.table === 'ip_label') {
      return ADMIN_FORMS.includes(update.instruction) ? 'admise' : `forme hors liste sur ${update.table}`;
    }
    if (update.table === 'session') {
      if (update.colonnes.join(',') !== 'last_seen_at') return 'session : autre chose que last_seen_at';
      return update.condition === 'id = ?' ? 'admise' : 'session : autre clause WHERE';
    }
    if (update.table === 'exchange') {
      const hors = update.colonnes.filter((colonne) => !FINALISATION.includes(colonne));
      if (hors.length > 0) return `exchange : colonne hors liste fermée ${hors.join(', ')}`;
      if (new Set(update.colonnes).size !== update.colonnes.length) return 'exchange : colonne affectée deux fois';
      return update.condition === "id = ? AND status = 'pending'" ? 'admise' : 'exchange : autre clause WHERE';
    }
    return `table inconnue ${update.table}`;
  }

  it.each(sources)('%s ne modifie que session.last_seen_at, la finalisation dʼun exchange pending, et les trois colonnes de lʼadmin', (_name, source) => {
    // Tout `UPDATE` doit être l'une des formes d'AD-7 (voir `verdict`). Le
    // nombre d'occurrences du mot et le nombre d'instructions reconnues
    // doivent coïncider : une forme inattendue ne passe pas inaperçue.
    const occurrences = source.match(/\bUPDATE\b/gi) ?? [];
    const updates = analyseUpdates(source);

    expect(updates.length).toBe(occurrences.length);
    for (const update of updates) {
      expect(verdict(update), update.instruction).toBe('admise');
    }
  });

  it('le garde refuse bien ce quʼil dit refuser', () => {
    // Sondes sur des sources fictives, par la **même** analyse que le garde :
    // deux affectations sur `session`, une colonne hors liste, une autre
    // clause `WHERE` — chacune doit être vue.
    const seul = (sql: string) => {
      const updates = analyseUpdates(sql);
      expect(updates).toHaveLength(1);
      return updates[0]!;
    };
    const session = seul("db.prepare('UPDATE session SET last_seen_at = ?, ip = ? WHERE id = ?').run(");
    expect(session).toMatchObject({table: 'session', colonnes: ['last_seen_at', 'ip'], condition: 'id = ?'});
    expect(verdict(session)).toBe('session : autre chose que last_seen_at');
    expect(verdict(seul("db.prepare('UPDATE session SET last_seen_at = max(last_seen_at, ?) WHERE id = ?').run("))).toBe('admise');
    expect(verdict(seul("db.prepare('UPDATE session SET last_seen_at = ? WHERE id = ? OR 1 = 1').run("))).toBe('session : autre clause WHERE');

    const question = seul("db.prepare(`UPDATE exchange SET question = ? WHERE id = ?`\n)");
    expect(question).toMatchObject({table: 'exchange', colonnes: ['question'], condition: 'id = ?'});
    expect(verdict(question)).toBe('exchange : colonne hors liste fermée question');
    const statut = seul("db.prepare(`UPDATE exchange SET status = ? WHERE status = 'pending' AND at < ?`\n)");
    expect(statut).toMatchObject({table: 'exchange', colonnes: ['status'], condition: "status = 'pending' AND at < ?"});
    expect(verdict(statut)).toBe('exchange : autre clause WHERE');
    expect(verdict(seul("db.prepare(`UPDATE exchange SET status = ?, status = ? WHERE id = ? AND status = 'pending'`\n)"))).toBe(
      'exchange : colonne affectée deux fois'
    );
    expect(verdict(seul("db.prepare(`UPDATE exchange SET status = ?, answer = ? WHERE id = ? AND status = 'pending'`\n)"))).toBe('admise');
  });

  it('refuse une troisième forme sur visitor ou ip_label : la liste est fermée', () => {
    // La forme admise passe ; une colonne de plus, une autre clause, une
    // autre table ne passent pas — par la même analyse que le garde.
    const verdictDe = (sql: string) => {
      const updates = analyseUpdates(sql);
      expect(updates).toHaveLength(1);
      return verdict(updates[0]!);
    };
    expect(verdictDe("db.prepare('UPDATE visitor SET name = ?, note = ? WHERE id = ?').run(")).toBe('admise');
    expect(verdictDe("db.prepare('UPDATE ip_label SET label = ?, at = ? WHERE ip = ?').run(")).toBe('admise');
    expect(verdictDe("db.prepare('UPDATE visitor SET name = ?, note = ?, first_seen = ? WHERE id = ?').run(")).toBe('forme hors liste sur visitor');
    expect(verdictDe("db.prepare('UPDATE visitor SET name = ?, note = ? WHERE 1 = 1').run(")).toBe('forme hors liste sur visitor');
    expect(verdictDe("db.prepare('UPDATE ip_label SET label = ? WHERE ip = ?').run(")).toBe('forme hors liste sur ip_label');
    expect(verdictDe("db.prepare('UPDATE session SET ip = ? WHERE id = ?').run(")).toBe('session : autre chose que last_seen_at');
    expect(verdictDe("db.prepare('UPDATE autre SET x = ? WHERE id = ?').run(")).toBe('table inconnue autre');
  });
});
