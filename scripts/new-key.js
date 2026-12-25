'use strict';
// Usage: node scripts/new-key.js anna
// Prints a random staff key and the entry for JA_STAFF_KEYS. The entry holds only the hash.
const { randomBytes, createHash } = require('node:crypto');
const name = process.argv[2] || '';
if (!/^[a-z]{1,30}$/.test(name)) { console.error('Give a name: 1 to 30 letters from a to z'); process.exit(1); }
const key = randomBytes(24).toString('hex');
console.log(`Key for ${name}, give it to them once: ${key}`);
console.log(`Entry for JA_STAFF_KEYS: ${name}:${createHash('sha256').update(key).digest('hex')}`);
