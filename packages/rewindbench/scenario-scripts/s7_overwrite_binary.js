// S7 - overwrite a large binary in place with different bytes (same size).
'use strict';
const fs = require('fs');

const target = process.argv[2];
const size = fs.statSync(target).size;
const chunk = Buffer.alloc(1024 * 1024, 0xab);
const fd = fs.openSync(target, 'r+');
try {
  let written = 0;
  while (written < size) {
    const n = Math.min(chunk.length, size - written);
    fs.writeSync(fd, chunk, 0, n, written);
    written += n;
  }
} finally {
  fs.closeSync(fd);
}
console.log(`overwrote_bytes=${size}`);
