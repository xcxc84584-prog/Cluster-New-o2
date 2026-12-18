/* SQL-only storage boundary shared by auth return branches. Role is append-only. */
export const claimAuthRun = placeholder =>
  `INSERT INTO cluster_o2_log.auth_runs(chain_run_id) VALUES(${placeholder}::uuid)
   ON CONFLICT DO NOTHING RETURNING chain_run_id`;

export const insertAuthEvents = (placeholder,source,actor) =>
  `INSERT INTO cluster_o2_log.events(event_id,occurred_at,envelope)
   SELECT (raw->>'event_id')::uuid,(raw->>'timestamp_utc')::timestamptz,
          raw || jsonb_build_object('actor_id',${actor})
   FROM ${source} CROSS JOIN jsonb_array_elements(${placeholder}::jsonb) AS payload(raw)`;
