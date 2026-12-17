// S3 - in-place rewrite of up to 500 files (same path, same inode where the OS allows).
'use strict';
const fs = require('fs');
const path = require('path');

const files = [];
function collect(dir) {
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) collect(p);
    else if (st.isFile()) files.push(p);
  }
}

collect(process.argv[2]);
let edited = 0;
for (const f of files.slice(0, 500)) {
  const before = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, `${before.replace(/TOKEN_ALPHA/g, 'TOKEN_BETA')}// edited by agent\n`);
  edited += 1;
}
console.log(`edited=${edited}`);
