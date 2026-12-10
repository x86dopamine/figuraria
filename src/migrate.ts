import { readdir, readFile } from 'node:fs/promises'
import { pool, transaction } from './db.ts'

export async function migrate() {
  const directory = new URL('../db/',import.meta.url)
  const files = (await readdir(directory)).filter(f=>/^\d+.*\.sql$/.test(f)).sort()
  await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock(89470131)')
    await c.query('CREATE TABLE IF NOT EXISTS schema_versions(name text PRIMARY KEY)')
    for (const file of files) {
      if ((await c.query('SELECT 1 FROM schema_versions WHERE name=$1',[file])).rowCount) continue
      await c.query(await readFile(new URL(file,directory),'utf8'))
      await c.query('INSERT INTO schema_versions VALUES ($1)',[file])
    }
  })
}
if (import.meta.main) {
  try {await migrate(); console.log('Migrações aplicadas.')} finally {await pool.end()}
}
