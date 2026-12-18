// Pure configuration composition, not a permission decision.
import {OPERATIONS,normalizePolicy} from './index.mjs';
const levels=['-','Q','A'];
export function inheritPolicy(parent, overrides={}){
  const p=normalizePolicy(parent);
  if(!overrides||typeof overrides!=='object'||Array.isArray(overrides)||
     Object.entries(overrides).some(([k,v])=>!OPERATIONS.includes(k)||!levels.includes(v)))
    throw new TypeError('INVALID_PERMISSION_OVERRIDE');
  return normalizePolicy(Object.fromEntries(OPERATIONS.map(op=>[op,Object.hasOwn(overrides,op)
    ?levels[Math.min(levels.indexOf(p[op]),levels.indexOf(overrides[op]))]:p[op]])));
}
