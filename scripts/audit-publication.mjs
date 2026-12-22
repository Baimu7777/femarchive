import { auditPublication } from './lib/publication-audit.mjs';

import { privateForumHosts } from '../publishing/lib/receiver.mjs';

// Read-only by default. Only the explicit cache and offline review modes write.
// No .env loading, network or callbacks. Private values stay in memory.
const invalid = () => ({ checked: 0, findings: [{ rule: 'INVALID_INPUT', path: '.' }], complete: false });
async function main(args) {
  const options = {}, keys = { '--directory': 'directory', '--git': 'git', '--forbidden-file': 'forbiddenFile', '--reviewed-images': 'reviewedImages' };
  let large = false, deployment = false, libraryHosts = false;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--record-images') {
      if (options.recordImages) return invalid();
      options.recordImages = true;
      continue;
    }
    if (flag === '--incremental') {
      if (options.incremental) return invalid();
      options.incremental = true;
      continue;
    }
    if (flag === '--library-hosts') {
      if (libraryHosts) return invalid();
      libraryHosts = true;
      continue;
    }
    if (flag === '--deployment') {
      if (deployment) return invalid();
      deployment = true;
      continue;
    }
    if (flag === '--large-repository') {
      if (large) return invalid();
      large = true;
      continue;
    }
    const key = Object.hasOwn(keys, flag) ? keys[flag] : undefined, value = args[++index];
    if (!key || !value || value.startsWith('--') || options[key] !== undefined) return invalid();
    options[key] = value;
  }
  if ((libraryHosts || options.incremental) && !deployment) return invalid();
  if (options.recordImages && (!deployment || !libraryHosts || options.incremental)) return invalid();
  if (options.reviewedImages !== undefined &&
      (!options.incremental || !libraryHosts || !/^[a-f0-9]{64}$/.test(options.reviewedImages))) return invalid();
  if (deployment) {
    if (!options.directory || options.git || options.forbiddenFile) return invalid();
    const origins = process.env.WEBSITE_PUBLISHING_FORUM_ORIGINS?.split(',').map(value => value.trim());
    const publicOrigin = process.env.WEBSITE_PUBLIC_ORIGIN || ('https://' + (process.env.VERCEL_PROJECT_PRODUCTION_URL || 'example.com'));
    // Use the public site policy only when no private setting was supplied.
    // Reject malformed configuration. When present, apply both protections.
    options.libraryHosts = libraryHosts;
    if (origins === undefined && libraryHosts) {
      options.forbiddenValues = [];
    } else {
      const hosts = privateForumHosts(origins, { publicOrigin });
      if (!hosts?.length) return invalid();
      options.forbiddenValues = hosts;
    }
  }
  if (large) options.limits = {
    maxFileBytes: 64 * 1024 * 1024,
    maxTotalBytes: 3 * 1024 * 1024 * 1024,
    maxGitOutputBytes: 80 * 1024 * 1024,
    maxDecodeViews: 4096,
    maxDecodeQueue: 16384,
    maxDecodeCharsMultiplier: 128,
    maxFindings: 20000,
    gitTimeoutMs: 30000,
  };
  const result = await auditPublication(options);
  if (deployment && !result.checked) return invalid();
  return result;
}
let result;
try { result = await main(process.argv.slice(2)); }
catch { result = { checked: 0, findings: [{ rule: 'AUDIT_FAILED', path: '.' }], complete: false }; }
process.stdout.write(JSON.stringify(result) + '\n');
process.exitCode = result.complete && result.findings.length === 0 ? 0 : 1;
