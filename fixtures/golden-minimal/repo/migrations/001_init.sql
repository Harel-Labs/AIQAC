-- The schema is the densest semantic signal in any repository: column names
-- state the domain model plainly and a parser gets them for free.

CREATE TABLE carts (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL,
  expires_at  timestamptz
);

CREATE TABLE inventory (
  sku             text PRIMARY KEY,
  qty_available   integer NOT NULL
);
