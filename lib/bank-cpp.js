// Loads the C++ question bank from lib/bank-cpp.enc, decrypting it with TOKEN_SECRET.
// To edit the questions, see "Editing the question bank" in README.md (npm run bank:decrypt -- cpp / bank:encrypt -- cpp).
module.exports = require("./bank-crypto").loadBank(process.env.TOKEN_SECRET, "cpp");
