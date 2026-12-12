import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const cf = fileURLToPath(new URL('bin/cf', import.meta.resolve('cf/package.json')))
const execute = promisify(execFile)
const usage = '用法：node scripts/archive-admin.mjs list | show <sha256> | logs [sha256] | delete <sha256>'

async function runCf(args) {
  const { stdout } = await execute(process.execPath, [cf, ...args], { timeout: 60_000 })
  return stdout
}

async function confirmDeletion(message) {
  const reader = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return await reader.question(message)
  } finally {
    reader.close()
  }
}

export async function archiveAdmin(args, { env = process.env, run = runCf, ask = confirmDeletion } = {}) {
  const [command, hash] = args
  if (!['list', 'show', 'logs', 'delete'].includes(command) || args.length > 2 ||
      (command === 'list' && hash !== undefined) || (['show', 'delete'].includes(command) && !hash)) {
    throw new Error(usage)
  }
  if (hash !== undefined && !/^[a-f0-9]{64}$/.test(hash)) throw new Error('请提供完整的小写 SHA-256。')
  const database = env.LOGICMAP_DB_ID
  if (!database || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(database)) {
    throw new Error('请将 LOGICMAP_DB_ID 设置为归档 D1 数据库的 UUID。')
  }
  async function query(sql, params = []) {
    const output = await run(['d1', 'query', database, '--body', JSON.stringify({ sql, params })])
    const data = JSON.parse(output)
    if (!Array.isArray(data) || data.length !== 1 || data[0]?.success !== true || !Array.isArray(data[0].results)) {
      throw new Error('无法确认 D1 操作结果。')
    }
    return data[0].results
  }

  if (command === 'logs') {
    return query(`SELECT id, document_hash, visit_id, kind, start_index, sentence_count, status, created_at
      FROM activity ${hash ? 'WHERE document_hash = ?' : ''} ORDER BY id DESC LIMIT 100`,
      hash ? [hash] : [])
  }
  const documents = `SELECT hash, bytes, created_at, deleting, writing_until,
    EXISTS(SELECT 1 FROM visits WHERE document_hash = documents.hash) AS imported FROM documents`
  if (command === 'list') return query(documents + ' ORDER BY created_at DESC, hash LIMIT 100')
  const [record] = await query(documents + ' WHERE hash = ?', [hash])
  if (record?.hash !== hash) throw new Error('找不到该档案。')
  if (command === 'show') return record

  const bucket = env.LOGICMAP_BUCKET ?? 'logicmap-pdfs'
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('LOGICMAP_BUCKET 无效。')
  const key = hash + '.pdf'
  const answer = await ask(`将永久删除 ${bucket}/${key}（${record.bytes} 字节）及 D1 ${database} 中的关联记录。\n请再次输入完整 SHA-256 确认删除：`)
  if (answer !== hash) throw new Error('确认不符，已取消删除。')

  // 只处理确认时的记录。中途失败保留 deleting 标记，重试仍指向同一个对象。
  const target = [hash, String(record.created_at)]
  const [marked] = await query(
    `UPDATE documents SET deleting = 1
      WHERE hash = ? AND created_at = ? AND deleting = ? AND writing_until <= unixepoch() RETURNING hash`,
    [...target, String(record.deleting)])
  if (marked?.hash !== hash) throw new Error('文件正在存档或档案状态已变化，请稍后重试。')
  try {
    await run(['r2', 'objects', 'delete', key, '--bucket-name', bucket, '--force'])
  } catch (error) {
    // 重试时上一次可能已删除对象。只有查询确认对象不存在，才能继续清理 D1。
    if (record.deleting !== 1) throw error
    const matches = JSON.parse(await run(['r2', 'objects', 'list', '--bucket-name', bucket, '--prefix', key, '--per-page', '1']))
    if (!Array.isArray(matches) || matches.length) throw error
  }
  const [removed] = await query(
    'DELETE FROM documents WHERE hash = ? AND created_at = ? AND deleting = 1 RETURNING hash', target)
  if (removed?.hash !== hash) throw new Error('未确认 D1 清理结果，请重新查询档案状态。')
  return { deleted: hash }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await archiveAdmin(process.argv.slice(2)), null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
