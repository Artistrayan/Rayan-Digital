CREATE TABLE IF NOT EXISTS product_reviews (
  id serial PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  order_item_id integer NOT NULL REFERENCES order_items(id) ON DELETE RESTRICT,
  buyer_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  rating integer NOT NULL,
  title text,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  moderation_note text,
  reviewed_by integer REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT product_reviews_rating_check CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT product_reviews_status_check CHECK (status IN ('pending', 'approved', 'rejected'))
);

CREATE UNIQUE INDEX IF NOT EXISTS product_reviews_order_item_uidx
  ON product_reviews (order_item_id);
CREATE INDEX IF NOT EXISTS product_reviews_product_status_created_idx
  ON product_reviews (product_id, status, created_at);
CREATE INDEX IF NOT EXISTS product_reviews_buyer_created_idx
  ON product_reviews (buyer_id, created_at);

CREATE INDEX IF NOT EXISTS product_reviews_status_created_idx
  ON product_reviews (status, created_at);
