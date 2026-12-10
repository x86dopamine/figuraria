import pg from 'pg'
import type { PoolClient } from 'pg'

export const pool = new pg.Pool({
  connectionString:process.env.DATABASE_URL,
  max:12, connectionTimeoutMillis:8000, application_name:'figuraria'
})
pool.on('error', () => console.error('Conexão PostgreSQL interrompida.'))

export async function transaction<T>(fn:(client:PoolClient)=>Promise<T>):Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}
