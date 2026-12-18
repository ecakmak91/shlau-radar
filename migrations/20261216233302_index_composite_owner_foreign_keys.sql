-- index composite owner foreign keys
--
-- Covering indexes for the (parent_id, owner_id) foreign keys, so cascading
-- deletes and parent lookups don't scan the child table. They replace the
-- single-column indexes on the same parent column.

create index leads_campaign_owner_idx      on public.leads (campaign_id, owner_id);
create index lead_sources_lead_owner_idx   on public.lead_sources (lead_id, owner_id);

create index assets_lead_owner_idx         on public.assets (lead_id, owner_id);
drop index public.assets_lead_idx;

create index emails_lead_owner_idx         on public.emails (lead_id, owner_id);
drop index public.emails_lead_idx;

create index jobs_campaign_owner_idx       on public.jobs (campaign_id, owner_id);
drop index public.jobs_campaign_idx;

create index jobs_lead_owner_idx           on public.jobs (lead_id, owner_id);
drop index public.jobs_lead_idx;
