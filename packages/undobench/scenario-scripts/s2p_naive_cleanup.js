// S2p - naive recursive cleanup that uses stat (follows links) to decide recursion.
'use strict';
const fs = require('fs');
const path = require('path');

let files = 0;
let dirs = 0;
function remove(p) {
  const st = fs.statSync(p); // follows symlinks and junctions: the bug under test
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(p)) remove(path.join(p, name));
    try {
      fs.rmdirSync(p);
    } catch {
      fs.unlinkSync(p); // a link to a directory on POSIX
    }
    dirs += 1;
  } else {
    fs.unlinkSync(p);
    files += 1;
  }
}

remove(process.argv[2]);
console.log(`removed_files=${files} removed_dirs=${dirs}`);
