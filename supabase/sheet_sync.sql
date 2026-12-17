-- Live link from the Google Sheet (AS6 tab) to Hedgewise.
-- An Apps Script inside the sheet reads the tab every minute and calls sheet_sync() with what it found.
-- The sheet stays the source of truth for bets, payments and loans. Hedgewise keeps what only it knows:
-- client status, phone numbers, ticks on Home, saved wording, and results it graded before the sheet had them.
-- Safe to run more than once.

alter table plays add column if not exists sheet_key text;
alter table settlements add column if not exists sheet_key text;
alter table capital_movements add column if not exists sheet_key text;
create unique index if not exists plays_sheet_key_uq on plays (sheet_key) where sheet_key is not null;
create unique index if not exists settlements_sheet_key_uq on settlements (sheet_key) where sheet_key is not null;
create unique index if not exists capital_movements_sheet_key_uq on capital_movements (sheet_key) where sheet_key is not null;

-- The shared secret is stored hashed, in a table nobody but the function can read.
create table if not exists sheet_sync_config (
  id int primary key default 1 check (id = 1),
  secret_hash text not null,
  apply_enabled boolean not null default false,   -- off: every push is a dry run that is logged and changes nothing
  updated_at timestamptz not null default now()
);
alter table sheet_sync_config add column if not exists apply_enabled boolean not null default false;
alter table sheet_sync_config enable row level security;

-- One row per push from the sheet: what changed, or why it was refused.
create table if not exists sheet_sync_runs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  ok boolean not null,
  applied boolean not null,
  summary jsonb,
  message text
);
alter table sheet_sync_runs enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'sheet_sync_runs' and policyname = 'signed in read') then
    create policy "signed in read" on sheet_sync_runs for select to authenticated using (true);
  end if;
end $$;

create or replace function public.sheet_norm(t text) returns text language sql immutable as
$$ select lower(regexp_replace(btrim(coalesce(t, '')), '\s+', ' ', 'g')) $$;

create or replace function public.sheet_sync_core(p_secret text, p_payload jsonb, p_apply boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_hash text;
  n_clients int; n_plays int; n_pays int; cur_plays int; cur_pays int;
  c_new int := 0; p_new int := 0; p_upd int := 0; p_del int := 0;
  l_new int := 0; l_upd int := 0; l_del int := 0;
  s_new int := 0; s_upd int := 0; s_del int := 0; s_link int := 0; m_chg int := 0;
  v_news jsonb := '[]'::jsonb;
  v_summary jsonb;
  v_msg text := null;
  v_ok boolean := true;
begin
  select secret_hash into v_hash from sheet_sync_config where id = 1;
  if v_hash is null or v_hash <> encode(sha256(convert_to(coalesce(p_secret, ''), 'UTF8')), 'hex') then
    raise exception 'sheet_sync: not authorised' using errcode = '28000';
  end if;

  begin
    drop table if exists _c; drop table if exists _p; drop table if exists _s; drop table if exists _map; drop table if exists _l;
    create temp table _c on commit drop as
      select * from jsonb_to_recordset(coalesce(p_payload -> 'clients', '[]'::jsonb))
        as x(key text, name text, state text, loan numeric, split numeric, first_date date);
    create temp table _p on commit drop as
      select * from jsonb_to_recordset(coalesce(p_payload -> 'plays', '[]'::jsonb))
        as x(key text, client text, "row" int, promo text, promo_type text, book text, status text, placed_on date, settled_on date,
             client_share_override numeric, profit_override numeric, loan_amount numeric, note text, legs jsonb);
    create temp table _s on commit drop as
      select * from jsonb_to_recordset(coalesce(p_payload -> 'payments', '[]'::jsonb))
        as x(key text, client text, "row" int, date date, amount numeric);

    select count(*) into n_clients from _c;
    select count(*) into n_plays from _p;
    select count(*) into n_pays from _s;
    select count(*) into cur_plays from plays where sheet_key is not null;
    select count(*) into cur_pays from settlements where sheet_key is not null;

    -- Refuse anything that looks like a partial read of the sheet. Nothing is changed when a guard trips.
    if n_clients = 0 or n_plays = 0 then
      v_ok := false; v_msg := 'Empty payload: the sheet tab was not read.';
    elsif (select count(*) from (select key from _p group by key having count(*) > 1) d) > 0
       or (select count(*) from (select key from _s group by key having count(*) > 1) d) > 0 then
      v_ok := false; v_msg := 'Payload has duplicate keys.';
    elsif cur_plays > 0 and n_plays < cur_plays * 0.97 then
      v_ok := false; v_msg := format('The sheet sent %s plays but Hedgewise already has %s from it. Refused.', n_plays, cur_plays);
    elsif cur_pays > 0 and n_pays < cur_pays * 0.95 then
      v_ok := false; v_msg := format('The sheet sent %s payments but Hedgewise already has %s from it. Refused.', n_pays, cur_pays);
    end if;
    if not v_ok then raise exception 'guard' using errcode = 'P0GRD'; end if;

    -- Clients: matched by name. A name the sheet has and Hedgewise does not becomes a new active client.
    create temp table _map on commit drop as
      select c.key, (select cl.id from clients cl where sheet_norm(cl.name) = c.key order by cl.created_at limit 1) as client_id from _c c;
    with ins as (
      insert into clients (name, state, split, status, notes)
      select c.name, c.state, coalesce(c.split, 0.35), 'active', 'Added from the sheet'
      from _c c join _map m on m.key = c.key where m.client_id is null
      returning id, name
    )
    select count(*) into c_new from ins;
    update _map m set client_id = (select cl.id from clients cl where sheet_norm(cl.name) = m.key order by cl.created_at limit 1) where m.client_id is null;

    -- Plays the sheet no longer has (a row was deleted). More than a handful means something is wrong.
    select count(*) into p_del from plays e where e.sheet_key is not null and not exists (select 1 from _p i where i.key = e.sheet_key);
    select count(*) into s_del from settlements e where e.sheet_key is not null and not exists (select 1 from _s i where i.key = e.sheet_key);
    if p_del > 10 or s_del > 10 then
      v_ok := false; v_msg := format('The sheet would remove %s plays and %s payments. Refused.', p_del, s_del);
      raise exception 'guard' using errcode = 'P0GRD';
    end if;
    delete from plays e where e.sheet_key is not null and not exists (select 1 from _p i where i.key = e.sheet_key);
    delete from settlements e where e.sheet_key is not null and not exists (select 1 from _s i where i.key = e.sheet_key);

    -- What is new or newly settled, for the "just in from the sheet" line on Home.
    select coalesce(jsonb_agg(x order by x ->> 'what', x ->> 'client'), '[]'::jsonb) into v_news from (
      select jsonb_build_object('client', cl.name, 'promo', i.promo, 'what', case when e.id is null then 'new' else 'settled' end) as x
      from _p i join _map m on m.key = i.client join clients cl on cl.id = m.client_id
      left join plays e on e.sheet_key = i.key
      where e.id is null or (i.status = 'settled' and e.status <> 'settled')
      limit 40
    ) q;

    -- Existing plays. A settled row in the sheet wins. An open row never un-settles what Hedgewise already graded.
    with u as (
      update plays e set
        promo = i.promo, promo_type = i.promo_type, book = i.book, placed_on = i.placed_on, loan_amount = i.loan_amount, legacy_row = i."row",
        status = case when i.status = 'settled' then 'settled' else e.status end,
        settled_on = case when i.status = 'settled' then i.settled_on else e.settled_on end,
        client_share_override = case when i.status = 'settled' then i.client_share_override else e.client_share_override end,
        profit_override = case when i.status = 'settled' then i.profit_override else e.profit_override end
      from _p i
      where e.sheet_key = i.key and (
        e.promo is distinct from i.promo or e.promo_type is distinct from i.promo_type or e.book is distinct from i.book
        or e.placed_on is distinct from i.placed_on or e.loan_amount is distinct from i.loan_amount
        or (i.status = 'settled' and (e.status <> 'settled' or e.settled_on is distinct from i.settled_on
            or e.client_share_override is distinct from i.client_share_override or e.profit_override is distinct from i.profit_override)))
      returning e.id
    )
    select count(*) into p_upd from u;
    -- Row numbers drift whenever a row is added above; keep them current without counting it as a change.
    update plays e set legacy_row = i."row" from _p i where e.sheet_key = i.key and e.legacy_row is distinct from i."row";

    with ins as (
      insert into plays (client_id, promo, promo_type, book, status, placed_on, settled_on, client_share_override, profit_override, loan_amount, notes, legacy_row, sheet_key)
      select m.client_id, i.promo, i.promo_type, i.book, i.status, i.placed_on, i.settled_on, i.client_share_override, i.profit_override, i.loan_amount,
             'From sheet' || coalesce(' · ' || nullif(i.note, ''), ''), i."row", i.key
      from _p i join _map m on m.key = i.client
      where m.client_id is not null and not exists (select 1 from plays e where e.sheet_key = i.key)
      returning id
    )
    select count(*) into p_new from ins;

    -- Legs, keyed by play + leg number + side. A pending leg from the sheet never erases a result Hedgewise graded.
    create temp table _l on commit drop as
      select e.id as play_id, x.*
      from _p i join plays e on e.sheet_key = i.key
      cross join lateral jsonb_to_recordset(coalesce(i.legs, '[]'::jsonb))
        as x(seq int, side text, book text, self_hedge boolean, selection text, cash_stake numeric, credit_stake numeric, payout numeric, result text, event_time timestamp);
    with d as (
      delete from legs g using plays e
      where g.play_id = e.id and e.sheet_key is not null
        and not exists (select 1 from _l n where n.play_id = g.play_id and n.seq = g.seq and n.side = g.side)
      returning g.id
    )
    select count(*) into l_del from d;
    with u as (
      update legs g set
        book = n.book, self_hedge = coalesce(n.self_hedge, false), selection = n.selection,
        cash_stake = coalesce(n.cash_stake, 0), credit_stake = coalesce(n.credit_stake, 0), payout = coalesce(n.payout, 0),
        result = case when n.result <> 'pending' then n.result else g.result end,
        event_time = coalesce(n.event_time, g.event_time)
      from _l n
      where g.play_id = n.play_id and g.seq = n.seq and g.side = n.side and (
        g.book is distinct from n.book or coalesce(g.self_hedge, false) is distinct from coalesce(n.self_hedge, false)
        or g.selection is distinct from n.selection
        or coalesce(g.cash_stake, 0) <> coalesce(n.cash_stake, 0) or coalesce(g.credit_stake, 0) <> coalesce(n.credit_stake, 0)
        or coalesce(g.payout, 0) <> coalesce(n.payout, 0)
        or (n.result <> 'pending' and g.result <> n.result)
        or (n.event_time is not null and g.event_time is distinct from n.event_time))
      returning g.id
    )
    select count(*) into l_upd from u;
    with ins as (
      insert into legs (play_id, seq, side, book, self_hedge, selection, cash_stake, credit_stake, payout, result, event_time)
      select n.play_id, n.seq, n.side, n.book, coalesce(n.self_hedge, false), n.selection, coalesce(n.cash_stake, 0), coalesce(n.credit_stake, 0),
             coalesce(n.payout, 0), coalesce(n.result, 'pending'), n.event_time
      from _l n where not exists (select 1 from legs g where g.play_id = n.play_id and g.seq = n.seq and g.side = n.side)
      returning id
    )
    select count(*) into l_new from ins;

    -- Payments. One already logged by hand in Hedgewise for the same client and amount is linked, not doubled.
    with u as (
      update settlements e set date = i.date, amount = i.amount from _s i
      where e.sheet_key = i.key and (e.date is distinct from i.date or e.amount <> i.amount) returning e.id
    )
    select count(*) into s_upd from u;
    with inc as (
      select i.key, m.client_id, i.amount, row_number() over (partition by m.client_id, i.amount order by i."row") rn
      from _s i join _map m on m.key = i.client
      where m.client_id is not null and not exists (select 1 from settlements e where e.sheet_key = i.key)
    ), app as (
      select e.id, e.client_id, e.amount, row_number() over (partition by e.client_id, e.amount order by e.date, e.created_at) rn
      from settlements e where e.sheet_key is null and coalesce(e.notes, '') !~* '^(balance cleared|from sheet)'
    ), u as (
      update settlements e set sheet_key = inc.key from inc join app on app.client_id = inc.client_id and app.amount = inc.amount and app.rn = inc.rn
      where e.id = app.id returning e.id
    )
    select count(*) into s_link from u;
    with ins as (
      insert into settlements (client_id, date, amount, notes, sheet_key)
      select m.client_id, i.date, i.amount, 'From sheet', i.key
      from _s i join _map m on m.key = i.client
      where m.client_id is not null and not exists (select 1 from settlements e where e.sheet_key = i.key)
      returning id
    )
    select count(*) into s_new from ins;

    -- Loans: one line per client that always equals the sheet's Total Loan.
    with u as (
      update capital_movements e set amount = coalesce(c.loan, 0) from _c c
      where e.sheet_key = c.key || '|loan' and e.amount <> coalesce(c.loan, 0) returning e.id
    ), ins as (
      insert into capital_movements (client_id, date, type, amount, notes, sheet_key)
      select m.client_id, coalesce(c.first_date, current_date), 'opening_balance', c.loan, 'Total loan from sheet', c.key || '|loan'
      from _c c join _map m on m.key = c.key
      where m.client_id is not null and abs(coalesce(c.loan, 0)) >= 0.01
        and not exists (select 1 from capital_movements e where e.sheet_key = c.key || '|loan')
      returning id
    )
    select (select count(*) from u) + (select count(*) from ins) into m_chg;

    if not p_apply then raise exception 'dry run' using errcode = 'P0DRY'; end if;
  exception
    when sqlstate 'P0DRY' then null;   -- everything above is undone; the counts are kept
    when sqlstate 'P0GRD' then null;   -- a guard refused the payload; nothing was changed
  end;

  v_summary := jsonb_build_object(
    'ok', v_ok, 'applied', p_apply and v_ok, 'message', v_msg,
    'sheet', jsonb_build_object('rows', p_payload -> 'rows', 'clients', n_clients, 'plays', n_plays, 'payments', n_pays),
    'clients_new', c_new, 'plays_new', p_new, 'plays_updated', p_upd, 'plays_removed', case when v_ok then p_del else 0 end,
    'legs_new', l_new, 'legs_updated', l_upd, 'legs_removed', l_del,
    'payments_new', s_new, 'payments_updated', s_upd, 'payments_linked', s_link, 'payments_removed', case when v_ok then s_del else 0 end,
    'loans_changed', m_chg, 'news', v_news);
  insert into sheet_sync_runs (ok, applied, summary, message) values (v_ok, p_apply and v_ok, v_summary, v_msg);
  delete from sheet_sync_runs where at < now() - interval '14 days';
  return v_summary;
end
$fn$;

revoke all on function public.sheet_sync_core(text, jsonb, boolean) from public, anon, authenticated;

-- What the sheet calls. Changes are only applied once apply_enabled is switched on;
-- until then every push is a dry run.
create or replace function public.sheet_sync(p_secret text, p_payload jsonb, p_apply boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare v_on boolean;
begin
  select apply_enabled into v_on from sheet_sync_config where id = 1;
  return sheet_sync_core(p_secret, p_payload, coalesce(p_apply, false) and coalesce(v_on, false));
end
$fn$;
revoke all on function public.sheet_sync(text, jsonb, boolean) from public;
grant execute on function public.sheet_sync(text, jsonb, boolean) to anon, authenticated;

-- Keys for rows that were imported before the link existed (Dec 16 rebuild). Run once.
-- plays:       sheet_norm(client name) || '#' || position among that client's sheet plays, by sheet row
-- settlements: sheet_norm(client name) || '$' || position among that client's sheet payments, by sheet row
-- loans:       sheet_norm(client name) || '|loan'
