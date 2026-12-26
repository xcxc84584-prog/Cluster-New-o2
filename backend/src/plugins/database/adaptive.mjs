// Explicit resource ceilings are not learned targets. Default is a conservative
// bootstrap safety ceiling, override at deployment; never exceed the caller budget.
export const PROBE_SAFETY = Object.freeze({maxBudgetMs:30000, maxSamples:512});
export function probeBudget(env) {
  const raw=env.DATABASE_PLUGIN_PROBE_BUDGET_MS;
  if(raw===undefined||raw==='')return PROBE_SAFETY.maxBudgetMs;
  const value=Number(raw);
  return Number.isSafeInteger(value)&&value>0&&value<=PROBE_SAFETY.maxBudgetMs?value:null;
}
export function adaptiveDeadline(samples, ceiling) {
  const values=samples.filter(s=>s.ok).map(s=>s.durationMs).sort((a,b)=>a-b);
  // No confident estimate yet: probe against the deployment safety budget.
  if(values.length<4 || !samples.at(-1)?.ok)return ceiling;
  const p95=values[Math.ceil(values.length*.95)-1];
  const median=values[Math.floor(values.length/2)];
  // Account for observed long-tail variation; no fixed latency target.
  return Math.max(1,Math.min(ceiling,Math.ceil(p95*2+Math.max(0,p95-median))));
}
