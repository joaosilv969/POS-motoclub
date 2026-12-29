const bcrypt = require("bcryptjs");

// Passwords that scripts/init-db.js gives to the first accounts.
const DEFAULT_PASSWORDS = ["admin123", "funcionario123"];

// Keeps the list of active users still on an installation password, to warn administrators.
function createDefaultPasswordCheck({ pool }) {
  let users = [];

  async function refresh() {
    const [rows] = await pool.execute("SELECT id, name, password_hash FROM users WHERE active = 1");
    const found = [];
    for (const row of rows) {
      for (const password of DEFAULT_PASSWORDS) {
        if (await bcrypt.compare(password, row.password_hash)) {
          found.push({ id: row.id, name: row.name });
          break;
        }
      }
    }
    users = found;
  }

  return {
    list: () => users,
    refresh: () => refresh().catch((error) => console.error("Erro ao verificar passwords predefinidas:", error)),
  };
}

module.exports = { createDefaultPasswordCheck };
