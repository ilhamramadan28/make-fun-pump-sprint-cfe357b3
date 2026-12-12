// Pump.fun 6h paper sprint entry: hello, batch, orders, slot — the replay
// protocol in one line. Strategy lives in strategy.ts; vendor/makefun-bot.ts
// is the kit SDK shim, copied byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { makeBot, DEFAULTS } from './strategy.ts';

await runBot(makeBot(DEFAULTS));
