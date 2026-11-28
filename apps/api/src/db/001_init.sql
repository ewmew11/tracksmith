-- Tracksmith schema. All instants are timestamptz; local offsets are kept
-- separately so the UI can show "14:12 local" without guessing.

create table merchants (
  id            bigint generated always as identity primary key,
  name          text not null,
  api_key_hash  text not null unique,
  created_at    timestamptz not null default now()
);

create table shipments (
  id               bigint generated always as identity primary key,
  merchant_id      bigint not null references merchants (id),
  carrier          text not null,
  tracking_number  text not null,
  origin_country   char(2) not null,
  dest_country     char(2) not null,
  reference        text,
  status           text,
  -- Bumped on every status change; sent in webhooks so receivers can drop stale ones.
  version          integer not null default 0,
  last_event_at    timestamptz,
  delivered_at     timestamptz,
  eta_earliest     date,
  eta_latest       date,
  eta_confidence   text not null default 'none',
  eta_basis        text,
  -- Polling state. Null next_poll_at = not polled (push carrier or terminal).
  next_poll_at     timestamptz,
  poll_failures    integer not null default 0,
  last_poll_error  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (carrier, tracking_number)
);
create index shipments_tracking_idx on shipments (tracking_number);
create index shipments_status_idx on shipments (status, last_event_at desc);
create index shipments_due_idx on shipments (carrier, next_poll_at) where next_poll_at is not null;

create table tracking_events (
  id                  bigint generated always as identity primary key,
  shipment_id         bigint not null references shipments (id) on delete cascade,
  event_key           text not null,
  status              text,
  raw_code            text not null,
  occurred_at         timestamptz not null,
  utc_offset_minutes  integer,
  time_zone           text,
  time_zone_guessed   boolean not null default false,
  city                text,
  country             char(2),
  description         text not null,
  received_at         timestamptz not null default now(),
  unique (shipment_id, event_key)
);
create index tracking_events_shipment_idx on tracking_events (shipment_id, occurred_at);

-- Raw inbound carrier webhooks, kept for audit and reprocessing.
create table inbound_webhooks (
  id              bigint generated always as identity primary key,
  carrier         text not null,
  received_at     timestamptz not null default now(),
  signature_valid boolean not null,
  body            text not null,
  outcome         text not null
);

create table webhook_subscriptions (
  id           bigint generated always as identity primary key,
  merchant_id  bigint not null references merchants (id),
  url          text not null,
  secret       text not null,
  event_types  text[] not null default '{shipment.status_changed}',
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- The outbound delivery queue. Workers claim rows with FOR UPDATE SKIP LOCKED.
create table webhook_deliveries (
  id               bigint generated always as identity primary key,
  subscription_id  bigint not null references webhook_subscriptions (id),
  shipment_id      bigint references shipments (id) on delete set null,
  event_id         text not null,
  event_type       text not null,
  -- Exact bytes that are signed and sent; never re-serialised.
  body             text not null,
  status           text not null default 'pending'
                   check (status in ('pending', 'in_flight', 'succeeded', 'dead')),
  attempts         integer not null default 0,
  max_attempts     integer not null,
  next_attempt_at  timestamptz not null,
  locked_until     timestamptz,
  last_status_code integer,
  last_error       text,
  replay_of        bigint references webhook_deliveries (id),
  created_at       timestamptz not null,
  completed_at     timestamptz
);
create index webhook_deliveries_due_idx on webhook_deliveries (next_attempt_at, id) where status = 'pending';
create index webhook_deliveries_lease_idx on webhook_deliveries (locked_until) where status = 'in_flight';
create index webhook_deliveries_created_idx on webhook_deliveries (created_at desc);

create table webhook_attempts (
  id            bigint generated always as identity primary key,
  delivery_id   bigint not null references webhook_deliveries (id) on delete cascade,
  attempt_no    integer not null,
  started_at    timestamptz not null,
  duration_ms   integer not null,
  status_code   integer,
  error         text,
  response_body text
);
create index webhook_attempts_delivery_idx on webhook_attempts (delivery_id, attempt_no);

-- MOCK ONLY: which simulated scenario each mock-carrier parcel plays back.
-- Real carrier integrations have no equivalent table.
create table mock_parcels (
  carrier          text not null,
  tracking_number  text not null,
  scenario         text not null,
  origin_city      text not null,
  dest_country     char(2) not null,
  started_at       timestamptz not null,
  pushed_keys      text[] not null default '{}',
  primary key (carrier, tracking_number)
);
