#!/usr/bin/env node
// Drops every table in the test database (default: LingCraft-OA-test) so Seam A / Seam B
// always start from an empty schema. Refuses to touch any database that is not a clearly-test
// database: either a *-test suffix, or a per-ticket isolated test DB (lingcraft-oa-v<N>-t<NN>)
// used by parallel implementation waves. Production/dev databases match neither and are refused.
import mysql from 'mysql2/promise';

const host = process.env.MYSQL_HOST || '127.0.0.1';
const port = Number(process.env.MYSQL_PORT || 3306);
const user = process.env.MYSQL_USER || 'root';
const password = process.env.MYSQL_PASSWORD || '123456';
const database = process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-test';

const isTestDatabase = /-test$/i.test(database) || /^lingcraft-oa-v\d+-t\d+$/i.test(database);
if (!isTestDatabase) {
  throw new Error(`[reset-test-db] refusing to reset non-test database "${database}"`);
}

const connection = await mysql.createConnection({ host, port, user, password });
try {
  await connection.query(
    `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  await connection.query(`USE \`${database}\``);
  const [rows] = await connection.query('SHOW TABLES');
  const tables = rows.map((row) => String(Object.values(row)[0]));
  for (const table of tables) {
    await connection.query(`DROP TABLE IF EXISTS \`${table.replace(/`/g, '``')}\``);
  }
  console.log(`[reset-test-db] reset database "${database}" (${tables.length} table(s) dropped)`);
} finally {
  await connection.end();
}
