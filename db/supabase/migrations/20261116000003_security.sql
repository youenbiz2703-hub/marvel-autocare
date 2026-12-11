-- Marvel Autocare, Phase 1: who can see and change what
-- Reads go through row-level security. Writes to customer, package, sale and
-- approval tables only happen through the functions in the previous file.

-- ---------- Start from nothing ----------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
-- Supabase grants new tables and functions to anon and authenticated by default.
-- Turn that off so anything added later is private until granted on purpose.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;

alter table public.branches          enable row level security;
alter table public.staff             enable row level security;
alter table public.customers         enable row level security;
alter table public.vehicles          enable row level security;
alter table public.package_types     enable row level security;
alter table public.services          enable row level security;
alter table public.sales             enable row level security;
alter table public.sale_items        enable row level security;
alter table public.customer_packages enable row level security;
alter table public.package_usages    enable row level security;
alter table public.approval_requests enable row level security;
alter table public.promotions        enable row level security;
alter table public.reviews           enable row level security;
alter table public.audit_log         enable row level security;

-- ---------- Read access for signed-in staff ----------
grant select on public.branches, public.customers, public.vehicles, public.package_types, public.services,
                public.sales, public.sale_items, public.customer_packages, public.package_usages,
                public.approval_requests, public.promotions, public.reviews, public.audit_log
  to authenticated;
-- The PIN hash is never readable from the app.
grant select (id, full_name, role, branch_id, max_discount_sen, active, created_at) on public.staff to authenticated;

-- Customers can use packages at any branch, so every active staff member can look them up.
create policy staff_read_branches on public.branches for select to authenticated using (public.is_staff());
create policy staff_read_customers on public.customers for select to authenticated using (public.is_staff());
create policy staff_read_vehicles on public.vehicles for select to authenticated using (public.is_staff());
create policy staff_read_packages on public.customer_packages for select to authenticated using (public.is_staff());
create policy staff_read_usages on public.package_usages for select to authenticated using (public.is_staff());
create policy staff_read_package_types on public.package_types for select to authenticated using (public.is_staff());
create policy staff_read_services on public.services for select to authenticated using (public.is_staff());
create policy staff_read_promotions on public.promotions for select to authenticated using (public.is_staff());

create policy staff_read_staff on public.staff for select to authenticated using (
  public.my_role() = 'owner' or id = auth.uid() or branch_id = public.my_branch());

-- Sales: owner sees all, managers their branch, counter staff their own sales
-- plus registered customers' purchases at their branch (for the customer profile).
create policy read_sales on public.sales for select to authenticated using (
  public.my_role() = 'owner'
  or (public.my_role() = 'manager' and branch_id = public.my_branch())
  or (public.my_role() = 'counter' and (staff_id = auth.uid()
      or (customer_id is not null and branch_id = public.my_branch()))));

create policy read_sale_items on public.sale_items for select to authenticated using (
  exists (select 1 from public.sales s where s.id = sale_id));

create policy read_approvals on public.approval_requests for select to authenticated using (
  public.my_role() = 'owner'
  or (public.my_role() = 'manager' and branch_id = public.my_branch())
  or requested_by = auth.uid());

create policy read_reviews on public.reviews for select to authenticated using (public.my_role() in ('owner', 'manager'));
create policy read_audit on public.audit_log for select to authenticated using (public.my_role() = 'owner');

-- ---------- Owner manages settings directly ----------
grant insert, update on public.branches, public.package_types, public.services, public.promotions to authenticated;
grant insert, update (full_name, role, branch_id, max_discount_sen, active) on public.staff to authenticated;
grant insert (id) on public.staff to authenticated;

create policy owner_write_branches on public.branches for all to authenticated
  using (public.my_role() = 'owner') with check (public.my_role() = 'owner');
create policy owner_write_package_types on public.package_types for all to authenticated
  using (public.my_role() = 'owner') with check (public.my_role() = 'owner');
create policy owner_write_services on public.services for all to authenticated
  using (public.my_role() = 'owner') with check (public.my_role() = 'owner');
create policy owner_write_promotions on public.promotions for all to authenticated
  using (public.my_role() = 'owner') with check (public.my_role() = 'owner');
create policy owner_insert_staff on public.staff for insert to authenticated with check (public.my_role() = 'owner');
create policy owner_update_staff on public.staff for update to authenticated
  using (public.my_role() = 'owner') with check (public.my_role() = 'owner');

-- ---------- Functions the app may call ----------
grant execute on function
  public.normalize_plate(text), public.normalize_phone(text),
  public.is_staff(), public.my_role(), public.my_branch(),
  public.register_customer(uuid, text, text, text, text, public.body_type, boolean),
  public.add_vehicle(uuid, uuid, text, text, public.body_type, text),
  public.use_package(uuid, uuid, uuid),
  public.create_sale(uuid, uuid, uuid, jsonb, public.payment_method, integer, text),
  public.sell_at_list_price(uuid),
  public.decide_approval(uuid, boolean, text),
  public.approve_with_pin(uuid, uuid, text, boolean),
  public.set_my_approval_pin(text),
  public.request_car_change(uuid, uuid, uuid, text),
  public.search_customers(text),
  public.report_daily(date, uuid),
  public.reissue_page_token(uuid)
to authenticated;

-- The customer page works without a login, through the personal link only.
grant execute on function public.customer_page(text), public.submit_review(text, integer, text) to anon, authenticated;
