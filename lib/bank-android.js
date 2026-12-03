// Loads the Android/Kotlin Embedded Developer question bank from lib/bank-android.enc, decrypting it with TOKEN_SECRET.
// To edit the questions, see "Editing the question bank" in README.md (npm run bank:decrypt -- android / bank:encrypt -- android).
module.exports = require("./bank-crypto").loadBank(process.env.TOKEN_SECRET, "android");
