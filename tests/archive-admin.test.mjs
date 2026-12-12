import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { archiveAdmin } from '../scripts/archive-admin.mjs'

const first = 'a'.repeat(64)
const second = 'b'.repeat(64)
const env = { LOGICMAP_DB_ID: '12345678-1234-1234-1234-123456789abc', LOGICMAP_BUCKET: 'test-pdfs' }

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(readFileSync(new URL('../migrations/0001_archive.sql', import.meta.url), 'utf8'))
  for (const [index, hash] of [first, second].entries()) {
    db.prepare('INSERT INTO documents (hash, bytes, created_at) VALUES (?, 123, ?)').run(hash, index + 1)
    db.prepare(`INSERT INTO visits (id, token_hash, document_hash, sentences_hash, sentence_count, version)
        VALUES (?, ?, ?, 'sentences', 1, 'v1')`).run('visit' + index, 'token' + index, hash)
    db.prepare(`INSERT INTO activity (document_hash, visit_id, kind, start_index, sentence_count, status)
        VALUES (?, ?, 'import', 0, 1, 201)`).run(hash, 'visit' + index)
    db.prepare(`INSERT INTO relation_batches (document_hash, sentences_hash, version, start_index, sentence_count, graph)
        VALUES (?, 'sentences', 'v1', 0, 1, '{}')`).run(hash)
  }
  const calls = []
  const options = {
    env,
    ask: async () => first,
    run: async args => {
      if (args[0] === 'r2') {
        calls.push(args)
        assert.equal(db.prepare('SELECT deleting FROM documents WHERE hash = ?').get(first).deleting, 1)
        return ''
      }
      assert.deepEqual(args.slice(0, 4), ['d1', 'query', env.LOGICMAP_DB_ID, '--body'])
      const { sql, params } = JSON.parse(args[4])
      return JSON.stringify([{ success: true, results: db.prepare(sql).all(...params) }])
    }
  }
  return { db, calls, options }
}

test('admin lists recent documents and can isolate one document and its activity', async t => {
  const { db, options, calls } = fixture(t)
  assert.deepEqual((await archiveAdmin(['list'], options)).map(d => d.hash), [second, first])
  assert.equal((await archiveAdmin(['show', first], options)).bytes, 123)
  assert.equal((await archiveAdmin(['show', first], options)).imported, 1)
  const pending = 'c'.repeat(64)
  db.prepare('INSERT INTO documents (hash, bytes) VALUES (?, 10)').run(pending)
  assert.equal((await archiveAdmin(['show', pending], options)).imported, 0)
  assert.deepEqual((await archiveAdmin(['logs'], options)).map(a => a.document_hash), [second, first])
  assert.deepEqual((await archiveAdmin(['logs', second], options)).map(a => a.visit_id), ['visit1'])
  assert.equal(calls.length, 0)
})

test('admin rejects broad or missing targets, wrong confirmation and changed records before deletion', async t => {
  const { db, options, calls } = fixture(t)
  for (const args of [['delete'], ['delete', '*'], ['delete', first, second], ['delete', 'e'.repeat(64)]]) {
    await assert.rejects(archiveAdmin(args, options))
  }
  await assert.rejects(archiveAdmin(['delete', first], { ...options, ask: async () => second }), /取消/)
  await assert.rejects(archiveAdmin(['delete', first], { ...options, ask: async () => {
    db.prepare('UPDATE documents SET created_at = 3 WHERE hash = ?').run(first)
    return first
  } }), /已变化/)
  await assert.rejects(archiveAdmin(['delete', first], { ...options, ask: async () => {
    db.prepare('UPDATE documents SET writing_until = unixepoch() + 120 WHERE hash = ?').run(first)
    return first
  } }), /正在存档/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM documents WHERE deleting = 0').get().n, 2)
  assert.equal(calls.length, 0)
})

test('a failed R2 delete remains retryable and success cascades only the selected archive', async t => {
  const { db, options, calls } = fixture(t)
  const args = ['delete', first]
  await assert.rejects(archiveAdmin(args, { ...options, run: async command => {
    if (command[0] === 'r2') throw new Error('R2 offline')
    return options.run(command)
  } }), /R2 offline/)
  assert.equal((await archiveAdmin(['show', first], options)).deleting, 1)
  assert.equal((await archiveAdmin(['logs', first], options)).length, 1)
  assert.deepEqual(await archiveAdmin(args, options), { deleted: first })
  assert.deepEqual(calls, [['r2', 'objects', 'delete', first + '.pdf', '--bucket-name', 'test-pdfs', '--force']])
  assert.deepEqual((await archiveAdmin(['list'], options)).map(d => d.hash), [second])
  for (const table of ['visits', 'activity', 'relation_batches']) {
    assert.deepEqual(db.prepare('SELECT document_hash FROM ' + table).all().map(r => r.document_hash), [second])
  }
  await assert.rejects(archiveAdmin(args, options), /找不到/)
  assert.equal(calls.length, 1)
})

test('D1 errors stop deletion and a retry can finish after the object was removed', async t => {
  const { options, calls } = fixture(t)
  const args = ['delete', first]
  for (const step of ['UPDATE', 'DELETE']) {
    await assert.rejects(archiveAdmin(args, { ...options, run: async command => {
      if (command[0] === 'd1' && JSON.parse(command[4]).sql.startsWith(step)) {
        return '[{"success":false,"results":[]}]'
      }
      return options.run(command)
    } }), /D1/)
    assert.equal(calls.length, step === 'UPDATE' ? 0 : 1)
  }
  assert.equal((await archiveAdmin(['show', first], options)).deleting, 1)
  const retry = matches => archiveAdmin(args, { ...options, run: async command => {
    if (command[0] === 'd1') return options.run(command)
    if (command[2] === 'delete') throw new Error('R2 delete failed')
    assert.deepEqual(command, ['r2', 'objects', 'list', '--bucket-name', 'test-pdfs', '--prefix', first + '.pdf', '--per-page', '1'])
    return JSON.stringify(matches)
  } })
  await assert.rejects(retry([{ key: first + '.pdf' }]), /R2 delete failed/)
  await assert.rejects(retry({}), /R2 delete failed/)
  assert.deepEqual(await retry([]), { deleted: first })
})
