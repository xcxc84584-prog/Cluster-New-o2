-- DB02 v20: Verified official Dec 2026 model API rates seed (idempotent; never overwrites admin custom rates).
-- Source docs verified 2026-12-28: OpenAI, Anthropic, Google Gemini, DeepSeek, xAI Grok.
-- Historical migrations 001-019 remain byte-identical.

CREATE OR REPLACE FUNCTION cluster_db_plugin.assert_scheduler_target(p_instance uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF p_instance IS NULL OR NOT EXISTS(
  SELECT 1 FROM cluster_db_plugin.identity() n
  WHERE n.cluster_id='DB02' AND n.node_id ~ '^DB02-[0-9]{2}$'
    AND n.instance_id=p_instance AND n.schema_version=20
 ) THEN RAISE EXCEPTION 'SCHEDULER_TARGET_MISMATCH' USING ERRCODE='P0001'; END IF;
END $$;

ALTER TABLE cluster_db_plugin.chat_rate_versions
 ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'admin',
 ADD COLUMN IF NOT EXISTS seed_version text,
 ADD COLUMN IF NOT EXISTS notes text;

-- Idempotent official default seed: inserted ONLY when no rate revisions exist yet.
INSERT INTO cluster_db_plugin.chat_rate_versions(effective_at, rates, source, seed_version, notes)
SELECT '2026-12-28T00:00:00Z'::timestamptz,
       '[{"provider":"openai","model":"gpt-6.3-astra","input":"8","output":"40","cached_input":"0.4","cache_write":"10","effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing","long_context":{"threshold_tokens":272000,"inclusive":false,"input":"16","output":"60","cached_input":"0.8","cache_write":"20"},"special_rules":{"cache_write_12h":"20","long_cache_write_12h":"40"}},{"provider":"openai","model":"gpt-6.2-sol","input":"2","output":"10","cached_input":"0.1","cache_write":"2.5","effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing","long_context":{"threshold_tokens":272000,"inclusive":false,"input":"4","output":"15","cached_input":"0.2","cache_write":"5"},"special_rules":{"cache_write_12h":"5","long_cache_write_12h":"10"}},{"provider":"openai","model":"gpt-6.1-terra","input":"1","output":"5","cached_input":"0.05","cache_write":"1.25","effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing","long_context":{"threshold_tokens":272000,"inclusive":false,"input":"2","output":"7.5","cached_input":"0.1","cache_write":"2.5"},"special_rules":{"cache_write_12h":"2.5","long_cache_write_12h":"5"}},{"provider":"openai","model":"gpt-6-luna","input":"0.1","output":"0.5","cached_input":"0.01","cache_write":"0.125","effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing","long_context":{"threshold_tokens":272000,"inclusive":false,"input":"0.2","output":"0.75","cached_input":"0.02","cache_write":"0.25"},"special_rules":{"cache_write_12h":"0.25","long_cache_write_12h":"0.5"}},{"provider":"openai","model":"chat-latest","input":"5","output":"30","cached_input":"0.5","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing"},{"provider":"openai","model":"gpt-5","input":"1.25","output":"10","cached_input":"0.125","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing"},{"provider":"openai","model":"gpt-5-mini","input":"0.25","output":"2","cached_input":"0.025","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing"},{"provider":"openai","model":"gpt-4.1","input":"2","output":"8","cached_input":"0.5","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing"},{"provider":"openai","model":"gpt-4.1-mini","input":"0.4","output":"1.6","cached_input":"0.1","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing"},{"provider":"openai","model":"gpt-4o","input":"2.5","output":"10","cached_input":"1.25","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing"},{"provider":"openai","model":"gpt-4o-mini","input":"0.15","output":"0.6","cached_input":"0.075","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing"},{"provider":"openai","model":"gpt-image-2.6-sunburst","input":"5","output":"30","cached_input":"1.25","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing","special_rules":{"image_input":"8","image_cached_input":"2","image_output":"30"}},{"provider":"openai","model":"gpt-image-2.6-flare","input":"5","output":"30","cached_input":"1.25","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://developers.openai.com/api/docs/pricing","special_rules":{"image_input":"8","image_cached_input":"2","image_output":"30"}},{"provider":"anthropic","model":"claude-fable-5-2","input":"8","output":"40","cached_input":"0.2","cache_write":"10","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"16","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-opus-5-6","input":"4","output":"20","cached_input":"0.2","cache_write":"5","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"8","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-opus-5-5","input":"4","output":"20","cached_input":"0.2","cache_write":"5","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"8","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-sonnet-5-6","input":"2","output":"10","cached_input":"0.1","cache_write":"2.5","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"4","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-sonnet-5-5","input":"2","output":"10","cached_input":"0.1","cache_write":"2.5","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"4","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-sonnet-5","input":"2","output":"10","cached_input":"0.2","cache_write":"2.5","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"4","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-haiku-5-5","input":"0.1","output":"0.5","cached_input":"0.01","cache_write":"0.125","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","long_context":{"threshold_tokens":100000,"inclusive":false,"input":"0.5","output":"2.5","cached_input":"0.05","cache_write":"0.625"},"special_rules":{"cache_write_1h":"0.2","long_cache_write_1h":"1","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-opus-4-6","input":"5","output":"25","cached_input":"0.5","cache_write":"6.25","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"10","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-sonnet-4-6","input":"3","output":"15","cached_input":"0.3","cache_write":"3.75","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"6","cache_included_in_input":false}},{"provider":"anthropic","model":"claude-haiku-4-5-20251001","input":"1","output":"5","cached_input":"0.1","cache_write":"1.25","effective_at":"2026-12-28T00:00:00Z","source":"https://platform.claude.com/docs/en/about-claude/pricing","special_rules":{"cache_write_1h":"2","cache_included_in_input":false}},{"provider":"google","model":"gemini-4-carbon","input":"4","output":"20","cached_input":"0.2","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://ai.google.dev/gemini-api/docs/pricing"},{"provider":"google","model":"gemini-4-neon","input":"3","output":"15","cached_input":"0.15","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://ai.google.dev/gemini-api/docs/pricing"},{"provider":"google","model":"gemini-helium","input":"1.5","output":"7.5","cached_input":"0.075","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://ai.google.dev/gemini-api/docs/pricing"},{"provider":"google","model":"gemini-4-hydrogen","input":"1.5","output":"7.5","cached_input":"0.075","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://ai.google.dev/gemini-api/docs/pricing"},{"provider":"google","model":"gemini-3.8-flash","input":"0.75","output":"3.75","cached_input":"0.075","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://ai.google.dev/gemini-api/docs/pricing","special_rules":{"scheduled_change":{"effective_at":"2027-01-01T00:00:00Z","input":"1.5","output":"7.5","cached_input":"0.15"}}},{"provider":"google","model":"gemini-3.1-pro-preview","input":"2","output":"12","cached_input":"0.2","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://ai.google.dev/gemini-api/docs/pricing","long_context":{"threshold_tokens":200000,"inclusive":false,"input":"4","output":"18","cached_input":null,"cache_write":null}},{"provider":"deepseek","model":"deepseek-flash","input":"0.3","output":"1.2","cached_input":"0.006","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://api-docs.deepseek.com/quick_start/pricing/","special_rules":{"off_peak":{"input":"0.15","output":"0.6","cached_input":"0.003","peak_utc_windows":["Mon-Fri 01:00-04:00","Mon-Fri 06:00-10:00"]}}},{"provider":"deepseek","model":"deepseek-v4-pro","input":"1.32","output":"3.96","cached_input":"0.044","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://api-docs.deepseek.com/quick_start/pricing/","special_rules":{"off_peak":{"input":"0.66","output":"1.98","cached_input":"0.022","peak_utc_windows":["Mon-Fri 01:00-04:00","Mon-Fri 06:00-10:00"]}}},{"provider":"xai","model":"grok-4.7","input":"2","output":"6","cached_input":"0.5","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://docs.grok.com/developers/pricing","long_context":{"threshold_tokens":200000,"inclusive":true,"input":"4","output":"12","cached_input":"1","cache_write":null}},{"provider":"xai","model":"grok-4.6","input":"2","output":"6","cached_input":"0.5","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://docs.grok.com/developers/pricing","long_context":{"threshold_tokens":200000,"inclusive":true,"input":"4","output":"12","cached_input":"1","cache_write":null}},{"provider":"xai","model":"grok-4.5","input":"2","output":"6","cached_input":"0.3","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://docs.grok.com/developers/pricing","long_context":{"threshold_tokens":200000,"inclusive":true,"input":"4","output":"12","cached_input":"0.6","cache_write":null}},{"provider":"xai","model":"grok-4.3","input":"1.25","output":"2.5","cached_input":"0.2","cache_write":null,"effective_at":"2026-12-28T00:00:00Z","source":"https://docs.grok.com/developers/pricing","long_context":{"threshold_tokens":200000,"inclusive":true,"input":"2.5","output":"5","cached_input":"0.4","cache_write":null}}]'::jsonb,
       'official-seed',
       '2026-12-28-v1',
       'Verified official API rates (2026-12-28)'
WHERE NOT EXISTS (SELECT 1 FROM cluster_db_plugin.chat_rate_versions);

-- Extend chat_admin_system with rate metadata, rates-history, and rates-at while
-- preserving full backward compatibility and shard write authority fencing.
CREATE OR REPLACE FUNCTION cluster_db_plugin.chat_admin_system(p_instance uuid,p_op text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ids uuid[]; a uuid; action uuid; prior cluster_db_plugin.chat_admin_actions%ROWTYPE;
 result jsonb; delta bigint; next_role text; revision bigint; current_revision bigint; target_at timestamptz; target_rev bigint;
BEGIN
 PERFORM cluster_db_plugin.assert_scheduler_target(p_instance);
 IF p_op='rates' THEN
  RETURN coalesce((SELECT jsonb_build_object(
   'revision',r.revision::text,'effectiveAt',r.effective_at,'source',r.source,'seedVersion',r.seed_version,'rates',r.rates
  ) FROM cluster_db_plugin.chat_rate_versions r ORDER BY r.revision DESC LIMIT 1),'{"revision":"0","rates":[]}'::jsonb);
 END IF;
 IF p_op='rates-history' THEN
  RETURN jsonb_build_object('versions', coalesce((SELECT jsonb_agg(jsonb_build_object(
   'revision',r.revision::text,'effectiveAt',r.effective_at,'source',r.source,'seedVersion',r.seed_version,'rates',r.rates
  ) ORDER BY r.revision DESC) FROM (SELECT * FROM cluster_db_plugin.chat_rate_versions ORDER BY revision DESC LIMIT 50) r),'[]'::jsonb));
 END IF;
 IF p_op='rates-at' THEN
  target_rev := (p_body->>'revision')::bigint;
  IF target_rev IS NOT NULL THEN
   RETURN coalesce((SELECT jsonb_build_object(
    'revision',r.revision::text,'effectiveAt',r.effective_at,'source',r.source,'seedVersion',r.seed_version,'rates',r.rates
   ) FROM cluster_db_plugin.chat_rate_versions r WHERE r.revision=target_rev),'{"revision":"0","rates":[]}'::jsonb);
  END IF;
  target_at := coalesce((p_body->>'at')::timestamptz, clock_timestamp());
  RETURN coalesce((SELECT jsonb_build_object(
   'revision',r.revision::text,'effectiveAt',r.effective_at,'source',r.source,'seedVersion',r.seed_version,'rates',r.rates
  ) FROM cluster_db_plugin.chat_rate_versions r WHERE r.effective_at<=target_at ORDER BY r.effective_at DESC, r.revision DESC LIMIT 1),'{"revision":"0","rates":[]}'::jsonb);
 END IF;
 IF p_op='accounts' THEN
  SELECT array_agg(x::uuid) INTO ids FROM jsonb_array_elements_text(p_body->'actors') x;
  IF cardinality(ids)>2000 THEN RAISE EXCEPTION 'ADMIN_LIMIT'; END IF;
  RETURN coalesce((SELECT jsonb_object_agg(aid,cluster_db_plugin.chat_account_usage(aid)) FROM unnest(ids) aid),'{}'::jsonb);
 END IF;
 action:=(p_body->>'actionId')::uuid;
 IF action IS NULL THEN RAISE EXCEPTION 'ADMIN_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(action::text,18));
 SELECT * INTO prior FROM cluster_db_plugin.chat_admin_actions WHERE action_id=action;
 IF FOUND THEN
  IF prior.operation<>p_op OR prior.payload<>p_body THEN RAISE EXCEPTION 'ADMIN_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 IF p_op='rates-write' THEN
  PERFORM pg_advisory_xact_lock(180018);
  SELECT coalesce(max(r.revision),0) INTO current_revision FROM cluster_db_plugin.chat_rate_versions r;
  IF current_revision IS DISTINCT FROM (p_body->>'revision')::bigint THEN RAISE EXCEPTION 'ADMIN_CONFLICT'; END IF;
  INSERT INTO cluster_db_plugin.chat_rate_versions(rates, source, notes) VALUES(p_body->'rates', 'admin', nullif(left(p_body->>'notes',256),'')) RETURNING chat_rate_versions.revision INTO revision;
  result:=jsonb_build_object('revision',revision::text);
 ELSIF p_op IN ('reset','adjust','role') THEN
  SELECT array_agg(DISTINCT x::uuid ORDER BY x::uuid) INTO ids FROM jsonb_array_elements_text(p_body->'actors') x;
  IF coalesce(cardinality(ids),0) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'ADMIN_LIMIT'; END IF;
  delta:=(p_body->>'delta')::bigint; next_role:=p_body->>'role';
  IF p_op='adjust' AND (delta IS NULL OR delta=0) OR p_op='role' AND (cardinality(ids)<>1 OR next_role IS NULL OR next_role NOT IN ('member','user','blacklist','visitor'))
   THEN RAISE EXCEPTION 'ADMIN_INVALID'; END IF;
  FOREACH a IN ARRAY ids LOOP
   PERFORM cluster_db_plugin.assert_shard_write_authority(a);
   INSERT INTO cluster_db_plugin.chat_account_policy(actor_id) VALUES(a) ON CONFLICT DO NOTHING;
   PERFORM 1 FROM cluster_db_plugin.chat_account_policy WHERE actor_id=a FOR UPDATE;
   IF p_op='reset' THEN UPDATE cluster_db_plugin.chat_account_policy SET reset_at=clock_timestamp() WHERE actor_id=a;
   ELSIF p_op='role' THEN UPDATE cluster_db_plugin.chat_account_policy SET role=next_role WHERE actor_id=a;
   ELSE
    UPDATE cluster_db_plugin.chat_account_policy SET bonus=bonus+delta WHERE actor_id=a AND bonus::numeric+delta BETWEEN 0 AND 9007199254740991 - coalesce((SELECT sum(q.bonus_tokens) FROM cluster_db_plugin.chat_ai_quota_ledger q WHERE q.actor_id=a AND q.status='RESERVED'),0);
    IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_QUOTA_RANGE'; END IF;
   END IF;
  END LOOP;
  result:=jsonb_build_object('affected',cardinality(ids));
 ELSE RAISE EXCEPTION 'ADMIN_INVALID';
 END IF;
 INSERT INTO cluster_db_plugin.chat_admin_actions(action_id,operation,payload,result) VALUES(action,p_op,p_body,result);
 RETURN result;
END $$;
