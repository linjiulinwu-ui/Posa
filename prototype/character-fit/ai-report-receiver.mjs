import { createServer } from 'node:http';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASONS = new Set(['offensive', 'unsafe', 'other']);
const FIELDS = new Set(['id', 'reason', 'excerpt', 'version']);
const MAX_BYTES = 8192;

export function reportEndpoint(value) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error('AI reporting requires a fixed HTTPS URL without embedded credentials.');
  }
  return url.href;
}

export async function readReport(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return { status: 415 };
  if (Number(req.headers['content-length']) > MAX_BYTES) return { status: 413 };
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > MAX_BYTES) return { status: 413 };
      chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !FIELDS.has(key))) {
      return { status: 400 };
    }
    const { id, reason, excerpt, version } = value;
    if (typeof id !== 'string' || !ID.test(id) || !REASONS.has(reason)
      || typeof excerpt !== 'string' || !excerpt.trim() || Array.from(excerpt).length > 1000
      || typeof version !== 'string' || !/^[0-9A-Za-z.-]{1,32}$/.test(version)) return { status: 400 };
    return { status: 200, report: { id: id.toLowerCase(), reason, excerpt, version } };
  } catch {
    return { status: 400 };
  }
}

export function createReportReceiver(directory) {
  if (!path.isAbsolute(directory || '')) throw new Error('Set an absolute private report storage directory.');
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.url !== '/ai-reports') return send(404, { error: 'not_found' });
    const { status, report } = await readReport(req);
    if (!report) {
      req.resume();
      return send(status, { error: 'invalid_report' });
    }
    const record = path.join(directory, report.id + '.json');
    const temporary = path.join(directory, randomUUID() + '.pending');
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(temporary, JSON.stringify({ ...report, receivedAt: new Date().toISOString() }) + '\n',
        { flag: 'wx', mode: 0o600, flush: true });
      try {
        await link(temporary, record);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const saved = JSON.parse(await readFile(record, 'utf8'));
        if ([...FIELDS].some(key => saved[key] !== report[key])) return send(409, { error: 'report_id_conflict' });
        return send(200, { receipt: report.id });
      }
      return send(201, { receipt: report.id });
    } catch {
      return send(503, { error: 'report_storage_unavailable' });
    } finally {
      await unlink(temporary).catch(() => {});
    }
  });
}

if (import.meta.main) {
  const port = Number(process.env.POSA_REPORT_PORT || '5328');
  createReportReceiver(process.env.POSA_REPORT_STORAGE).listen(port, '127.0.0.1', () => {
    console.log('Posa AI report receiver listening on 127.0.0.1:' + port);
  });
}
