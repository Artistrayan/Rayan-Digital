import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const entryPath = require.resolve('iconv-lite');
const packagePath = resolve(dirname(entryPath), '../package.json');
const metadata = JSON.parse(readFileSync(packagePath, 'utf8'));

if (metadata.name !== 'iconv-lite') {
  throw new Error(`Unexpected iconv-lite package resolution: ${packagePath}`);
}

if (metadata.browser && typeof metadata.browser === 'object') {
  // iconv-lite marks its Node stream adapters as unavailable in browser
  // bundles. Wrangler's Workers resolver selects this mapping even though
  // the Worker has Node.js stream compatibility enabled, producing
  // require_streams(...) is not a function at runtime.
  delete metadata.browser['./lib/streams'];
  delete metadata.browser['./lib/extend-node'];
  delete metadata.browser.stream;

  if (Object.keys(metadata.browser).length === 0) {
    delete metadata.browser;
  }

  writeFileSync(packagePath, `${JSON.stringify(metadata, null, 2)}\n`);
  process.stdout.write('Patched iconv-lite browser stream mappings for Cloudflare Workers.\n');
} else {
  process.stdout.write('iconv-lite has no incompatible browser stream mappings; no patch needed.\n');
}
