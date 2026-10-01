// Split a migration file into statements, keeping dollar-quoted function
// bodies intact. Line comments are left in place for the database.

export function splitSql(sql) {
  const statements = [];
  let current = "";
  let dollar = null;

  for (let i = 0; i < sql.length; i++) {
    if (dollar) {
      if (sql.startsWith(dollar, i)) {
        current += dollar;
        i += dollar.length - 1;
        dollar = null;
        continue;
      }
      current += sql[i];
      continue;
    }

    if (sql[i] === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      if (end === -1) break;
      i = end;
      continue;
    }

    if (sql[i] === "$") {
      const match = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(i));
      if (match) {
        dollar = match[0];
        current += dollar;
        i += dollar.length - 1;
        continue;
      }
    }

    if (sql[i] === ";") {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      continue;
    }

    current += sql[i];
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}
