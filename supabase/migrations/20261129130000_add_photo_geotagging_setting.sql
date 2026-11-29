-- Global kill-switch for attaching GPS metadata to photos. Existing projects
-- keep their current behaviour (enabled) until an admin turns it off.
alter table public.app_settings
  add column if not exists allow_photo_geotagging boolean not null default true;
