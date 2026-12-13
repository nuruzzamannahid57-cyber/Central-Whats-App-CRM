/**
 * Tiny SQL builder with sequential $n placeholders.
 * Conditions are written with `?` placeholders and rewritten to $1..$n in order,
 * which keeps dynamically composed role-scope predicates safe and parameterized.
 */
export function qb() {
  const params = [];
  const conds = [];

  const api = {
    params,

    add(cond, ...values) {
      let idx = 0;
      const mapped = cond.replace(/\?/g, () => {
        if (idx >= values.length) {
          throw new Error(`sql: not enough values for placeholders in "${cond}"`);
        }
        const v = values[idx++];
        params.push(v);
        return `$${params.length}`;
      });
      if (idx !== values.length) {
        throw new Error(`sql: ${values.length - idx} unused value(s) for "${cond}"`);
      }
      conds.push(mapped);
      return api;
    },

    /** Add only when `cond` is truthy. */
    addIf(cond, sql, ...values) {
      if (cond) api.add(sql, ...values);
      return api;
    },

    get count() {
      return conds.length;
    },

    /** "WHERE a AND b" (or empty string when no conditions). */
    where(prefix = 'WHERE') {
      return conds.length ? `${prefix} ${conds.join(' AND ')}` : '';
    },

    /** Conditions only, without the WHERE keyword (for composing `AND …`). */
    text() {
      return conds.join(' AND ');
    },

    /** Push extra raw params (for LIMIT/OFFSET etc.), returning their placeholder. */
    push(...values) {
      const out = [];
      for (const v of values) {
        params.push(v);
        out.push(`$${params.length}`);
      }
      return out.length === 1 ? out[0] : out;
    },
  };

  return api;
}

/** Escape LIKE wildcards in a user-supplied search term. */
export function likePattern(term) {
  return `%${String(term).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/**
 * Shift `$n` placeholders by `offset` — used when splicing two independently
 * built WHERE clauses into a single statement.
 */
export function renumber(sql, offset) {
  if (!offset) return sql;
  return sql.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + offset}`);
}
