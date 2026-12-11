#!/usr/bin/env node
'use strict';

// Generates the shipped 60-tag negotiation ledger fixture:
//   node scripts/gen-tags.js [outputPath]
// Default output: data/negotiation-tags.json relative to the repository root.
// The builder is deterministic (fixed PRNG seed), so the committed JSON is
// byte-stable and src/settlement/audit.js verifies the shipped file matches.

const fs = require('fs');
const path = require('path');
const { buildNegotiationTags, TAG_COUNT } = require('../src/settlement/tags');

const outArg = process.argv[2];
const outPath = outArg
  ? path.resolve(process.cwd(), outArg)
  : path.join(__dirname, '..', 'data', 'negotiation-tags.json');

const tags = buildNegotiationTags();
if (tags.length !== TAG_COUNT) {
  throw new Error(`expected ${TAG_COUNT} tags, got ${tags.length}`);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
// Bare array of 60 tag objects: both the Node audit and the browser panel
// fetch this file and iterate it directly.
fs.writeFileSync(outPath, `${JSON.stringify(tags, null, 2)}\n`, 'utf8');
console.log(`wrote ${tags.length} negotiation tags -> ${outPath}`);
