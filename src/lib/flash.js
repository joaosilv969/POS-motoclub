const { isLiveCheck } = require("./live-updates");

function flash(req, type, message) {
  // Background checks are not user actions: they must not leave messages behind.
  if (isLiveCheck(req)) {
    return;
  }
  req.session.flash = { type, message };
}

module.exports = flash;
