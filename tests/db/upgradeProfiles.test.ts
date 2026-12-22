// A database that already has the first 0005 must end up identical to a fresh
// one, with its rows kept.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { EMPTY_PROFILE } from '@michrazon/core';
import { applyMigrations, createPool, PostgresDb } from '@michrazon/db';
import { startTestDb, type TestDb } from '@michrazon/db/testing';

const ROOT = join(__dirname, '../..');
const MIGRATIONS = join(ROOT, 'db/migrations');
const sql = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8');
const TABLES = [
  'subscriber_profiles',
  'subscriber_understandings',
  'subscriber_matches',
  'subscriber_digest_items',
];

let fresh: TestDb;
let old: Pool;
let subscriberId: string;

beforeAll(async () => {
  fresh = await startTestDb();
  await fresh.pool.query('create database upgraded');
  old = createPool({ connectionString: fresh.connectionString.replace(/\/postgres$/, '/upgraded') });
  old.on('error', () => undefined);
  await old.query(
    'create table schema_migrations (filename text primary key, applied_at timestamptz not null default now())',
  );
  for (const f of [
    '0001_init.sql',
    '0002_rls.sql',
    '0003_pipeline_runs_task.sql',
    '0004_apify_gov_tenders_source.sql',
  ]) {
    await old.query(sql(f));
    await old.query('insert into schema_migrations(filename) values ($1)', [f]);
  }
  await old.query(readFileSync(join(ROOT, 'tests/fixtures/db/0005_original.sql'), 'utf8'));
  await old.query(
    "insert into schema_migrations(filename) values ('0005_subscriber_profiles.sql')",
  );
  subscriberId = (await new PostgresDb(old).createPendingSubscriber({ email: 'fake@example.com' }))
    .id;
  await old.query(
    `insert into subscriber_profiles(subscriber_id, business_type, about, interests)
     values ($1, 'freelancer', 'kept', '{security,web_mobile,ux_marketing_digital}')`,
    [subscriberId],
  );
}, 120_000);

afterAll(async () => {
  await old.end();
  await fresh.stop();
});

async function shape(pool: Pool) {
  const columns = await pool.query(
    `select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
     where table_schema = 'public' and table_name = any($1) order by 1, 2`,
    [TABLES],
  );
  const constraints = await pool.query(
    `select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as def
     from pg_constraint where conrelid::regclass::text = any($1) order by 1, 2`,
    [TABLES],
  );
  const security = await pool.query(
    `select relname, relrowsecurity, has_table_privilege('anon', oid, 'select') as anon_reads
     from pg_class where relname = any($1) order by 1`,
    [TABLES],
  );
  return { columns: columns.rows, constraints: constraints.rows, security: security.rows };
}

describe('upgrading a database with the first 0005', () => {
  it('without 0006 the new code cannot read or save a profile', async () => {
    const db = new PostgresDb(old);
    await expect(db.getSubscriberProfile(subscriberId)).rejects.toThrow(/does not exist/);
    await expect(db.saveSubscriberProfile(subscriberId, EMPTY_PROFILE)).rejects.toThrow(
      /does not exist/,
    );
  });

  it('runs only 0006, and ends with the same schema as a fresh database', async () => {
    expect(await applyMigrations(old, MIGRATIONS)).toEqual([
      { filename: '0006_profiles_for_every_profession.sql' },
    ]);
    const upgraded = await shape(old);
    expect(upgraded).toEqual(await shape(fresh.pool));
    expect(upgraded.security).toHaveLength(TABLES.length);
    for (const t of upgraded.security)
      expect(t).toMatchObject({ relrowsecurity: true, anon_reads: false });
  });

  it('keeps existing profiles, translated, and accepts the new business types', async () => {
    const db = new PostgresDb(old);
    expect(await db.getSubscriberProfile(subscriberId)).toMatchObject({
      business_type: 'self_employed',
      about: 'kept',
      fields: ['marketing_design', 'software_it'],
    });
    const next = { ...EMPTY_PROFILE, profession: 'קייטרינג', business_type: 'nonprofit' as const };
    await db.saveSubscriberProfile(subscriberId, next);
    expect(await db.getSubscriberProfile(subscriberId)).toMatchObject(next);
  });
});
