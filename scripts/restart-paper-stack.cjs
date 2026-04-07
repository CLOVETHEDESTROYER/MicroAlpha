#!/usr/bin/env node

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const runSync = (command, args, options = {}) =>
  spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });

const ensureDockerReady = async () => {
  const firstCheck = runSync('docker', ['info']);
  if (firstCheck.status === 0) {
    return;
  }

  if (process.platform === 'win32') {
    const dockerDesktop = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
    if (fs.existsSync(dockerDesktop)) {
      spawnSync('powershell', ['-NoProfile', '-Command', `Start-Process -FilePath '${dockerDesktop}'`], {
        encoding: 'utf8',
      });
      process.stdout.write('[restart] Docker Desktop start requested\n');
    }
  }

  const maxAttempts = 90;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const probe = runSync('docker', ['info']);
    if (probe.status === 0) {
      process.stdout.write('[restart] Docker is ready\n');
      return;
    }

    await sleep(2_000);
  }

  throw new Error('Docker daemon did not become ready in time.');
};

const stopExistingAutoRetrainWatcher = () => {
  if (process.platform === 'win32') {
    const command = [
      '$watchers = Get-CimInstance Win32_Process | Where-Object {',
      '  $_.Name -eq \'node.exe\' -and (',
      '    $_.CommandLine -match \'scripts/auto-retrain-on-new-data\\.cjs\' -or',
      '    $_.CommandLine -match \'research:auto-retrain:watch\'',
      '  )',
      '};',
      'foreach ($proc in $watchers) {',
      '  taskkill /PID $proc.ProcessId /T /F | Out-Null',
      '}',
    ].join(' ');

    spawnSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' });
    process.stdout.write('[restart] Stopped existing auto-retrain watcher processes (if any)\n');
    return;
  }

  spawnSync('pkill', ['-f', 'node scripts/auto-retrain-on-new-data.cjs'], { encoding: 'utf8' });
  spawnSync('pkill', ['-f', 'npm run research:auto-retrain:watch'], { encoding: 'utf8' });
  process.stdout.write('[restart] Stopped existing auto-retrain watchers (if any)\n');
};

const stopExistingPaperStack = () => {
  if (process.platform === 'win32') {
    const command = [
      '$cmdWrappers = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq \'cmd.exe\' -and $_.CommandLine -like \'*paper:stack*\' };',
      'foreach ($proc in $cmdWrappers) {',
      '  taskkill /PID $proc.ProcessId /T /F | Out-Null',
      '}',
      '$serviceProcs = Get-CimInstance Win32_Process | Where-Object {',
      '  $_.Name -eq \'node.exe\' -and (',
      '    $_.CommandLine -match \'scripts/run-paper-stack\\.cjs\' -or',
      '    $_.CommandLine -match \'dist/index\\.js market-data\' -or',
      '    $_.CommandLine -match \'dist/index\\.js storage-writer\' -or',
      '    $_.CommandLine -match \'dist/index\\.js feature-engine\' -or',
      '    $_.CommandLine -match \'dist/index\\.js paper-trader\'',
      '  )',
      '};',
      'foreach ($proc in $serviceProcs) {',
      '  taskkill /PID $proc.ProcessId /T /F | Out-Null',
      '}',
      '$apiListeners = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue;',
      'foreach ($listener in $apiListeners) {',
      '  taskkill /PID $listener.OwningProcess /T /F | Out-Null',
      '}',
    ].join(' ');

    spawnSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' });
    process.stdout.write('[restart] Stopped existing paper stack processes + api listeners (if any)\n');
    return;
  }

  spawnSync('pkill', ['-f', 'node scripts/run-paper-stack.cjs'], { encoding: 'utf8' });
  spawnSync('pkill', ['-f', 'node dist/index.js market-data'], { encoding: 'utf8' });
  spawnSync('pkill', ['-f', 'node dist/index.js storage-writer'], { encoding: 'utf8' });
  spawnSync('pkill', ['-f', 'node dist/index.js feature-engine'], { encoding: 'utf8' });
  spawnSync('pkill', ['-f', 'node dist/index.js paper-trader'], { encoding: 'utf8' });
  process.stdout.write('[restart] Stopped existing paper:stack processes (if any)\n');
};

const ensureRedisReady = async () => {
  const maxAttempts = 60;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const probe = runSync('docker', ['exec', 'microalpha-redis', 'redis-cli', 'ping']);
    if (probe.status === 0 && probe.stdout.toUpperCase().includes('PONG')) {
      process.stdout.write('[restart] Redis is ready\n');
      return;
    }

    await sleep(2_000);
  }

  throw new Error('Redis did not become ready in time.');
};

const loadWalkForwardRecommendedThresholds = () => {
  const candidate = path.join(process.cwd(), 'research', 'artifacts', 'walk_forward_results.json');
  if (!fs.existsSync(candidate)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(candidate, 'utf8');
    const parsed = JSON.parse(raw);
    const recommended = parsed?.recommended_thresholds;
    if (!recommended || typeof recommended !== 'object') {
      return null;
    }

    const minEdge = Number(recommended.min_edge);
    const minLiqScore = Number(recommended.min_liq_score);
    const maxSpread = Number(recommended.max_spread);
    if (!Number.isFinite(minEdge) || !Number.isFinite(minLiqScore) || !Number.isFinite(maxSpread)) {
      return null;
    }

    return {
      minEdge: String(minEdge),
      minLiqScore: String(minLiqScore),
      maxSpread: String(maxSpread),
      source: candidate,
    };
  } catch {
    return null;
  }
};

const startAutoRetrainWatcher = (env) => {
  const enabledRaw = (env.AUTO_RETRAIN_WATCH_ENABLED ?? 'true').trim().toLowerCase();
  const enabled = !['0', 'false', 'no', 'off'].includes(enabledRaw);
  if (!enabled) {
    process.stdout.write('[restart] auto-retrain watcher disabled by AUTO_RETRAIN_WATCH_ENABLED\n');
    return;
  }

  const logPath = path.join(process.cwd(), 'run-logs', 'auto-retrain-watch-latest.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, '', 'utf8');
  const logFd = fs.openSync(logPath, 'a');

  const child = spawn(npmBin, ['run', 'research:auto-retrain:watch'], {
    cwd: process.cwd(),
    env,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });

  child.unref();
  fs.closeSync(logFd);
  process.stdout.write(`[restart] auto-retrain watcher launched, log: ${logPath}\n`);
};

const main = async () => {
  stopExistingPaperStack();
  stopExistingAutoRetrainWatcher();
  await ensureDockerReady();

  const composeUp = runSync('docker', ['compose', 'up', '-d', 'postgres', 'redis']);
  if (composeUp.status !== 0) {
    throw new Error(`docker compose up failed: ${composeUp.stderr || composeUp.stdout}`);
  }
  process.stdout.write('[restart] postgres+redis are starting\n');

  await ensureRedisReady();

  process.stdout.write('[restart] launching paper stack\n');
  const recommended = loadWalkForwardRecommendedThresholds();
  if (recommended) {
    process.stdout.write(
      `[restart] using walk-forward thresholds from ${recommended.source}: `
      + `min_edge=${recommended.minEdge}, min_liq_score=${recommended.minLiqScore}, max_spread=${recommended.maxSpread}\n`,
    );
  }

  const childEnv = {
    ...process.env,
    AUTO_RETRAIN_WATCH_ENABLED: process.env.AUTO_RETRAIN_WATCH_ENABLED ?? 'true',
    PAPER_TRADE_EVERY_N_CYCLES: process.env.PAPER_TRADE_EVERY_N_CYCLES ?? '2',
    PAPER_FORCE_TRADE_ON_CADENCE: process.env.PAPER_FORCE_TRADE_ON_CADENCE ?? 'false',
    PAPER_MAX_OPEN_POSITIONS: process.env.PAPER_MAX_OPEN_POSITIONS ?? '3',
    PAPER_ENTRY_MIN_TTE_SECONDS: process.env.PAPER_ENTRY_MIN_TTE_SECONDS ?? '45',
    PAPER_ENTRY_MAX_TTE_SECONDS: process.env.PAPER_ENTRY_MAX_TTE_SECONDS ?? '120',
    PAPER_DYNAMIC_NOTIONAL_ENABLED: process.env.PAPER_DYNAMIC_NOTIONAL_ENABLED ?? 'true',
    PAPER_MAX_TRADE_NOTIONAL_USD: process.env.PAPER_MAX_TRADE_NOTIONAL_USD ?? '20',
    PAPER_CONVICTION_EDGE_LOW: process.env.PAPER_CONVICTION_EDGE_LOW ?? '0.05',
    PAPER_CONVICTION_EDGE_HIGH: process.env.PAPER_CONVICTION_EDGE_HIGH ?? '0.15',
    PAPER_SHADOW_ENABLED: process.env.PAPER_SHADOW_ENABLED ?? 'true',
    PAPER_SHADOW_NOTIONAL_USD: process.env.PAPER_SHADOW_NOTIONAL_USD ?? '5',
    PAPER_EXPLORATION_ENABLED: process.env.PAPER_EXPLORATION_ENABLED ?? 'false',
    PAPER_EXPLORATION_RATE: process.env.PAPER_EXPLORATION_RATE ?? '0.1',
    PAPER_EXPLORATION_NOTIONAL_USD: process.env.PAPER_EXPLORATION_NOTIONAL_USD ?? '5',
    PAPER_EXPLORATION_MAX_EDGE_GAP: process.env.PAPER_EXPLORATION_MAX_EDGE_GAP ?? '0.01',
    PAPER_EXPLORATION_REASONS: process.env.PAPER_EXPLORATION_REASONS
      ?? 'edge_below_threshold,edge_below_cost_floor,edge_below_side_threshold',
    SIGNAL_MAX_SPREAD: process.env.SIGNAL_MAX_SPREAD ?? recommended?.maxSpread ?? '0.06',
    SIGNAL_MIN_EDGE: process.env.SIGNAL_MIN_EDGE ?? recommended?.minEdge,
    SIGNAL_MIN_LIQ_SCORE: process.env.SIGNAL_MIN_LIQ_SCORE ?? recommended?.minLiqScore,
    SIGNAL_FEE_RATE: process.env.SIGNAL_FEE_RATE ?? '0.002',
    SIGNAL_SLIPPAGE_BPS: process.env.SIGNAL_SLIPPAGE_BPS ?? '5',
    SIGNAL_USE_COST_FLOOR: process.env.SIGNAL_USE_COST_FLOOR ?? 'true',
    SIGNAL_COST_FLOOR_MULTIPLIER: process.env.SIGNAL_COST_FLOOR_MULTIPLIER ?? '1.25',
    SIGNAL_MIN_EXPECTED_EDGE_BUFFER: process.env.SIGNAL_MIN_EXPECTED_EDGE_BUFFER ?? '0.005',
    SIGNAL_BUY_YES_EDGE_MULTIPLIER: process.env.SIGNAL_BUY_YES_EDGE_MULTIPLIER ?? '1.0',
    SIGNAL_BUY_NO_EDGE_MULTIPLIER: process.env.SIGNAL_BUY_NO_EDGE_MULTIPLIER ?? '1.6',
    SIGNAL_BUY_NO_MIN_ABS_EDGE: process.env.SIGNAL_BUY_NO_MIN_ABS_EDGE ?? '0.1',
    SIGNAL_EXTREME_CONTRARIAN_MID_THRESHOLD: process.env.SIGNAL_EXTREME_CONTRARIAN_MID_THRESHOLD ?? '0.2',
  };

  startAutoRetrainWatcher(childEnv);

  const child = spawn(npmBin, ['run', 'paper:stack'], {
    cwd: process.cwd(),
    env: childEnv,
    stdio: 'inherit',
    windowsHide: true,
  });

  process.once('SIGINT', () => child.kill('SIGINT'));
  process.once('SIGTERM', () => child.kill('SIGTERM'));

  child.on('exit', (code) => {
    process.exitCode = code ?? 0;
  });
};

main().catch((error) => {
  process.stderr.write(`[restart] failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
