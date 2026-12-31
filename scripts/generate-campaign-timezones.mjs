// Regenerate the conservative single-zone country table from IANA tzdb zone.tab.
// Usage: node scripts/generate-campaign-timezones.mjs [zone.tab] [tzdata.zi]
import { readFileSync, writeFileSync } from 'node:fs';

const zonePath = process.argv[2] ?? '/usr/share/zoneinfo/zone.tab';
const versionPath = process.argv[3] ?? '/usr/share/zoneinfo/tzdata.zi';
const version = /^# version ([0-9]{4}[a-z])$/m.exec(readFileSync(versionPath, 'utf8'))?.[1];
if (!version) throw new Error('IANA tzdb version is missing');
const countries = new Map();
for (const line of readFileSync(zonePath, 'utf8').split(/\r?\n/)) {
  if (!line || line.startsWith('#')) continue;
  const [country, , zone] = line.split('\t');
  if (!/^[A-Z]{2}$/.test(country) || !/^[A-Za-z0-9_+/-]+$/.test(zone ?? '')) throw new Error('Invalid zone.tab row');
  const entries = countries.get(country) ?? [];
  entries.push(zone);
  countries.set(country, entries);
}
const rows = [...countries].filter(([, zones]) => zones.length === 1).sort(([a], [b]) => a.localeCompare(b, 'en'));
if (rows.length < 50) throw new Error('zone.tab is incomplete');
const output = [
  `// IANA tzdb ${version} zone.tab, generated from the public-domain country/zone table.`,
  '// Countries with multiple listed zones remain unknown rather than guessing.',
  'export const singleZoneCountries: Readonly<Record<string, string>> = {',
  ...rows.map(([country, zones]) => `  ${country}: '${zones[0]}',`),
  '};',
  '',
].join('\n');
writeFileSync('src/campaigns/single-zone-countries.ts', output);
