-- Cover the composite foreign key (lead_id, owner_id) of lead_enrichments.
-- The new index also serves "newest research per lead", so it replaces the
-- (lead_id, created_at) one.
create index lead_enrichments_lead_owner_created_idx on public.lead_enrichments (lead_id, owner_id, created_at desc);
drop index public.lead_enrichments_lead_created_idx;
