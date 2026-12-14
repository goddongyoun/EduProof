import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdir } from 'node:fs/promises';
import { openSync, closeSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const children = [];
let stopping = false;
async function available(port) {
  return new Promise((resolve) => {
    const test = net.createServer();
    test.once('error', () => resolve(false));
    test.listen(port, '127.0.0.1', () => test.close(() => resolve(true)));
  });
}
for (const port of [8545, 3001, 5173]) {
  if (!(await available(port))) {
    console.error(
      `Port ${port} is already in use. Stop the previous EduProof session before npm run dev.`
    );
    process.exit(1);
  }
}
await mkdir('.data', { recursive: true });
const chainLogFd = openSync('.data/chain.log', 'w');
function launch(label, args, log) {
  const child = spawn(process.execPath, args, {
    stdio: ['ignore', log ?? 'inherit', log ?? 'inherit'],
    windowsHide: true
  });
  children.push(child);
  child.on('error', (error) => {
    console.error(`[${label}] ${error.message}`);
    stop(1);
  });
  child.on('exit', (code) => {
    if (!stopping)
      console.log(
        `[${label}] stopped (${code}). Other services remain running; press Ctrl+C to stop all.`
      );
  });
  return child;
}
async function waitFor(url, jsonRpc = false, child) {
  for (let i = 0; i < 90; i++) {
    if (child.exitCode !== null)
      throw new Error('Service exited. Check .data/chain.log or the console above.');
    try {
      const res = await fetch(
        url,
        jsonRpc
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
              signal: AbortSignal.timeout(1000)
            }
          : { signal: AbortSignal.timeout(1000) }
      );
      if (res.ok) return;
    } catch {
      /* startup */
    }
    await delay(500);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  closeSync(chainLogFd);
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
try {
  console.log('Starting local Ethereum chain...');
  const chain = launch(
    'chain',
    ['node_modules/hardhat/dist/src/cli.js', 'node', '--hostname', '127.0.0.1'],
    chainLogFd
  );
  await waitFor('http://127.0.0.1:8545', true, chain);
  console.log('Deploying registry and preparing demo accounts...');
  const api = launch('api', ['--import', 'tsx', 'server/index.ts']);
  await waitFor('http://127.0.0.1:3001/api/health', false, api);
  const web = launch('web', ['node_modules/vite/bin/vite.js', '--host', '0.0.0.0']);
  await waitFor('http://127.0.0.1:5173', false, web);
  console.log('\nEduProof: http://127.0.0.1:5173');
  console.log('Independent verifier: http://127.0.0.1:5173/verify.html');
  console.log('Classroom demo. The local chain resets when this launcher restarts.\n');
} catch (error) {
  console.error(error.message);
  stop(1);
}
