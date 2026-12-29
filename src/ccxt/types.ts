export interface CcxtAccountConfig {
  name: string;
  exchangeId: string;
  apiKey?: string;
  secret?: string;
  password?: string;
  uid?: string;
  privateKey?: string;
  walletAddress?: string;
  defaultType?: "spot" | "margin" | "future" | "swap" | "option";
  sandbox?: boolean;
  enableRateLimit?: boolean;
  timeout?: number;
  headers?: Record<string, string>;
  options?: Record<string, unknown>;
}

export interface CcxtAccountRegistry {
  accounts: CcxtAccountConfig[];
  warnings: string[];
  insecurePermissions: boolean;
  configPath?: string;
}

/** The parts of a ccxt market that say what an order on it is worth. */
export interface CcxtMarket {
  quote: string;
  spot?: boolean;
  option?: boolean;
  /** True for derivatives that are priced and settled in the quote currency. */
  linear?: boolean;
  contractSize?: number;
}

export interface CcxtTicker {
  last?: number;
  ask?: number;
  bid?: number;
}

export interface CcxtExchangeLike {
  id: string;
  name?: string;
  has?: Record<string, boolean | "emulated" | undefined>;
  options?: Record<string, unknown>;
  timeframes?: Record<string, string>;
  markets?: Record<string, unknown>;
  symbols?: string[];
  loadMarkets: (reload?: boolean) => Promise<unknown>;
  market?: (symbol: string) => CcxtMarket;
  fetchTicker?: (symbol: string) => Promise<CcxtTicker>;
  handleOption?: (method: string, option: string, fallback?: unknown) => unknown;
  setSandboxMode?: (enabled: boolean) => void;
  setMarketsFromExchange?: (exchange: CcxtExchangeLike) => void;
  [method: string]: unknown;
}
