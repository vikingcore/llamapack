// Content-free diagnostics. Never pass through messages, stacks, request bodies,
// model paths, or raw llama-server output: any of them can contain private text.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.LLAMAPACK_DATA || path.resolve(import.meta.dirname, '../data');
const file = path.join(dir, 'diagnostics.jsonl');
const MAX_BYTES = 1024 * 1024;
const enums = {
  event: ['generation_start', 'generation_phase', 'generation_end', 'generation_error', 'client_disconnect', 'llama_exit', 'llama_spawn_error'],
  phase: ['connecting', 'prompt', 'thinking', 'answer', 'tool_call'],
  toolMode: ['auto', 'retry', 'output', 'rounds'],
  outcome: ['complete', 'error', 'stopped'],
  category: ['http', 'upstream', 'transport', 'protocol', 'internal'],
  code: ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ENOENT', 'EACCES', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'STREAM_TRUNCATED', 'STREAM_INVALID_JSON', 'STREAM_NO_BODY'],
  signal: ['SIGABRT', 'SIGSEGV', 'SIGKILL', 'SIGTERM', 'SIGINT', 'SIGBUS', 'SIGHUP', 'SIGILL'],
};
const numbers = ['pid', 'exitCode', 'elapsedMs', 'httpStatus', 'chunks', 'thinkChunks', 'promptTokens', 'generatedTokens', 'contextSize', 'maxTokens', 'thinkingBudget'];

export function diagnostic(event, fields = {}) {
  if (!enums.event.includes(event)) return;
  const record = { time: new Date().toISOString(), event };
  for (const [key, values] of Object.entries(enums)) {
    if (key !== 'event' && values.includes(fields[key])) record[key] = fields[key];
  }
  for (const key of numbers) if (typeof fields[key] === 'number' && Number.isFinite(fields[key])) record[key] = fields[key];
  if (typeof fields.requestId === 'string' && /^[0-9a-f-]{36}$/.test(fields.requestId)) record.requestId = fields.requestId;
  if (typeof fields.expected === 'boolean') record.expected = fields.expected;
  const line = JSON.stringify(record);
  console.error(`[llamapack] ${line}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size >= MAX_BYTES) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, line + '\n', { mode: 0o600 });
  } catch {
    // Logging must never interrupt generation; terminal output remains available.
    console.error('[llamapack] Could not write diagnostics file');
  }
}

export function errorCode(error) {
  // Error messages and stacks can quote the prompt or a response; retain only
  // recognized runtime codes, including fetch's nested transport cause.
  return enums.code.includes(error?.code) ? error.code
    : enums.code.includes(error?.cause?.code) ? error.cause.code : undefined;
}
