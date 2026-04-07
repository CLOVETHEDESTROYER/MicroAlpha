import path from 'node:path';

import { createLogger } from '@microalpha/core';
import { createClient } from 'redis';

import { PaperBroker } from '../broker/paperBroker';
import type { TraderRuntimeConfig } from '../config';
import { RiskEngine } from '../risk/riskEngine';
import { loadModelArtifact } from '../signal/artifactLoader';
import { evaluateSignal, type FeatureSnapshot, type SignalResult } from '../signal/signalEngine';
import { computeConvictionSizing } from './convictionSizing';
import { computeExplorationDecision, parseExplorationReasonSet } from './explorationPolicy';
import { parseFeatureSnapshot } from './featureSnapshot';
import { createEventStreamPublisher } from './eventStreamPublisher';
import type { BotEvent } from './eventTypes';

const logger = createLogger('paper-trader');

type RedisClient = ReturnType<typeof createClient>;

const DEFAULT_GAMMA_API_URL = 'https://gamma-api.polymarket.com';
const MIN_TRADEABLE_TIME_TO_EXPIRY_SECONDS = 15;
const SNAPSHOT_FRESHNESS_MS = 15_000;
const HIGH_CONVICTION_MAX_NOTIONAL_USD = 20;

interface MarketMetadata {
  marketId: string;
  canonicalId: string;
  slug: string;
  expiryTsMs: number;
}

interface SettlementRecord {
  marketId: string;
  slug: string;
  resolvedAt: string;
  outcome: 'yes' | 'no';
  pnl: number;
  won: boolean;
  yesQty: number;
  noQty: number;
}

interface CycleResolutionRecord {
  marketId: string;
  slug: string;
  resolvedAt: string;
  outcome: 'yes' | 'no';
  traded: boolean;
  pnl: number;
  won: boolean;
}

interface BtcTrackerSnapshot {
  marketId: string;
  slug: string;
  timestamp: string;
  expiryTs: string;
  timeToExpirySeconds: number;
  yesMid: number;
  yesSpread: number;
  upProbability: number;
  downProbability: number;
}

interface LatestFeatureState {
  timestamp: string;
  yesMid: number;
  yesSpread: number;
}

interface ExecutedTradeContext {
  marketId: string;
  action: 'buy_yes' | 'buy_no';
  policyAction: 'buy_yes' | 'buy_no' | 'hold';
  policyReason: SignalResult['reason'];
  edge: number;
  yesMid: number;
  yesSpread: number;
  liqScore: number;
  timeToExpirySeconds: number;
  momentum30s: number;
  rv60s: number;
  imbalanceTop5: number;
  timestamp: string;
  isExplorationTrade: boolean;
}

interface ShadowDecisionRecord {
  marketId: string;
  slug: string;
  timestamp: string;
  modelAction: 'buy_yes' | 'buy_no';
  policyAction: 'buy_yes' | 'buy_no' | 'hold';
  policyReason: SignalResult['reason'];
  edge: number;
  pUp: number;
  yesMid: number;
  yesSpread: number;
  liqScore: number;
  timeToExpirySeconds: number;
  thresholds: SignalResult['thresholds'];
  explorationEligible: boolean;
  explorationSelected: boolean;
  explorationSample: number;
  explorationEdgeGap: number;
  explorationThreshold: number;
}

interface ShadowCycleRecord {
  marketId: string;
  slug: string;
  resolvedAt: string;
  outcome: 'yes' | 'no';
  modelAction: 'buy_yes' | 'buy_no';
  modelWon: boolean;
  modelHypotheticalPnl: number;
  policyAction: 'buy_yes' | 'buy_no' | 'hold';
  policyReason: SignalResult['reason'];
  policyWouldTrade: boolean;
  policyWon: boolean;
  policyHypotheticalPnl: number;
  edge: number;
  pUp: number;
  yesMid: number;
  yesSpread: number;
  liqScore: number;
  timeToExpirySeconds: number;
  explorationEligible: boolean;
  explorationSelected: boolean;
}

interface PatternAggregate {
  trades: number;
  wins: number;
  totalPnl: number;
  totalAbsEdge: number;
}

interface PatternSummaryRow {
  bucket: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  avgAbsEdge: number;
}

interface GammaMarketRaw {
  id?: string;
  conditionId?: string;
  condition_id?: string;
  slug?: string;
  question?: string;
  endDate?: string;
  end_date_iso?: string;
  closed?: boolean;
  outcomes?: string[] | string;
  outcomePrices?: string[] | string;
  outcome_prices?: string[] | string;
  winner?: string;
  resolvedOutcome?: string;
}

const initPatternAggregate = (): PatternAggregate => ({
  trades: 0,
  wins: 0,
  totalPnl: 0,
  totalAbsEdge: 0,
});

const updatePatternAggregate = (
  map: Map<string, PatternAggregate>,
  bucket: string,
  won: boolean,
  pnl: number,
  absEdge: number,
): void => {
  const current = map.get(bucket) ?? initPatternAggregate();
  current.trades += 1;
  current.wins += won ? 1 : 0;
  current.totalPnl += pnl;
  current.totalAbsEdge += absEdge;
  map.set(bucket, current);
};

const summarizePatternAggregates = (map: Map<string, PatternAggregate>): PatternSummaryRow[] =>
  Array.from(map.entries())
    .map(([bucket, aggregate]) => {
      const losses = aggregate.trades - aggregate.wins;
      const winRate = aggregate.trades > 0 ? aggregate.wins / aggregate.trades : 0;
      const avgPnl = aggregate.trades > 0 ? aggregate.totalPnl / aggregate.trades : 0;
      const avgAbsEdge = aggregate.trades > 0 ? aggregate.totalAbsEdge / aggregate.trades : 0;

      return {
        bucket,
        trades: aggregate.trades,
        wins: aggregate.wins,
        losses,
        winRate,
        totalPnl: aggregate.totalPnl,
        avgPnl,
        avgAbsEdge,
      };
    })
    .sort((a, b) => b.trades - a.trades)
    .slice(0, 12);

const yesMidBucket = (yesMid: number): string => {
  if (yesMid < 0.2) {
    return '<0.2';
  }

  if (yesMid < 0.4) {
    return '0.2-0.4';
  }

  if (yesMid < 0.6) {
    return '0.4-0.6';
  }

  if (yesMid < 0.8) {
    return '0.6-0.8';
  }

  return '0.8+';
};

const absEdgeBucket = (absEdge: number): string => {
  if (absEdge < 0.08) {
    return '0.05-0.08';
  }

  if (absEdge < 0.12) {
    return '0.08-0.12';
  }

  if (absEdge < 0.18) {
    return '0.12-0.18';
  }

  return '0.18+';
};

const buildBotEvent = (
  level: BotEvent['level'],
  message: string,
  metaJson: Record<string, unknown>,
): BotEvent => ({
  timestamp: new Date().toISOString(),
  level,
  service: 'paper-trader',
  message,
  metaJson,
});

const createRedis = async (config: TraderRuntimeConfig): Promise<RedisClient> => {
  const redis = createClient({
    url: config.redisUrl,
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 250, 5_000),
    },
  });

  redis.on('error', (error: Error) => {
    logger.error('paper-trader redis error', { error: error.message });
  });

  redis.on('reconnecting', () => {
    logger.warn('paper-trader redis reconnecting');
  });

  await redis.connect();
  logger.info('paper-trader redis connected');

  return redis;
};

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const envPositiveNumber = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
};

const envBooleanFlag = (value: string | undefined, fallback: boolean): boolean => {
  if (!value) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }

  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }

  return fallback;
};

const envUnitInterval = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.max(0, Math.min(1, parsed));
};

const normalizedModulo = (value: number, divisor: number): number => ((value % divisor) + divisor) % divisor;

const isCadenceSelected = (
  expiryTsMs: number | undefined,
  everyNCycles: number,
  cycleOffset: number,
): boolean => {
  if (everyNCycles <= 1) {
    return true;
  }

  if (!Number.isFinite(expiryTsMs)) {
    return false;
  }

  const fiveMinuteBucket = Math.floor((expiryTsMs as number) / (5 * 60 * 1_000));
  return normalizedModulo(fiveMinuteBucket, everyNCycles) === normalizedModulo(cycleOffset, everyNCycles);
};

const inferExpiryFromSnapshot = (snapshot: FeatureSnapshot): number | null => {
  const timestampMs = Date.parse(snapshot.timestamp);
  if (!Number.isFinite(timestampMs)) {
    return null;
  }

  if (!Number.isFinite(snapshot.time_to_expiry)) {
    return null;
  }

  return timestampMs + snapshot.time_to_expiry * 1_000;
};

const MARKET_ID_REGEX = /^0x[a-f0-9]{64}$/i;
const MARKET_SLUG_REGEX = /^[a-z0-9-]{8,}$/i;

const parseCommaSeparated = (value: string | undefined): string[] => {
  if (!value || value.trim().length === 0) {
    return [];
  }

  const extracted = new Set<string>();
  const add = (candidate: string): void => {
    const normalized = candidate.trim().toLowerCase();
    if (normalized.length === 0) {
      return;
    }

    if (MARKET_ID_REGEX.test(normalized) || MARKET_SLUG_REGEX.test(normalized)) {
      extracted.add(normalized);
    }
  };

  const tokens = value
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  for (const token of tokens) {
    if (token.startsWith('http://') || token.startsWith('https://')) {
      try {
        const parsed = new URL(token);
        const marketParam = parsed.searchParams.get('market');
        if (marketParam) {
          add(marketParam);
        }

        const eventMatch = parsed.pathname.match(/\/event\/([a-z0-9-]+)/i);
        if (eventMatch) {
          add(eventMatch[1]);
        }
      } catch {
        // Ignore invalid URL-like tokens.
      }
      continue;
    }

    add(token);
  }

  const embeddedMarketRegex = /[?&]market=([a-z0-9-]+)/gi;
  for (const match of value.matchAll(embeddedMarketRegex)) {
    add(match[1] ?? '');
  }

  const embeddedEventRegex = /polymarket\.com\/event\/([a-z0-9-]+)/gi;
  for (const match of value.matchAll(embeddedEventRegex)) {
    add(match[1] ?? '');
  }

  const embeddedConditionRegex = /0x[a-f0-9]{64}/gi;
  for (const match of value.matchAll(embeddedConditionRegex)) {
    add(match[0] ?? '');
  }

  return Array.from(extracted.values());
};

const proposedNotionalForSignal = (signalAction: 'buy_yes' | 'buy_no', yesMid: number, tradeSize: number): number => {
  if (signalAction === 'buy_yes') {
    return tradeSize * yesMid;
  }

  return tradeSize * (1 - yesMid);
};

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

const isActionWin = (action: 'buy_yes' | 'buy_no', outcome: 'yes' | 'no'): boolean =>
  (action === 'buy_yes' && outcome === 'yes') || (action === 'buy_no' && outcome === 'no');

const computeHypotheticalPnl = (
  action: 'buy_yes' | 'buy_no',
  outcome: 'yes' | 'no',
  yesMid: number,
  yesSpread: number,
  notionalUsd: number,
  slippageBps: number,
): number => {
  if (!Number.isFinite(yesMid) || yesMid <= 0 || yesMid >= 1) {
    return 0;
  }

  const halfSpread = yesSpread / 2;
  const slippageMultiplier = 1 + slippageBps / 10_000;
  const sideMid = action === 'buy_yes' ? yesMid : (1 - yesMid);
  const fillPrice = clamp((sideMid + halfSpread) * slippageMultiplier, 0, 1);
  if (!Number.isFinite(fillPrice) || fillPrice <= 0) {
    return 0;
  }

  const quantity = notionalUsd / fillPrice;
  const payout = isActionWin(action, outcome) ? 1 : 0;
  return quantity * (payout - fillPrice);
};

const parseArrayField = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map((entry) => String(entry).trim())
      .filter((entry) => entry.length > 0);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return [];
    }

    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed
            .map((entry) => String(entry).trim())
            .filter((entry) => entry.length > 0);
        }
      } catch {
        return [];
      }
    }

    return [trimmed];
  }

  return [];
};

const normalizeLabel = (value: string): string => value.trim().toLowerCase();

const parseResolvedOutcome = (market: GammaMarketRaw, confidence: number): 'yes' | 'no' | null => {
  const winner = String(market.winner ?? market.resolvedOutcome ?? '').toLowerCase();
  if (winner === 'yes' || winner === 'up') {
    return 'yes';
  }

  if (winner === 'no' || winner === 'down') {
    return 'no';
  }

  const labels = parseArrayField(market.outcomes).map((entry) => normalizeLabel(entry));
  const prices = parseArrayField(market.outcomePrices ?? market.outcome_prices)
    .map((entry) => Number(entry))
    .filter((entry) => Number.isFinite(entry));

  if (prices.length < 2) {
    return null;
  }

  const yesIndex = labels.findIndex((label) => label === 'yes' || label === 'up');
  const noIndex = labels.findIndex((label) => label === 'no' || label === 'down');

  const resolvedYesIndex = yesIndex >= 0 ? yesIndex : 0;
  const resolvedNoIndex = noIndex >= 0 ? noIndex : 1;

  const yesPrice = prices[resolvedYesIndex];
  const noPrice = prices[resolvedNoIndex];

  if (!Number.isFinite(yesPrice) || !Number.isFinite(noPrice)) {
    return null;
  }

  if (yesPrice >= confidence && yesPrice > noPrice) {
    return 'yes';
  }

  if (noPrice >= confidence && noPrice > yesPrice) {
    return 'no';
  }

  if (market.closed) {
    return yesPrice >= noPrice ? 'yes' : 'no';
  }

  return null;
};

const toMarketMetadata = (lookupKey: string, market: GammaMarketRaw): MarketMetadata | null => {
  const expiryRaw = market.endDate ?? market.end_date_iso;
  const expiryTsMs = expiryRaw ? Date.parse(expiryRaw) : NaN;

  if (!Number.isFinite(expiryTsMs)) {
    return null;
  }

  const canonicalId = String(market.conditionId ?? market.condition_id ?? lookupKey).trim();
  if (canonicalId.length === 0) {
    return null;
  }

  return {
    marketId: lookupKey,
    canonicalId,
    slug: market.slug ?? market.question ?? lookupKey,
    expiryTsMs,
  };
};

const fetchGammaMarket = async (gammaApiUrl: string, marketRef: string): Promise<GammaMarketRaw | null> => {
  const queries = [
    new URLSearchParams({
      condition_ids: marketRef,
      limit: '1',
    }).toString(),
    new URLSearchParams({
      id: marketRef,
      limit: '1',
    }).toString(),
    new URLSearchParams({
      slug: marketRef,
      limit: '1',
    }).toString(),
    new URLSearchParams({
      search: marketRef,
      limit: '25',
    }).toString(),
  ];

  for (const query of queries) {
    const response = await fetch(`${gammaApiUrl}/markets?${query}`);
    if (!response.ok) {
      continue;
    }

    const payload = (await response.json()) as unknown;
    if (!Array.isArray(payload) || payload.length === 0) {
      continue;
    }

    const exact = payload.find((entry) => {
      if (!entry || typeof entry !== 'object') {
        return false;
      }

      const raw = entry as GammaMarketRaw;
      const conditionId = String(raw.conditionId ?? raw.condition_id ?? '');
      const id = String(raw.id ?? '');
      const slug = String(raw.slug ?? '');

      return conditionId === marketRef || id === marketRef || slug === marketRef;
    });

    if (exact && typeof exact === 'object') {
      return exact as GammaMarketRaw;
    }
  }

  return null;
};

const buildBtcTrackerSnapshot = (
  latestFeatureByMarket: Map<string, LatestFeatureState>,
  metadataByMarket: Map<string, MarketMetadata>,
  nowMs: number,
): BtcTrackerSnapshot | null => {
  const candidates: Array<{
    marketId: string;
    metadata: MarketMetadata;
    feature: LatestFeatureState;
  }> = [];

  for (const [marketId, feature] of latestFeatureByMarket.entries()) {
    const metadata = metadataByMarket.get(marketId);
    if (!metadata) {
      continue;
    }

    candidates.push({ marketId, metadata, feature });
  }

  if (candidates.length === 0) {
    return null;
  }

  const activeCandidates = candidates.filter((entry) => entry.metadata.expiryTsMs > nowMs);
  const selected = (activeCandidates.length > 0 ? activeCandidates : candidates).sort((a, b) => {
    const aDistance = Math.abs(a.metadata.expiryTsMs - nowMs);
    const bDistance = Math.abs(b.metadata.expiryTsMs - nowMs);
    return aDistance - bDistance;
  })[0];

  const timeToExpirySeconds = Math.max(0, Math.floor((selected.metadata.expiryTsMs - nowMs) / 1_000));

  return {
    marketId: selected.marketId,
    slug: selected.metadata.slug,
    timestamp: selected.feature.timestamp,
    expiryTs: new Date(selected.metadata.expiryTsMs).toISOString(),
    timeToExpirySeconds,
    yesMid: selected.feature.yesMid,
    yesSpread: selected.feature.yesSpread,
    upProbability: selected.feature.yesMid,
    downProbability: Math.max(0, 1 - selected.feature.yesMid),
  };
};

const selectPrimaryTradeMarkets = (
  snapshots: FeatureSnapshot[],
  hasExplicitAllowList: boolean,
): Set<string> | null => {
  if (hasExplicitAllowList) {
    return null;
  }

  const nowMs = Date.now();
  const nonExpired = snapshots.filter(
    (snapshot) => {
      if (!Number.isFinite(snapshot.time_to_expiry) || snapshot.time_to_expiry <= MIN_TRADEABLE_TIME_TO_EXPIRY_SECONDS) {
        return false;
      }

      const snapshotTsMs = Date.parse(snapshot.timestamp);
      if (!Number.isFinite(snapshotTsMs)) {
        return false;
      }

      return nowMs - snapshotTsMs <= SNAPSHOT_FRESHNESS_MS;
    },
  );
  if (nonExpired.length === 0) {
    return null;
  }

  const nearWindow = nonExpired.filter((snapshot) => snapshot.time_to_expiry <= 8 * 60);
  const pool = nearWindow.length > 0 ? nearWindow : nonExpired;

  let selected = pool[0];
  for (const candidate of pool) {
    if (candidate.time_to_expiry < selected.time_to_expiry) {
      selected = candidate;
    }
  }

  return new Set<string>([selected.marketId]);
};

export const runPaperTradingService = async (config: TraderRuntimeConfig): Promise<void> => {
  const artifactPath = path.resolve(config.modelArtifactPath);
  const artifact = await loadModelArtifact(artifactPath);

  const redis = await createRedis(config);
  const publisher = await createEventStreamPublisher(config);

  const broker = new PaperBroker({
    initialCapital: config.paperInitialCapital,
    tradeSize: config.paperTradeSize,
    slippageBps: config.paperSlippageBps,
    maxPositionPctPerMarket: config.riskMaxPositionPctPerMarket,
    maxTotalExposurePct: config.riskMaxTotalExposurePct,
  });

  const riskEngine = new RiskEngine(
    {
      maxDailyLossPct: config.riskMaxDailyLossPct,
      maxPositionPctPerMarket: config.riskMaxPositionPctPerMarket,
      maxTotalExposurePct: config.riskMaxTotalExposurePct,
      killSwitchWindowSeconds: config.riskKillSwitchWindowSeconds,
      killSwitchWsDisconnectThreshold: config.riskKillSwitchWsDisconnectThreshold,
      killSwitchOrderRejectThreshold: config.riskKillSwitchOrderRejectThreshold,
      killSwitchLatencySpikeThreshold: config.riskKillSwitchLatencySpikeThreshold,
      killSwitchCooldownSeconds: config.riskKillSwitchCooldownSeconds,
    },
    config.paperInitialCapital,
  );

  const gammaApiUrl = process.env.POLYMARKET_GAMMA_API_URL ?? DEFAULT_GAMMA_API_URL;
  const resolutionPollMs = envPositiveNumber(process.env.PAPER_RESOLUTION_POLL_SECONDS, 15) * 1_000;
  const resolutionGraceMs = envPositiveNumber(process.env.PAPER_RESOLUTION_GRACE_SECONDS, 60) * 1_000;
  const resolutionConfidence = envPositiveNumber(process.env.PAPER_RESOLUTION_CONFIDENCE, 0.98);
  const settlementHistoryLimit = envPositiveNumber(process.env.PAPER_SETTLEMENT_HISTORY_LIMIT, 30);
  const trackedMarketsFromEnv = parseCommaSeparated(process.env.PAPER_TRACK_MARKETS);
  const maxOpenPositions = Math.max(1, Math.floor(envPositiveNumber(process.env.PAPER_MAX_OPEN_POSITIONS, 1)));
  const tradeEveryNCycles = Math.max(1, Math.floor(envPositiveNumber(process.env.PAPER_TRADE_EVERY_N_CYCLES, 1)));
  const tradeCycleOffsetRaw = Number(process.env.PAPER_TRADE_CYCLE_OFFSET ?? '0');
  const tradeCycleOffset = Number.isFinite(tradeCycleOffsetRaw) ? Math.floor(tradeCycleOffsetRaw) : 0;
  const forceTradeOnCadence = envBooleanFlag(process.env.PAPER_FORCE_TRADE_ON_CADENCE, false);
  const paperEntryMinTteSeconds = Math.floor(envPositiveNumber(process.env.PAPER_ENTRY_MIN_TTE_SECONDS, 45));
  const paperEntryMaxTteSeconds = Math.max(
    paperEntryMinTteSeconds,
    Math.floor(envPositiveNumber(process.env.PAPER_ENTRY_MAX_TTE_SECONDS, 120)),
  );

  const minimumTradeNotionalUsd = Math.max(config.paperMinTradeNotionalUsd, config.polymarketMinOrderNotionalUsd);
  const targetTradeNotionalUsd = Math.max(config.paperTargetTradeNotionalUsd, minimumTradeNotionalUsd);
  const convictionSizingEnabled = envBooleanFlag(process.env.PAPER_DYNAMIC_NOTIONAL_ENABLED, true);
  const configuredMaxTradeNotionalUsd = Math.max(
    targetTradeNotionalUsd,
    envPositiveNumber(process.env.PAPER_MAX_TRADE_NOTIONAL_USD, targetTradeNotionalUsd),
  );
  const maxTradeNotionalUsd = Math.max(configuredMaxTradeNotionalUsd, HIGH_CONVICTION_MAX_NOTIONAL_USD);
  const convictionEdgeLow = envPositiveNumber(process.env.PAPER_CONVICTION_EDGE_LOW, artifact.thresholds.min_edge);
  const convictionEdgeHigh = Math.max(
    convictionEdgeLow,
    envPositiveNumber(process.env.PAPER_CONVICTION_EDGE_HIGH, Math.max(convictionEdgeLow * 3, convictionEdgeLow)),
  );
  const shadowEnabled = envBooleanFlag(process.env.PAPER_SHADOW_ENABLED, true);
  const shadowNotionalUsd = Math.max(
    minimumTradeNotionalUsd,
    envPositiveNumber(process.env.PAPER_SHADOW_NOTIONAL_USD, minimumTradeNotionalUsd),
  );
  const explorationEnabled = envBooleanFlag(process.env.PAPER_EXPLORATION_ENABLED, true);
  const explorationRate = envUnitInterval(process.env.PAPER_EXPLORATION_RATE, 0.1);
  const explorationNotionalUsd = Math.max(
    minimumTradeNotionalUsd,
    envPositiveNumber(process.env.PAPER_EXPLORATION_NOTIONAL_USD, minimumTradeNotionalUsd),
  );
  const explorationMaxEdgeGap = envPositiveNumber(process.env.PAPER_EXPLORATION_MAX_EDGE_GAP, 0.01);
  const explorationEligibleReasons = parseExplorationReasonSet(process.env.PAPER_EXPLORATION_REASONS);

  const observedMarketIds = new Set<string>(trackedMarketsFromEnv);
  const allowedMarketIds = new Set<string>(trackedMarketsFromEnv);
  const marketMetadataCache = new Map<string, MarketMetadata>();
  const latestFeatureByMarket = new Map<string, LatestFeatureState>();
  const resolvedCycleMarketIds = new Set<string>();
  const resolvedOutcomeByMarket = new Map<string, 'yes' | 'no'>();
  const shadowDecisionByMarket = new Map<string, ShadowDecisionRecord>();

  const recentSettlements: SettlementRecord[] = [];
  const recentCycles: CycleResolutionRecord[] = [];
  const recentShadowCycles: ShadowCycleRecord[] = [];
  const tradeContextByMarket = new Map<string, ExecutedTradeContext>();
  const actionPatternAggregates = new Map<string, PatternAggregate>();
  const yesMidPatternAggregates = new Map<string, PatternAggregate>();
  const edgePatternAggregates = new Map<string, PatternAggregate>();

  let settledMarkets = 0;
  let settlementWins = 0;
  let settlementLosses = 0;
  let cycleResolved = 0;
  let cycleYesCount = 0;
  let cycleNoCount = 0;
  let shadowSettledCycles = 0;
  let shadowModelWins = 0;
  let shadowPolicyWouldTradeCycles = 0;
  let shadowPolicyWouldTradeWins = 0;
  let explorationSignalsEligible = 0;
  let explorationSignalsSelected = 0;
  let explorationTradesExecuted = 0;
  let explorationSettledMarkets = 0;
  let explorationWins = 0;
  let explorationLosses = 0;
  let explorationTotalPnl = 0;

  const lastFeatureTimestamp = new Map<string, string>();
  const lastTradeTimestampMs = new Map<string, number>();

  const recordPatternOutcome = (
    marketIds: string[],
    won: boolean,
    pnl: number,
  ): ExecutedTradeContext | null => {
    const context =
      marketIds
        .map((marketId) => tradeContextByMarket.get(marketId))
        .find((candidate): candidate is ExecutedTradeContext => candidate !== undefined)
      ?? null;

    if (!context) {
      return null;
    }

    const absEdge = Math.abs(context.edge);
    updatePatternAggregate(actionPatternAggregates, context.action, won, pnl, absEdge);
    updatePatternAggregate(yesMidPatternAggregates, yesMidBucket(context.yesMid), won, pnl, absEdge);
    updatePatternAggregate(edgePatternAggregates, absEdgeBucket(absEdge), won, pnl, absEdge);

    for (const marketId of marketIds) {
      tradeContextByMarket.delete(marketId);
    }

    return context;
  };

  const rememberShadowDecision = (marketIds: string[], decision: ShadowDecisionRecord): void => {
    if (!shadowEnabled) {
      return;
    }

    for (const marketId of marketIds) {
      shadowDecisionByMarket.set(marketId, decision);
    }
  };

  const consumeShadowDecision = (marketIds: string[]): ShadowDecisionRecord | null => {
    if (!shadowEnabled) {
      return null;
    }

    const decision =
      marketIds
        .map((marketId) => shadowDecisionByMarket.get(marketId))
        .find((candidate): candidate is ShadowDecisionRecord => candidate !== undefined)
      ?? null;

    for (const marketId of marketIds) {
      shadowDecisionByMarket.delete(marketId);
    }

    return decision;
  };

  let stopped = false;
  let lastMetricsLogMs = 0;
  let lastKillSwitchActive = false;
  let lastKillSwitchReason: string | undefined;
  let lastFeatureIngressMs = Date.now();
  let lastResolutionPollAtMs = 0;
  let wsStaleEpisodeOpen = false;
  let latencySpikeEpisodeOpen = false;

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    stopped = true;

    await publisher.publishBotEvent(
      buildBotEvent('info', 'paper-trader stopping', {
        modelVersion: artifact.version,
      }),
    );

    await redis.quit();
    await publisher.close();
    logger.info('paper-trader stopped cleanly');
  };

  process.once('SIGINT', () => {
    void stop();
  });

  process.once('SIGTERM', () => {
    void stop();
  });

  await publisher.publishBotEvent(
    buildBotEvent('info', 'paper-trader started', {
      modelVersion: artifact.version,
      artifactPath,
      maxSpread: config.signalMaxSpread,
      gammaApiUrl,
      resolutionPollMs,
      resolutionGraceMs,
      resolutionConfidence,
      trackedMarketsFromEnvCount: trackedMarketsFromEnv.length,
      trackedMarketsFromEnv,
      maxOpenPositions,
      tradeEveryNCycles,
      tradeCycleOffset,
      forceTradeOnCadence,
      paperEntryMinTteSeconds,
      paperEntryMaxTteSeconds,
      tradeSizing: {
        paperTradeSizeFallback: config.paperTradeSize,
        minimumTradeNotionalUsd,
        targetTradeNotionalUsd,
        maxTradeNotionalUsd,
        convictionSizingEnabled,
        convictionEdgeLow,
        convictionEdgeHigh,
      },
      risk: {
        maxDailyLossPct: config.riskMaxDailyLossPct,
        maxPositionPctPerMarket: config.riskMaxPositionPctPerMarket,
        maxTotalExposurePct: config.riskMaxTotalExposurePct,
        killSwitchCooldownSeconds: config.riskKillSwitchCooldownSeconds,
      },
      signalPolicy: {
        buyYesEdgeMultiplier: config.signalBuyYesEdgeMultiplier,
        buyNoEdgeMultiplier: config.signalBuyNoEdgeMultiplier,
        extremeContrarianMidThreshold: config.signalExtremeContrarianMidThreshold,
      },
      shadow: {
        enabled: shadowEnabled,
        notionalUsd: shadowNotionalUsd,
      },
      exploration: {
        enabled: explorationEnabled,
        rate: explorationRate,
        notionalUsd: explorationNotionalUsd,
        maxEdgeGap: explorationMaxEdgeGap,
        eligibleReasons: Array.from(explorationEligibleReasons.values()),
      },
    }),
  );

  logger.info('paper-trader started', {
    modelVersion: artifact.version,
    artifactPath,
    gammaApiUrl,
    resolutionPollMs,
    resolutionGraceMs,
    resolutionConfidence,
    minimumTradeNotionalUsd,
    targetTradeNotionalUsd,
    maxTradeNotionalUsd,
    convictionSizingEnabled,
    convictionEdgeLow,
    convictionEdgeHigh,
    trackedMarketsFromEnvCount: trackedMarketsFromEnv.length,
    maxOpenPositions,
    tradeEveryNCycles,
    tradeCycleOffset,
    forceTradeOnCadence,
    paperEntryMinTteSeconds,
    paperEntryMaxTteSeconds,
    signalFeeRate: config.signalFeeRate,
    signalSlippageBps: config.signalSlippageBps,
    signalUseCostFloor: config.signalUseCostFloor,
    signalCostFloorMultiplier: config.signalCostFloorMultiplier,
    signalMinExpectedEdgeBuffer: config.signalMinExpectedEdgeBuffer,
    signalBuyYesEdgeMultiplier: config.signalBuyYesEdgeMultiplier,
    signalBuyNoEdgeMultiplier: config.signalBuyNoEdgeMultiplier,
    signalBuyNoMinAbsEdge: config.signalBuyNoMinAbsEdge,
    signalExtremeContrarianMidThreshold: config.signalExtremeContrarianMidThreshold,
    riskKillSwitchCooldownSeconds: config.riskKillSwitchCooldownSeconds,
    shadowEnabled,
    shadowNotionalUsd,
    explorationEnabled,
    explorationRate,
    explorationNotionalUsd,
    explorationMaxEdgeGap,
    explorationEligibleReasons: Array.from(explorationEligibleReasons.values()),
  });

  for (const marketRef of trackedMarketsFromEnv) {
    const raw = await fetchGammaMarket(gammaApiUrl, marketRef);
    if (!raw) {
      await publisher.publishBotEvent(
        buildBotEvent('warn', 'paper-trader tracked market not found', {
          marketRef,
          gammaApiUrl,
        }),
      );
      continue;
    }

    const metadata = toMarketMetadata(marketRef, raw);
    if (!metadata) {
      continue;
    }

    observedMarketIds.add(marketRef);
    observedMarketIds.add(metadata.canonicalId);
    allowedMarketIds.add(marketRef);
    allowedMarketIds.add(metadata.canonicalId);
    marketMetadataCache.set(marketRef, metadata);
    marketMetadataCache.set(metadata.canonicalId, metadata);

    await publisher.publishBotEvent(
      buildBotEvent('info', 'paper-trader tracked market registered', {
        marketRef,
        marketId: metadata.canonicalId,
        slug: metadata.slug,
        expiryTs: new Date(metadata.expiryTsMs).toISOString(),
      }),
    );
  }

  const staleFeatureKeys = await redis.keys('features:*');
  if (staleFeatureKeys.length > 0) {
    await redis.del(staleFeatureKeys);
    logger.info('paper-trader cleared stale feature keys', { count: staleFeatureKeys.length });
  }

  while (!stopped) {
    try {
      const keys = await redis.keys('features:*');
      const snapshots: FeatureSnapshot[] = [];

      for (const key of keys) {
        const serialized = await redis.get(key);
        if (!serialized) {
          continue;
        }

        const snapshot = parseFeatureSnapshot(serialized);
        if (!snapshot) {
          continue;
        }

        if (allowedMarketIds.size > 0 && !allowedMarketIds.has(snapshot.marketId)) {
          continue;
        }

        snapshots.push(snapshot);
      }

      const primaryTradeMarketIds = selectPrimaryTradeMarkets(snapshots, allowedMarketIds.size > 0);
      const openPositionMarketIds = new Set(broker.getPositions().map((position) => position.marketId));

      for (const snapshot of snapshots) {
        if (lastFeatureTimestamp.get(snapshot.marketId) === snapshot.timestamp) {
          continue;
        }

        observedMarketIds.add(snapshot.marketId);
        latestFeatureByMarket.set(snapshot.marketId, {
          timestamp: snapshot.timestamp,
          yesMid: snapshot.yes_mid,
          yesSpread: snapshot.yes_spread,
        });

        if (!marketMetadataCache.has(snapshot.marketId)) {
          const raw = await fetchGammaMarket(gammaApiUrl, snapshot.marketId);
          if (raw) {
            const metadata = toMarketMetadata(snapshot.marketId, raw);
            if (metadata) {
              marketMetadataCache.set(snapshot.marketId, metadata);
              marketMetadataCache.set(metadata.canonicalId, metadata);
              observedMarketIds.add(metadata.canonicalId);
            }
          }
        }

        const snapshotMetadata = marketMetadataCache.get(snapshot.marketId);
        const canonicalSnapshotMarketId = snapshotMetadata?.canonicalId ?? snapshot.marketId;
        if (snapshotMetadata) {
          observedMarketIds.add(snapshotMetadata.canonicalId);
        }

        lastFeatureIngressMs = Date.now();
        lastFeatureTimestamp.set(snapshot.marketId, snapshot.timestamp);
        broker.applyMark(snapshot.marketId, snapshot.yes_mid);

        if (!Number.isFinite(snapshot.time_to_expiry) || snapshot.time_to_expiry <= MIN_TRADEABLE_TIME_TO_EXPIRY_SECONDS) {
          continue;
        }

        if (snapshot.time_to_expiry < paperEntryMinTteSeconds || snapshot.time_to_expiry > paperEntryMaxTteSeconds) {
          continue;
        }

        if (
          resolvedCycleMarketIds.has(snapshot.marketId)
          || resolvedCycleMarketIds.has(canonicalSnapshotMarketId)
          || resolvedOutcomeByMarket.has(snapshot.marketId)
          || resolvedOutcomeByMarket.has(canonicalSnapshotMarketId)
        ) {
          continue;
        }

        const signal = evaluateSignal(artifact, snapshot, {
          maxSpread: config.signalMaxSpread,
          minEdgeOverride: config.signalMinEdgeOverride,
          minLiqScoreOverride: config.signalMinLiqScoreOverride,
          feeRate: config.signalFeeRate,
          slippageBps: config.signalSlippageBps,
          enforceCostFloor: config.signalUseCostFloor,
          costFloorMultiplier: config.signalCostFloorMultiplier,
          minExpectedEdgeBuffer: config.signalMinExpectedEdgeBuffer,
          buyYesEdgeMultiplier: config.signalBuyYesEdgeMultiplier,
          buyNoEdgeMultiplier: config.signalBuyNoEdgeMultiplier,
          buyNoMinAbsEdge: config.signalBuyNoMinAbsEdge,
          extremeContrarianMidThreshold: config.signalExtremeContrarianMidThreshold,
        });
        const modelAction: 'buy_yes' | 'buy_no' = signal.edge >= 0 ? 'buy_yes' : 'buy_no';
        const explorationDecision = computeExplorationDecision(canonicalSnapshotMarketId, snapshot.timestamp, signal, {
          enabled: explorationEnabled,
          rate: explorationRate,
          maxEdgeGap: explorationMaxEdgeGap,
          eligibleReasons: explorationEligibleReasons,
        });

        rememberShadowDecision([snapshot.marketId, canonicalSnapshotMarketId], {
          marketId: canonicalSnapshotMarketId,
          slug: snapshotMetadata?.slug ?? snapshot.marketId,
          timestamp: snapshot.timestamp,
          modelAction,
          policyAction: signal.action,
          policyReason: signal.reason,
          edge: signal.edge,
          pUp: signal.pUp,
          yesMid: snapshot.yes_mid,
          yesSpread: snapshot.yes_spread,
          liqScore: snapshot.liq_score,
          timeToExpirySeconds: snapshot.time_to_expiry,
          thresholds: signal.thresholds,
          explorationEligible: explorationDecision.eligible,
          explorationSelected: explorationDecision.selected,
          explorationSample: explorationDecision.sample,
          explorationEdgeGap: explorationDecision.edgeGap,
          explorationThreshold: explorationDecision.threshold,
        });

        if (primaryTradeMarketIds && !primaryTradeMarketIds.has(snapshot.marketId)) {
          continue;
        }

        if (
          openPositionMarketIds.has(snapshot.marketId)
          || openPositionMarketIds.has(canonicalSnapshotMarketId)
        ) {
          continue;
        }

        if (openPositionMarketIds.size >= maxOpenPositions) {
          continue;
        }

        const cadenceExpiryTsMs = snapshotMetadata?.expiryTsMs ?? inferExpiryFromSnapshot(snapshot) ?? undefined;
        const cadenceSelected = isCadenceSelected(cadenceExpiryTsMs, tradeEveryNCycles, tradeCycleOffset);
        if (!cadenceSelected) {
          continue;
        }

        let action = signal.action;
        let signalReason: string = signal.reason;
        let forcedCadenceTrade = false;
        let explorationTrade = false;

        if (
          signal.action === 'hold'
          && forceTradeOnCadence
          && (
            signal.reason === 'edge_below_threshold'
            || signal.reason === 'edge_below_cost_floor'
            || signal.reason === 'edge_below_side_threshold'
          )
        ) {
          action = signal.edge >= 0 ? 'buy_yes' : 'buy_no';
          signalReason = signal.edge >= 0 ? 'forced_nonnegative_edge' : 'forced_negative_edge';
          forcedCadenceTrade = true;
        }

        if (explorationDecision.eligible) {
          explorationSignalsEligible += 1;
        }
        if (explorationDecision.selected) {
          explorationSignalsSelected += 1;
        }

        if (
          action === 'hold'
          && !forcedCadenceTrade
          && explorationDecision.selected
        ) {
          action = modelAction;
          signalReason = `exploration_${signal.reason}`;
          explorationTrade = true;
        }

        if (action === 'hold') {
          continue;
        }

        const nowMs = new Date(snapshot.timestamp).getTime();
        const lastTradeMs = lastTradeTimestampMs.get(snapshot.marketId) ?? 0;
        const cooldownMs = config.paperTradeCooldownSeconds * 1_000;

        if (nowMs - lastTradeMs < cooldownMs) {
          await publisher.publishBotEvent(
            buildBotEvent('info', 'paper-trade skipped', {
              marketId: snapshot.marketId,
              reason: 'cooldown',
              edge: signal.edge,
              pUp: signal.pUp,
            }),
          );
          continue;
        }

        const sidePrice = action === 'buy_yes' ? snapshot.yes_mid : 1 - snapshot.yes_mid;
        if (!Number.isFinite(sidePrice) || sidePrice <= 0) {
          await publisher.publishBotEvent(
            buildBotEvent('warn', 'paper-trade skipped', {
              marketId: snapshot.marketId,
              reason: 'invalid_side_price',
              sidePrice,
              action,
            }),
          );
          continue;
        }

        const convictionSizing = computeConvictionSizing(Math.abs(signal.edge), {
          minNotionalUsd: minimumTradeNotionalUsd,
          maxNotionalUsd: maxTradeNotionalUsd,
          edgeLow: convictionEdgeLow,
          edgeHigh: convictionEdgeHigh,
          enabled: convictionSizingEnabled,
        });
        const selectedTradeNotionalUsd = explorationTrade
          ? explorationNotionalUsd
          : (
            convictionSizingEnabled
              ? convictionSizing.targetNotionalUsd
              : targetTradeNotionalUsd
          );
        const tradeSize = selectedTradeNotionalUsd / sidePrice;
        const proposedNotional = proposedNotionalForSignal(action, snapshot.yes_mid, tradeSize);

        const metrics = broker.getMetrics();
        const riskDecision = riskEngine.evaluateTrade({
          marketId: snapshot.marketId,
          timestampMs: nowMs,
          equity: metrics.equity,
          marketExposure: broker.getMarketExposure(snapshot.marketId, snapshot.yes_mid),
          totalExposure: broker.getTotalExposure(),
          proposedNotional,
        });

        if (!riskDecision.allowed) {
          await publisher.publishBotEvent(
            buildBotEvent('warn', 'paper-trade blocked by risk', {
              marketId: snapshot.marketId,
              reason: riskDecision.reason,
              edge: signal.edge,
              pUp: signal.pUp,
              yesMid: snapshot.yes_mid,
              targetTradeNotionalUsd: selectedTradeNotionalUsd,
              explorationTrade,
            }),
          );
          continue;
        }

        const execution = broker.executeTrade({
          marketId: snapshot.marketId,
          side: action,
          yesMid: snapshot.yes_mid,
          spread: snapshot.yes_spread,
          timestamp: snapshot.timestamp,
          size: tradeSize,
        });

        if (execution.executed) {
          lastTradeTimestampMs.set(snapshot.marketId, nowMs);
          openPositionMarketIds.add(snapshot.marketId);
          openPositionMarketIds.add(canonicalSnapshotMarketId);
          if (explorationTrade) {
            explorationTradesExecuted += 1;
          }

          const context: ExecutedTradeContext = {
            marketId: snapshot.marketId,
            action,
            policyAction: signal.action,
            policyReason: signal.reason,
            edge: signal.edge,
            yesMid: snapshot.yes_mid,
            yesSpread: snapshot.yes_spread,
            liqScore: snapshot.liq_score,
            timeToExpirySeconds: snapshot.time_to_expiry,
            momentum30s: snapshot.momentum_30s,
            rv60s: snapshot.rv_60s,
            imbalanceTop5: snapshot.imbalance_top5,
            timestamp: snapshot.timestamp,
            isExplorationTrade: explorationTrade,
          };
          tradeContextByMarket.set(snapshot.marketId, context);
          tradeContextByMarket.set(canonicalSnapshotMarketId, context);
        }

        await publisher.publishBotEvent(
          buildBotEvent(execution.executed ? 'info' : 'warn', 'paper-trade decision', {
            marketId: snapshot.marketId,
            action,
            signalReason,
            forcedCadenceTrade,
            explorationTrade,
            explorationReason: signal.reason,
            explorationEligible: explorationDecision.eligible,
            explorationSelected: explorationDecision.selected,
            explorationSample: explorationDecision.sample,
            explorationEdgeGap: explorationDecision.edgeGap,
            explorationThreshold: explorationDecision.threshold,
            cadence: {
              everyNCycles: tradeEveryNCycles,
              cycleOffset: tradeCycleOffset,
              selected: cadenceSelected,
            },
            reason: execution.reason,
            executed: execution.executed,
            edge: signal.edge,
            pUp: signal.pUp,
            yesMid: snapshot.yes_mid,
            yesSpread: snapshot.yes_spread,
            liqScore: snapshot.liq_score,
            momentum30s: snapshot.momentum_30s,
            rv60s: snapshot.rv_60s,
            imbalanceTop5: snapshot.imbalance_top5,
            timeToExpirySeconds: snapshot.time_to_expiry,
            thresholds: signal.thresholds,
            fillPrice: execution.fillPrice,
            notional: execution.notional,
            size: execution.size,
            minimumTradeNotionalUsd,
            targetTradeNotionalUsd,
            selectedTradeNotionalUsd,
            convictionScore: convictionSizing.convictionScore,
            convictionEdgeLow,
            convictionEdgeHigh,
            convictionSizingEnabled,
            explorationNotionalUsd,
          }),
        );
      }

      const nowMs = Date.now();
      const staleMs = nowMs - lastFeatureIngressMs;

      if (
        staleMs >= config.riskWsStaleMs
        && !wsStaleEpisodeOpen
      ) {
        riskEngine.recordWsDisconnect(nowMs);
        wsStaleEpisodeOpen = true;

        await publisher.publishBotEvent(
          buildBotEvent('warn', 'risk ws disconnect event recorded', {
            staleMs,
            thresholdMs: config.riskWsStaleMs,
          }),
        );
      } else if (staleMs < config.riskWsStaleMs) {
        wsStaleEpisodeOpen = false;
      }

      if (
        staleMs >= config.riskLatencySpikeMs
        && !latencySpikeEpisodeOpen
      ) {
        riskEngine.recordLatencySpike(nowMs);
        latencySpikeEpisodeOpen = true;

        await publisher.publishBotEvent(
          buildBotEvent('warn', 'risk latency spike event recorded', {
            staleMs,
            thresholdMs: config.riskLatencySpikeMs,
          }),
        );
      } else if (staleMs < config.riskLatencySpikeMs) {
        latencySpikeEpisodeOpen = false;
      }

      if (nowMs - lastResolutionPollAtMs >= resolutionPollMs) {
        lastResolutionPollAtMs = nowMs;

        const openPositions = broker.getPositions();
        const positionByMarket = new Map(openPositions.map((position) => [position.marketId, position]));

        for (const marketId of observedMarketIds) {
          let metadata = marketMetadataCache.get(marketId);

          if (!metadata) {
            const raw = await fetchGammaMarket(gammaApiUrl, marketId);
            if (!raw) {
              continue;
            }

            const parsed = toMarketMetadata(marketId, raw);
            if (!parsed) {
              continue;
            }

            metadata = parsed;
            marketMetadataCache.set(marketId, metadata);
            marketMetadataCache.set(metadata.canonicalId, metadata);
            observedMarketIds.add(metadata.canonicalId);
          }

          const settlementMarketId = metadata.canonicalId;
          const knownOutcome = resolvedOutcomeByMarket.get(settlementMarketId) ?? resolvedOutcomeByMarket.get(marketId);
          const knownPositionMarketId = positionByMarket.has(settlementMarketId)
            ? settlementMarketId
            : (positionByMarket.has(marketId) ? marketId : null);

          if (resolvedCycleMarketIds.has(settlementMarketId)) {
            resolvedCycleMarketIds.add(marketId);
            consumeShadowDecision([settlementMarketId, marketId]);

            if (knownOutcome && knownPositionMarketId) {
              const settledAt = new Date().toISOString();
              const settlement = broker.settleMarket(knownPositionMarketId, knownOutcome, settledAt);
              if (settlement.settled) {
                const won = settlement.pnl > 0;
                const patternContext = recordPatternOutcome(
                  [knownPositionMarketId, settlementMarketId, marketId],
                  won,
                  settlement.pnl,
                );
                if (patternContext?.isExplorationTrade) {
                  explorationSettledMarkets += 1;
                  explorationTotalPnl += settlement.pnl;
                  if (won) {
                    explorationWins += 1;
                  } else {
                    explorationLosses += 1;
                  }
                }
                settledMarkets += 1;
                if (won) {
                  settlementWins += 1;
                } else {
                  settlementLosses += 1;
                }

                const settlementRecord: SettlementRecord = {
                  marketId: settlement.marketId,
                  slug: metadata.slug,
                  resolvedAt: settledAt,
                  outcome: knownOutcome,
                  pnl: settlement.pnl,
                  won,
                  yesQty: settlement.yesQty,
                  noQty: settlement.noQty,
                };

                recentSettlements.unshift(settlementRecord);
                if (recentSettlements.length > settlementHistoryLimit) {
                  recentSettlements.splice(settlementHistoryLimit);
                }

                positionByMarket.delete(knownPositionMarketId);

                await publisher.publishBotEvent(
                  buildBotEvent('info', 'paper-late-settlement', {
                    marketId: settlementMarketId,
                    positionMarketId: knownPositionMarketId,
                    slug: metadata.slug,
                    outcome: knownOutcome,
                    pnl: settlement.pnl,
                    won,
                    patternAction: patternContext?.action ?? null,
                    patternPolicyAction: patternContext?.policyAction ?? null,
                    patternPolicyReason: patternContext?.policyReason ?? null,
                    patternExplorationTrade: patternContext?.isExplorationTrade ?? false,
                    patternYesMidBucket: patternContext ? yesMidBucket(patternContext.yesMid) : null,
                    patternEdgeBucket: patternContext ? absEdgeBucket(Math.abs(patternContext.edge)) : null,
                  }),
                );
              }
            }

            continue;
          }
          if (nowMs < metadata.expiryTsMs + resolutionGraceMs) {
            continue;
          }

          const raw = await fetchGammaMarket(gammaApiUrl, settlementMarketId);
          if (!raw) {
            continue;
          }

          const outcome = parseResolvedOutcome(raw, resolutionConfidence);
          if (!outcome) {
            continue;
          }

          resolvedCycleMarketIds.add(marketId);
          resolvedCycleMarketIds.add(settlementMarketId);
          resolvedOutcomeByMarket.set(marketId, outcome);
          resolvedOutcomeByMarket.set(settlementMarketId, outcome);
          cycleResolved += 1;

          if (outcome === 'yes') {
            cycleYesCount += 1;
          } else {
            cycleNoCount += 1;
          }

          const settledAt = new Date().toISOString();
          const shadowDecision = consumeShadowDecision([settlementMarketId, marketId]);
          if (shadowDecision) {
            const modelWon = isActionWin(shadowDecision.modelAction, outcome);
            const modelHypotheticalPnl = computeHypotheticalPnl(
              shadowDecision.modelAction,
              outcome,
              shadowDecision.yesMid,
              shadowDecision.yesSpread,
              shadowNotionalUsd,
              config.signalSlippageBps,
            );
            const policyWouldTrade = shadowDecision.policyAction !== 'hold';
            const policyWon = policyWouldTrade
              ? isActionWin(shadowDecision.policyAction as 'buy_yes' | 'buy_no', outcome)
              : false;
            const policyHypotheticalPnl = policyWouldTrade
              ? computeHypotheticalPnl(
                shadowDecision.policyAction as 'buy_yes' | 'buy_no',
                outcome,
                shadowDecision.yesMid,
                shadowDecision.yesSpread,
                shadowNotionalUsd,
                config.signalSlippageBps,
              )
              : 0;

            shadowSettledCycles += 1;
            if (modelWon) {
              shadowModelWins += 1;
            }
            if (policyWouldTrade) {
              shadowPolicyWouldTradeCycles += 1;
              if (policyWon) {
                shadowPolicyWouldTradeWins += 1;
              }
            }

            const shadowRecord: ShadowCycleRecord = {
              marketId: settlementMarketId,
              slug: metadata.slug,
              resolvedAt: settledAt,
              outcome,
              modelAction: shadowDecision.modelAction,
              modelWon,
              modelHypotheticalPnl,
              policyAction: shadowDecision.policyAction,
              policyReason: shadowDecision.policyReason,
              policyWouldTrade,
              policyWon,
              policyHypotheticalPnl,
              edge: shadowDecision.edge,
              pUp: shadowDecision.pUp,
              yesMid: shadowDecision.yesMid,
              yesSpread: shadowDecision.yesSpread,
              liqScore: shadowDecision.liqScore,
              timeToExpirySeconds: shadowDecision.timeToExpirySeconds,
              explorationEligible: shadowDecision.explorationEligible,
              explorationSelected: shadowDecision.explorationSelected,
            };
            recentShadowCycles.unshift(shadowRecord);
            if (recentShadowCycles.length > settlementHistoryLimit) {
              recentShadowCycles.splice(settlementHistoryLimit);
            }

            await publisher.publishBotEvent(
              buildBotEvent('info', 'paper-shadow-cycle-resolved', {
                marketId: settlementMarketId,
                slug: metadata.slug,
                outcome,
                modelAction: shadowDecision.modelAction,
                modelWon,
                modelHypotheticalPnl,
                policyAction: shadowDecision.policyAction,
                policyReason: shadowDecision.policyReason,
                policyWouldTrade,
                policyWon,
                policyHypotheticalPnl,
                edge: shadowDecision.edge,
                pUp: shadowDecision.pUp,
                yesMid: shadowDecision.yesMid,
                yesSpread: shadowDecision.yesSpread,
                liqScore: shadowDecision.liqScore,
                timeToExpirySeconds: shadowDecision.timeToExpirySeconds,
                explorationEligible: shadowDecision.explorationEligible,
                explorationSelected: shadowDecision.explorationSelected,
                explorationSample: shadowDecision.explorationSample,
                explorationEdgeGap: shadowDecision.explorationEdgeGap,
                explorationThreshold: shadowDecision.explorationThreshold,
              }),
            );
          }

          const positionMarketId = positionByMarket.has(settlementMarketId)
            ? settlementMarketId
            : (positionByMarket.has(marketId) ? marketId : null);

          let traded = false;
          let pnl = 0;
          let won = false;

          if (positionMarketId) {
            const settlement = broker.settleMarket(positionMarketId, outcome, settledAt);
            if (settlement.settled) {
              traded = true;
              pnl = settlement.pnl;
              won = settlement.pnl > 0;
              const patternContext = recordPatternOutcome(
                [positionMarketId, settlementMarketId, marketId],
                won,
                settlement.pnl,
              );
              if (patternContext?.isExplorationTrade) {
                explorationSettledMarkets += 1;
                explorationTotalPnl += settlement.pnl;
                if (won) {
                  explorationWins += 1;
                } else {
                  explorationLosses += 1;
                }
              }

              settledMarkets += 1;
              if (won) {
                settlementWins += 1;
              } else {
                settlementLosses += 1;
              }

              const settlementRecord: SettlementRecord = {
                marketId: settlement.marketId,
                slug: metadata.slug,
                resolvedAt: settledAt,
                outcome,
                pnl: settlement.pnl,
                won,
                yesQty: settlement.yesQty,
                noQty: settlement.noQty,
              };

              recentSettlements.unshift(settlementRecord);
              if (recentSettlements.length > settlementHistoryLimit) {
                recentSettlements.splice(settlementHistoryLimit);
              }

              positionByMarket.delete(positionMarketId);

              await publisher.publishBotEvent(
                buildBotEvent('info', 'paper-pattern-outcome', {
                  marketId: settlementMarketId,
                  slug: metadata.slug,
                  won,
                  pnl: settlement.pnl,
                  action: patternContext?.action ?? null,
                  policyAction: patternContext?.policyAction ?? null,
                  policyReason: patternContext?.policyReason ?? null,
                  explorationTrade: patternContext?.isExplorationTrade ?? false,
                  yesMid: patternContext?.yesMid ?? null,
                  yesMidBucket: patternContext ? yesMidBucket(patternContext.yesMid) : null,
                  edge: patternContext?.edge ?? null,
                  edgeBucket: patternContext ? absEdgeBucket(Math.abs(patternContext.edge)) : null,
                  yesSpread: patternContext?.yesSpread ?? null,
                  liqScore: patternContext?.liqScore ?? null,
                  timeToExpirySeconds: patternContext?.timeToExpirySeconds ?? null,
                  momentum30s: patternContext?.momentum30s ?? null,
                  rv60s: patternContext?.rv60s ?? null,
                  imbalanceTop5: patternContext?.imbalanceTop5 ?? null,
                }),
              );
            }
          }

          const cycleRecord: CycleResolutionRecord = {
            marketId: settlementMarketId,
            slug: metadata.slug,
            resolvedAt: settledAt,
            outcome,
            traded,
            pnl,
            won,
          };

          recentCycles.unshift(cycleRecord);
          if (recentCycles.length > settlementHistoryLimit) {
            recentCycles.splice(settlementHistoryLimit);
          }

          await publisher.publishBotEvent(
            buildBotEvent('info', 'paper-market-cycle-resolved', {
              marketId: settlementMarketId,
              marketRef: marketId,
              slug: metadata.slug,
              outcome,
              traded,
              pnl,
              won,
            }),
          );
        }
      }

      const metrics = broker.getMetrics();
      const riskSnapshot = riskEngine.getSnapshot(nowMs, metrics.equity);

      if (
        riskSnapshot.killSwitchActive
        && (!lastKillSwitchActive || lastKillSwitchReason !== riskSnapshot.killSwitchReason)
      ) {
        lastKillSwitchActive = true;
        lastKillSwitchReason = riskSnapshot.killSwitchReason;

        await publisher.publishBotEvent(
          buildBotEvent('error', 'risk kill switch activated', {
            reason: riskSnapshot.killSwitchReason,
            activatedAt: riskSnapshot.killSwitchActivatedAt,
            cooldownRemainingSeconds: riskSnapshot.killSwitchCooldownRemainingSeconds,
            dailyLossPct: riskSnapshot.dailyLossPct,
            wsDisconnectCount: riskSnapshot.wsDisconnectCount,
            orderRejectCount: riskSnapshot.orderRejectCount,
            latencySpikeCount: riskSnapshot.latencySpikeCount,
          }),
        );
      } else if (!riskSnapshot.killSwitchActive && lastKillSwitchActive) {
        lastKillSwitchActive = false;
        lastKillSwitchReason = undefined;

        await publisher.publishBotEvent(
          buildBotEvent('info', 'risk kill switch cleared', {
            dailyLossPct: riskSnapshot.dailyLossPct,
            wsDisconnectCount: riskSnapshot.wsDisconnectCount,
            orderRejectCount: riskSnapshot.orderRejectCount,
            latencySpikeCount: riskSnapshot.latencySpikeCount,
          }),
        );
      }

      const winRate = settledMarkets > 0 ? settlementWins / settledMarkets : 0;
      const explorationWinRate = explorationSettledMarkets > 0 ? explorationWins / explorationSettledMarkets : 0;
      const shadowModelWinRate = shadowSettledCycles > 0 ? shadowModelWins / shadowSettledCycles : 0;
      const shadowPolicyWouldTradeWinRate = shadowPolicyWouldTradeCycles > 0
        ? shadowPolicyWouldTradeWins / shadowPolicyWouldTradeCycles
        : 0;
      const btcTracker = buildBtcTrackerSnapshot(latestFeatureByMarket, marketMetadataCache, nowMs);
      const byAction = summarizePatternAggregates(actionPatternAggregates);
      const byYesMidBucket = summarizePatternAggregates(yesMidPatternAggregates);
      const byEdgeBucket = summarizePatternAggregates(edgePatternAggregates);
      const patternStats = {
        totalSettledWithPatternContext: byAction.reduce((acc, row) => acc + row.trades, 0),
        byAction,
        byYesMidBucket,
        byEdgeBucket,
      };
      const explorationStats = {
        enabled: explorationEnabled,
        rate: explorationRate,
        notionalUsd: explorationNotionalUsd,
        maxEdgeGap: explorationMaxEdgeGap,
        eligibleReasons: Array.from(explorationEligibleReasons.values()),
        signalsEligible: explorationSignalsEligible,
        signalsSelected: explorationSignalsSelected,
        tradesExecuted: explorationTradesExecuted,
        settledMarkets: explorationSettledMarkets,
        wins: explorationWins,
        losses: explorationLosses,
        winRate: explorationWinRate,
        totalPnl: explorationTotalPnl,
      };
      const shadowStats = {
        enabled: shadowEnabled,
        notionalUsd: shadowNotionalUsd,
        settledCycles: shadowSettledCycles,
        modelWins: shadowModelWins,
        modelWinRate: shadowModelWinRate,
        policyWouldTradeCycles: shadowPolicyWouldTradeCycles,
        policyWouldTradeWins: shadowPolicyWouldTradeWins,
        policyWouldTradeWinRate: shadowPolicyWouldTradeWinRate,
        recentCycles: recentShadowCycles,
      };

      const metricsPayload = {
        timestamp: new Date().toISOString(),
        mode: 'paper',
        modelVersion: artifact.version,
        metrics,
        risk: riskSnapshot,
        marketsObserved: observedMarketIds.size,
        tradeSizing: {
          minimumTradeNotionalUsd,
          targetTradeNotionalUsd,
          maxTradeNotionalUsd,
          convictionSizingEnabled,
          convictionEdgeLow,
          convictionEdgeHigh,
        },
        exploration: explorationStats,
        shadow: shadowStats,
        resolution: {
          settledMarkets,
          wins: settlementWins,
          losses: settlementLosses,
          winRate,
          recentSettlements,
          cycleResolved,
          cycleYesCount,
          cycleNoCount,
          recentCycles,
        },
        patternStats,
        btcTracker,
        openPositions: broker.getPositions().map((position) => ({
          marketId: position.marketId,
          yesQty: position.yesQty,
          noQty: position.noQty,
          avgYesPrice: position.avgYesPrice,
          avgNoPrice: position.avgNoPrice,
          markYesMid: position.markYesMid,
        })),
      };

      await redis.set(config.paperMetricsKey, JSON.stringify(metricsPayload), {
        expiration: {
          type: 'EX',
          value: config.paperMetricsTtlSeconds,
        },
      });

      if (nowMs - lastMetricsLogMs >= config.paperMetricsLogIntervalSeconds * 1_000) {
        lastMetricsLogMs = nowMs;

        await publisher.publishBotEvent(
          buildBotEvent('info', 'paper-metrics', {
            totalPnl: metrics.totalPnl,
            unrealizedPnl: metrics.unrealizedPnl,
            totalExposure: metrics.totalExposure,
            tradesExecuted: metrics.tradesExecuted,
            openPositions: metrics.openPositions,
            marketsObserved: observedMarketIds.size,
            settledMarkets,
            cycleResolved,
            winRate,
            explorationStats,
            shadowStats: {
              settledCycles: shadowSettledCycles,
              modelWinRate: shadowModelWinRate,
              policyWouldTradeWinRate: shadowPolicyWouldTradeWinRate,
            },
            btcTracker,
            equity: metrics.equity,
            risk: riskSnapshot,
          }),
        );
      }

      await sleep(config.signalPollMs);
    } catch (error) {
      logger.error('paper-trader loop error', {
        error: error instanceof Error ? error.message : String(error),
      });
      await sleep(1_000);
    }
  }
};































