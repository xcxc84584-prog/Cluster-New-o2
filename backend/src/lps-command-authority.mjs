// Deployment-owned admission definitions for the cloud relay. The browser's
// registered command and permissions remain a separate, narrower gate.
import {LPS_POLICY} from './core/main-core.mjs';
import {isUuid,lpsError} from '../../modules/lps/contracts.mjs';
import {resolveLpsExecutionPlan,validateLpsRootSpec} from '../../modules/lps/registry.mjs';

const cache = new WeakMap();

function definitions(env) {
 if (cache.has(env)) return cache.get(env);
 if (env.LPS_RELAY_COMMANDS_JSON === undefined) throw lpsError('LPS_AUTHORITY_UNCONFIGURED');
 const fail = () => lpsError('LPS_AUTHORITY_CONFIGURATION');
 let rows;
 try {
  const text = env.LPS_RELAY_COMMANDS_JSON;
  if (typeof text !== 'string' || text.length > 128 * 1024) throw fail();
  rows = JSON.parse(text);
 } catch { throw fail(); }
 if (!Array.isArray(rows) || rows.length > LPS_POLICY.maxCommandsPerActor) throw fail();
 const entries = new Map();
 try {
  for (const row of rows) {
   if (!row || !isUuid(row.actorId) || !isUuid(row.deviceId) ||
       !Number.isSafeInteger(row.revision) || row.revision < 1 || row.revision > 2147483647 ||
       !['AUTO','QUERY','DENY'].includes(row.permission) || typeof row.nonIdempotent !== 'boolean') throw fail();
   const definition = validateLpsRootSpec(row.definition);
   const key = JSON.stringify([row.actorId.toLowerCase(),row.deviceId.toLowerCase(),definition.id]);
   if (entries.has(key) || !definition.executable) throw fail();
   entries.set(key,{...definition,revision:row.revision,permission:row.permission,nonIdempotent:row.nonIdempotent});
  }
 } catch { throw fail(); }
 cache.set(env,entries);
 return entries;
}

export function resolveTrustedRelayPlan(spec,input,{allowQuery=false}={}) {
 if (!spec || spec.permission === 'DENY') throw lpsError('LPS_COMMAND_DENIED');
 if (spec.permission === 'QUERY' && !allowQuery) throw lpsError('LPS_PERMISSION_REQUIRED');
 if (input.command_revision !== spec.revision) throw lpsError('LPS_COMMAND_VERSION_MISMATCH');
 const plan = resolveLpsExecutionPlan(spec,input.args,{expectedRevision:input.command_revision,workingDirectory:spec.allowed_working_directories?.length?input.working_directory:null});
 // Prior browsers can send a precomputed plan. It is accepted only as an
 // expectation, never as an input to the trusted executable plan.
 for (const key of ['executable','argv','working_directory','timeout_sec','execution_kind']) {
  if (Object.hasOwn(input,key) && JSON.stringify(input[key]) !== JSON.stringify(plan[key]))
   throw lpsError('LPS_PLAN_MISMATCH');
 }
 if (Object.hasOwn(input,'non_idempotent') && input.non_idempotent !== spec.nonIdempotent)
  throw lpsError('LPS_PLAN_MISMATCH');
 return {...plan,non_idempotent:spec.nonIdempotent};
}

export function relayCommandPlan(env,actorId,deviceId,commandId,input) {
 const commands=definitions(env);
 const spec=commands.get(JSON.stringify([actorId.toLowerCase(),deviceId.toLowerCase(),commandId]));
 return resolveTrustedRelayPlan(spec,input);
}

export function relayAuthorityStatus(env) {
 try { return definitions(env).size ? 'CONFIGURED' : 'UNCONFIGURED'; }
 catch (err) { return err?.code === 'LPS_AUTHORITY_UNCONFIGURED' ? 'UNCONFIGURED' : 'INVALID'; }
}
