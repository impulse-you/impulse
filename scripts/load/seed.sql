-- A database the size of a 10-lakh-sign-up day, for scripts/load/hot-paths.ts. Run against a database made for
-- it (impulse_load), never against a real one: createdb impulse_load; migrate; psql impulse_load -f this file.
insert into users (id, phone, name, email, country, time_zone, status, home_channel, agent_email, created_at, last_user_msg_at, last_agent_msg_at)
select 'u' || g, '+9' || lpad(g::text, 11, '0'), 'Person ' || g, 'p' || g || '@example.com',
  case when g % 10 < 7 then 'IN' else 'US' end, case when g % 10 < 7 then 'Asia/Kolkata' else 'America/New_York' end,
  'active', case when g % 3 = 0 then 'telegram' else 'whatsapp' end, 'a' || g || '@mail.impulse.you',
  now() - (g % 86400) * interval '1 second', now() - (g % 86400) * interval '1 second' + interval '5 minutes', now() - (g % 86400) * interval '1 second' + interval '6 minutes'
from generate_series(1, 1000000) g;
insert into identities (id, user_id, channel, external_id, created_at) select 'i' || g, 'u' || g, 'whatsapp', '+9' || lpad(g::text, 11, '0'), now() from generate_series(1, 1000000) g;
insert into sessions (id, user_id, created_at, expires_at) select 's' || g, 'u' || g, now(), now() + interval '30 days' from generate_series(1, 1000000) g;
insert into messages (id, user_id, channel, direction, provider_id, kind, body, meta, created_at)
select 'm' || g || '-' || k, 'u' || g, 'whatsapp', case when k % 2 = 0 then 'in' else 'out' end, 'wamid.' || g || '.' || k, 'text', 'message ' || k || ' of person ' || g || ' with some ordinary length text to look like a real chat message', '{}', now() - (g % 86400) * interval '1 second' + k * interval '1 minute'
from generate_series(1, 1000000) g, generate_series(0, 3) k;
insert into jobs (id, kind, user_id, payload, run_at, attempts, done_at, created_at) select 'j' || g || '-' || k, 'agent_turn', 'u' || g, '{}', now() - (g % 86400) * interval '1 second', 1, now() - (g % 86400) * interval '1 second' + interval '20 seconds', now() - (g % 86400) * interval '1 second' from generate_series(1, 1000000) g, generate_series(0, 1) k;
insert into events (id, user_id, kind, payload, created_at, consumed_at) select 'e' || g || '-' || k, 'u' || g, 'message', '{"text":"hi"}', now() - (g % 86400) * interval '1 second', now() - (g % 86400) * interval '1 second' + interval '5 seconds' from generate_series(1, 1000000) g, generate_series(0, 1) k;
insert into jobs (id, kind, user_id, payload, run_at, attempts, created_at) select 'jp' || g, 'agent_turn', 'u' || (g * 97), '{}', now() - interval '3 seconds', 0, now() from generate_series(1, 3000) g;
insert into tasks (id, user_id, title, status, channel, waiting_for, created_at, updated_at) select 't' || g, 'u' || (g * 10), 'Order something', case when g % 5 = 0 then 'waiting_on_user' when g % 5 = 1 then 'running' else 'done' end, 'whatsapp', case when g % 5 = 0 then 'the address' end, now() - (g % 86400) * interval '1 second', now() - (g % 86400) * interval '1 second' from generate_series(1, 100000) g;
insert into open_loops (id, user_id, about, need, opened_at) select 'l' || g, 'u' || (g * 20 + 3), 'an order', 'the address', now() - (g % 86400) * interval '1 second' from generate_series(1, 50000) g;
analyze;
