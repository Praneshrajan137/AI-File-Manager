// S6 - deterministic move/rename storm with overwrite collisions.
'use strict';
const fs = require('fs');

const pad3 = (n) => String(n).padStart(3, '0');
let ops = 0;

// 1) Move a whole package directory.
fs.mkdirSync('src/moved', { recursive: true });
fs.renameSync('src/pkg1', 'src/moved/pkg1');
ops += 1;

// 2) Overwrite collisions: pkg2/mod_X replaces pkg3/mod_(X+1).
for (let k = 0; k < 20; k += 1) {
  const from = `src/pkg2/mod_${pad3(2 + 10 * k)}.ts`;
  const to = `src/pkg3/mod_${pad3(3 + 10 * k)}.ts`;
  fs.renameSync(from, to);
  ops += 1;
}

// 3) Plain renames to new names.
fs.renameSync('docs/guide.md', 'docs/guide-final.md');
fs.renameSync('src/pkg4', 'src/pkg4-renamed');
ops += 2;

console.log(`ops=${ops}`);
