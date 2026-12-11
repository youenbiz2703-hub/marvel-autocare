-- Optional starter price list for a general car wash. Run once in the SQL Editor
-- after the migrations, then set the real prices in the app (Packages and staff).
-- Everything starts OFF SALE, so nothing is sold at an example price by mistake:
-- the owner checks each price and ticks "On sale".
insert into public.services (name, price_sen, active) values
  ('Exterior wash', 1500, false),
  ('Wash and vacuum', 2500, false),
  ('Interior cleaning', 8000, false),
  ('Wax', 6000, false),
  ('Polish', 25000, false),
  ('Engine bay cleaning', 5000, false),
  ('Headlight restoration', 8000, false),
  ('Ceramic coating', 120000, false);

insert into public.package_types (name, uses_total, price_sen, validity_days, car_rule, active) values
  ('Wash 5', 5, 6500, 180, 'any_registered_car', false),
  ('Wash 10', 10, 12000, 365, 'any_registered_car', false),
  ('Wash and vacuum 10', 10, 22000, 365, 'any_registered_car', false),
  ('Polish 2', 2, 45000, 365, 'one_named_car', false);
