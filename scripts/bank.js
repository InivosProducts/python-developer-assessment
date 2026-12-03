#!/usr/bin/env node
// Question bank tool. Needs the same TOKEN_SECRET as the deployment.
// Each command takes an optional bank name: python (default), cpp or android.
//   TOKEN_SECRET=… npm run bank:decrypt [-- cpp|android]   lib/bank[-cpp|-android].enc -> lib/bank[-cpp|-android].source.js (plaintext, gitignored)
//   TOKEN_SECRET=… npm run bank:encrypt [-- cpp|android]   lib/bank[-cpp|-android].source.js -> lib/bank[-cpp|-android].enc (then delete the plaintext)
//   TOKEN_SECRET=… npm run bank:check              confirms every bank decrypts and is valid (or pass a bank name)
//   TOKEN_SECRET=… node scripts/bank.js rekey NEW_SECRET   re-encrypts every bank for a new TOKEN_SECRET
//   TOKEN_SECRET=… node scripts/bank.js migrate   one-time switch: encrypts the plaintext lib/bank.js into
//                                                 lib/bank.enc and replaces lib/bank.js with the loader
const fs = require("fs");
const path = require("path");
const { encrypt, decrypt, load, BANKS } = require("../lib/bank-crypto");
const { makePaper, LEVELS, TRACKS } = require("../lib/paper");

const secret = process.env.TOKEN_SECRET;
const args = process.argv.slice(2);
const cmd = args[0];
const force = args.includes("--force");
const named = args.slice(1).filter((a) => BANKS[a]);
const track = named[0] || "python";
const rel = (p) => path.relative(path.join(__dirname, ".."), p);

const LOADER = `// Loads the question bank from lib/bank.enc, decrypting it with TOKEN_SECRET.
// To edit the questions, see "Editing the question bank" in README.md (npm run bank:decrypt / bank:encrypt).
module.exports = require("./bank-crypto").loadBank();
`;

function validate(src, name) {
  const bank = load(src);
  const { MODULES, BANK } = bank;
  if (!Array.isArray(MODULES) || !Array.isArray(BANK)) throw new Error("bank must export MODULES and BANK arrays");
  MODULES.forEach((mod, m) => {
    const mcq = BANK.filter((q) => q.m === m && q.type === "mcq").length;
    const text = BANK.filter((q) => q.m === m && q.type === "text").length;
    if (mcq < 3 || text < 1) throw new Error(`module "${mod}" needs at least 3 MCQ and 1 free-text question (has ${mcq}/${text})`);
  });
  BANK.forEach((q, i) => {
    if (!(q.m >= 0 && q.m < MODULES.length)) throw new Error(`question #${i} has an unknown module ${q.m}`);
    if (q.type === "mcq" && !(Array.isArray(q.options) && q.options[q.a] !== undefined)) throw new Error(`question #${i} needs options and a valid answer index`);
    if (q.type === "text" && !(Array.isArray(q.keys) && q.keys.length && q.model)) throw new Error(`question #${i} needs keys and a model answer`);
  });
  if (TRACKS[name] && TRACKS[name].levels) {
    BANK.forEach((q, i) => {
      if (![...LEVELS, "expert"].includes(q.lv)) throw new Error(`question #${i} needs lv: ${[...LEVELS, "expert"].join(" | ")}`);
    });
    // Every level must be able to produce papers (the builder throws if the bank can't satisfy the mix).
    LEVELS.forEach((lv) => { for (let s = 1; s <= 200; s++) makePaper(bank, s, lv); });
  }
  return BANK;
}

try {
  const b = BANKS[track];
  if (cmd === "decrypt") {
    if (fs.existsSync(b.source) && !force) throw new Error(`${rel(b.source)} already exists; pass --force to overwrite it`);
    fs.writeFileSync(b.source, decrypt(fs.readFileSync(b.enc, "utf8"), secret));
    console.log(`Wrote ${rel(b.source)} (plaintext, gitignored). Edit it, then run: npm run bank:encrypt${track === "python" ? "" : " -- " + track}`);
  } else if (cmd === "encrypt") {
    const src = fs.readFileSync(b.source, "utf8");
    const bank = validate(src, track);
    fs.writeFileSync(b.enc, encrypt(src, secret));
    decrypt(fs.readFileSync(b.enc, "utf8"), secret); // round-trip check
    console.log(`Encrypted ${bank.length} questions into ${rel(b.enc)}. Delete ${rel(b.source)} when you're done.`);
  } else if (cmd === "check") {
    for (const t of named.length ? named : Object.keys(BANKS)) {
      const bank = validate(decrypt(fs.readFileSync(BANKS[t].enc, "utf8"), secret), t);
      console.log(`${rel(BANKS[t].enc)} OK: ${bank.length} questions.`);
    }
  } else if (cmd === "rekey") {
    const next = args[1];
    if (!next || BANKS[next]) throw new Error("usage: TOKEN_SECRET=old node scripts/bank.js rekey NEW_SECRET");
    const plain = Object.entries(BANKS).map(([t, x]) => [x.enc, decrypt(fs.readFileSync(x.enc, "utf8"), secret)]); // all or nothing
    plain.forEach(([enc, src]) => fs.writeFileSync(enc, encrypt(src, next)));
    console.log(`Re-encrypted ${plain.map(([enc]) => rel(enc)).join(", ")} for the new TOKEN_SECRET.`);
  } else if (cmd === "migrate") {
    const bankJs = path.join(__dirname, "../lib/bank.js");
    const src = fs.readFileSync(bankJs, "utf8");
    if (src.includes("loadBank")) throw new Error("lib/bank.js is already the encrypted-bank loader");
    const bank = validate(src, "python");
    fs.writeFileSync(BANKS.python.enc, encrypt(src, secret));
    decrypt(fs.readFileSync(BANKS.python.enc, "utf8"), secret);
    fs.writeFileSync(bankJs, LOADER);
    console.log(`Encrypted ${bank.length} questions into lib/bank.enc and replaced lib/bank.js with the loader.`);
  } else {
    console.log("usage: node scripts/bank.js decrypt [python|cpp|android] [--force] | encrypt [python|cpp|android] | check [python|cpp|android] | rekey NEW_SECRET | migrate");
    process.exitCode = 2;
  }
} catch (e) {
  console.error("Error: " + e.message);
  process.exitCode = 1;
}
