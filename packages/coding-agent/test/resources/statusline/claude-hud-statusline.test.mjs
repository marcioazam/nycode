// Run: node --test packages/coding-agent/test/resources/statusline/claude-hud-statusline.test.mjs
// Roda o launcher de verdade (claude-hud-statusline.mjs + provider/transcript/usage) com um fixture local de claude-hud
// em um NYCODE_CODING_AGENT_DIR isolado, sem depender do cache de plugins em ~/.claude.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'resources', 'statusline', 'claude-hud-statusline.mjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hudstatus-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Fixture mínimo de claude-hud no layout esperado pelo launcher (<configDir>/plugins/cache/<marketplace>/claude-hud/<semver>/dist/index.js).
// Uma versão anterior (0.9.0) garante que o launcher selecione o semver mais recente (1.0.0).
const pluginBase = path.join(tmp, 'plugins', 'cache', 'fixture-marketplace', 'claude-hud');
const oldEntry = path.join(pluginBase, '0.9.0', 'dist', 'index.js');
const latestEntry = path.join(pluginBase, '1.0.0', 'dist', 'index.js');
fs.mkdirSync(path.dirname(oldEntry), { recursive: true });
fs.mkdirSync(path.dirname(latestEntry), { recursive: true });
fs.writeFileSync(oldEntry, 'export async function main() { throw new Error("stale claude-hud 0.9.0 loaded"); }\n');
fs.writeFileSync(
  latestEntry,
  `export async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
  const data = JSON.parse(raw);
  const parts = [\`\\x1b[36m\${data.model?.display_name ?? 'unknown'}\\x1b[0m\`];
  const limits = data.rate_limits;
  if (limits?.five_hour) parts.push(\`\\x1b[33mUsage 5h \${limits.five_hour.used_percentage}%\\x1b[0m\`);
  if (limits?.seven_day) parts.push(\`\\x1b[33mUsage Weekly \${limits.seven_day.used_percentage}%\\x1b[0m\`);
  process.stdout.write(parts.join(' | ') + '\\n');
}
`,
);

const payload = JSON.stringify({ model: { display_name: 'Test' }, cwd: os.tmpdir(), workspace: { current_dir: os.tmpdir() }, context_window: { context_window_size: 200000, current_usage: { input_tokens: 1000 } } });
const run = (env, input = payload) => {
  const { NO_COLOR: _drop, ...base } = process.env;
  return spawnSync(process.execPath, [script], {
    input,
    encoding: 'utf8',
    env: { ...base, COLUMNS: '120', FORCE_COLOR: '1', NYCODE_CODING_AGENT_DIR: tmp, ...env },
    timeout: 20_000,
  });
};
const SGR = /\x1b\[[0-9;:]*m/;

test('sem NO_COLOR o HUD sai colorido (prova que o HUD rodou)', () => {
  const r = run({});
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.trim().length > 0, 'HUD não produziu saída');
  assert.match(r.stdout, SGR);
  assert.match(r.stdout, /Test/);
});

test('NO_COLOR não vazio tira todas as cores SGR', () => {
  const r = run({ NO_COLOR: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.trim().length > 0);
  assert.doesNotMatch(r.stdout, SGR);
  assert.match(r.stdout, /Test/);
});

// Provedor e cota ponta a ponta: sessão do Nycode com model_change, NYCODE_CODING_AGENT_DIR isolado e
// provedores sem consulta de rede (anthropic com rate_limits do Nycode, github-copilot sem fonte de cota). Sem auth.json,
// a API de uso não é lida.
const hud = (provider, rate_limits, modelId = 'm1') => {
  const session = path.join(tmp, `${provider}.jsonl`);
  fs.writeFileSync(session, JSON.stringify({ type: 'model_change', provider, modelId }) + '\n');
  const input = JSON.stringify({ model: { id: modelId, display_name: 'M' }, cwd: os.tmpdir(), transcript_path: session, rate_limits });
  const r = run({ NO_COLOR: '1' }, input);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

test('só semanal: mostra Weekly e nenhuma janela 5h inventada', () => {
  const out = hud('anthropic', { seven_day: { used_percentage: 40, resets_at: 1_900_000_000 } });
  assert.match(out, /Usage Weekly .*40%/);
  assert.doesNotMatch(out, /5h/);
});

test('modelo de outro provedor descarta a cota Anthropic velha do Nycode', () => {
  const out = hud('github-copilot', { five_hour: { used_percentage: 98 }, seven_day: { used_percentage: 53 } });
  assert.doesNotMatch(out, /Usage|98%|53%/);
});
