// Test-only adapter. A caller-provided snapshot is not evidence that a live source was fully enumerated.
import { serialize, deserialize } from 'node:v8';
const TYPES=['pre-key','session','sender-key','sender-key-memory','app-state-sync-key','app-state-sync-version','lid-mapping','device-list','tctoken','identity-key','message-secret'];
export function syntheticImportEnumerator(snapshot) {
 if (!snapshot || typeof snapshot !== 'object' || Object.keys(snapshot).length !== TYPES.length || TYPES.some(type => !Object.hasOwn(snapshot,type))) throw new Error('All synthetic categories must be explicit');
 const data=new Map();
 for(const type of TYPES){
  const rows=snapshot[type];if(!Array.isArray(rows)||rows.length>1000)throw new Error('Invalid synthetic category');
  const seen=new Set();
  for(const entry of rows){if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||!entry[0]||entry[1]==null||seen.has(entry[0]))throw new Error('Invalid synthetic record');seen.add(entry[0]);}
  data.set(type,deserialize(serialize(rows)));
 }
 return { async *list(type){if(!data.has(type))throw new Error('Unknown synthetic category');for(const entry of data.get(type))yield deserialize(serialize(entry));} };
}
export const syntheticKeyTypes=Object.freeze([...TYPES]);
