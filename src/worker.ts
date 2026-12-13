import { handleAuth, readDocumentSession, readUsageAccount } from './auth.ts';
import type { AuthBindings } from './auth.ts';
import { listFiles, readFile } from './archive/files.ts';
import { analyzeDocument, importDocument, monthlyUsage, reopenDocument } from './archive/index.ts';
import type { ArchiveBindings } from './archive/index.ts';
import { BATCH_SIZE } from './archive/shared.ts';
import type { AnalysisSentence } from './analysis/index.ts';
import { RequestError } from './request.ts';

interface Bindings extends ArchiveBindings, AuthBindings {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

interface Sentence extends AnalysisSentence {
  page: number;
}

const maxBytes = 2 * 1024 * 1024;

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  } });
}

async function readPayload(request: Request): Promise<unknown> {
  if (Number(request.headers.get('Content-Length')) > maxBytes) {
    throw new RequestError(413, '文档文本超过 2 MiB，请按章节拆分后再分析。');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, '请求正文为空。');
  const decoder = new TextDecoder();
  let body = '';
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new RequestError(413, '文档文本超过 2 MiB，请按章节拆分后再分析。');
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(body + decoder.decode());
  } catch {
    throw new RequestError(400, '请求正文不是有效的 JSON。');
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAnalysis(value: unknown) {
  if (!record(value) || Object.keys(value).some(key => !['sentences', 'start', 'count'].includes(key))) {
    throw new RequestError(400, '分析请求只接受句子和分析范围，密钥请在账户中心管理。');
  }
  if (!Array.isArray(value.sentences) || !value.sentences.length) {
    throw new RequestError(400, '请先导入含有可提取文字的 PDF。');
  }
  if (value.sentences.length > 3000) {
    throw new RequestError(413, '一次最多分析 3000 个句子，请按章节拆分 PDF。');
  }
  const { start, count } = value;
  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0 || start >= value.sentences.length ||
      typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > BATCH_SIZE) {
    throw new RequestError(400, '分析范围无效，每批最多 12 句。');
  }
  const ids = new Set<string>();
  const sentences = value.sentences.map((item: unknown, index): Sentence => {
    if (!record(item) || Object.keys(item).some(key => !['id', 'text', 'page', 'section', 'block'].includes(key)) ||
        typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) ||
        ids.has(item.id) || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 8000 ||
        typeof item.page !== 'number' || !Number.isSafeInteger(item.page) || item.page < 1 ||
        (item.section !== undefined && (typeof item.section !== 'string' || item.section.length > 512)) ||
        (item.block !== undefined && item.block !== 'paragraph' && item.block !== 'item')) {
      throw new RequestError(400, `第 ${index + 1} 句的文本、页码或编号无效。`);
    }
    ids.add(item.id);
    return { id: item.id, text: item.text.trim(), page: item.page, section: item.section, block: item.block };
  });
  return { sentences, start, count: Math.min(count, sentences.length - start) };
}

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (url.pathname === '/api/auth/usage' && request.method === 'GET') {
      try {
        const user = await readUsageAccount(request, env);
        if (!user) return json({ error: '无权读取账户用量。' }, 401);
        return json(await monthlyUsage(env.DB, user.id));
      } catch {
        return json({ error: '暂时无法读取论文用量。' }, 503);
      }
    }
    if (url.pathname.startsWith('/api/auth/')) return handleAuth(request, env);
    const library = ['/api/documents/list', '/api/documents/file', '/api/documents/reopen'].includes(url.pathname);
    if (!library && url.pathname !== '/api/analyze' && url.pathname !== '/api/documents') {
      return json({ error: '接口不存在。' }, 404);
    }
    if (request.method !== 'POST') {
      const response = json({ error: '请使用 POST。' }, 405);
      response.headers.set('Allow', 'POST');
      return response;
    }
    const origin = request.headers.get('Origin');
    if (origin !== url.origin) return json({ error: '仅接受同源请求。' }, 403);
    const session = await readDocumentSession(request, env).catch(() => undefined);
    if (session === undefined) return json({ error: '登录服务暂时不可用，请稍后重试。' }, 503);
    // A new login in another tab must not attribute an in-flight upload to that account.
    const expected = request.headers.get('X-LogicMap-User');
    if (!session || ((library || expected !== null) && session.user.id !== expected)) {
      return json({ error: '请登录后再导入或分析 PDF。', code: 'login_required' }, 401);
    }
    if (url.search || ['Authorization', 'X-API-Key', 'API-Key', 'ApiKey', 'OpenAI-Api-Key', 'X-OpenAI-Api-Key']
      .some(header => request.headers.has(header))) {
      return json({ error: '此接口不接受密钥或查询参数，请在账户中心管理密钥。' }, 400);
    }
    try {
      const userId = session.user.id;
      if (url.pathname === '/api/documents/list') return json(await listFiles(request, env.DB, userId));
      if (url.pathname === '/api/documents/file') return await readFile(request, env, userId);
      if (url.pathname === '/api/documents/reopen') return json(await reopenDocument(request, env, userId));
      if (url.pathname === '/api/documents') return json(await importDocument(request, env, userId));
      if (request.headers.get('Content-Type')?.split(';')[0]?.trim() !== 'application/json') {
        return json({ error: '请以 JSON 格式提交清洗后的句子。' }, 415);
      }
      const payload = parseAnalysis(await readPayload(request));
      return json(await analyzeDocument(request, env.DB, session.user.id, session.decide, payload));
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message, code: error.code }, error.status);
      return json({ error: '存档或分析服务暂时不可用，请稍后重试。' }, 502);
    }
  }
};
