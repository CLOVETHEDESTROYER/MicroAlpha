#!/usr/bin/env node

const { spawn } = require('node:child_process');
const readline = require('node:readline');

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const parseArgs = (input, fallback) => {
  if (!input || input.trim().length === 0) {
    return fallback;
  }

  return input
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
};

const marketArgs = parseArgs(process.env.PAPER_MARKET_ARGS, ['--btc-5m']);

const services = [
  {
    name: 'market-data',
    args: ['--workspace', '@microalpha/trader-ts', 'run', 'start', '--', 'market-data', ...marketArgs],
  },
  {
    name: 'storage-writer',
    args: ['--workspace', '@microalpha/trader-ts', 'run', 'start', '--', 'storage-writer'],
  },
  {
    name: 'feature-engine',
    args: ['--workspace', '@microalpha/trader-ts', 'run', 'start', '--', 'feature-engine'],
  },
  {
    name: 'paper-trader',
    args: ['--workspace', '@microalpha/trader-ts', 'run', 'start', '--', 'paper-trader'],
  },
  {
    name: 'api',
    args: ['--workspace', '@microalpha/api-ts', 'run', 'start'],
  },
];

const children = [];
let shuttingDown = false;

const log = (name, line) => {
  if (!line || line.trim().length === 0) {
    return;
  }

  process.stdout.write(`[${name}] ${line}\n`);
};

const attachOutput = (child, name) => {
  if (child.stdout) {
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => log(name, line));
  }

  if (child.stderr) {
    const rl = readline.createInterface({ input: child.stderr });
    rl.on('line', (line) => log(name, line));
  }
};

const stopChild = (childInfo) => {
  if (!childInfo.child || childInfo.child.killed) {
    return;
  }

  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(childInfo.child.pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true,
    });

    killer.on('error', () => {
      childInfo.child.kill('SIGTERM');
    });

    return;
  }

  childInfo.child.kill('SIGTERM');
};

const shutdown = (reason) => {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  process.stdout.write(`[orchestrator] stopping services (${reason})\n`);

  for (const childInfo of children) {
    stopChild(childInfo);
  }

  setTimeout(() => {
    process.exitCode = 1;
  }, 250);
};

for (const service of services) {
  const child = spawn(npmBin, service.args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  children.push({ name: service.name, child });
  attachOutput(child, service.name);

  child.on('exit', (code, signal) => {
    if (shuttingDown) {
      return;
    }

    const reason = `service ${service.name} exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
    shutdown(reason);
  });

  child.on('error', (error) => {
    if (shuttingDown) {
      return;
    }

    shutdown(`service ${service.name} failed to start: ${error.message}`);
  });
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

process.stdout.write('[orchestrator] started paper stack. Dashboard: http://localhost:8080/\n');
process.stdout.write(`[orchestrator] market args: ${marketArgs.join(' ')}\n`);