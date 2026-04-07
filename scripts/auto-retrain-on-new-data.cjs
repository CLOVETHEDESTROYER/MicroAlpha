#!/usr/bin/env node

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const pythonBin = process.env.AUTO_RETRAIN_PYTHON_BIN ?? 'python';

const args = new Set(process.argv.slice(2));
const onceMode = args.has('--once');
const watchMode = args.has('--watch') || !onceMode;
const forceBootstrap = args.has('--bootstrap-retrain');

if (onceMode && watchMode && args.has('--watch')) {
  process.stderr.write('[auto-retrain] invalid args: use either --once or --watch\n');
  process.exit(1);
}

const readInt = (name, fallback, minValue = 0) => {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.max(minValue, parsed);
};

const readFloat = (name, fallback, minValue = 0) => {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }

  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.max(minValue, parsed);
};

const readBool = (name, fallback) => {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }

  const normalized = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }

  return fallback;
};

const cwd = process.cwd();
const config = {
  pollSeconds: readInt('AUTO_RETRAIN_POLL_SECONDS', 120, 5),
  minNewCycles: readInt('AUTO_RETRAIN_MIN_NEW_CYCLES', 50, 1),
  cooldownSeconds: readInt('AUTO_RETRAIN_COOLDOWN_SECONDS', 600, 0),
  maxConsecutiveFailures: readInt('AUTO_RETRAIN_MAX_CONSECUTIVE_FAILURES', 20, 1),
  restartUnhealthyStack: readBool('AUTO_RETRAIN_RESTART_UNHEALTHY_STACK', true),
  stackHealthUrl: process.env.AUTO_RETRAIN_STACK_HEALTH_URL ?? 'http://localhost:8080/health',
  healthRequestTimeoutMs: readInt('AUTO_RETRAIN_HEALTH_TIMEOUT_MS', 4000, 500),
  stackRestartCooldownSeconds: readInt('AUTO_RETRAIN_STACK_RESTART_COOLDOWN_SECONDS', 300, 0),
  staleCycleMinutes: readInt('AUTO_RETRAIN_STALE_CYCLE_MINUTES', 20, 1),
  bootstrapRetrain: forceBootstrap || readBool('AUTO_RETRAIN_BOOTSTRAP_RETRAIN', false),
  restartAfterTrain: readBool('AUTO_RETRAIN_RESTART_AFTER_TRAIN', true),
  allowSyntheticFallback: readBool('AUTO_RETRAIN_ALLOW_SYNTHETIC_FALLBACK', false),
  tradedOnly: readBool('AUTO_RETRAIN_TRADED_ONLY', false),
  lookbackHours: readInt('AUTO_RETRAIN_LOOKBACK_HOURS', 0, 0),
  snapshotOffsetSeconds: readInt('AUTO_RETRAIN_SNAPSHOT_OFFSET_SECONDS', 60, 1),
  minRows: readInt('AUTO_RETRAIN_MIN_ROWS', 200, 20),
  liqDepthTarget: readFloat('AUTO_RETRAIN_LIQ_DEPTH_TARGET', 500, 1),
  statePath: path.resolve(process.env.AUTO_RETRAIN_STATE_PATH ?? 'research/artifacts/runtime-backups/auto_retrain_state.json'),
  dataPath: path.resolve(process.env.AUTO_RETRAIN_DATA_PATH ?? 'research/artifacts/training_data_live.csv'),
  modelPath: path.resolve(process.env.AUTO_RETRAIN_MODEL_PATH ?? 'research/artifacts/model.json'),
  walkForwardPath: path.resolve(
    process.env.AUTO_RETRAIN_WALK_FORWARD_PATH ?? 'research/artifacts/walk_forward_results.json',
  ),
  backtestPath: path.resolve(
    process.env.AUTO_RETRAIN_BACKTEST_PATH ?? 'research/artifacts/backtest_results_live.json',
  ),
  summaryPath: path.resolve(process.env.AUTO_RETRAIN_SUMMARY_PATH ?? 'research/artifacts/tuning_summary.json'),
  candidateModelPath: path.resolve(
    process.env.AUTO_RETRAIN_CANDIDATE_MODEL_PATH ?? 'research/artifacts/runtime-backups/model_candidate.json',
  ),
  candidateWalkForwardPath: path.resolve(
    process.env.AUTO_RETRAIN_CANDIDATE_WALK_FORWARD_PATH ?? 'research/artifacts/runtime-backups/walk_forward_candidate.json',
  ),
  candidateBacktestPath: path.resolve(
    process.env.AUTO_RETRAIN_CANDIDATE_BACKTEST_PATH ?? 'research/artifacts/runtime-backups/backtest_candidate.json',
  ),
  candidateSummaryPath: path.resolve(
    process.env.AUTO_RETRAIN_CANDIDATE_SUMMARY_PATH ?? 'research/artifacts/runtime-backups/tuning_summary_candidate.json',
  ),
  decisionPath: path.resolve(
    process.env.AUTO_RETRAIN_DECISION_PATH ?? 'research/artifacts/runtime-backups/champion_challenger_decision.json',
  ),
  championObjective: (process.env.AUTO_RETRAIN_CHAMPION_OBJECTIVE ?? 'pnl').toLowerCase() === 'win_rate'
    ? 'win_rate'
    : 'pnl',
  championMinTrades: readInt('AUTO_RETRAIN_CHAMPION_MIN_TRADES', 20, 1),
  championMinPnlDelta: readFloat('AUTO_RETRAIN_CHAMPION_MIN_PNL_DELTA', 0, 0),
  championMinWinRateDelta: readFloat('AUTO_RETRAIN_CHAMPION_MIN_WIN_RATE_DELTA', 0, 0),
  logPath: path.resolve(process.env.AUTO_RETRAIN_LOG_PATH ?? 'run-logs/auto-retrain.log'),
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const formatError = (error) => {
  if (error instanceof Error) {
    if (error.message && error.message.length > 0) {
      return error.message;
    }
    if (error.stack && error.stack.length > 0) {
      return error.stack;
    }
    return error.name;
  }

  if (error && typeof error === 'object') {
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }

  return String(error);
};

const log = (message, meta) => {
  const payload = {
    timestamp: new Date().toISOString(),
    message,
    ...(meta ? { meta } : {}),
  };
  const line = `[auto-retrain] ${JSON.stringify(payload)}`;
  process.stdout.write(`${line}\n`);

  const logDir = path.dirname(config.logPath);
  fs.mkdirSync(logDir, { recursive: true });
  fs.appendFileSync(config.logPath, `${line}\n`, { encoding: 'utf8' });
};

const toPostgresConfig = () => {
  if (process.env.POSTGRES_URL) {
    return { connectionString: process.env.POSTGRES_URL };
  }

  return {
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number.parseInt(process.env.POSTGRES_PORT ?? '5432', 10),
    database: process.env.POSTGRES_DB ?? 'microalpha',
    user: process.env.POSTGRES_USER ?? 'microalpha',
    password: process.env.POSTGRES_PASSWORD ?? 'microalpha',
  };
};

const readJsonFile = (filePath) => {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(content);
};

const writeJsonFile = (filePath, payload) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
};

const copyFileIfExists = (sourcePath, targetPath) => {
  if (!fs.existsSync(sourcePath)) {
    return false;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.copyFileSync(sourcePath, targetPath);
  return true;
};

const toMetricSnapshot = (value) => ({
  trades: Number(value?.trades ?? 0),
  winRate: Number(value?.win_rate ?? 0),
  totalPnl: Number(value?.total_pnl ?? 0),
  avgPnlPerTrade: Number(value?.avg_pnl_per_trade ?? 0),
});

const decideChampion = (summary) => {
  const results = summary?.results ?? {};
  const challenger = toMetricSnapshot(results.tuned_model);
  const championRaw = results.baseline_tuned_thresholds ?? results.baseline_native ?? null;
  const champion = championRaw ? toMetricSnapshot(championRaw) : null;

  if (!champion) {
    return {
      promote: true,
      reason: 'no_baseline_available',
      challenger,
      champion: null,
    };
  }

  if (challenger.trades < config.championMinTrades) {
    return {
      promote: false,
      reason: 'challenger_trades_below_minimum',
      challenger,
      champion,
    };
  }

  if (config.championObjective === 'win_rate') {
    const winRateDelta = challenger.winRate - champion.winRate;
    const pnlDelta = challenger.totalPnl - champion.totalPnl;
    const promote = winRateDelta >= config.championMinWinRateDelta;
    return {
      promote,
      reason: promote ? 'win_rate_improved' : 'win_rate_not_improved',
      challenger,
      champion,
      deltas: {
        winRateDelta,
        pnlDelta,
      },
    };
  }

  const pnlDelta = challenger.totalPnl - champion.totalPnl;
  const winRateDelta = challenger.winRate - champion.winRate;
  const promote = pnlDelta >= config.championMinPnlDelta;
  return {
    promote,
    reason: promote ? 'pnl_improved' : 'pnl_not_improved',
    challenger,
    champion,
    deltas: {
      pnlDelta,
      winRateDelta,
    },
  };
};

const runCommand = (command, commandArgs, label) => {
  log(`running ${label}`, {
    command,
    args: commandArgs.join(' '),
  });

  const result = spawnSync(command, commandArgs, {
    cwd,
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.stdout && result.stdout.trim().length > 0) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr && result.stderr.trim().length > 0) {
    process.stderr.write(result.stderr);
  }

  if (result.status !== 0) {
    throw new Error(`${label} failed (exit=${result.status ?? 'null'})`);
  }
};

const launchPaperRestart = () => {
  fs.mkdirSync(path.resolve('run-logs'), { recursive: true });

  if (process.platform === 'win32') {
    const psScript = [
      `$cmd = 'cd /d "${cwd}" && npm run paper:restart > run-logs\\paper-restart-latest.log 2>&1';`,
      "Start-Process -FilePath cmd.exe -ArgumentList '/c', $cmd -WindowStyle Hidden",
    ].join(' ');

    const launch = spawnSync('powershell', ['-NoProfile', '-Command', psScript], {
      cwd,
      encoding: 'utf8',
    });
    if (launch.status !== 0) {
      throw new Error(
        `failed to launch paper restart via powershell: ${launch.stderr || launch.stdout || 'unknown error'}`,
      );
    }
    return;
  }

  const command = `cd "${cwd}" && ${npmBin} run paper:restart > run-logs/paper-restart-latest.log 2>&1`;
  const child = spawn('sh', ['-lc', command], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
};

const fetchCycleStats = async () => {
  const client = new Client(toPostgresConfig());
  await client.connect();
  try {
    const result = await client.query(
      `
        SELECT
          COUNT(*)::bigint AS cycle_count,
          MAX(timestamp) AS latest_cycle_ts
        FROM bot_events
        WHERE service = 'paper-trader'
          AND message = 'paper-market-cycle-resolved'
      `,
    );

    const row = result.rows[0] ?? {};
    return {
      cycleCount: Number.parseInt(String(row.cycle_count ?? '0'), 10),
      latestCycleTs: row.latest_cycle_ts ? new Date(row.latest_cycle_ts).toISOString() : null,
    };
  } finally {
    await client.end();
  }
};

const fetchStackHealth = async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.healthRequestTimeoutMs);

  try {
    const response = await fetch(config.stackHealthUrl, {
      method: 'GET',
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null);

    return {
      reachable: true,
      httpStatus: response.status,
      status: payload && typeof payload === 'object' && typeof payload.status === 'string'
        ? payload.status
        : 'unknown',
    };
  } catch (error) {
    return {
      reachable: false,
      httpStatus: null,
      status: 'unreachable',
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
};

const isCycleFeedStale = (latestCycleTs) => {
  if (!latestCycleTs) {
    return true;
  }

  const latestMs = Date.parse(latestCycleTs);
  if (!Number.isFinite(latestMs)) {
    return true;
  }

  const ageMs = Date.now() - latestMs;
  return ageMs > config.staleCycleMinutes * 60 * 1000;
};

const defaultState = (cycleCount) => ({
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  lastSeenCycleCount: cycleCount,
  lastRetrainCycleCount: config.bootstrapRetrain ? 0 : cycleCount,
  lastRetrainAt: null,
  lastStackRestartAt: null,
  lastCycleTs: null,
  lastModelVersion: null,
  lastRunOutcome: 'initialized',
  lastError: null,
});

const loadState = (cycleCount) => {
  const parsed = readJsonFile(config.statePath);
  if (!parsed || typeof parsed !== 'object') {
    const initialized = defaultState(cycleCount);
    writeJsonFile(config.statePath, initialized);
    return initialized;
  }

  return {
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastSeenCycleCount: Number.isFinite(parsed.lastSeenCycleCount) ? parsed.lastSeenCycleCount : cycleCount,
    lastRetrainCycleCount: Number.isFinite(parsed.lastRetrainCycleCount)
      ? parsed.lastRetrainCycleCount
      : (config.bootstrapRetrain ? 0 : cycleCount),
    lastRetrainAt: typeof parsed.lastRetrainAt === 'string' ? parsed.lastRetrainAt : null,
    lastStackRestartAt: typeof parsed.lastStackRestartAt === 'string' ? parsed.lastStackRestartAt : null,
    lastCycleTs: typeof parsed.lastCycleTs === 'string' ? parsed.lastCycleTs : null,
    lastModelVersion: typeof parsed.lastModelVersion === 'string' ? parsed.lastModelVersion : null,
    lastRunOutcome: typeof parsed.lastRunOutcome === 'string' ? parsed.lastRunOutcome : 'initialized',
    lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
  };
};

const writeState = (state) => {
  state.updatedAt = new Date().toISOString();
  writeJsonFile(config.statePath, state);
};

const backupArtifact = () => {
  if (!fs.existsSync(config.modelPath)) {
    return null;
  }

  const stamp = new Date().toISOString()
    .replaceAll('-', '')
    .replaceAll(':', '')
    .replace('T', '_')
    .replace(/\.\d+Z$/, '');
  const backupDir = path.dirname(config.statePath);
  const backupPath = path.join(backupDir, `model_before_auto_retrain_${stamp}.json`);
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.copyFileSync(config.modelPath, backupPath);
  return backupPath;
};

const runRetrainPipeline = async () => {
  const baselineArtifactPath = backupArtifact();

  const buildArgs = [
    '-m',
    'research.training.build_dataset',
    '--out',
    config.dataPath,
    '--lookback-hours',
    String(config.lookbackHours),
    '--snapshot-offset-seconds',
    String(config.snapshotOffsetSeconds),
    '--liq-depth-target',
    String(config.liqDepthTarget),
    '--min-rows',
    String(config.minRows),
  ];
  if (config.tradedOnly) {
    buildArgs.push('--traded-only');
  }
  runCommand(pythonBin, buildArgs, 'build live dataset');

  const tuneArgs = [
    '-m',
    'research.training.tune_model',
    '--data',
    config.dataPath,
    '--artifact-out',
    config.candidateModelPath,
    '--walk-forward-out',
    config.candidateWalkForwardPath,
    '--backtest-out',
    config.candidateBacktestPath,
    '--summary-out',
    config.candidateSummaryPath,
  ];
  if (baselineArtifactPath) {
    tuneArgs.push('--baseline-artifact', baselineArtifactPath);
  }
  if (config.allowSyntheticFallback) {
    tuneArgs.push('--allow-synthetic-fallback');
  }

  runCommand(pythonBin, tuneArgs, 'tune model and backtest');

  const challengerArtifact = readJsonFile(config.candidateModelPath) ?? {};
  const candidateSummary = readJsonFile(config.candidateSummaryPath) ?? {};
  const decision = decideChampion(candidateSummary);

  const promoted = decision.promote;
  if (promoted) {
    copyFileIfExists(config.candidateModelPath, config.modelPath);
    copyFileIfExists(config.candidateWalkForwardPath, config.walkForwardPath);
    copyFileIfExists(config.candidateBacktestPath, config.backtestPath);
    copyFileIfExists(config.candidateSummaryPath, config.summaryPath);
  }

  const activeArtifact = readJsonFile(config.modelPath) ?? {};
  const decisionRecord = {
    timestamp: new Date().toISOString(),
    objective: config.championObjective,
    minTrades: config.championMinTrades,
    minPnlDelta: config.championMinPnlDelta,
    minWinRateDelta: config.championMinWinRateDelta,
    promoted,
    reason: decision.reason,
    challengerMetrics: decision.challenger,
    championMetrics: decision.champion,
    deltas: decision.deltas ?? null,
    activeModelVersion: activeArtifact?.version ?? null,
    candidateModelVersion: challengerArtifact?.version ?? null,
    baselineArtifactPath,
    activeModelPath: config.modelPath,
    candidateModelPath: config.candidateModelPath,
  };
  writeJsonFile(config.decisionPath, decisionRecord);

  return {
    modelVersion: typeof activeArtifact.version === 'string' ? activeArtifact.version : null,
    baselineArtifactPath,
    recommendedThresholds: promoted ? (candidateSummary.walk_forward_recommended_thresholds ?? null) : null,
    promoted,
    decisionReason: decision.reason,
    decision,
    decisionPath: config.decisionPath,
  };
};

const shouldSkipForCooldown = (state) => {
  if (!state.lastRetrainAt || config.cooldownSeconds <= 0) {
    return false;
  }

  const lastMs = Date.parse(state.lastRetrainAt);
  if (!Number.isFinite(lastMs)) {
    return false;
  }

  const elapsedSeconds = Math.floor((Date.now() - lastMs) / 1000);
  return elapsedSeconds < config.cooldownSeconds;
};

const shouldSkipStackRestartCooldown = (state) => {
  if (!state.lastStackRestartAt || config.stackRestartCooldownSeconds <= 0) {
    return false;
  }

  const lastMs = Date.parse(state.lastStackRestartAt);
  if (!Number.isFinite(lastMs)) {
    return false;
  }

  const elapsedSeconds = Math.floor((Date.now() - lastMs) / 1000);
  return elapsedSeconds < config.stackRestartCooldownSeconds;
};

const maybeRestartForHealth = async (state, cycleStats) => {
  if (!config.restartUnhealthyStack) {
    return;
  }

  const health = await fetchStackHealth();
  const cycleStale = isCycleFeedStale(cycleStats.latestCycleTs);
  const unhealthy = !health.reachable || health.status !== 'ok' || cycleStale;

  if (!unhealthy) {
    return;
  }

  if (shouldSkipStackRestartCooldown(state)) {
    log('stack health degraded but restart cooldown still active', {
      stackHealth: health,
      cycleStale,
      lastStackRestartAt: state.lastStackRestartAt,
      stackRestartCooldownSeconds: config.stackRestartCooldownSeconds,
    });
    return;
  }

  launchPaperRestart();
  state.lastStackRestartAt = new Date().toISOString();
  state.lastRunOutcome = 'recovered:stack_restart';
  state.lastError = null;
  writeState(state);
  log('triggered paper restart due to unhealthy stack', {
    stackHealth: health,
    cycleStale,
    latestCycleTs: cycleStats.latestCycleTs,
    staleCycleMinutes: config.staleCycleMinutes,
  });
};

const runIteration = async (state) => {
  const cycleStats = await fetchCycleStats();
  state.lastSeenCycleCount = cycleStats.cycleCount;
  state.lastCycleTs = cycleStats.latestCycleTs;

  const newCycles = Math.max(0, cycleStats.cycleCount - state.lastRetrainCycleCount);

  log('cycle snapshot', {
    cycleCount: cycleStats.cycleCount,
    newCyclesSinceRetrain: newCycles,
    lastRetrainCycleCount: state.lastRetrainCycleCount,
    latestCycleTs: cycleStats.latestCycleTs,
    minNewCyclesTrigger: config.minNewCycles,
  });

  await maybeRestartForHealth(state, cycleStats);

  if (newCycles < config.minNewCycles) {
    state.lastRunOutcome = 'skipped:not_enough_new_cycles';
    state.lastError = null;
    writeState(state);
    return;
  }

  if (shouldSkipForCooldown(state)) {
    state.lastRunOutcome = 'skipped:cooldown';
    state.lastError = null;
    writeState(state);
    log('skip due to cooldown window', {
      cooldownSeconds: config.cooldownSeconds,
      lastRetrainAt: state.lastRetrainAt,
    });
    return;
  }

  const retrainResult = await runRetrainPipeline();
  const afterStats = await fetchCycleStats();

  state.lastRetrainAt = new Date().toISOString();
  state.lastRetrainCycleCount = afterStats.cycleCount;
  state.lastSeenCycleCount = afterStats.cycleCount;
  state.lastCycleTs = afterStats.latestCycleTs;
  state.lastModelVersion = retrainResult.modelVersion;
  state.lastRunOutcome = retrainResult.promoted ? 'success:promoted' : 'success:kept_champion';
  state.lastError = null;
  writeState(state);

  log('auto-retrain success', {
    modelVersion: retrainResult.modelVersion,
    baselineArtifactPath: retrainResult.baselineArtifactPath,
    recommendedThresholds: retrainResult.recommendedThresholds,
    promoted: retrainResult.promoted,
    decisionReason: retrainResult.decisionReason,
    decisionPath: retrainResult.decisionPath,
    decision: retrainResult.decision,
    cycleCountAfter: afterStats.cycleCount,
  });

  if (config.restartAfterTrain) {
    launchPaperRestart();
    log('triggered paper restart after retrain', {
      logFile: 'run-logs/paper-restart-latest.log',
    });
  }
};

const summarizeConfig = () => ({
  mode: onceMode ? 'once' : 'watch',
  pollSeconds: config.pollSeconds,
  minNewCycles: config.minNewCycles,
  cooldownSeconds: config.cooldownSeconds,
  maxConsecutiveFailures: config.maxConsecutiveFailures,
  restartAfterTrain: config.restartAfterTrain,
  restartUnhealthyStack: config.restartUnhealthyStack,
  stackHealthUrl: config.stackHealthUrl,
  stackRestartCooldownSeconds: config.stackRestartCooldownSeconds,
  staleCycleMinutes: config.staleCycleMinutes,
  bootstrapRetrain: config.bootstrapRetrain,
  lookbackHours: config.lookbackHours,
  tradedOnly: config.tradedOnly,
  championObjective: config.championObjective,
  championMinTrades: config.championMinTrades,
  championMinPnlDelta: config.championMinPnlDelta,
  championMinWinRateDelta: config.championMinWinRateDelta,
  dataPath: config.dataPath,
  modelPath: config.modelPath,
  candidateModelPath: config.candidateModelPath,
  decisionPath: config.decisionPath,
  statePath: config.statePath,
  logPath: config.logPath,
});

const main = async () => {
  log('starting auto-retrain runner', summarizeConfig());

  const initialStats = await fetchCycleStats();
  const state = loadState(initialStats.cycleCount);

  if (config.bootstrapRetrain && state.lastRetrainCycleCount !== 0) {
    state.lastRetrainCycleCount = 0;
    state.lastRunOutcome = 'bootstrap_reset';
    writeState(state);
    log('bootstrap retrain enabled, reset last retrain cycle count to zero');
  }

  if (onceMode) {
    await runIteration(state);
    log('auto-retrain once mode complete');
    return;
  }

  let shouldStop = false;
  process.once('SIGINT', () => {
    shouldStop = true;
    log('received SIGINT, stopping auto-retrain watcher');
  });
  process.once('SIGTERM', () => {
    shouldStop = true;
    log('received SIGTERM, stopping auto-retrain watcher');
  });

  let consecutiveFailures = 0;
  while (!shouldStop) {
    try {
      await runIteration(state);
      consecutiveFailures = 0;
    } catch (error) {
      consecutiveFailures += 1;
      const message = formatError(error);
      state.lastRunOutcome = 'failed';
      state.lastError = message;
      writeState(state);
      log('auto-retrain iteration failed', {
        consecutiveFailures,
        maxConsecutiveFailures: config.maxConsecutiveFailures,
        error: message,
      });

      if (consecutiveFailures >= config.maxConsecutiveFailures) {
        throw new Error(`too many consecutive failures (${consecutiveFailures})`);
      }
    }

    if (shouldStop) {
      break;
    }

    await sleep(config.pollSeconds * 1000);
  }
};

main().catch((error) => {
  const message = formatError(error);
  log('auto-retrain process failed', { error: message });
  process.exitCode = 1;
});
