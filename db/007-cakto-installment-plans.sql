ALTER TABLE cakto_purchases DROP CONSTRAINT cakto_purchases_state_check;
ALTER TABLE cakto_purchases
  ADD CONSTRAINT cakto_purchases_state_check CHECK (state IN ('paid','suspended','revoked'));

CREATE TABLE cakto_installment_plans (
  plan_id text PRIMARY KEY,
  purchase_id text NOT NULL UNIQUE REFERENCES cakto_purchases(id) ON DELETE CASCADE
);
