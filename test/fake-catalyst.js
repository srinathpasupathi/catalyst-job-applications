'use strict';
// Stand-in for Data Store and Stratus below the real SDK. Not proof of how the service behaves.
const ok = (data) => ({ body: { status: 'success', data } });
const no = (status, error_code) => ({ status, body: { status: 'failure', data: { error_code, message: error_code } } });

// schema: { Table: { column: { type, max, unique, optional } } }
function createFake(schema) {
  const rows = Object.fromEntries(Object.keys(schema).map((t) => [t, []]));
  const objects = new Map();
  const fake = { rows, objects, hook: () => undefined };
  let next = 1000;
  const column = (table, name) => { if (name !== 'ROWID' && !schema[table]?.[name]) throw new Error(`No column ${name} in ${table}`); return name; };
  const plain = (v) => String(v).normalize('NFC').toLowerCase();
  const test = (table, row, part) => {
    let m;
    if ((m = /^(\w+) = '([^']*)'$/.exec(part))) return plain(row[column(table, m[1])] ?? '') === plain(m[2]);
    if ((m = /^(\w+) LIKE '\*([^']*)\*'$/.exec(part))) return plain(row[column(table, m[1])] ?? '').includes(plain(m[2]));
    if ((m = /^(\w+) IN \(([^)]*)\)$/.exec(part))) return m[2].slice(1, -1).split("','").includes(row[column(table, m[1])]);
    if ((m = /^(\w+) (<|>|>=|=) (\d+)$/.exec(part))) {
      const [a, b] = [BigInt(row[column(table, m[1])]), BigInt(m[3])];
      return { '<': a < b, '>': a > b, '>=': a >= b, '=': a === b }[m[2]];
    }
    throw new Error(`The fake cannot run: ${part}`);
  };
  const filter = (table, where) => {
    const parts = where ? where.split(' AND ') : [];
    if (parts.length > 5) throw new Error('More than five conditions');
    return rows[table].filter((r) => parts.every((p) => test(table, r, p)));
  };
  function query(sql) {
    let m = /^UPDATE (\w+) SET (\w+) = '(\w+)' WHERE (.+)$/.exec(sql);
    if (m) return filter(m[1], m[4]).slice(0, 300).map((r) => ({ [m[1]]: { ...Object.assign(r, { [column(m[1], m[2])]: m[3] }) } }));
    if ((m = /^DELETE FROM (\w+) WHERE (.+)$/.exec(sql))) {
      const gone = filter(m[1], m[2]).slice(0, 300);
      rows[m[1]] = rows[m[1]].filter((r) => !gone.includes(r));
      return [{ [m[1]]: { DELETED_ROWS_COUNT: String(gone.length) } }];
    }
    m = /^SELECT (\*|[\w, ]+) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (\w+) (ASC|DESC)(?:, ROWID (?:ASC|DESC))?)? LIMIT (?:(\d+),)?(\d+)$/.exec(sql);
    if (!m || Number(m[7]) > 300 || m[6] === '0') throw new Error(`The fake cannot run: ${sql}`);
    const [, wanted, table, where, order, direction, from = '1', count] = m;
    const found = filter(table, where);
    const compare = (a, b) => (order === 'ROWID' || ['BigInt', 'Int'].includes(schema[table][column(table, order)].type)
      ? Number(BigInt(a[order]) - BigInt(b[order])) : a[order].localeCompare(b[order])) || Number(BigInt(a.ROWID) - BigInt(b.ROWID));
    if (order) found.sort((a, b) => compare(a, b) * (direction === 'DESC' ? -1 : 1));
    const names = wanted === '*' ? ['ROWID', ...Object.keys(schema[table])] : wanted.split(', ').map((c) => column(table, c));
    return found.slice(from - 1, from - 1 + Number(count)).map((r) => ({ [table]: Object.fromEntries(names.map((c) => [c, r[c] ?? null])) }));
  }
  function check(table, row) {
    for (const [name, value] of Object.entries(row)) {
      if (name === 'ROWID') continue;
      const { type, max } = schema[table][column(table, name)];
      if (['BigInt', 'Int'].includes(type) && !/^-?\d+$/.test(String(value))) return no(400, 'INVALID_INPUT');
      if (type === 'Var Char' && String(value).length > max) throw new Error(`${table}.${name} is too long: ${String(value).length}`);
    }
    return null;
  }
  const taken = (table, row, self) => rows[table].some((r) => r !== self && Object.entries(schema[table]).some(([c, d]) => d.unique && row[c] !== undefined && r[c] === String(row[c])));
  const text = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v)]));
  function answer({ method, path, query: qs, headers, body }) {
    if (path.endsWith('/bucket/signature')) return ok({ signature: 'sig=abc', expiry_time: Date.now() + 600000 });
    // The service lists in the order of upload, like this Map.
    if (path.endsWith('/bucket/objects')) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(qs.prefix || '')).slice(0, Number(qs.max_keys || 1000));
      return ok({ contents: keys.map((key) => ({ key, size: objects.get(key).body.length })), key_count: keys.length });
    }
    if (path.endsWith('/bucket/object') && method === 'PUT') {
      const { objects: list } = JSON.parse(body);
      if (list.some((o) => !objects.has(o.key))) return no(400, 'INVALID_INPUT');
      for (const o of list) objects.delete(o.key);
      return ok(list);
    }
    if (path.endsWith('/query')) return ok(query(JSON.parse(body).query));
    const table = /\/table\/(\w+)\/row$/.exec(path)?.[1];
    if (table && method === 'POST') {
      const out = [];
      for (const row of JSON.parse(body)) {
        const wrong = check(table, row);
        if (wrong) return wrong;
        for (const [c, d] of Object.entries(schema[table])) if (!d.optional && row[c] === undefined) return no(403, 'MANDATORY_MISSING');
        if (taken(table, row)) return no(409, 'DUPLICATE_VALUE');
        const saved = { ...text(row), ROWID: String(next++) };
        rows[table].push(saved); out.push(saved);
      }
      return ok(out);
    }
    if (table && (method === 'PATCH' || method === 'PUT')) {
      return ok(JSON.parse(body).flatMap((row) => {
        const saved = rows[table].find((r) => r.ROWID === String(row.ROWID));
        if (!saved) return [];
        if (check(table, row)) throw new Error('Wrong value');
        return [Object.assign(saved, text(row))];
      }));
    }
    const key = decodeURIComponent(path).replace('/_signed', '').slice(1);
    if (method === 'PUT') { objects.set(key, { body, type: headers['content-type'] }); return { body: Buffer.alloc(0) }; }
    if (method === 'GET') return objects.has(key) ? { body: objects.get(key).body } : { status: 404, body: { code: 'key_not_found' } };
    throw new Error(`The fake does not know ${method} ${path}`);
  }
  // A hook can answer instead ({ status, body }), drop the call ({ drop: true }), or drop it after it worked ({ dropAfter: true }).
  fake.respond = (call) => {
    const instead = fake.hook(call);
    if (instead && !instead.dropAfter) return instead;
    const result = answer(call);
    return instead ? { drop: true } : result;
  };
  return fake;
}

// Reads the tables from the README, so the tests fail if the README and the code disagree.
function schemaFromReadme(readme) {
  const schema = {};
  let table;
  for (const line of readme.split('\n')) {
    const name = /^\*\*(\w+)\*\*$/.exec(line.trim());
    if (name) table = schema[name[1]] = {};
    const c = /^\| `(\w+)` \| (Var Char|Text|BigInt|Int)(?: \((\d+)\))? \| (Yes)? ?\| (Yes|No) \|$/.exec(line.trim());
    if (c && table) table[c[1]] = { type: c[2], max: Number(c[3]), unique: Boolean(c[4]), optional: c[5] === 'No' };
  }
  return schema;
}
module.exports = { createFake, schemaFromReadme };
