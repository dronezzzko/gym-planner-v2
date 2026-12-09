import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  createFakeClock,
  createFakeState,
  DEFAULT_FAKE_KEY,
  DEFAULT_START,
  DEFAULT_VARIANTS,
  loadSeed,
  SEEDS,
} from './state.mjs';

export { createFakeClock, DEFAULT_FAKE_KEY, DEFAULT_START, DEFAULT_VARIANTS, loadSeed, SEEDS };

/**
 * @typedef {import('./state.mjs').FakeClock} FakeClock
 * @typedef {import('./state.mjs').Variants} Variants
 * @typedef {{method: string, path: string, query: Record<string, string>, body: any, at: string,
 *   apiKey: 'present' | 'absent'}} RecordedRequest
 * @typedef {{status: number, body?: any, contentType?: string}} FaultResponse
 * @typedef {{method?: string, path?: string | RegExp, times?: number, after?: number,
 *   outcome: FaultResponse | 'timeout' | 'reset' | 'applyThenTimeout' | 'applyThenEmpty'}} Fault
 */

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const OUTCOME_WORDS = ['timeout', 'reset', 'applyThenTimeout', 'applyThenEmpty'];

function pathMatcher(pattern) {
  if (pattern === undefined) return () => true;
  if (pattern instanceof RegExp) return (value) => pattern.test(value);
  if (typeof pattern !== 'string' || !pattern.startsWith('/')) {
    throw new TypeError('fault path must be a string starting with "/" or a RegExp');
  }
  const source = pattern
    .split(/(\{[^}/]+\})/)
    .map((part) => (/^\{[^}/]+\}$/.test(part) ? '[^/]+' : part.replace(/[.*+?^$()|[\]\\]/g, '\\$&')))
    .join('');
  const regex = new RegExp(`^${source}$`);
  return (value) => regex.test(value);
}

function checkFault(fault) {
  if (fault === null || typeof fault !== 'object') throw new TypeError('inject takes a fault object');
  const method = fault.method === undefined ? '*' : String(fault.method).toUpperCase();
  const times = fault.times ?? 1;
  if (!(times === Infinity || (Number.isInteger(times) && times > 0))) {
    throw new TypeError('times must be a positive integer or Infinity');
  }
  const after = fault.after ?? 0;
  if (!Number.isInteger(after) || after < 0) throw new TypeError('after must be an integer, 0 or more');
  const outcome = fault.outcome;
  const isResponse = outcome !== null && typeof outcome === 'object' && Number.isInteger(outcome.status)
    && outcome.status >= 100 && outcome.status <= 599;
  if (!isResponse && !OUTCOME_WORDS.includes(outcome)) {
    throw new TypeError(`outcome must be {status, body?, contentType?} or one of ${OUTCOME_WORDS.join(', ')}`);
  }
  return { method, matches: pathMatcher(fault.path), remaining: times, skip: after, outcome };
}

function faultResponse(outcome) {
  const { status, body, contentType } = outcome;
  if (body === undefined || body === null) return { status, contentType, body: '' };
  if (typeof body === 'string') return { status, contentType: contentType ?? 'text/html; charset=utf-8', body };
  return { status, contentType: contentType ?? 'application/json; charset=utf-8', body: JSON.stringify(body) };
}

function recordedBody(text) {
  if (text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function send(res, response) {
  const payload = Buffer.from(response.body ?? '', 'utf8');
  const headers = { 'content-length': String(payload.length) };
  if (response.contentType) headers['content-type'] = response.contentType;
  res.writeHead(response.status, headers);
  res.end(payload);
}

/**
 * Starts the local fake of Hevy's API on 127.0.0.1 (section 12.1 of docs/DESIGN.md).
 * @param {{seed?: 'user-kg' | 'user-lbs' | 'user-not-pro' | 'empty', key?: string, clock?: FakeClock, variants?: Variants,
 *   extraTemplates?: object[], port?: number}} [opts] `extraTemplates`: built-in templates listed besides the seed's
 *   (state.mjs `createFakeState`)
 * @returns {Promise<{url: string, port: number, key: string, control: object, requests: RecordedRequest[],
 *   close(): Promise<void>}>}
 */
export async function startFakeHevy(opts = {}) {
  const key = opts.key ?? DEFAULT_FAKE_KEY;
  const state = createFakeState({ seed: opts.seed, key, clock: opts.clock, variants: opts.variants,
    extraTemplates: opts.extraTemplates });
  const requests = [];
  const faults = [];
  const held = new Set();

  function takeFault(method, pathname) {
    for (const fault of faults) {
      if (fault.remaining <= 0) continue;
      if (fault.method !== '*' && fault.method !== method) continue;
      if (!fault.matches(pathname)) continue;
      if (fault.skip > 0) {
        fault.skip -= 1;
        continue;
      }
      fault.remaining -= 1;
      return fault;
    }
    return null;
  }

  function hold(res) {
    held.add(res);
    res.on('close', () => held.delete(res));
  }

  function dispatch(req, res, bodyText) {
    const url = req.url ?? '/';
    const queryAt = url.indexOf('?');
    const pathname = queryAt === -1 ? url : url.slice(0, queryAt);
    const query = Object.fromEntries(new URLSearchParams(queryAt === -1 ? '' : url.slice(queryAt + 1)));
    const apiKeyHeader = req.headers['api-key'];
    requests.push({
      method: req.method,
      path: pathname,
      query,
      body: recordedBody(bodyText),
      at: state.now(),
      apiKey: apiKeyHeader === undefined ? 'absent' : 'present',
    });
    const fault = takeFault(req.method, pathname);
    const request = { method: req.method, path: pathname, query, apiKey: apiKeyHeader, bodyText,
      contentType: req.headers['content-type'] };
    if (fault === null) return send(res, state.handle(request));
    const outcome = fault.outcome;
    if (outcome === 'timeout') return hold(res);
    if (outcome === 'reset') return req.socket.destroy();
    if (typeof outcome === 'object') return send(res, faultResponse(outcome));
    const response = state.handle(request);
    if (outcome === 'applyThenTimeout') return hold(res);
    if (response.status >= 200 && response.status < 300) return send(res, { status: response.status, body: '' });
    return send(res, response);
  }

  const server = createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) req.destroy();
      else chunks.push(chunk);
    });
    req.on('error', () => {});
    req.on('end', () => {
      try {
        dispatch(req, res, Buffer.concat(chunks).toString('utf8'));
      } catch (error) {
        process.stderr.write(`fake Hevy internal error: ${error instanceof Error ? error.stack : String(error)}\n`);
        if (!res.headersSent) {
          send(res, { status: 500, contentType: 'text/html; charset=utf-8', body: 'Internal Server Error' });
        }
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = server.address().port;
  let closing = null;

  const control = Object.freeze({
    ...state.control,
    /** @param {Fault} fault */
    inject(fault) {
      faults.push(checkFault(fault));
    },
    clearFaults() {
      faults.length = 0;
    },
  });

  return {
    url: `http://${HOST}:${port}`,
    port,
    key,
    control,
    requests,
    close() {
      if (closing === null) {
        closing = new Promise((resolve) => {
          for (const res of held) res.socket?.destroy();
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
      return closing;
    },
  };
}

function parseCliArgs(argv) {
  const out = { seed: 'empty', port: 0, key: undefined, now: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--seed', '--port', '--key', '--now'].includes(flag) || value === undefined) {
      throw new Error(`usage: node test/fake-hevy/server.mjs [--seed ${SEEDS.join('|')}] [--port N] [--key K] [--now ISO]`);
    }
    i += 1;
    if (flag === '--seed') out.seed = value;
    else if (flag === '--port') out.port = Number(value);
    else if (flag === '--key') out.key = value;
    else out.now = value;
  }
  if (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535) throw new Error('--port takes 0 to 65535');
  return out;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const fake = await startFakeHevy({
    seed: args.seed,
    port: args.port,
    key: args.key,
    clock: createFakeClock(args.now ?? DEFAULT_START),
  });
  process.stdout.write(`${JSON.stringify({
    url: fake.url,
    seed: args.seed,
    key: args.key === undefined ? 'DEFAULT_FAKE_KEY of test/fake-hevy/state.mjs' : 'the value of --key',
  })}\n`);
  const stop = () => {
    fake.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

/** Node loads the main module from its real path, so a script started through a symbolic link or junction must compare real paths. */
function startedAsScript() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  });
}
