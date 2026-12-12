import { createShuffledDeck, findBestArrangements, settleFourPlayerRound } from './ShisanshuiEngine.js';

// Each worker belongs to one classic four-player hand. Only the player's cards
// cross the worker boundary. Reopening the panel reuses the same opponents.
const tables = [];

function dealOpponents(held) {
  const pool = createShuffledDeck().filter(card => !held.has(`${card.suit}_${card.rank}`));
  if (pool.length !== 39) throw new Error('需要一副牌中的 13 张不同手牌');
  return {
    left: findBestArrangements(pool.slice(0, 13))[0],
    top: findBestArrangements(pool.slice(13, 26))[0],
    right: findBestArrangements(pool.slice(26))[0]
  };
}

self.onmessage = ({ data: { request, plans, samples } }) => {
  const { head, mid, tail } = plans[0];
  const held = new Set([...head, ...mid, ...tail].map(card => `${card.suit}_${card.rank}`));
  const totals = plans.map(() => 0);
  for (let index = 0; index < samples; index++) {
    if (!tables[index]) tables[index] = dealOpponents(held);
    plans.forEach((bottom, i) => {
      const { results } = settleFourPlayerRound({ bottom, ...tables[index] });
      totals[i] += results.bottom.netWater;
    });
    if ((index + 1) % 8 === 0 || index + 1 === samples) {
      self.postMessage({ request, completed: index + 1, totals });
    }
  }
};
