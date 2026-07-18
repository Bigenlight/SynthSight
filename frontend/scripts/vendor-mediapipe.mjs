#!/usr/bin/env node
/**
 * Vendors every MediaPipe asset the pose tracker needs into frontend/public/mediapipe.
 *
 *   public/mediapipe/wasm/*                 <- node_modules/@mediapipe/tasks-vision/wasm
 *   public/mediapipe/pose_landmarker_full.task   (GPU delegate / quality path)
 *   public/mediapipe/pose_landmarker_lite.task   (CPU delegate / VRAM escape hatch)
 *
 * Why vendor at all: FilesetResolver.forVisionTasks() defaults to a jsDelivr CDN.
 * That means the demo would need internet, would be at the mercy of a CDN's CORS
 * headers, and would stall on a cold cache in front of an audience. Serving the
 * assets same-origin from /mediapipe makes the whole thing offline-capable.
 *
 * Run:  node scripts/vendor-mediapipe.mjs   (or: npm run vendor)
 * Also run automatically inside docker/backend.Dockerfile's frontend stage.
 * Output is gitignored — it is ~15MB of regenerable binary.
 *
 * Node ESM, zero dependencies (global fetch + node:stream, Node >= 20.19).
 */

import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(HERE, '..');

const WASM_SRC = path.join(FRONTEND_ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const OUT_DIR = path.join(FRONTEND_ROOT, 'public', 'mediapipe');
const WASM_OUT = path.join(OUT_DIR, 'wasm');

const MODEL_BASE = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker';

/**
 * Expected byte sizes are pinned so a silently-substituted or truncated asset is
 * caught here rather than as a cryptic WASM abort at runtime.
 */
const MODELS = [
  {
    name: 'pose_landmarker_full.task',
    url: `${MODEL_BASE}/pose_landmarker_full/float16/1/pose_landmarker_full.task`,
    bytes: 9_398_198,
    note: 'GPU delegate — default quality path',
  },
  {
    name: 'pose_landmarker_lite.task',
    url: `${MODEL_BASE}/pose_landmarker_lite/float16/1/pose_landmarker_lite.task`,
    bytes: 5_777_746,
    note: 'CPU delegate — VRAM escape hatch',
  },
];

/* -------------------------------------------------------------------------- */
/* tiny console helpers                                                        */
/* -------------------------------------------------------------------------- */

const isTTY = Boolean(process.stdout.isTTY);
const step = (msg) => console.log(`\x1b[35m▸\x1b[0m ${msg}`);
const ok = (msg) => console.log(`  \x1b[32m✓\x1b[0m ${msg}`);
const warn = (msg) => console.warn(`  \x1b[33m!\x1b[0m ${msg}`);

const mb = (n) => `${(n / 1_048_576).toFixed(1)}MB`;

function progressLine(name, received, total) {
  if (!isTTY) return;
  const pct = total ? Math.floor((received / total) * 100) : 0;
  const width = 24;
  const filled = total ? Math.round((received / total) * width) : 0;
  const bar = '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
  const tail = total ? `${String(pct).padStart(3)}%  ${mb(received)} / ${mb(total)}` : mb(received);
  process.stdout.write(`\r  \x1b[35m↓\x1b[0m ${name}  ${bar}  ${tail}`);
}

async function fileSize(file) {
  try {
    const st = await fs.stat(file);
    return st.isFile() ? st.size : -1;
  } catch {
    return -1;
  }
}

/* -------------------------------------------------------------------------- */
/* 1. WASM runtime                                                             */
/* -------------------------------------------------------------------------- */

async function vendorWasm() {
  step('Vendoring MediaPipe WASM runtime');

  const srcSize = await fileSize(path.join(WASM_SRC, 'vision_wasm_internal.wasm'));
  if (srcSize < 0) {
    throw new Error(
      `Cannot find ${WASM_SRC}\n` +
        '  @mediapipe/tasks-vision is not installed. Run:  npm install --prefix frontend',
    );
  }

  // Wipe first: a stale runtime from an older tasks-vision version mixed with a
  // new one is an unbootable combination and a miserable thing to debug.
  await fs.rm(WASM_OUT, { recursive: true, force: true });
  await fs.mkdir(WASM_OUT, { recursive: true });
  await fs.cp(WASM_SRC, WASM_OUT, { recursive: true });

  const copied = await fs.readdir(WASM_OUT);
  if (copied.length === 0) throw new Error(`Copied 0 files from ${WASM_SRC} — aborting.`);

  let total = 0;
  for (const f of copied) total += Math.max(0, await fileSize(path.join(WASM_OUT, f)));

  ok(`${copied.length} files → public/mediapipe/wasm  (${mb(total)})`);
  ok(`FilesetResolver.forVisionTasks('/mediapipe/wasm') will resolve these`);
}

/* -------------------------------------------------------------------------- */
/* 2. Pose models                                                              */
/* -------------------------------------------------------------------------- */

async function downloadModel(model) {
  const dest = path.join(OUT_DIR, model.name);
  const existing = await fileSize(dest);

  if (existing === model.bytes) {
    ok(`${model.name} already vendored (${mb(existing)}) — skipped`);
    return;
  }
  if (existing > 0) {
    warn(`${model.name} exists but is ${existing} bytes (expected ${model.bytes}) — refetching`);
    await fs.rm(dest, { force: true });
  }

  const res = await fetch(model.url);
  if (!res.ok || !res.body) {
    throw new Error(`GET ${model.url} → ${res.status} ${res.statusText}`);
  }

  const total = Number(res.headers.get('content-length')) || model.bytes;
  let received = 0;
  let lastPaint = 0;

  const tmp = `${dest}.part`;
  const source = Readable.fromWeb(res.body);
  source.on('data', (chunk) => {
    received += chunk.length;
    const now = Date.now();
    if (now - lastPaint > 80) {
      lastPaint = now;
      progressLine(model.name, received, total);
    }
  });

  try {
    await pipeline(source, createWriteStream(tmp));
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }

  progressLine(model.name, received, total);
  if (isTTY) process.stdout.write('\n');

  // Anything this small is an error page, not a model.
  if (received < 1_000_000) {
    await fs.rm(tmp, { force: true });
    throw new Error(
      `${model.name} downloaded only ${received} bytes from ${model.url} — that is not a model file.`,
    );
  }

  await fs.rename(tmp, dest);

  if (received !== model.bytes) {
    // Google occasionally republishes a revision. The file is plausibly still a
    // valid model, so don't fail the build — but say so loudly, because a size
    // drift is also exactly what a corrupted download looks like.
    warn(
      `${model.name}: got ${received} bytes, expected ${model.bytes}. ` +
        'Upstream may have republished this revision — verify pose still tracks.',
    );
  } else {
    ok(`${model.name} verified: ${received} bytes (${mb(received)}) — ${model.note}`);
  }
}

async function vendorModels() {
  step('Vendoring pose_landmarker models');
  await fs.mkdir(OUT_DIR, { recursive: true });
  for (const model of MODELS) {
    await downloadModel(model);
  }
}

/* -------------------------------------------------------------------------- */

async function main() {
  console.log('\n\x1b[1mSYNTH·SIGHT — vendoring MediaPipe assets\x1b[0m');
  console.log(`  target: ${OUT_DIR}\n`);

  await vendorWasm();
  await vendorModels();

  console.log('\n\x1b[32m✓ MediaPipe assets vendored — the pose section runs fully offline.\x1b[0m\n');
}

main().catch((err) => {
  console.error('\n\x1b[31m✗ vendor-mediapipe failed\x1b[0m');
  console.error(`  ${err && err.message ? err.message : err}\n`);
  process.exit(1);
});
