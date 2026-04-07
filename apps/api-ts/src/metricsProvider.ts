import { createClient } from 'redis';

import { createLogger } from '@microalpha/core';

const logger = createLogger('api-metrics-provider');

type RedisClient = ReturnType<typeof createClient>;

type MetricsMode = 'paper' | 'live' | 'none';

export interface SettlementSummary {
  market_id: string;
  slug: string;
  resolved_at: string;
  outcome: string;
  pnl: number;
  won: boolean;
}

export interface CycleResolutionSummary {
  market_id: string;
  slug: string;
  resolved_at: string;
  outcome: string;
  traded: boolean;
  pnl: number;
  won: boolean;
}

export interface ShadowCycleSummary {
  market_id: string;
  slug: string;
  resolved_at: string;
  outcome: string;
  model_action: string;
  model_won: boolean;
  model_hypothetical_pnl: number;
  policy_action: string;
  policy_reason: string;
  policy_would_trade: boolean;
  policy_won: boolean;
  policy_hypothetical_pnl: number;
  edge: number;
  p_up: number;
  yes_mid: number;
  yes_spread: number;
  liq_score: number;
  time_to_expiry_seconds: number;
  exploration_eligible: boolean;
  exploration_selected: boolean;
}

export interface BtcTrackerSummary {
  market_id: string;
  slug: string;
  timestamp: string;
  expiry_ts: string;
  time_to_expiry_seconds: number;
  yes_mid: number;
  yes_spread: number;
  up_probability: number;
  down_probability: number;
}

export interface PatternSummary {
  bucket: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  total_pnl: number;
  avg_pnl: number;
  avg_abs_edge: number;
}

export interface PatternStatsSummary {
  total_settled_with_pattern_context: number;
  by_action: PatternSummary[];
  by_yes_mid_bucket: PatternSummary[];
  by_edge_bucket: PatternSummary[];
}

export interface PnlWindowSummary {
  key: string;
  hours: number | null;
  pnl: number;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
}

export interface BtcLivePriceSummary {
  price_usd: number;
  source: string;
  timestamp: string;
  polymarket_market_id: string | null;
  polymarket_slug: string | null;
  polymarket_resolution_source: string | null;
}

export interface CurrentDecisionSummary {
  timestamp: string;
  market_id: string;
  slug: string;
  action: string;
  signal_reason: string;
  execution_reason: string;
  executed: boolean;
  edge: number;
  p_up: number;
  yes_mid: number;
  yes_spread: number;
  liq_score: number;
  time_to_expiry_seconds: number;
  fill_price: number | null;
  notional: number | null;
  conviction_score: number | null;
  exploration_trade: boolean;
  forced_cadence_trade: boolean;
}

export interface StatusPayload {
  mode: MetricsMode;
  timestamp: string;
  pnl: number;
  open_positions: number;
  open_orders: number;
  markets_tracked: number;
  markets_observed: number;
  trades_executed: number;
  settled_markets: number;
  win_rate: number;
  wins: number;
  losses: number;
  cycle_resolved: number;
  cycle_yes_count: number;
  cycle_no_count: number;
  ws_status: 'connected' | 'degraded' | 'disconnected' | 'unknown';
  last_tick_ts: string | null;
  error_counts: Record<string, number>;
  metrics_age_seconds: number | null;
  recent_settlements: SettlementSummary[];
  recent_cycles: CycleResolutionSummary[];
  btc_tracker: BtcTrackerSummary | null;
  trade_min_notional_usd: number;
  trade_target_notional_usd: number;
  trade_max_notional_usd?: number;
  conviction_sizing_enabled?: boolean;
  conviction_edge_low?: number;
  conviction_edge_high?: number;
  exploration_enabled?: boolean;
  exploration_rate?: number;
  exploration_signals_eligible?: number;
  exploration_signals_selected?: number;
  exploration_trades_executed?: number;
  exploration_settled_markets?: number;
  exploration_win_rate?: number;
  exploration_total_pnl?: number;
  shadow_enabled?: boolean;
  shadow_settled_cycles?: number;
  shadow_model_win_rate?: number;
  shadow_policy_would_trade_cycles?: number;
  shadow_policy_would_trade_win_rate?: number;
  recent_shadow_cycles?: ShadowCycleSummary[];
  model_version: string | null;
  pnl_windows?: PnlWindowSummary[];
  btc_live_price?: BtcLivePriceSummary | null;
  current_decision?: CurrentDecisionSummary | null;
  pattern_stats?: PatternStatsSummary | null;
  kill_switch_active?: boolean;
  kill_switch_reason?: string | null;
  kill_switch_activated_at?: string | null;
  kill_switch_cooldown_remaining_seconds?: number;
  auto_retrain_watch_enabled?: boolean;
  auto_retrain_watch_running?: boolean;
  auto_retrain_poll_seconds?: number;
  auto_retrain_min_new_cycles?: number;
  auto_retrain_last_retrain_at?: string | null;
  auto_retrain_last_model_version?: string | null;
  auto_retrain_last_run_outcome?: string | null;
  auto_retrain_last_error?: string | null;
  auto_retrain_last_cycle_ts?: string | null;
  auto_retrain_cycles_since_retrain?: number | null;
}

export interface HealthPayload {
  status: 'ok' | 'degraded';
  timestamp: string;
  redis_connected: boolean;
  metrics_mode: MetricsMode;
  metrics_age_seconds: number | null;
}

export interface MetricsProvider {
  getStatus(): Promise<StatusPayload>;
  getHealth(): Promise<HealthPayload>;
  close(): Promise<void>;
}

interface RedisMetricsProviderConfig {
  redisUrl: string;
  paperMetricsKey: string;
  liveMetricsKey: string;
  staleAfterSeconds: number;
}

interface CandidateStatus {
  mode: Exclude<MetricsMode, 'none'>;
  timestamp: string;
  timestampMs: number;
  pnl: number;
  openPositions: number;
  openOrders: number;
  marketsTracked: number;
  marketsObserved: number;
  tradesExecuted: number;
  settledMarkets: number;
  winRate: number;
  wins: number;
  losses: number;
  cycleResolved: number;
  cycleYesCount: number;
  cycleNoCount: number;
  wsStatus: 'connected' | 'degraded' | 'disconnected' | 'unknown';
  lastTickTs: string | null;
  errorCounts: Record<string, number>;
  recentSettlements: SettlementSummary[];
  recentCycles: CycleResolutionSummary[];
  btcTracker: BtcTrackerSummary | null;
  tradeMinNotionalUsd: number;
  tradeTargetNotionalUsd: number;
  tradeMaxNotionalUsd: number;
  convictionSizingEnabled: boolean;
  convictionEdgeLow: number;
  convictionEdgeHigh: number;
  explorationEnabled: boolean;
  explorationRate: number;
  explorationSignalsEligible: number;
  explorationSignalsSelected: number;
  explorationTradesExecuted: number;
  explorationSettledMarkets: number;
  explorationWinRate: number;
  explorationTotalPnl: number;
  shadowEnabled: boolean;
  shadowSettledCycles: number;
  shadowModelWinRate: number;
  shadowPolicyWouldTradeCycles: number;
  shadowPolicyWouldTradeWinRate: number;
  recentShadowCycles: ShadowCycleSummary[];
  modelVersion: string | null;
  patternStats: PatternStatsSummary | null;
  killSwitchActive: boolean;
  killSwitchReason: string | null;
  killSwitchActivatedAt: string | null;
  killSwitchCooldownRemainingSeconds: number;
}

const readNumber = (value: unknown, fallback = 0): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }

  return value;
};

const readTimestampMs = (value: unknown): number | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const timestampMs = Date.parse(value);
  if (!Number.isFinite(timestampMs)) {
    return null;
  }

  return timestampMs;
};

const uniqueMarketCount = (positions: unknown): number => {
  if (!Array.isArray(positions)) {
    return 0;
  }

  const set = new Set<string>();
  for (const item of positions) {
    if (!item || typeof item !== 'object') {
      continue;
    }

    const marketId = (item as Record<string, unknown>).marketId;
    if (typeof marketId === 'string' && marketId.length > 0) {
      set.add(marketId);
    }
  }

  return set.size;
};

const readErrorCounts = (value: unknown): Record<string, number> => {
  if (!value || typeof value !== 'object') {
    return {};
  }

  const source = value as Record<string, unknown>;
  const output: Record<string, number> = {};

  for (const [key, raw] of Object.entries(source)) {
    const count = readNumber(raw, NaN);
    if (!Number.isNaN(count)) {
      output[key] = count;
    }
  }

  return output;
};

const readSettlements = (value: unknown): SettlementSummary[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const raw = entry as Record<string, unknown>;
      const marketId = raw.marketId;
      const slug = raw.slug;
      const resolvedAt = raw.resolvedAt;
      const outcome = raw.outcome;

      if (
        typeof marketId !== 'string'
        || typeof slug !== 'string'
        || typeof resolvedAt !== 'string'
        || typeof outcome !== 'string'
      ) {
        return null;
      }

      return {
        market_id: marketId,
        slug,
        resolved_at: resolvedAt,
        outcome,
        pnl: readNumber(raw.pnl, 0),
        won: Boolean(raw.won),
      } as SettlementSummary;
    })
    .filter((entry): entry is SettlementSummary => entry !== null);
};

const readCycles = (value: unknown): CycleResolutionSummary[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const raw = entry as Record<string, unknown>;
      const marketId = raw.marketId;
      const slug = raw.slug;
      const resolvedAt = raw.resolvedAt;
      const outcome = raw.outcome;

      if (
        typeof marketId !== 'string'
        || typeof slug !== 'string'
        || typeof resolvedAt !== 'string'
        || typeof outcome !== 'string'
      ) {
        return null;
      }

      return {
        market_id: marketId,
        slug,
        resolved_at: resolvedAt,
        outcome,
        traded: Boolean(raw.traded),
        pnl: readNumber(raw.pnl, 0),
        won: Boolean(raw.won),
      } as CycleResolutionSummary;
    })
    .filter((entry): entry is CycleResolutionSummary => entry !== null);
};

const readShadowCycles = (value: unknown): ShadowCycleSummary[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const raw = entry as Record<string, unknown>;
      const marketId = raw.marketId;
      const slug = raw.slug;
      const resolvedAt = raw.resolvedAt;
      const outcome = raw.outcome;
      const modelAction = raw.modelAction;
      const policyAction = raw.policyAction;
      const policyReason = raw.policyReason;

      if (
        typeof marketId !== 'string'
        || typeof slug !== 'string'
        || typeof resolvedAt !== 'string'
        || typeof outcome !== 'string'
        || typeof modelAction !== 'string'
        || typeof policyAction !== 'string'
        || typeof policyReason !== 'string'
      ) {
        return null;
      }

      return {
        market_id: marketId,
        slug,
        resolved_at: resolvedAt,
        outcome,
        model_action: modelAction,
        model_won: Boolean(raw.modelWon),
        model_hypothetical_pnl: readNumber(raw.modelHypotheticalPnl, 0),
        policy_action: policyAction,
        policy_reason: policyReason,
        policy_would_trade: Boolean(raw.policyWouldTrade),
        policy_won: Boolean(raw.policyWon),
        policy_hypothetical_pnl: readNumber(raw.policyHypotheticalPnl, 0),
        edge: readNumber(raw.edge, 0),
        p_up: readNumber(raw.pUp, 0),
        yes_mid: readNumber(raw.yesMid, 0),
        yes_spread: readNumber(raw.yesSpread, 0),
        liq_score: readNumber(raw.liqScore, 0),
        time_to_expiry_seconds: readNumber(raw.timeToExpirySeconds, 0),
        exploration_eligible: Boolean(raw.explorationEligible),
        exploration_selected: Boolean(raw.explorationSelected),
      } as ShadowCycleSummary;
    })
    .filter((entry): entry is ShadowCycleSummary => entry !== null);
};

const readBtcTracker = (value: unknown): BtcTrackerSummary | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const raw = value as Record<string, unknown>;

  if (
    typeof raw.marketId !== 'string'
    || typeof raw.slug !== 'string'
    || typeof raw.timestamp !== 'string'
    || typeof raw.expiryTs !== 'string'
  ) {
    return null;
  }

  return {
    market_id: raw.marketId,
    slug: raw.slug,
    timestamp: raw.timestamp,
    expiry_ts: raw.expiryTs,
    time_to_expiry_seconds: readNumber(raw.timeToExpirySeconds, 0),
    yes_mid: readNumber(raw.yesMid, 0),
    yes_spread: readNumber(raw.yesSpread, 0),
    up_probability: readNumber(raw.upProbability, 0),
    down_probability: readNumber(raw.downProbability, 0),
  };
};

const readPatternSummaryRows = (value: unknown): PatternSummary[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }

      const raw = entry as Record<string, unknown>;
      if (typeof raw.bucket !== 'string') {
        return null;
      }

      return {
        bucket: raw.bucket,
        trades: readNumber(raw.trades, 0),
        wins: readNumber(raw.wins, 0),
        losses: readNumber(raw.losses, 0),
        win_rate: readNumber(raw.winRate, 0),
        total_pnl: readNumber(raw.totalPnl, 0),
        avg_pnl: readNumber(raw.avgPnl, 0),
        avg_abs_edge: readNumber(raw.avgAbsEdge, 0),
      } as PatternSummary;
    })
    .filter((entry): entry is PatternSummary => entry !== null);
};

const readPatternStats = (value: unknown): PatternStatsSummary | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const raw = value as Record<string, unknown>;

  return {
    total_settled_with_pattern_context: readNumber(raw.totalSettledWithPatternContext, 0),
    by_action: readPatternSummaryRows(raw.byAction),
    by_yes_mid_bucket: readPatternSummaryRows(raw.byYesMidBucket),
    by_edge_bucket: readPatternSummaryRows(raw.byEdgeBucket),
  };
};

const normalizePaperStatus = (value: unknown): CandidateStatus | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const payload = value as Record<string, unknown>;
  const timestamp = payload.timestamp;
  const timestampMs = readTimestampMs(timestamp);
  if (!timestampMs || typeof timestamp !== 'string') {
    return null;
  }

  const metrics = payload.metrics as Record<string, unknown> | undefined;
  const risk = payload.risk as Record<string, unknown> | undefined;
  const resolution = payload.resolution as Record<string, unknown> | undefined;
  const tradeSizing = payload.tradeSizing as Record<string, unknown> | undefined;
  const exploration = payload.exploration as Record<string, unknown> | undefined;
  const shadow = payload.shadow as Record<string, unknown> | undefined;
  const openPositionsArray = payload.openPositions;

  const openPositionsFromMetrics = readNumber(metrics?.openPositions, NaN);
  const openPositions = Number.isNaN(openPositionsFromMetrics)
    ? (Array.isArray(openPositionsArray) ? openPositionsArray.length : 0)
    : openPositionsFromMetrics;

  const wsDisconnects = readNumber(risk?.wsDisconnectCount, 0);
  const orderRejects = readNumber(risk?.orderRejectCount, 0);
  const latencySpikes = readNumber(risk?.latencySpikeCount, 0);
  const killSwitchActive = Boolean(risk?.killSwitchActive);
  const killSwitchReasonRaw = risk?.killSwitchReason;
  const killSwitchReason = typeof killSwitchReasonRaw === 'string' ? killSwitchReasonRaw : null;
  const killSwitchActivatedAtRaw = risk?.killSwitchActivatedAt;
  const killSwitchActivatedAt = typeof killSwitchActivatedAtRaw === 'string' ? killSwitchActivatedAtRaw : null;
  const killSwitchCooldownRemainingSeconds = readNumber(risk?.killSwitchCooldownRemainingSeconds, 0);

  const tradesExecuted = readNumber(metrics?.tradesExecuted, 0);
  const inferredTracked = Math.max(uniqueMarketCount(openPositionsArray), openPositions);
  const marketsObserved = readNumber(payload.marketsObserved, inferredTracked);

  const softDisconnectThreshold = 3;
  const softLatencyThreshold = 3;
  const degradedByRisk =
    killSwitchActive
    || orderRejects > 0
    || wsDisconnects >= softDisconnectThreshold
    || latencySpikes >= softLatencyThreshold;

  return {
    mode: 'paper',
    timestamp,
    timestampMs,
    pnl: readNumber(metrics?.totalPnl, 0),
    openPositions,
    openOrders: 0,
    marketsTracked: marketsObserved,
    marketsObserved,
    tradesExecuted,
    settledMarkets: readNumber(resolution?.settledMarkets, 0),
    winRate: readNumber(resolution?.winRate, 0),
    wins: readNumber(resolution?.wins, 0),
    losses: readNumber(resolution?.losses, 0),
    cycleResolved: readNumber(resolution?.cycleResolved, 0),
    cycleYesCount: readNumber(resolution?.cycleYesCount, 0),
    cycleNoCount: readNumber(resolution?.cycleNoCount, 0),
    wsStatus: degradedByRisk ? 'degraded' : 'connected',
    lastTickTs: timestamp,
    errorCounts: {
      ws_disconnects: wsDisconnects,
      order_rejects: orderRejects,
      latency_spikes: latencySpikes,
    },
    recentSettlements: readSettlements(resolution?.recentSettlements),
    recentCycles: readCycles(resolution?.recentCycles),
    btcTracker: readBtcTracker(payload.btcTracker),
    tradeMinNotionalUsd: readNumber(tradeSizing?.minimumTradeNotionalUsd, 0),
    tradeTargetNotionalUsd: readNumber(tradeSizing?.targetTradeNotionalUsd, 0),
    tradeMaxNotionalUsd: readNumber(tradeSizing?.maxTradeNotionalUsd, 0),
    convictionSizingEnabled: Boolean(tradeSizing?.convictionSizingEnabled),
    convictionEdgeLow: readNumber(tradeSizing?.convictionEdgeLow, 0),
    convictionEdgeHigh: readNumber(tradeSizing?.convictionEdgeHigh, 0),
    explorationEnabled: Boolean(exploration?.enabled),
    explorationRate: readNumber(exploration?.rate, 0),
    explorationSignalsEligible: readNumber(exploration?.signalsEligible, 0),
    explorationSignalsSelected: readNumber(exploration?.signalsSelected, 0),
    explorationTradesExecuted: readNumber(exploration?.tradesExecuted, 0),
    explorationSettledMarkets: readNumber(exploration?.settledMarkets, 0),
    explorationWinRate: readNumber(exploration?.winRate, 0),
    explorationTotalPnl: readNumber(exploration?.totalPnl, 0),
    shadowEnabled: Boolean(shadow?.enabled),
    shadowSettledCycles: readNumber(shadow?.settledCycles, 0),
    shadowModelWinRate: readNumber(shadow?.modelWinRate, 0),
    shadowPolicyWouldTradeCycles: readNumber(shadow?.policyWouldTradeCycles, 0),
    shadowPolicyWouldTradeWinRate: readNumber(shadow?.policyWouldTradeWinRate, 0),
    recentShadowCycles: readShadowCycles(shadow?.recentCycles),
    modelVersion: typeof payload.modelVersion === 'string' ? payload.modelVersion : null,
    patternStats: readPatternStats(payload.patternStats),
    killSwitchActive,
    killSwitchReason,
    killSwitchActivatedAt,
    killSwitchCooldownRemainingSeconds,
  };
};

const normalizeLiveStatus = (value: unknown): CandidateStatus | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const payload = value as Record<string, unknown>;
  const timestamp = payload.timestamp;
  const timestampMs = readTimestampMs(timestamp);
  if (!timestampMs || typeof timestamp !== 'string') {
    return null;
  }

  const wsStatusRaw = payload.ws_status;
  let wsStatus: CandidateStatus['wsStatus'] = 'unknown';
  if (typeof wsStatusRaw === 'string') {
    if (wsStatusRaw === 'connected' || wsStatusRaw === 'degraded' || wsStatusRaw === 'disconnected') {
      wsStatus = wsStatusRaw;
    }
  }

  const openPositions = readNumber(payload.open_positions, 0);

  return {
    mode: 'live',
    timestamp,
    timestampMs,
    pnl: readNumber(payload.pnl, 0),
    openPositions,
    openOrders: readNumber(payload.open_orders, 0),
    marketsTracked: readNumber(payload.markets_tracked, openPositions),
    marketsObserved: readNumber(payload.markets_observed, openPositions),
    tradesExecuted: readNumber(payload.trades_executed, 0),
    settledMarkets: readNumber(payload.settled_markets, 0),
    winRate: readNumber(payload.win_rate, 0),
    wins: readNumber(payload.wins, 0),
    losses: readNumber(payload.losses, 0),
    cycleResolved: readNumber(payload.cycle_resolved, 0),
    cycleYesCount: readNumber(payload.cycle_yes_count, 0),
    cycleNoCount: readNumber(payload.cycle_no_count, 0),
    wsStatus,
    lastTickTs: typeof payload.last_tick_ts === 'string' ? payload.last_tick_ts : null,
    errorCounts: readErrorCounts(payload.error_counts),
    recentSettlements: readSettlements(payload.recent_settlements),
    recentCycles: readCycles(payload.recent_cycles),
    btcTracker: readBtcTracker(payload.btc_tracker),
    tradeMinNotionalUsd: readNumber(payload.trade_min_notional_usd, 0),
    tradeTargetNotionalUsd: readNumber(payload.trade_target_notional_usd, 0),
    tradeMaxNotionalUsd: readNumber(payload.trade_max_notional_usd, 0),
    convictionSizingEnabled: Boolean(payload.conviction_sizing_enabled),
    convictionEdgeLow: readNumber(payload.conviction_edge_low, 0),
    convictionEdgeHigh: readNumber(payload.conviction_edge_high, 0),
    explorationEnabled: Boolean(payload.exploration_enabled),
    explorationRate: readNumber(payload.exploration_rate, 0),
    explorationSignalsEligible: readNumber(payload.exploration_signals_eligible, 0),
    explorationSignalsSelected: readNumber(payload.exploration_signals_selected, 0),
    explorationTradesExecuted: readNumber(payload.exploration_trades_executed, 0),
    explorationSettledMarkets: readNumber(payload.exploration_settled_markets, 0),
    explorationWinRate: readNumber(payload.exploration_win_rate, 0),
    explorationTotalPnl: readNumber(payload.exploration_total_pnl, 0),
    shadowEnabled: Boolean(payload.shadow_enabled),
    shadowSettledCycles: readNumber(payload.shadow_settled_cycles, 0),
    shadowModelWinRate: readNumber(payload.shadow_model_win_rate, 0),
    shadowPolicyWouldTradeCycles: readNumber(payload.shadow_policy_would_trade_cycles, 0),
    shadowPolicyWouldTradeWinRate: readNumber(payload.shadow_policy_would_trade_win_rate, 0),
    recentShadowCycles: readShadowCycles(payload.recent_shadow_cycles),
    modelVersion: typeof payload.model_version === 'string' ? payload.model_version : null,
    patternStats: null,
    killSwitchActive: Boolean(payload.kill_switch_active),
    killSwitchReason: typeof payload.kill_switch_reason === 'string' ? payload.kill_switch_reason : null,
    killSwitchActivatedAt: typeof payload.kill_switch_activated_at === 'string' ? payload.kill_switch_activated_at : null,
    killSwitchCooldownRemainingSeconds: readNumber(payload.kill_switch_cooldown_remaining_seconds, 0),
  };
};

const parseJson = (value: string | null): unknown | null => {
  if (!value) {
    return null;
  }

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

const defaultStatus = (now: Date): StatusPayload => ({
  mode: 'none',
  timestamp: now.toISOString(),
  pnl: 0,
  open_positions: 0,
  open_orders: 0,
  markets_tracked: 0,
  markets_observed: 0,
  trades_executed: 0,
  settled_markets: 0,
  win_rate: 0,
  wins: 0,
  losses: 0,
  cycle_resolved: 0,
  cycle_yes_count: 0,
  cycle_no_count: 0,
  ws_status: 'disconnected',
  last_tick_ts: null,
  error_counts: {},
  metrics_age_seconds: null,
  recent_settlements: [],
  recent_cycles: [],
  btc_tracker: null,
  trade_min_notional_usd: 0,
  trade_target_notional_usd: 0,
  trade_max_notional_usd: 0,
  conviction_sizing_enabled: false,
  conviction_edge_low: 0,
  conviction_edge_high: 0,
  exploration_enabled: false,
  exploration_rate: 0,
  exploration_signals_eligible: 0,
  exploration_signals_selected: 0,
  exploration_trades_executed: 0,
  exploration_settled_markets: 0,
  exploration_win_rate: 0,
  exploration_total_pnl: 0,
  shadow_enabled: false,
  shadow_settled_cycles: 0,
  shadow_model_win_rate: 0,
  shadow_policy_would_trade_cycles: 0,
  shadow_policy_would_trade_win_rate: 0,
  recent_shadow_cycles: [],
  model_version: null,
  pattern_stats: null,
  kill_switch_active: false,
  kill_switch_reason: null,
  kill_switch_activated_at: null,
  kill_switch_cooldown_remaining_seconds: 0,
  auto_retrain_watch_enabled: false,
  auto_retrain_watch_running: false,
  auto_retrain_poll_seconds: 0,
  auto_retrain_min_new_cycles: 0,
  auto_retrain_last_retrain_at: null,
  auto_retrain_last_model_version: null,
  auto_retrain_last_run_outcome: null,
  auto_retrain_last_error: null,
  auto_retrain_last_cycle_ts: null,
  auto_retrain_cycles_since_retrain: null,
});

export class RedisMetricsProvider implements MetricsProvider {
  private redisConnected = false;
  private readonly redis: RedisClient;

  constructor(private readonly config: RedisMetricsProviderConfig) {
    this.redis = createClient({
      url: config.redisUrl,
      socket: {
        reconnectStrategy: (retries) => Math.min(retries * 250, 5_000),
      },
    });

    this.redis.on('ready', () => {
      this.redisConnected = true;
      logger.info('api metrics redis ready');
    });

    this.redis.on('end', () => {
      this.redisConnected = false;
      logger.warn('api metrics redis disconnected');
    });

    this.redis.on('error', (error: Error) => {
      this.redisConnected = false;
      logger.error('api metrics redis error', { error: error.message });
    });
  }

  public async connect(): Promise<void> {
    await this.redis.connect();
  }

  public async getStatus(): Promise<StatusPayload> {
    const now = new Date();

    const [paperRaw, liveRaw] = await Promise.all([
      this.redis.get(this.config.paperMetricsKey),
      this.redis.get(this.config.liveMetricsKey),
    ]);

    const paperCandidate = normalizePaperStatus(parseJson(paperRaw));
    const liveCandidate = normalizeLiveStatus(parseJson(liveRaw));

    const selected = [paperCandidate, liveCandidate]
      .filter((candidate): candidate is CandidateStatus => candidate !== null)
      .sort((a, b) => b.timestampMs - a.timestampMs)[0];

    if (!selected) {
      return defaultStatus(now);
    }

    const metricsAgeSeconds = Math.max(0, Math.floor((now.getTime() - selected.timestampMs) / 1_000));
    const stale = metricsAgeSeconds > this.config.staleAfterSeconds;

    return {
      mode: selected.mode,
      timestamp: selected.timestamp,
      pnl: selected.pnl,
      open_positions: selected.openPositions,
      open_orders: selected.openOrders,
      markets_tracked: selected.marketsTracked,
      markets_observed: selected.marketsObserved,
      trades_executed: selected.tradesExecuted,
      settled_markets: selected.settledMarkets,
      win_rate: selected.winRate,
      wins: selected.wins,
      losses: selected.losses,
      cycle_resolved: selected.cycleResolved,
      cycle_yes_count: selected.cycleYesCount,
      cycle_no_count: selected.cycleNoCount,
      ws_status: stale && selected.wsStatus === 'connected' ? 'degraded' : selected.wsStatus,
      last_tick_ts: selected.lastTickTs,
      error_counts: selected.errorCounts,
      metrics_age_seconds: metricsAgeSeconds,
      recent_settlements: selected.recentSettlements,
      recent_cycles: selected.recentCycles,
      btc_tracker: selected.btcTracker,
      trade_min_notional_usd: selected.tradeMinNotionalUsd,
      trade_target_notional_usd: selected.tradeTargetNotionalUsd,
      trade_max_notional_usd: selected.tradeMaxNotionalUsd,
      conviction_sizing_enabled: selected.convictionSizingEnabled,
      conviction_edge_low: selected.convictionEdgeLow,
      conviction_edge_high: selected.convictionEdgeHigh,
      exploration_enabled: selected.explorationEnabled,
      exploration_rate: selected.explorationRate,
      exploration_signals_eligible: selected.explorationSignalsEligible,
      exploration_signals_selected: selected.explorationSignalsSelected,
      exploration_trades_executed: selected.explorationTradesExecuted,
      exploration_settled_markets: selected.explorationSettledMarkets,
      exploration_win_rate: selected.explorationWinRate,
      exploration_total_pnl: selected.explorationTotalPnl,
      shadow_enabled: selected.shadowEnabled,
      shadow_settled_cycles: selected.shadowSettledCycles,
      shadow_model_win_rate: selected.shadowModelWinRate,
      shadow_policy_would_trade_cycles: selected.shadowPolicyWouldTradeCycles,
      shadow_policy_would_trade_win_rate: selected.shadowPolicyWouldTradeWinRate,
      recent_shadow_cycles: selected.recentShadowCycles,
      model_version: selected.modelVersion,
      pattern_stats: selected.patternStats,
      kill_switch_active: selected.killSwitchActive,
      kill_switch_reason: selected.killSwitchReason,
      kill_switch_activated_at: selected.killSwitchActivatedAt,
      kill_switch_cooldown_remaining_seconds: selected.killSwitchCooldownRemainingSeconds,
    };
  }

  public async getHealth(): Promise<HealthPayload> {
    const status = await this.getStatus();
    const degraded =
      !this.redisConnected
      || status.mode === 'none'
      || status.ws_status === 'disconnected'
      || status.metrics_age_seconds === null
      || status.metrics_age_seconds > this.config.staleAfterSeconds;

    return {
      status: degraded ? 'degraded' : 'ok',
      timestamp: new Date().toISOString(),
      redis_connected: this.redisConnected,
      metrics_mode: status.mode,
      metrics_age_seconds: status.metrics_age_seconds,
    };
  }

  public async close(): Promise<void> {
    if (this.redis.isOpen) {
      await this.redis.quit();
    }
  }
}

export const createRedisMetricsProviderFromEnv = async (env: NodeJS.ProcessEnv): Promise<RedisMetricsProvider> => {
  const redisUrl = env.REDIS_URL ?? `redis://${env.REDIS_HOST ?? 'localhost'}:${env.REDIS_PORT ?? '6379'}`;

  const provider = new RedisMetricsProvider({
    redisUrl,
    paperMetricsKey: env.PAPER_METRICS_KEY ?? 'paper:metrics',
    liveMetricsKey: env.LIVE_METRICS_KEY ?? 'live:metrics',
    staleAfterSeconds: Number(env.API_STATUS_STALE_SECONDS ?? 90),
  });

  await provider.connect();
  return provider;
};
