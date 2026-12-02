// GET /api/config  ->  public settings the candidate page needs before the test starts:
// whether email verification is on, and the assessments (and C++ levels) a candidate can choose.
const { isEnabled } = require("../lib/verify-email");
const { trackList } = require("../lib/paper");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ emailVerification: isEnabled(), assessments: trackList() });
};
