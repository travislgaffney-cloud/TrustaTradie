-- Staged (4x25%) payout releases, replacing the single "release 100% at the
-- end" model. Each job's TradeSafe transaction now has 4 allocations
-- instead of 1 -- each progressed independently through its own
-- start -> complete -> accept lifecycle as its milestone is reached:
--   on_payment       -- auto-released the instant funds are confirmed held
--   halfway          -- tradie taps "Job Halfway" -> customer agrees
--   near_completion  -- tradie taps "Nearing Completion" -> customer is
--                       satisfied, or raises a concern first (resolved via
--                       chat, then the customer releases whenever ready)
--   final            -- tradie marks the job complete -> customer reviews
--                       and releases the remainder (the existing flow,
--                       just now scoped to 25% of the value instead of 100%)
--
-- transactions.status (quoted/accepted/funds_held/completed_by_provider/
-- confirmed_by_customer/released) is UNCHANGED and still represents the
-- job's overall ledger lifecycle -- this table is a parallel, finer-grained
-- layer purely for tracking the 4 partial TradeSafe releases under the
-- hood. Tax/SARS reporting (getTradieReport) still reads
-- transactions.status = 'released' once, at the end, unaffected by this.
CREATE TYPE payout_stage AS ENUM ('on_payment', 'halfway', 'near_completion', 'final');
CREATE TYPE payout_stage_status AS ENUM (
  'pending',            -- not yet reached
  'awaiting_customer',  -- tradie triggered it (or auto, for on_payment), waiting on the customer
  'concern_raised',     -- customer raised a concern (near_completion only) -- blocks release
  'released'            -- funds released for this stage
);

CREATE TABLE job_payout_stages (
  id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  job_id                  UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  stage                   payout_stage NOT NULL,
  percentage              NUMERIC(5,2) NOT NULL DEFAULT 25.00,
  status                  payout_stage_status NOT NULL DEFAULT 'pending',
  tradesafe_allocation_id TEXT,
  tradie_requested_at     TIMESTAMPTZ,
  customer_responded_at   TIMESTAMPTZ,
  concern_note            TEXT,
  released_at             TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(job_id, stage)
);

CREATE INDEX idx_job_payout_stages_job_id ON job_payout_stages(job_id);

ALTER TABLE job_payout_stages ENABLE ROW LEVEL SECURITY;

-- Both parties can read all 4 stages for their own job; only the service
-- role (edge functions) can write -- every transition here involves a real
-- TradeSafe mutation, so routing writes through the function that makes
-- that call (same principle as tradesafe-allocation-action already
-- documents for the single-allocation flow) avoids a client ever marking a
-- stage 'released' without the money having actually moved.
CREATE POLICY "job_payout_stages_parties_read" ON job_payout_stages FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.id = job_payout_stages.job_id
    AND (
      j.customer_id = auth.uid()
      OR EXISTS (SELECT 1 FROM transactions t WHERE t.job_id = j.id AND t.tradie_id = auth.uid())
    )
  )
);
CREATE POLICY "job_payout_stages_service_role" ON job_payout_stages FOR ALL USING (auth.role() = 'service_role');

-- Extend the existing 72-hour admin-review mechanism (migration 051) to
-- cover all 4 stages, not just the final release. Defaulting the new
-- column to 'final' keeps every existing row's meaning unchanged.
ALTER TABLE payment_release_requests ADD COLUMN stage payout_stage NOT NULL DEFAULT 'final';

DROP INDEX IF EXISTS idx_payment_release_requests_one_pending_per_job;
CREATE UNIQUE INDEX idx_payment_release_requests_one_pending_per_job_stage
  ON payment_release_requests(job_id, stage) WHERE status = 'pending';

ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'payout_stage_requested';
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'payout_stage_released';
ALTER TYPE notification_type ADD VALUE IF NOT EXISTS 'payout_stage_concern_raised';
