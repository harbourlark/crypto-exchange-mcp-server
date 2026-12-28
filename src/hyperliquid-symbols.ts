import { RestClient as HyperliquidClient, type ResolvedAsset } from "@siebly/hyperliquid-api";

/**
 * Hyperliquid symbol handling built on the Siebly SDK resolveAsset() helper.
 *
 * Hyperliquid coin names are case-sensitive (kPEPE, not KPEPE), spot pairs use
 * names such as PURR/USDC or @107, and HIP-3 builder DEX markets use dex:COIN
 * names such as xyz:TSLA. Upper-casing or stripping quote suffixes, which is
 * right for the other nine exchanges, breaks all three.
 */

let sharedClient: HyperliquidClient | undefined;

export function hyperliquidClient(): HyperliquidClient {
  sharedClient ??= new HyperliquidClient();
  return sharedClient;
}

export interface HyperliquidMarket {
  /** Canonical coin name to send to the Hyperliquid info API. */
  coin: string;
  kind: "perp" | "spot" | "hip3";
  /** Human readable market label, e.g. kPEPE-PERP, HYPE/USDC (spot @107), xyz:TSLA (HIP-3). */
  market: string;
  /** HIP-3 DEX name for builder DEX markets. */
  dex?: string;
  /** Spot base token, e.g. HYPE for @107. */
  spotBase?: string;
}

const QUOTE_SUFFIX = /[-/_]?(USDT|USDC|USD|PERP)$/i;

function cleanResolverMessage(message: string, input: string): string {
  const cleaned = message
    .replace(/\s*Call refreshAssetMetadata\(\) after a new listing\.?/g, "")
    .replace(/\s*Coin names are case-sensitive; try the upper-case symbol\.?/g, "")
    .trim();
  return (cleaned || `Unknown Hyperliquid asset "${input}".`) +
    " Use a perpetual such as BTC or kPEPE, a spot pair such as PURR/USDC, HYPE/USDC or @107, or a HIP-3 market such as xyz:TSLA.";
}

async function tryResolve(input: string): Promise<ResolvedAsset | undefined> {
  try {
    return await hyperliquidClient().resolveAsset(input);
  } catch {
    return undefined;
  }
}

let spotLabels: Promise<Map<string, { pair: string; base: string }>> | undefined;

async function loadSpotLabels(): Promise<Map<string, { pair: string; base: string }>> {
  spotLabels ??= (async () => {
    const meta = await hyperliquidClient().getSpotMetadata();
    const tokens = new Map(meta.tokens.map((t) => [t.index, t.name]));
    const labels = new Map<string, { pair: string; base: string }>();
    for (const u of meta.universe) {
      const base = tokens.get(u.tokens[0]) ?? "";
      const quote = tokens.get(u.tokens[1]) ?? "";
      labels.set(u.name, { pair: base && quote ? `${base}/${quote}` : u.name, base });
    }
    return labels;
  })().catch((err: unknown) => {
    spotLabels = undefined;
    throw err;
  });
  return spotLabels;
}

/**
 * Resolve a user supplied Hyperliquid symbol to its canonical coin.
 * Tries the symbol as typed first (so PURR/USDC stays spot), then retries
 * after removing a USDT, USDC, USD or PERP suffix (so BTCUSDT and BTC-PERP work).
 */
export async function resolveHyperliquidMarket(raw: string): Promise<HyperliquidMarket> {
  const input = raw.trim();
  let resolved = await tryResolve(input);
  if (!resolved) {
    const stripped = input.replace(QUOTE_SUFFIX, "");
    if (stripped && stripped !== input) resolved = await tryResolve(stripped);
  }
  if (!resolved) {
    let message = "";
    try {
      await hyperliquidClient().resolveAsset(input);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    throw new Error(cleanResolverMessage(message, input));
  }
  if (resolved.kind === "outcome") {
    throw new Error(`${resolved.canonicalName} is a Hyperliquid outcome market, which this server does not cover. Use a perpetual, spot pair or HIP-3 market.`);
  }
  const coin = resolved.canonicalName;
  if (resolved.kind === "spot") {
    const label = (await loadSpotLabels()).get(coin);
    const pair = label?.pair ?? coin;
    return {
      coin,
      kind: "spot",
      market: pair === coin ? `${coin} (spot)` : `${pair} (spot ${coin})`,
      spotBase: label?.base || undefined,
    };
  }
  if (resolved.kind === "hip3") {
    return { coin, kind: "hip3", market: `${coin} (HIP-3)`, dex: coin.split(":")[0] };
  }
  return { coin, kind: "perp", market: `${coin}-PERP` };
}

/** True for symbols that only exist on Hyperliquid (HIP-3 dex:COIN names and @index spot pairs). */
export function isHyperliquidOnlySymbol(raw: string): boolean {
  const s = raw.trim();
  return s.includes(":") || /^@\d+$/.test(s);
}

export function hyperliquidOnlyMessage(raw: string): string {
  return `${raw.trim()} is a Hyperliquid market name (HIP-3 builder DEX or spot index). Query it with exchanges: ["hyperliquid"].`;
}

export interface HyperliquidPerpEntry {
  coin: string;
  dex: string;
  isDelisted: boolean;
  ctx: {
    funding: string;
    openInterest: string;
    markPx: string;
    oraclePx: string;
    midPx: string | null;
    dayNtlVlm: string;
  };
}

let universeCache: { at: number; rows: Promise<HyperliquidPerpEntry[]> } | undefined;
const UNIVERSE_TTL_MS = 60_000;

/**
 * Every perpetual on the default DEX and on every HIP-3 builder DEX.
 * getPerpAssetContexts() without a dex only returns the default DEX.
 */
export async function loadHyperliquidPerpUniverse(): Promise<HyperliquidPerpEntry[]> {
  const now = Date.now();
  if (universeCache && now - universeCache.at < UNIVERSE_TTL_MS) return universeCache.rows;
  const rows = (async () => {
    const client = hyperliquidClient();
    const dexs = await client.getPerpDexs();
    const names = dexs.map((d) => d?.name ?? "");
    const loaded = await Promise.all(
      names.map(async (dex) => {
        const [meta, ctxs] = await client.getPerpAssetContexts(dex ? { dex } : undefined);
        const out: HyperliquidPerpEntry[] = [];
        for (let i = 0; i < meta.universe.length; i++) {
          const asset = meta.universe[i];
          const ctx = ctxs[i];
          if (!asset || !ctx) continue;
          out.push({ coin: asset.name, dex, isDelisted: asset.isDelisted === true, ctx });
        }
        return out;
      }),
    );
    return loaded.flat();
  })();
  universeCache = { at: now, rows };
  rows.catch(() => {
    universeCache = undefined;
  });
  return rows;
}

/**
 * Map requested symbols to canonical Hyperliquid perpetual or HIP-3 coin names.
 * Spot pairs are reported separately because they have no funding or open interest.
 */
export async function resolveHyperliquidPerpCoins(
  symbols: readonly string[],
): Promise<{ coins: Set<string>; spot: string[]; unknown: string[] }> {
  const coins = new Set<string>();
  const spot: string[] = [];
  const unknown: string[] = [];
  for (const s of symbols) {
    try {
      const m = await resolveHyperliquidMarket(s);
      if (m.kind === "spot") spot.push(m.coin);
      else coins.add(m.coin);
    } catch {
      unknown.push(s);
    }
  }
  return { coins, spot, unknown };
}
