-- Marvel Autocare Phase 2
--   A. Marketing: opt-in, customer segments, campaigns (WhatsApp)
--   B. Live chat between customers (from their page) and staff
--   C. Cameras: number-plate recognition at entry and exit, unrecorded-wash alerts
--   D. Condition photos at check-in and collection
--   E. Customers buy packages online from their page (through the payment gateway)

-- ===================== A. Marketing =====================
alter table public.customers
  add column marketing_opt_in boolean not null default false,
  add column marketing_changed_at timestamptz;

-- Customer, from their own page.
create or replace function public.set_marketing_preference(p_token text, p_opt_in boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_token is null or length(p_token) < 32 or p_opt_in is null then return false; end if;
  update public.customers set marketing_opt_in = p_opt_in, marketing_changed_at = now() where page_token = p_token;
  return found;
end $$;

-- Staff, when the customer agrees at the counter.
create or replace function public.set_customer_marketing(p_customer_id uuid, p_opt_in boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  update public.customers set marketing_opt_in = p_opt_in, marketing_changed_at = now() where id = p_customer_id;
  if not found then raise exception 'Customer not found'; end if;
  perform public.log_audit(s.id, 'set_marketing', 'customer', p_customer_id, jsonb_build_object('opt_in', p_opt_in));
end $$;

-- Who a campaign would reach. Only customers who agreed to marketing.
--   all          every opted-in customer
--   inactive     no visit (sale or package use) in the last N days (default 60)
--   expiring     a package with washes left that expires within N days (default 14)
--   low_balance  an active package with N or fewer washes left (default 1)
--   no_package   no active package
create or replace function public.marketing_audience(p_segment text, p_days integer default null)
returns table (customer_id uuid, full_name text, phone text, page_token text, detail text)
language plpgsql stable security definer set search_path = public as $$
declare v_days integer;
begin
  if public.my_role() not in ('owner', 'manager') then
    raise exception 'Only a manager or the owner can see marketing lists' using errcode = '42501';
  end if;
  v_days := coalesce(p_days, case p_segment when 'inactive' then 60 when 'expiring' then 14 when 'low_balance' then 1 else 0 end);
  if p_segment not in ('all', 'inactive', 'expiring', 'low_balance', 'no_package') then raise exception 'Unknown segment'; end if;
  return query
  with active_pk as (
    select cp.* from public.customer_packages cp
    where cp.uses_remaining > 0 and (cp.expires_at is null or cp.expires_at > now())
  ),
  last_visit as (
    select c.id, greatest(
      (select max(s.completed_at) from public.sales s where s.customer_id = c.id and s.status = 'completed'),
      (select max(u.used_at) from public.package_usages u join public.customer_packages cp on cp.id = u.customer_package_id where cp.customer_id = c.id)
    ) as at
    from public.customers c
  )
  select c.id, c.full_name, c.phone, c.page_token,
    case p_segment
      when 'inactive' then coalesce('last visit ' || to_char(lv.at at time zone 'Asia/Kuala_Lumpur', 'DD Mon YYYY'), 'no visits recorded')
      when 'expiring' then (select string_agg(a.name || ' expires ' || to_char(a.expires_at at time zone 'Asia/Kuala_Lumpur', 'DD Mon'), ', ') from active_pk a where a.customer_id = c.id and a.expires_at < now() + make_interval(days => v_days))
      when 'low_balance' then (select string_agg(a.name || ': ' || a.uses_remaining || ' left', ', ') from active_pk a where a.customer_id = c.id and a.uses_remaining <= v_days)
      else null end
  from public.customers c join last_visit lv on lv.id = c.id
  where c.marketing_opt_in
    and case p_segment
      when 'all' then true
      when 'inactive' then lv.at is null or lv.at < now() - make_interval(days => v_days)
      when 'expiring' then exists (select 1 from active_pk a where a.customer_id = c.id and a.expires_at is not null and a.expires_at < now() + make_interval(days => v_days))
      when 'low_balance' then exists (select 1 from active_pk a where a.customer_id = c.id and a.uses_remaining <= v_days)
      when 'no_package' then not exists (select 1 from active_pk a where a.customer_id = c.id)
    end
  order by c.full_name;
end $$;

create table public.campaigns (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(trim(name)) between 3 and 80),
  segment       text not null,
  segment_days  integer,
  message       text not null check (length(message) between 10 and 1000),
  created_by    uuid not null references public.staff (id),
  created_at    timestamptz not null default now()
);
create type public.recipient_status as enum ('pending', 'sent', 'failed', 'skipped');
create table public.campaign_recipients (
  campaign_id   uuid not null references public.campaigns (id) on delete cascade,
  customer_id   uuid not null references public.customers (id),
  phone         text not null,
  status        public.recipient_status not null default 'pending',
  channel       text,
  sent_at       timestamptz,
  sent_by       uuid references public.staff (id),
  error         text,
  primary key (campaign_id, customer_id)
);
alter table public.campaigns enable row level security;
alter table public.campaign_recipients enable row level security;
grant select on public.campaigns, public.campaign_recipients to authenticated;
create policy managers_read_campaigns on public.campaigns for select to authenticated using (public.my_role() in ('owner', 'manager'));
create policy managers_read_recipients on public.campaign_recipients for select to authenticated using (public.my_role() in ('owner', 'manager'));

-- Snapshot the audience into a campaign. Message may use {first_name} and {link}.
create or replace function public.create_campaign(p_name text, p_segment text, p_days integer, p_message text)
returns uuid language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); v_id uuid; n integer;
begin
  if s.role not in ('owner', 'manager') then raise exception 'Only a manager or the owner can create campaigns' using errcode = '42501'; end if;
  insert into public.campaigns (name, segment, segment_days, message, created_by)
  values (trim(p_name), p_segment, p_days, trim(p_message), s.id) returning id into v_id;
  insert into public.campaign_recipients (campaign_id, customer_id, phone)
  select v_id, a.customer_id, a.phone from public.marketing_audience(p_segment, p_days) a;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'No opted-in customers match this group'; end if;
  perform public.log_audit(s.id, 'create_campaign', 'campaign', v_id, jsonb_build_object('segment', p_segment, 'recipients', n));
  return v_id;
end $$;

-- Staff sent it by hand (WhatsApp click-to-send), or skipped.
create or replace function public.mark_recipient(p_campaign_id uuid, p_customer_id uuid, p_status public.recipient_status)
returns void language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  if s.role not in ('owner', 'manager') then raise exception 'Only a manager or the owner can send campaigns' using errcode = '42501'; end if;
  if p_status not in ('sent', 'skipped', 'pending') then raise exception 'Use sent, skipped or pending'; end if;
  update public.campaign_recipients set status = p_status, channel = 'whatsapp_link',
    sent_at = case when p_status = 'sent' then now() end, sent_by = s.id
  where campaign_id = p_campaign_id and customer_id = p_customer_id;
  if not found then raise exception 'Recipient not found'; end if;
end $$;

-- Server only (whatsapp-send function): the next people to message, skipping anyone who opted out since.
create or replace function public.next_campaign_batch(p_campaign_id uuid, p_limit integer default 50)
returns table (customer_id uuid, phone text, first_name text, page_token text, message text)
language sql security definer set search_path = public as $$
  update public.campaign_recipients r set status = 'skipped', error = 'opted out'
  where r.campaign_id = p_campaign_id and r.status = 'pending'
    and exists (select 1 from public.customers c where c.id = r.customer_id and not c.marketing_opt_in);
  select r.customer_id, r.phone, split_part(c.full_name, ' ', 1), c.page_token, k.message
  from public.campaign_recipients r join public.customers c on c.id = r.customer_id join public.campaigns k on k.id = r.campaign_id
  where r.campaign_id = p_campaign_id and r.status = 'pending'
  order by c.full_name limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

create or replace function public.record_campaign_result(p_campaign_id uuid, p_customer_id uuid, p_ok boolean, p_error text default null)
returns void language sql security definer set search_path = public as $$
  update public.campaign_recipients set status = case when p_ok then 'sent'::public.recipient_status else 'failed' end,
    channel = 'whatsapp_api', sent_at = case when p_ok then now() end, error = left(p_error, 300)
  where campaign_id = p_campaign_id and customer_id = p_customer_id;
$$;

-- ===================== B. Live chat =====================
create table public.chat_messages (
  id            bigint generated always as identity primary key,
  customer_id   uuid not null references public.customers (id),
  sender        text not null check (sender in ('customer', 'staff')),
  staff_id      uuid references public.staff (id),
  body          text not null check (length(trim(body)) between 1 and 1000),
  created_at    timestamptz not null default now(),
  read_at       timestamptz
);
create index chat_messages_customer on public.chat_messages (customer_id, created_at);
alter table public.chat_messages enable row level security;
grant select on public.chat_messages to authenticated;
create policy staff_read_chat on public.chat_messages for select to authenticated using (public.is_staff());

-- Customer: read the conversation (marks staff replies as read).
create or replace function public.customer_chat(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.customers;
begin
  if p_token is null or length(p_token) < 32 then return null; end if;
  select * into c from public.customers where page_token = p_token;
  if not found then return null; end if;
  update public.chat_messages set read_at = now() where customer_id = c.id and sender = 'staff' and read_at is null;
  return coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'sender', m.sender, 'body', m.body, 'at', m.created_at,
      'staff', case when m.sender = 'staff' then split_part(st.full_name, ' ', 1) end) order by m.id)
    from (select * from public.chat_messages where customer_id = c.id order by id desc limit 50) m
    left join public.staff st on st.id = m.staff_id), '[]'::jsonb);
end $$;

-- Customer: send a message. Limited to 10 per 10 minutes and 50 per day.
create or replace function public.customer_send_message(p_token text, p_body text)
returns boolean language plpgsql security definer set search_path = public as $$
declare c public.customers;
begin
  if p_token is null or length(p_token) < 32 then return false; end if;
  select * into c from public.customers where page_token = p_token;
  if not found then return false; end if;
  if length(trim(coalesce(p_body, ''))) = 0 then raise exception 'Type a message first'; end if;
  if length(p_body) > 1000 then raise exception 'Please keep messages under 1000 characters'; end if;
  if (select count(*) from public.chat_messages where customer_id = c.id and sender = 'customer' and created_at > now() - interval '10 minutes') >= 10
     or (select count(*) from public.chat_messages where customer_id = c.id and sender = 'customer' and created_at > now() - interval '1 day') >= 50 then
    raise exception 'You have sent a lot of messages. Please wait a little, or call us.';
  end if;
  insert into public.chat_messages (customer_id, sender, body) values (c.id, 'customer', trim(p_body));
  return true;
end $$;

-- Staff: conversations, newest first, with unread counts.
create or replace function public.chat_threads()
returns table (customer_id uuid, full_name text, phone text, last_body text, last_at timestamptz, last_sender text, unread integer)
language sql stable security definer set search_path = public as $$
  select c.id, c.full_name, c.phone, l.body, l.created_at, l.sender,
    (select count(*)::integer from public.chat_messages u where u.customer_id = c.id and u.sender = 'customer' and u.read_at is null)
  from public.customers c
  join lateral (select * from public.chat_messages m where m.customer_id = c.id order by m.id desc limit 1) l on true
  where public.is_staff()
  order by l.created_at desc limit 100
$$;

create or replace function public.chat_thread(p_customer_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  update public.chat_messages set read_at = now() where customer_id = p_customer_id and sender = 'customer' and read_at is null;
  return coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'sender', m.sender, 'body', m.body, 'at', m.created_at,
      'staff', st.full_name, 'read', m.read_at is not null) order by m.id)
    from (select * from public.chat_messages where customer_id = p_customer_id order by id desc limit 200) m
    left join public.staff st on st.id = m.staff_id), '[]'::jsonb);
end $$;

create or replace function public.staff_reply(p_customer_id uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  if length(trim(coalesce(p_body, ''))) = 0 then raise exception 'Type a reply first'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id) then raise exception 'Customer not found'; end if;
  insert into public.chat_messages (customer_id, sender, staff_id, body) values (p_customer_id, 'staff', s.id, trim(p_body));
end $$;

-- ===================== C. Cameras (number-plate recognition) =====================
create table public.cameras (
  id          uuid primary key default gen_random_uuid(),
  branch_id   uuid not null references public.branches (id),
  name        text not null check (length(trim(name)) between 2 and 60),
  direction   text not null check (direction in ('entry', 'exit')),
  auto_queue  boolean not null default true,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create table public.vehicle_sightings (
  id           bigint generated always as identity primary key,
  camera_id    uuid not null references public.cameras (id),
  branch_id    uuid not null references public.branches (id),
  direction    text not null,
  plate        text not null,
  raw_plate    text,
  confidence   numeric(5, 2),
  seen_at      timestamptz not null,
  event_key    text not null,
  vehicle_id   uuid references public.vehicles (id),
  customer_id  uuid references public.customers (id),
  job_id       uuid references public.wash_jobs (id),
  outcome      text,
  unique (camera_id, event_key)
);
create index sightings_branch_time on public.vehicle_sightings (branch_id, seen_at);
create index sightings_plate on public.vehicle_sightings (plate, seen_at);
alter table public.cameras enable row level security;
alter table public.vehicle_sightings enable row level security;
grant select on public.cameras, public.vehicle_sightings to authenticated;
grant insert, update on public.cameras to authenticated;
create policy staff_read_cameras on public.cameras for select to authenticated using (public.is_staff());
create policy owner_write_cameras on public.cameras for all to authenticated using (public.my_role() = 'owner') with check (public.my_role() = 'owner');
create policy staff_read_sightings on public.vehicle_sightings for select to authenticated
  using (public.is_staff() and (public.my_role() = 'owner' or branch_id = public.my_branch()));

-- Server only (anpr-webhook function): one plate read from a camera.
-- Entry: links the car to its customer and, if the camera is set to, puts it in the wash queue.
-- Exit: marks a car that was ready as collected.
create or replace function public.record_sighting(
  p_camera_id uuid, p_event_key text, p_plate text, p_confidence numeric, p_seen_at timestamptz)
returns text language plpgsql security definer set search_path = public as $$
declare cam public.cameras; v_plate text := public.normalize_plate(p_plate); v_veh public.vehicles; v_job public.wash_jobs;
        v_id bigint; v_outcome text; v_job_id uuid;
begin
  select * into cam from public.cameras where id = p_camera_id and active;
  if not found then return 'unknown_camera'; end if;
  if v_plate is null or v_plate !~ '^[A-Z0-9]{2,12}$' then return 'unreadable_plate'; end if;
  insert into public.vehicle_sightings (camera_id, branch_id, direction, plate, raw_plate, confidence, seen_at, event_key)
  values (cam.id, cam.branch_id, cam.direction, v_plate, p_plate, p_confidence, coalesce(p_seen_at, now()), p_event_key)
  on conflict (camera_id, event_key) do nothing returning id into v_id;
  if v_id is null then return 'duplicate'; end if;
  select * into v_veh from public.vehicles where plate = v_plate;
  select * into v_job from public.wash_jobs where branch_id = cam.branch_id and plate = v_plate and status in ('waiting', 'washing', 'ready');

  if cam.direction = 'entry' then
    if v_job.id is not null then
      v_outcome := 'already_in_queue'; v_job_id := v_job.id;
    elsif cam.auto_queue then
      insert into public.wash_jobs (branch_id, customer_id, vehicle_id, plate, services, notes)
      values (cam.branch_id, v_veh.customer_id, v_veh.id, v_plate, 'Arrived (camera)', 'Added by ' || cam.name)
      returning id into v_job_id;
      v_outcome := case when v_veh.id is null then 'queued_new_car' else 'queued_customer' end;
    else
      v_outcome := case when v_veh.id is null then 'seen_new_car' else 'seen_customer' end;
    end if;
  else
    if v_job.id is not null and v_job.status = 'ready' then
      update public.wash_jobs set status = 'collected', collected_at = coalesce(p_seen_at, now()) where id = v_job.id;
      v_outcome := 'collected'; v_job_id := v_job.id;
    elsif v_job.id is not null then
      v_outcome := 'left_before_ready'; v_job_id := v_job.id;
    else
      v_outcome := 'left';
    end if;
  end if;
  update public.vehicle_sightings set vehicle_id = v_veh.id, customer_id = v_veh.customer_id, job_id = v_job_id, outcome = v_outcome where id = v_id;
  return v_outcome;
end $$;

-- Cars the cameras saw arrive that day with no sale and no package use recorded
-- for that car: the "was this wash paid for?" list. A car still in the wash
-- queue is not flagged (customers often pay when they collect) unless a camera
-- has seen it leave since it arrived.
create or replace function public.camera_exceptions(p_branch_id uuid, p_day date)
returns table (plate text, first_seen timestamptz, last_seen timestamptz, customer text, visits integer, reason text)
language plpgsql stable security definer set search_path = public as $$
declare d0 timestamptz := (p_day::timestamp at time zone 'Asia/Kuala_Lumpur');
begin
  if public.my_role() not in ('owner', 'manager') then
    raise exception 'Only a manager or the owner can see camera alerts' using errcode = '42501';
  end if;
  return query
  with seen as (
    select v.plate, min(v.seen_at) f, max(v.seen_at) l, count(*) filter (where v.direction = 'entry')::integer n,
           max(v.vehicle_id::text)::uuid veh, max(v.customer_id::text)::uuid cust,
           max(v.seen_at) filter (where v.direction = 'entry') last_in, max(v.seen_at) filter (where v.direction = 'exit') last_out
    from public.vehicle_sightings v
    where v.branch_id = p_branch_id and v.seen_at >= d0 and v.seen_at < d0 + interval '1 day'
    group by v.plate having count(*) filter (where v.direction = 'entry') > 0
  ), q as (
    select s.*, exists (select 1 from public.wash_jobs j where j.branch_id = p_branch_id and j.plate = s.plate
                          and j.status in ('waiting', 'washing', 'ready')) as in_queue
    from seen s
  )
  select s.plate, s.f, s.l, c.full_name, s.n,
    case when s.in_queue then 'Left while still in the wash queue, with no sale recorded'
         when s.veh is null then 'Car not registered, and no walk-in sale for it in the queue'
         else 'No sale or package use recorded for this car' end
  from q s left join public.customers c on c.id = s.cust
  where (not s.in_queue or (s.last_out is not null and s.last_out > s.last_in))
    and not exists (select 1 from public.sales sa where sa.branch_id = p_branch_id and sa.status = 'completed'
                      and sa.completed_at >= d0 and sa.completed_at < d0 + interval '1 day'
                      and (sa.vehicle_id = s.veh or exists (select 1 from public.wash_jobs j where j.sale_id = sa.id and j.plate = s.plate)))
    and not exists (select 1 from public.package_usages u where u.vehicle_id = s.veh and u.used_at >= d0 and u.used_at < d0 + interval '1 day')
  order by s.f;
end $$;

-- ===================== D. Condition photos =====================
create table public.job_photos (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references public.wash_jobs (id) on delete cascade,
  stage         text not null check (stage in ('check_in', 'collection')),
  storage_path  text not null unique,
  note          text check (note is null or length(note) <= 200),
  taken_by      uuid references public.staff (id),
  taken_at      timestamptz not null default now()
);
alter table public.job_photos enable row level security;
grant select on public.job_photos to authenticated;
create policy staff_read_photos on public.job_photos for select to authenticated
  using (exists (select 1 from public.wash_jobs j where j.id = job_id));

-- Photos are uploaded to private storage under <job id>/..., then recorded here.
create or replace function public.add_job_photo(p_job_id uuid, p_stage text, p_path text, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s public.staff := public.require_staff(); j public.wash_jobs; v_id uuid;
begin
  select * into j from public.wash_jobs where id = p_job_id;
  if not found then raise exception 'Car not found in the queue'; end if;
  perform public.check_branch(s, j.branch_id);
  if p_path is null or p_path not like p_job_id::text || '/%' or p_path ~ '\.\.' then raise exception 'Invalid photo path'; end if;
  if (select count(*) from public.job_photos where job_id = p_job_id) >= 12 then raise exception 'Up to 12 photos per car'; end if;
  insert into public.job_photos (job_id, stage, storage_path, note, taken_by)
  values (p_job_id, p_stage, p_path, nullif(trim(coalesce(p_note, '')), ''), s.id) returning id into v_id;
  return v_id;
end $$;

-- Supabase Storage: a private bucket that only staff can use. Skipped where
-- Supabase Storage is not installed (local tests).
do $storage$
begin
  if to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null then
    execute $q$ insert into storage.buckets (id, name, public) values ('job-photos', 'job-photos', false) on conflict (id) do nothing $q$;
    execute $q$ drop policy if exists job_photos_staff_read on storage.objects $q$;
    execute $q$ drop policy if exists job_photos_staff_upload on storage.objects $q$;
    execute $q$ create policy job_photos_staff_read on storage.objects for select to authenticated
      using (bucket_id = 'job-photos' and public.is_staff()) $q$;
    execute $q$ create policy job_photos_staff_upload on storage.objects for insert to authenticated
      with check (bucket_id = 'job-photos' and public.is_staff()) $q$;
  end if;
end $storage$;

-- ===================== E. Customers buy packages online =====================
alter table public.sales alter column staff_id drop not null;   -- null = bought online by the customer
alter table public.sales add column channel text not null default 'counter' check (channel in ('counter', 'online'));

-- Customer: packages they can buy, priced for each of their cars.
create or replace function public.customer_shop(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c public.customers;
begin
  if p_token is null or length(p_token) < 32 then return null; end if;
  select * into c from public.customers where page_token = p_token;
  if not found then return null; end if;
  return jsonb_build_object(
    'cars', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'plate', v.plate) order by v.created_at)
      from public.vehicles v where v.customer_id = c.id and v.active), '[]'::jsonb),
    'packages', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'uses_total', p.uses_total,
        'validity_days', p.validity_days, 'car_rule', p.car_rule, 'price_sen', p.price_sen,
        'prices', (select jsonb_object_agg(v.id, public.price_for('package', p.id, v.id))
                   from public.vehicles v where v.customer_id = c.id and v.active)) order by p.price_sen)
      from public.package_types p where p.active and p.price_sen > 0), '[]'::jsonb),
    'marketing_opt_in', c.marketing_opt_in);
end $$;

-- Server only (customer-checkout function): open an online sale and payment for
-- a package the customer chose. The package is issued when the payment webhook
-- confirms it. At most 5 open online purchases per customer per day.
create or replace function public.customer_buy_package(p_token text, p_package_type_id uuid, p_vehicle_id uuid, p_provider text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.customers; pt public.package_types; v_branch uuid; v_sale uuid; v_pay uuid; v_price integer;
begin
  if p_token is null or length(p_token) < 32 then raise exception 'This link is not valid'; end if;
  select * into c from public.customers where page_token = p_token;
  if not found then raise exception 'This link is not valid'; end if;
  select * into pt from public.package_types where id = p_package_type_id and active and price_sen > 0;
  if not found then raise exception 'This package is not on sale'; end if;
  if p_vehicle_id is not null and not exists (select 1 from public.vehicles where id = p_vehicle_id and customer_id = c.id and active) then
    raise exception 'Choose one of your cars';
  end if;
  if pt.car_rule = 'one_named_car' and p_vehicle_id is null then raise exception 'Choose the car for this package'; end if;
  if p_provider not in ('hitpay', 'test') then raise exception 'Unknown payment provider'; end if;
  if (select count(*) from public.sales where customer_id = c.id and channel = 'online' and status::text = 'awaiting_payment'
        and created_at > now() - interval '1 day') >= 5 then
    raise exception 'You have several unfinished payments today. Please complete one, or visit the counter.';
  end if;
  v_branch := coalesce(c.home_branch_id, (select id from public.branches where is_hq limit 1));
  v_price := public.price_for('package', pt.id, p_vehicle_id);
  insert into public.sales (branch_id, customer_id, vehicle_id, staff_id, status, subtotal_sen, discount_sen, payment_method, channel)
  values (v_branch, c.id, p_vehicle_id, null, 'pending_approval', v_price, 0, 'online', 'online') returning id into v_sale;
  insert into public.sale_items (sale_id, item_type, package_type_id, description, list_price_sen, quantity)
  values (v_sale, 'package', pt.id, pt.name, v_price, 1);
  perform public.complete_sale_internal(v_sale);           -- online + unpaid -> awaiting_payment
  insert into public.payments (sale_id, provider, amount_sen) values (v_sale, p_provider, v_price) returning id into v_pay;
  perform public.log_audit(null, 'customer_buy_package', 'sale', v_sale, jsonb_build_object('package', pt.name, 'amount_sen', v_price));
  return jsonb_build_object('payment_id', v_pay, 'sale_id', v_sale, 'amount_sen', v_price, 'currency', 'MYR',
    'reference', 'MA-' || upper(left(replace(v_pay::text, '-', ''), 12)), 'purpose', 'Marvel Autocare ' || pt.name,
    'customer_name', c.full_name, 'customer_phone', c.phone);
end $$;

-- Customer page also shows unfinished online purchases and whether marketing is on.
create or replace function public.customer_purchases(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c public.customers;
begin
  if p_token is null or length(p_token) < 32 then return null; end if;
  select * into c from public.customers where page_token = p_token;
  if not found then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('sale_id', s.id, 'status', s.status, 'total_sen', s.total_sen,
      'item', (select string_agg(description, ', ') from public.sale_items where sale_id = s.id), 'at', s.created_at,
      'checkout_url', (select p.checkout_url from public.payments p where p.sale_id = s.id and p.status = 'pending' order by p.created_at desc limit 1))
      order by s.created_at desc)
    from public.sales s where s.customer_id = c.id and s.channel = 'online' and s.created_at > now() - interval '30 days'), '[]'::jsonb);
end $$;

-- ===================== Access =====================
revoke all on function
  public.set_marketing_preference(text, boolean), public.set_customer_marketing(uuid, boolean),
  public.marketing_audience(text, integer), public.create_campaign(text, text, integer, text),
  public.mark_recipient(uuid, uuid, public.recipient_status), public.next_campaign_batch(uuid, integer),
  public.record_campaign_result(uuid, uuid, boolean, text),
  public.customer_chat(text), public.customer_send_message(text, text), public.chat_threads(),
  public.chat_thread(uuid), public.staff_reply(uuid, text),
  public.record_sighting(uuid, text, text, numeric, timestamptz), public.camera_exceptions(uuid, date),
  public.add_job_photo(uuid, text, text, text),
  public.customer_shop(text), public.customer_buy_package(text, uuid, uuid, text), public.customer_purchases(text)
from public, anon, authenticated;

-- the public, through a customer's personal link
grant execute on function
  public.set_marketing_preference(text, boolean), public.customer_chat(text), public.customer_send_message(text, text),
  public.customer_shop(text), public.customer_purchases(text)
to anon, authenticated;

-- signed-in staff (each function checks the role itself)
grant execute on function
  public.set_customer_marketing(uuid, boolean), public.marketing_audience(text, integer),
  public.create_campaign(text, text, integer, text), public.mark_recipient(uuid, uuid, public.recipient_status),
  public.chat_threads(), public.chat_thread(uuid), public.staff_reply(uuid, text),
  public.camera_exceptions(uuid, date), public.add_job_photo(uuid, text, text, text)
to authenticated;

-- server functions only
grant execute on function
  public.next_campaign_batch(uuid, integer), public.record_campaign_result(uuid, uuid, boolean, text),
  public.record_sighting(uuid, text, text, numeric, timestamptz), public.customer_buy_package(text, uuid, uuid, text)
to service_role;

-- Used by the whatsapp-send server function to check the caller.
create or replace function public.assert_manager() returns void
language plpgsql stable security definer set search_path = public as $$
declare s public.staff := public.require_staff();
begin
  if s.role not in ('owner', 'manager') then raise exception 'Only a manager or the owner can do this' using errcode = '42501'; end if;
end $$;
revoke all on function public.assert_manager() from public, anon, authenticated;
grant execute on function public.assert_manager() to authenticated;
