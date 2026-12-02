// DCA bot for the stocks race: after hello, each batch is one bar and the
// reply carries the orders decided on that bar.
import { runBars } from './vendor/makefun-bars.ts';
import type { OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const WEIGHTS: Record<string, bigint> = { NVDAX: 32n, QQQX: 32n, SPYX: 21n, TSLAX: 15n };
const MICRO = 1_000_000n;
const RESERVE = 42n * MICRO;
const MIN_NOTIONAL = 1n * MICRO;
const BUY_SLIPPAGE_BPS = 60;
const SELL_SLIPPAGE_BPS = 120;
const DCA_START = 34;
const DCA_EVERY = 111;
const DCA_CHUNKS = 6;
const PACER_START = 120;
const PACER_EVERY = 45;
const PACER_FLIPS = 26;
const PACER_AMOUNT = 6n * MICRO;
const SELL_BAR = 1300;
const SELL_RETRY_BAR = 1322;

let pacerQty = 0n;

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || !fill.client_id.startsWith('p')) continue;
      if (fill.side === 'buy') pacerQty += BigInt(fill.qty);
      else pacerQty -= BigInt(fill.qty);
      if (pacerQty < 0n) pacerQty = 0n;
    }
    if (state.warmingUp) return [];
    const seq = batch.seq;
    const orders: OrderInput[] = [];
    let allocated = 0n;
    const allocatedBySymbol = new Map<string, bigint>();

    const buy = (symbol: string, wanted: bigint, clientId: string): void => {
      const weightRoom = state.weightRoom(symbol) - (allocatedBySymbol.get(symbol) ?? 0n);
      const cashRoom = state.cash - RESERVE - allocated;
      let amount = wanted;
      if (amount > weightRoom) amount = weightRoom;
      if (amount > cashRoom) amount = cashRoom;
      if (amount < MIN_NOTIONAL) return;
      orders.push({
        side: 'buy',
        symbol,
        notional_quote_units: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
        client_id: clientId,
      });
      allocated += amount;
      allocatedBySymbol.set(symbol, (allocatedBySymbol.get(symbol) ?? 0n) + amount);
    };

    if (seq >= DCA_START && (seq - DCA_START) % DCA_EVERY === 0) {
      const chunkIndex = (seq - DCA_START) / DCA_EVERY;
      if (chunkIndex < DCA_CHUNKS) {
        const chunk = (chunkIndex === DCA_CHUNKS - 1 ? 143n : 141n) * MICRO;
        for (const symbol of SYMBOLS) {
          buy(symbol, (chunk * WEIGHTS[symbol]) / 100n, `d${seq}${symbol}`);
        }
      }
    }

    if (seq >= PACER_START && (seq - PACER_START) % PACER_EVERY === 0) {
      const flip = (seq - PACER_START) / PACER_EVERY;
      if (flip < PACER_FLIPS) {
        if (flip % 2 === 0) {
          buy('SPYX', PACER_AMOUNT, `p${seq}`);
        } else if (pacerQty > 0n && state.value('SPYX', pacerQty) >= MIN_NOTIONAL) {
          orders.push({
            side: 'sell',
            symbol: 'SPYX',
            qty: pacerQty,
            max_slippage_bps: SELL_SLIPPAGE_BPS,
            client_id: `p${seq}`,
          });
        }
      }
    }

    if (seq === SELL_BAR || seq === SELL_RETRY_BAR) {
      for (const symbol of SYMBOLS) {
        const qty = state.positions.get(symbol)?.qty ?? 0n;
        if (qty > 0n) {
          orders.push({
            side: 'sell',
            symbol,
            qty,
            max_slippage_bps: SELL_SLIPPAGE_BPS,
            client_id: `s${seq}${symbol}`,
          });
        }
      }
    }

    return orders;
  },
});
