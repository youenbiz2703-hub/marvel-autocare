-- Sample data for development only. Names, phones and plates are made up.
-- Real packages and prices replace these once Marvel sends the price list.
-- Staff rows need matching users in Supabase Auth (create them in the dashboard first,
-- then put their ids here).

insert into public.branches (id, code, name, is_hq) values
  ('00000000-0000-0000-0000-0000000000b1', 'HQ', 'Marvel Autocare HQ', true);

insert into public.package_types (name, uses_total, price_sen, validity_days, car_rule) values
  ('Wash package - 10 washes', 10, 0, 365, 'any_registered_car'),
  ('Wash package - 5 washes',   5, 0, 180, 'any_registered_car'),
  ('Polish package - 2 sessions', 2, 0, 365, 'one_named_car');

insert into public.services (name, price_sen) values
  ('Single wash', 0),
  ('Polish', 0);

insert into public.promotions (title, details, starts_on, ends_on) values
  ('Sample promotion', 'Replace with a real promotion', current_date, current_date + 30);
