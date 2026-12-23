import { expect, it } from 'vitest';
import { SqliteDatabase } from '../../../packages/persistence-sqlite/src/sqlite';

it('scans a table into the same rows as an ordinary read, on a statement both share', () => {
  const db = new SqliteDatabase(':memory:');
  try {
    db.exec("CREATE TABLE rows (id TEXT, size REAL, note TEXT); INSERT INTO rows VALUES ('a', 1.5, NULL), ('b', -2, 'x'), ('c', 0, '')");
    const statement = db.prepare('SELECT id, size AS width, note FROM rows WHERE size > ? ORDER BY id');
    const rows = [{ id: 'a', width: 1.5, note: null }, { id: 'c', width: 0, note: '' }];
    expect(statement.scan(-1)).toStrictEqual(rows);
    expect(statement.all(-1)).toStrictEqual(rows);
    expect(statement.scan(5)).toEqual([]);
    expect(() => statement.scan(-1, 'too many')).toThrow();
    expect(statement.get(-1)).toStrictEqual(rows[0]);
  } finally {
    db.close();
  }
});
