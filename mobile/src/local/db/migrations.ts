// The database's shape, as ordered steps. The phone records how many it has run (PRAGMA user_version) and runs the
// rest, each in its own transaction, at start. A step that has shipped is never edited: the test keeps a hash of each
// (local-db-test.ts), so a change goes in a new step at the end.
//
// Times are ISO text (they sort as they read). Lists and small objects are JSON text. Retention for each growing
// table is beside it here and in retention.ts.
export const STEPS: string[] = [
  `
  -- The one person this phone belongs to. Never more than one row.
  create table profile (
    id integer primary key check (id = 1),
    name text, phone text, email text,
    time_zone text not null,
    brief_hour integer not null default 8,
    trusted_on integer not null default 1,
    created_at text not null
  );

  -- The conversation with Impulse. Kept until the person erases it; what is over a year old is folded into the
  -- summary (retention.ts).
  create table messages (
    id text primary key,
    cid text unique,
    at text not null,
    sender text not null,
    kind text not null default 'text',
    text text not null default '',
    files text, audio text, card text, reply text, reactions text,
    topic_id text,
    read_at text
  );
  create index messages_at on messages (at);
  create index messages_topic on messages (topic_id, at);

  -- Threads of the conversation, each on the message it started from.
  create table topics (id text primary key, root_id text not null, name text, created_at text not null);

  -- What Impulse knows. basis: said, inferred or unconfirmed. source: the account or export it came from. Kept
  -- until forgotten or erased.
  create table notes (
    id text primary key,
    kind text not null,
    subject text,
    text text not null,
    basis text, source text,
    created_at text not null, updated_at text not null
  );
  create index notes_kind on notes (kind, updated_at);
  create index notes_source on notes (source);

  -- Reminders, routines and Impulse's own plans. A finished one goes after 30 days.
  create table schedules (
    id text primary key,
    what text not null,
    words text not null,
    set_by text not null,
    at text, cron text,
    next_at text,
    notification text,
    done_at text,
    created_at text not null
  );
  create index schedules_next on schedules (done_at, next_at);

  -- Questions Impulse asks with a card, and what each one gates. action holds the exact arguments a yes runs, once.
  -- An answered one goes after 90 days.
  create table questions (
    id text primary key,
    kind text not null,
    text text not null,
    options text not null,
    action text,
    task_id text,
    chose integer,
    answered_at text, used_at text,
    created_at text not null
  );

  -- Work Impulse does in the background. A finished one goes after 90 days.
  create table tasks (
    id text primary key,
    title text not null,
    goal text not null,
    kind text not null,
    status text not null,
    why text, offer text, result text, waiting_for text,
    steps text not null default '[]',
    updates text not null default '[]',
    state text,
    message_id text,
    created_at text not null, updated_at text not null
  );
  create index tasks_status on tasks (status, updated_at);

  -- One row per message Impulse is answering, so an answer cut off by the app closing is taken up again. Gone after
  -- 7 days.
  create table turns (
    message_id text primary key,
    status text not null,
    state text,
    started_at text not null, updated_at text not null
  );

  -- The conversation so far, in a few lines, rewritten as it grows (one row).
  create table summary (id integer primary key check (id = 1), text text not null, upto text);

  -- Accounts connected from the phone. The tokens are in the keystore under secret_key, never here.
  create table accounts (
    id text primary key,
    provider text not null,
    label text not null,
    secret_key text not null,
    broken integer not null default 0,
    created_at text not null
  );

  -- Trusted people, phone to phone: their public key, what they may know, and where the connecting stands.
  create table people (
    id text primary key,
    name text not null,
    phone text, email text,
    box_key text not null,
    status text not null,
    access text not null,
    created_at text not null, updated_at text not null
  );

  -- Small settings of the app's own (the morning brief's day, the model chosen).
  create table settings (key text primary key, value text not null);
  `,
]

/** Runs the steps this database has not run yet, each in its own transaction. Answers how many it ran. */
export async function migrate(d: import('./sql').Db): Promise<number> {
  const at = (await d.get<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0
  let ran = 0
  for (let i = at; i < STEPS.length; i++) {
    await d.tx(async () => {
      await d.exec(STEPS[i]!)
      await d.exec(`PRAGMA user_version = ${i + 1}`)
    })
    ran++
  }
  return ran
}
