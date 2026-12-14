// ACS Meteor receive page visibility only. Keep orbital catalog and historical data intact.
const HIDDEN_METEOR_IDS = new Set(['satellite:40069', 'satellite:44387']);

// The catalog can spell Meteor-M2-2 as "METEOR-M2 2" (NORAD 44387).
export function isHiddenMeteor(item){
  if(!item || typeof item !== 'object') return false;
  const id=String(item.id||item.object_id||'').trim().toLowerCase();
  if(HIDDEN_METEOR_IDS.has(id)) return true;
  const name=String(item.name||'').trim()
    .replace(/[‐‑‒–—−]/g,'-')
    .replace(/\s+/g,' ');
  return /^METEOR\s*-?\s*M\s*-?\s*2(?:[\s-]*2)?$/i.test(name);
}
