// Prints the gzipped size of the production JS + CSS and fails above the 60 KB budget.
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const BUDGET = 60 * 1024;
const dir = new URL("../dist/assets/", import.meta.url).pathname;
let total = 0;
for (const name of readdirSync(dir).filter((f) => /\.(js|css)$/.test(f))) {
  const bytes = gzipSync(readFileSync(join(dir, name)), { level: 9 }).length;
  total += bytes;
  console.log(`  ${name}: ${(bytes / 1024).toFixed(2)} KB gzipped`);
}
console.log(`bundle (JS + CSS) gzipped: ${(total / 1024).toFixed(2)} KB of ${BUDGET / 1024} KB`);
if (total > BUDGET) {
  console.error("bundle is over budget");
  process.exit(1);
}
