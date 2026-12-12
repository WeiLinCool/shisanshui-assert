/**
 * Authentic Fujian Shisanshui (福建十三水) Core Rules, AI Solver & Multi-Mode Scoring Engine
 * Supports TWO Room Modes (`mode = 'classic4' | 'ext8'`):
 *
 *   [Shared Core Rules]
 *   - 13 cards per player -> Head (3) / Mid (5) / Tail (5), Iron Law: `Head <= Mid <= Tail` ("倒水/相公" loses to all non-foul players).
 *   - 3-Card Head Ranking (ALL modes — Head 3 cards NEVER have Flush or Straight!):
 *       `三条 > 一对 > 高牌/乌龙`!
 *   - 5-Card Hand Ranking: 五同(10) > 同花顺(9) > 四条/铁支(8) > 葫芦(7) > 同花(6) > 顺子(5) > 三条(4) > 两对(3) > 一对(2) > 高牌/乌龙(1).
 *   - Flush Tie-Breaking (with duplicate suits in >=5p):
 *       Within 5-card 同花, internal pair structure beats kickers:
 *       `同花带三条 > 同花带两对 > 同花带一对 > 纯单张同花` (then compare pair/trips ranks and descending kickers).
 *   - Straight Ranking (A=14 is highest, compared card-by-card from highest down):
 *       `10JQKA > A2345 > 9TJQK > 89TJQ > 789TJ > 6789T > 56789 > 45678 > 34567 > 23456`
 *     (`10JQKA` is #1 largest, `A2345` is #2 largest and strictly beats `23456`!).
 *   - Five-of-a-Kind ("五同"): Wins +10 water in EITHER Mid or Tail (Mid Five-of-a-Kind does NOT double, stays +10 water).
 *
 *   [Extended 4–8 Player Mode (`mode = 'ext8'`)]
 *   1. Deck Scaling:
 *      - <=4 players: 52 cards
 *      - +13 duplicate-suit cards (A..K) per extra player above 4:
 *        5p = 65 cards (+♦), 6p = 78 cards (+♦,♣), 7p = 91 cards (+♦,♣,♥), 8p = 104 cards (+♦,♣,♥,♠).
 *      - Duplicate-suit cards count as their original suit for flushes and enable Five-of-a-Kind ("五同") for >=5 players.
 *   2. "报到" Special Hands:
 *      - `classic4`: `三花 > 三顺 > 六对半` (+ classic special hands).
 *      - 5–8p (`playerCount >= 5`): ONLY `六对半` (all flush/straight 报到 like `三花`, `三顺`, `一条龙` are cancelled!).
 *      - Declaring 报到 NEVER force-ends the round early and NEVER skips comparison among other non-报到 players:
 *        报到 player wins +3 water from each non-surrendered ordinary player and exits regular comparison;
 *        all remaining non-报到 players still arrange and compare normally tier-by-tier against each other!
 *   3. Surrender + Homerun ("全垒打"):
 *      - Surrendered player defaults to losing 3 water to each opponent (and exits regular/报到 comparison).
 *      - If total players >= 4 and a regular player shoots ("打枪") ALL regular opponents (>= 2 regular opponents),
 *        that shooter achieves Homerun ("全垒打"): shootout (×2) doubles again to total ×4 against regular opponents,
 *        AND if there is a surrendered player, the surrendered player's penalty doubles against EVERY non-surrendered player
 *        from 3 water to 6 water each!
 */

export const SUITS = ['spade', 'heart', 'club', 'diamond'];
export const EXTRA_DECK_SUITS = ['diamond', 'club', 'heart', 'spade']; // First added 13-card set is ♦方片副本 A~K!
export const SUIT_SYMBOL = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' };
export const SUIT_ORDER = { spade: 4, heart: 3, club: 2, diamond: 1 };

export const RANKS = [
  { key: '2', val: 2 },
  { key: '3', val: 3 },
  { key: '4', val: 4 },
  { key: '5', val: 5 },
  { key: '6', val: 6 },
  { key: '7', val: 7 },
  { key: '8', val: 8 },
  { key: '9', val: 9 },
  { key: '10', val: 10 },
  { key: 'J', val: 11 },
  { key: 'Q', val: 12 },
  { key: 'K', val: 13 },
  { key: 'A', val: 14 }
];

export const HAND_CATEGORY = {
  WULONG: 1,          // 高牌 / 乌龙
  PAIR: 2,            // 一对
  TWO_PAIR: 3,        // 两对
  TRIPS: 4,           // 三条 (头墩称"三尖刀")
  STRAIGHT: 5,        // 顺子
  FLUSH: 6,           // 同花
  FULL_HOUSE: 7,      // 葫芦 (三条 + 一对)
  QUADS: 8,           // 四条 / 铁支
  STRAIGHT_FLUSH: 9,  // 同花顺
  FIVE_OF_A_KIND: 10  // 五同 (5人及以上启用)
};

export const CATEGORY_INFO = {
  1: { name: '高牌', classicName: '乌龙', badge: 'rank_wulong' },
  2: { name: '一对', classicName: '一对', badge: 'rank_pair' },
  3: { name: '两对', classicName: '两对', badge: 'rank_twopair' },
  4: { name: '三条', classicName: '三条', badge: 'rank_trips' },
  5: { name: '顺子', classicName: '顺子', badge: 'rank_straight' },
  6: { name: '同花', classicName: '同花', badge: 'rank_flush' },
  7: { name: '葫芦', classicName: '葫芦', badge: 'rank_fullhouse' },
  8: { name: '四条', classicName: '铁支', badge: 'rank_quads' },
  9: { name: '同花顺', classicName: '同花顺', badge: 'rank_straightflush' },
  10: { name: '五同', classicName: '五同', badge: 'rank_wutong' }
};

/**
 * Creates a shuffled deck scaled to `playerCount` and `mode`:
 *   - `playerCount <= 4`: 52 standard cards
 *   - `playerCount = 5..8` (`ext8`): adds `(playerCount - 4)` duplicate 13-card single-suit sets (65 / 78 / 91 / 104 cards),
 *     starting with ♦方片副本 A~K!
 */
export function createShuffledDeck(playerCount = 4, mode = 'classic4') {
  const deck = [];
  let uid = 1;
  for (const s of SUITS) {
    for (const r of RANKS) {
      deck.push({
        id: `c_${uid++}_${s}_${r.key}`,
        suit: s,
        rank: r.key,
        val: r.val
      });
    }
  }

  const extraSets = mode === 'ext8' ? Math.max(0, Math.min(8, playerCount) - 4) : 0;
  for (let dup = 0; dup < extraSets; dup++) {
    const dupSuit = EXTRA_DECK_SUITS[dup % EXTRA_DECK_SUITS.length];
    for (const r of RANKS) {
      deck.push({
        id: `c_${uid++}_${dupSuit}_${r.key}_dup${dup + 1}`,
        suit: dupSuit, // Still counts as original suit for flushes!
        rank: r.key,
        val: r.val,
        isDuplicate: true
      });
    }
  }

  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function dealHandsForCount(playerCount = 4, mode = 'classic4') {
  const maxAllowed = mode === 'ext8' ? 8 : 4;
  const count = Math.min(maxAllowed, Math.max(2, playerCount));
  const deck = createShuffledDeck(count, mode);
  const hands = [];
  for (let i = 0; i < count; i++) {
    hands.push(sortCardsDesc(deck.slice(i * 13, (i + 1) * 13)));
  }
  return hands;
}

export function dealFourHands() {
  const [hero, sanfang, ajie, laolin] = dealHandsForCount(4, 'classic4');
  return { hero, sanfang, ajie, laolin };
}

export function sortCardsDesc(cards) {
  return [...cards].sort((a, b) => b.val - a.val || SUIT_ORDER[b.suit] - SUIT_ORDER[a.suit]);
}

export function sortCardsBySuit(cards) {
  return [...cards].sort((a, b) => SUIT_ORDER[b.suit] - SUIT_ORDER[a.suit] || b.val - a.val);
}

/**
 * Fills any unfilled slots in `{ head (3), mid (5), tail (5) }` by randomly shuffling
 * the remaining unplaced cards from `dealt13`. Preserves cards already placed in `partialDraft`.
 */
export function fillRemainingSlotsRandomly(dealt13, partialDraft = {}) {
  const cardById = new Map((dealt13 || []).map((c) => [c.id, c]));
  const usedIds = new Set();

  const pickPlaced = (items, maxCount) => {
    const out = [];
    for (const item of items || []) {
      if (out.length >= maxCount) break;
      const cid = typeof item === 'string' ? item : item?.id;
      if (cid && cardById.has(cid) && !usedIds.has(cid)) {
        usedIds.add(cid);
        out.push(cardById.get(cid));
      }
    }
    return out;
  };

  const head = pickPlaced(partialDraft?.head, 3);
  const mid = pickPlaced(partialDraft?.mid, 5);
  const tail = pickPlaced(partialDraft?.tail, 5);

  const remaining = (dealt13 || []).filter((c) => !usedIds.has(c.id));
  for (let i = remaining.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
  }

  let ptr = 0;
  while (head.length < 3 && ptr < remaining.length) head.push(remaining[ptr++]);
  while (mid.length < 5 && ptr < remaining.length) mid.push(remaining[ptr++]);
  while (tail.length < 5 && ptr < remaining.length) tail.push(remaining[ptr++]);

  return { head, mid, tail };
}

/**
 * 3-card straight helper ONLY for 13-card "报到·三顺" (`sanshunzi`) detection:
 *   - Note: In ordinary tier comparison (`evaluateTier`), 3-card Head NEVER has Flush or Straight!
 *   - For 13-card `三顺` 报到: `A23` and `234..JQK` (and in `ext8` also `QKA`) are valid 3-card sequences; `KA2` is NOT valid!
 */
export function isSeq3(vals3, mode = 'classic4') {
  if (!vals3 || vals3.length !== 3) return false;
  const s = [...vals3].sort((a, b) => a - b);
  if (s[0] === 2 && s[1] === 13 && s[2] === 14) return false; // KA2 is NEVER valid
  if (mode !== 'ext8' && s[0] === 12 && s[1] === 13 && s[2] === 14) return false; // classic4 excludes QKA
  if (s[2] - s[1] === 1 && s[1] - s[0] === 1) return true; // 234..JQK (and QKA in ext8)
  // Allow A-2-3 ([2, 3, 14]) in ALL modes for 三顺报到!
  return s[0] === 2 && s[1] === 3 && s[2] === 14;
}

export function isSeq5(vals5) {
  if (!vals5 || vals5.length !== 5) return false;
  const s = [...vals5].sort((a, b) => a - b);
  if (new Set(s).size !== 5) return false;
  if (s[4] - s[0] === 4) return true;
  // A-2-3-4-5 (`[2, 3, 4, 5, 14]`)
  return s[0] === 2 && s[1] === 3 && s[2] === 4 && s[3] === 5 && s[4] === 14;
}

function encodeScore(majorRank, kickers) {
  let score = majorRank;
  for (let i = 0; i < 6; i++) {
    score = score * 16 + (kickers[i] || 0);
  }
  return score;
}

/**
 * Evaluates a 3-card (Head) or 5-card (Mid/Tail) tier.
 * Crucial Rules:
 *   1. ANY mode 3-Card Head (`n === 3`): NO Flush and NO Straight! Strictly `三条 > 一对 > 高牌/乌龙`!
 *   2. Straight Rule (ALL modes):
 *      A=14 is the highest card, and straights compare descending card-by-card (`kickers = [...vals]`):
 *      `10JQKA ([14,13,12,11,10]) > A2345 ([14,5,4,3,2]) > 9TJQK ([13,12,11,10,9]) > ... > 23456 ([6,5,4,3,2])`!
 *   3. Flush Tie-Breaking (for >=5p duplicate suits):
 *      Within 5-card `同花` (`FLUSH`), internal duplicate-rank sub-patterns rank:
 *      `同花三条 (sub=3) > 同花两对 (sub=2) > 同花一对 (sub=1) > 同花单张 (sub=0)`!
 */
export function evaluateTier(cards, mode = 'classic4') {
  const n = cards.length;
  const sorted = [...cards].sort((a, b) => b.val - a.val);
  const vals = sorted.map((c) => c.val);

  const freqMap = new Map();
  for (const v of vals) freqMap.set(v, (freqMap.get(v) || 0) + 1);
  const groups = [...freqMap.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);

  let category = HAND_CATEGORY.WULONG;
  let kickers = [];

  if (n === 3) {
    // 任何场次头墩三张没有同花和顺子：严格仅保留 三条 > 一对 > 乌龙/高牌！
    if (groups[0][1] === 3) {
      category = HAND_CATEGORY.TRIPS;
      kickers = [groups[0][0], 0, 0, 0, 0, 0];
    } else if (groups[0][1] === 2) {
      category = HAND_CATEGORY.PAIR;
      kickers = [groups[0][0], groups[1][0], 0, 0, 0, 0];
    } else {
      category = HAND_CATEGORY.WULONG;
      kickers = [vals[0], vals[1], vals[2], 0, 0, 0];
    }
  } else if (n === 5) {
    const isFlush = cards.every((c) => c.suit === cards[0].suit);
    let isStraight = false;

    if (groups[0][1] === 5) {
      category = HAND_CATEGORY.FIVE_OF_A_KIND;
      kickers = [groups[0][0], 0, 0, 0, 0, 0];
    } else {
      if (groups.length === 5 && isSeq5(vals)) {
        isStraight = true;
      }

      if (isFlush && isStraight) {
        category = HAND_CATEGORY.STRAIGHT_FLUSH;
        // Descending card-by-card comparison -> 10JQKA > A2345 > 9TJQK > ... > 23456!
        kickers = [...vals, 0];
      } else if (groups[0][1] === 4) {
        category = HAND_CATEGORY.QUADS;
        kickers = [groups[0][0], groups[1][0], 0, 0, 0, 0];
      } else if (groups[0][1] === 3 && groups[1][1] === 2) {
        category = HAND_CATEGORY.FULL_HOUSE;
        kickers = [groups[0][0], groups[1][0], 0, 0, 0, 0];
      } else if (isFlush) {
        category = HAND_CATEGORY.FLUSH;
        // 同花内部牌型比较（五人及以上加色场存在同花色重复牌）：
        // 同花三条(3) > 同花两对(2) > 同花一对(1) > 纯单张同花(0)
        if (groups[0][1] === 3) {
          kickers = [3, groups[0][0], groups[1][0], groups[2][0], 0, 0];
        } else if (groups[0][1] === 2 && groups[1][1] === 2) {
          kickers = [2, groups[0][0], groups[1][0], groups[2][0], 0, 0];
        } else if (groups[0][1] === 2) {
          kickers = [1, groups[0][0], groups[1][0], groups[2][0], groups[3][0], 0];
        } else {
          kickers = [0, ...vals];
        }
      } else if (isStraight) {
        category = HAND_CATEGORY.STRAIGHT;
        // Descending card-by-card comparison -> 10JQKA > A2345 > 9TJQK > ... > 23456!
        kickers = [...vals, 0];
      } else if (groups[0][1] === 3) {
        category = HAND_CATEGORY.TRIPS;
        kickers = [groups[0][0], groups[1][0], groups[2][0], 0, 0, 0];
      } else if (groups[0][1] === 2 && groups[1][1] === 2) {
        category = HAND_CATEGORY.TWO_PAIR;
        kickers = [groups[0][0], groups[1][0], groups[2][0], 0, 0, 0];
      } else if (groups[0][1] === 2) {
        category = HAND_CATEGORY.PAIR;
        kickers = [groups[0][0], groups[1][0], groups[2][0], groups[3][0], 0, 0];
      } else {
        category = HAND_CATEGORY.WULONG;
        kickers = [...vals, 0];
      }
    }
  }

  const score = encodeScore(category, kickers);
  const headCompareScore = score;

  const info = CATEGORY_INFO[category];
  let displayName =
    n === 3 && category === HAND_CATEGORY.TRIPS
      ? mode === 'ext8'
        ? '三条'
        : '三尖刀'
      : mode === 'ext8'
      ? info.name
      : info.classicName;

  if (n === 5 && category === HAND_CATEGORY.FLUSH && kickers[0] > 0) {
    if (kickers[0] === 3) displayName = '同花三条';
    else if (kickers[0] === 2) displayName = '同花两对';
    else if (kickers[0] === 1) displayName = '同花一对';
  }

  return {
    n,
    category,
    score,
    headCompareScore,
    name: displayName,
    badge: info.badge
  };
}

export function compareTierEvals(evalA, evalB) {
  const sA = evalA.n === 3 && evalB.n === 3 ? (evalA.headCompareScore ?? evalA.score) : evalA.score;
  const sB = evalA.n === 3 && evalB.n === 3 ? (evalB.headCompareScore ?? evalB.score) : evalB.score;
  if (sA > sB) return 1;
  if (sA < sB) return -1;
  return 0; // Tie -> 0 water
}

/**
 * Validates the Iron Law: 头墩(head) <= 中墩(mid) <= 尾墩(tail)
 */
export function validateArrangement(head, mid, tail, mode = 'classic4') {
  if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) {
    return { valid: false, reason: '需要摆满头墩3张、中墩5张、尾墩5张' };
  }
  const hEval = evaluateTier(head, mode);
  const mEval = evaluateTier(mid, mode);
  const tEval = evaluateTier(tail, mode);

  if (tEval.score < mEval.score) {
    return { valid: false, reason: '倒水警示：尾墩牌型必须大于或等于中墩！', hEval, mEval, tEval, errorTiers: ['mid', 'tail'] };
  }
  if (mEval.score < hEval.score) {
    return { valid: false, reason: '倒水警示：中墩牌型必须大于或等于头墩！', hEval, mEval, tEval, errorTiers: ['head', 'mid'] };
  }
  return { valid: true, reason: '合法牌型', hEval, mEval, tEval, errorTiers: [] };
}

/**
 * Tier Water Value & Bonuses:
 *  - 头墩三条：+3 水
 *  - 中墩葫芦：+2 水 | 中墩四条：+8 水 | 中墩同花顺：+10 水 | 中墩五同：+10 水（默认中墩五同不翻倍，仍是 10 水！）
 *  - 尾墩四条：+4 水 | 尾墩同花顺：+5 水 | 尾墩五同：+10 水（五同所在墩对每家赢 10 水！）
 */
export function getTierWaterValue(tierKey, tierEval) {
  const cat = tierEval.category;
  if (tierKey === 'head') {
    if (cat === HAND_CATEGORY.TRIPS) return 3;
    return 1;
  }
  if (tierKey === 'mid') {
    if (cat === HAND_CATEGORY.FIVE_OF_A_KIND) return 10;
    if (cat === HAND_CATEGORY.STRAIGHT_FLUSH) return 10;
    if (cat === HAND_CATEGORY.QUADS) return 8;
    if (cat === HAND_CATEGORY.FULL_HOUSE) return 2;
    return 1;
  }
  if (tierKey === 'tail') {
    if (cat === HAND_CATEGORY.FIVE_OF_A_KIND) return 10;
    if (cat === HAND_CATEGORY.STRAIGHT_FLUSH) return 5;
    if (cat === HAND_CATEGORY.QUADS) return 4;
    return 1;
  }
  return 1;
}

// -----------------------------------------------------------------------------
// Helpers for "三花" (classic4 only), "三顺", and "六对半"
// -----------------------------------------------------------------------------

export function findThreeFlushesPartition(cards13, mode = 'classic4') {
  if (!cards13 || cards13.length !== 13) return null;
  const bySuit = { spade: [], heart: [], club: [], diamond: [] };
  for (const c of sortCardsDesc(cards13)) {
    bySuit[c.suit].push(c);
  }

  for (const s of SUITS) {
    if (![0, 3, 5, 8, 10, 13].includes(bySuit[s].length)) {
      return null;
    }
  }

  let head = null;
  const fiveGroups = [];

  for (const s of SUITS) {
    const arr = bySuit[s];
    if (arr.length === 3) {
      head = arr;
    } else if (arr.length === 5) {
      fiveGroups.push(arr);
    } else if (arr.length === 8) {
      fiveGroups.push(arr.slice(0, 5));
      head = arr.slice(5, 8);
    } else if (arr.length === 10) {
      fiveGroups.push(arr.slice(0, 5));
      fiveGroups.push(arr.slice(5, 10));
    } else if (arr.length === 13) {
      fiveGroups.push(arr.slice(0, 5));
      fiveGroups.push(arr.slice(5, 10));
      head = arr.slice(10, 13);
    }
  }

  if (!head || fiveGroups.length !== 2) return null;
  const ev0 = evaluateTier(fiveGroups[0], mode);
  const ev1 = evaluateTier(fiveGroups[1], mode);
  const [mid, tail] = ev0.score <= ev1.score ? [fiveGroups[0], fiveGroups[1]] : [fiveGroups[1], fiveGroups[0]];
  return { head, mid, tail };
}

export function findThreeStraightsPartition(cards13, requireSameSuit = false, mode = 'classic4') {
  if (!cards13 || cards13.length !== 13) return null;
  const c = sortCardsDesc(cards13);

  for (let i = 0; i < 11; i++) {
    for (let j = i + 1; j < 12; j++) {
      for (let k = j + 1; k < 13; k++) {
        const s3 = [c[i], c[j], c[k]];
        if (requireSameSuit && !(s3[0].suit === s3[1].suit && s3[1].suit === s3[2].suit)) continue;
        if (!isSeq3([s3[0].val, s3[1].val, s3[2].val], mode)) continue;

        const rem = [];
        for (let idx = 0; idx < 13; idx++) {
          if (idx !== i && idx !== j && idx !== k) rem.push(c[idx]);
        }

        for (let a = 1; a < 7; a++) {
          for (let b = a + 1; b < 8; b++) {
            for (let d = b + 1; d < 9; d++) {
              for (let e = d + 1; e < 10; e++) {
                const g1 = [rem[0], rem[a], rem[b], rem[d], rem[e]];
                if (requireSameSuit && !g1.every((x) => x.suit === g1[0].suit)) continue;
                if (!isSeq5(g1.map((x) => x.val))) continue;

                const g2 = [];
                for (let m = 1; m < 10; m++) {
                  if (m !== a && m !== b && m !== d && m !== e) g2.push(rem[m]);
                }
                if (requireSameSuit && !g2.every((x) => x.suit === g2[0].suit)) continue;
                if (!isSeq5(g2.map((x) => x.val))) continue;

                const ev1 = evaluateTier(g1, mode);
                const ev2 = evaluateTier(g2, mode);
                const [mid, tail] = ev1.score <= ev2.score ? [g1, g2] : [g2, g1];
                return { head: s3, mid, tail };
              }
            }
          }
        }
      }
    }
  }
  return null;
}

/**
 * Checks whether 13 cards qualify as "六对半" (6 pairs + 1 single):
 *   - 四条 counts as 2 pairs (`Math.floor(4 / 2) = 2`)
 *   - 三条 counts as 1 pair + 1 single (`Math.floor(3 / 2) = 1` + 1 single)
 *   - (In >=5p, 五同 also folds cleanly as 2 pairs + 1 single if paired with 4 other pairs!)
 */
export function isLiuduibanHand(cards13) {
  if (!cards13 || cards13.length !== 13) return false;
  const freq = {};
  for (const c of cards13) {
    freq[c.val] = (freq[c.val] || 0) + 1;
  }
  const totalPairs = Object.values(freq).reduce((acc, cnt) => acc + Math.floor(cnt / 2), 0);
  return totalPairs === 6;
}

export function findSixPairsPartition(cards13, mode = 'classic4') {
  if (!isLiuduibanHand(cards13)) return null;
  const byVal = new Map();
  for (const c of sortCardsDesc(cards13)) {
    if (!byVal.has(c.val)) byVal.set(c.val, []);
    byVal.get(c.val).push(c);
  }

  const pairs = [];
  let single = null;
  const sortedVals = [...byVal.keys()].sort((a, b) => b - a);
  for (const v of sortedVals) {
    const group = byVal.get(v);
    while (group.length >= 2) {
      pairs.push([group.shift(), group.shift()]);
    }
    if (group.length === 1) {
      single = group[0];
    }
  }

  if (pairs.length !== 6 || !single) return null;
  const head = [...pairs[5], single];
  const gA = [...pairs[2], ...pairs[3], pairs[4][1]];
  const gB = [...pairs[0], ...pairs[1], pairs[4][0]];
  const [mid, tail] = evaluateTier(gA, mode).score <= evaluateTier(gB, mode).score ? [gA, gB] : [gB, gA];
  return { head, mid, tail };
}

/**
 * Detects "报到" hands according to room `mode` and active `playerCount`:
 *   - If `playerCount >= 5` (5人及以上加色场): ONLY `六对半 (rank 1)`! (`五人场没有同花报道和顺子报道`!)
 *   - If `playerCount <= 4` and `mode === 'ext8'` (扩展房4人及以下): `三顺 (rank 2) > 六对半 (rank 1)` (`三花`已取消).
 *   - If `mode === 'classic4'` (经典4人模式): `三花 (rank 3) > 三顺 (rank 2) > 六对半 (rank 1)`.
 */
export function detectBaodaoHand(cards13, mode = 'classic4', playerCount = 4) {
  if (!cards13 || cards13.length !== 13) return null;

  const isFiveOrMore = Number(playerCount || 4) >= 5;

  // 三花（仅限经典4人场）
  if (mode !== 'ext8' && !isFiveOrMore) {
    const flushPartition = findThreeFlushesPartition(cards13, mode);
    if (flushPartition) {
      return {
        key: 'santonghua',
        rank: 3,
        name: '报到·三花',
        shortName: '三花',
        isBaodao: true,
        water: 3,
        badge: 'special_santonghua',
        partition: flushPartition
      };
    }
  }

  // 三顺（仅限 4 人及以下；五人及以上场没有同花报到和顺子报到！）
  if (!isFiveOrMore) {
    const straightPartition = findThreeStraightsPartition(cards13, false, mode);
    if (straightPartition) {
      return {
        key: 'sanshunzi',
        rank: 2,
        name: '报到·三顺',
        shortName: '三顺',
        isBaodao: true,
        water: 3,
        badge: 'special_sanshunzi',
        partition: straightPartition
      };
    }
  }

  // 六对半（全人数均支持）
  if (isLiuduibanHand(cards13)) {
    return {
      key: 'liuduiban',
      rank: 1,
      name: '报到·六对半',
      shortName: '六对半',
      isBaodao: true,
      water: 3,
      badge: 'special_liuduiban',
      partition: findSixPairsPartition(cards13, mode)
    };
  }

  return null;
}

/**
 * Detects Special / "报到" Hands by `mode` and `playerCount`:
 *   - `playerCount >= 5` (5~8人场): ONLY `六对半` (+3 water)! No `三花` and no `三顺`!
 *   - `mode === 'ext8'` (`playerCount <= 4`): `三顺 > 六对半` (+3 water)!
 *   - `classic4` (经典4人玩法): Full classic special hands + `三花 > 三顺 > 六对半`.
 */
export function detectSpecialHand(cards13, mode = 'classic4', playerCount = 4) {
  if (!cards13 || cards13.length !== 13) return null;

  if (mode === 'ext8' || Number(playerCount || 4) >= 5) {
    return detectBaodaoHand(cards13, 'ext8', playerCount);
  }

  const vals = cards13.map((c) => c.val);
  const uniqueVals = new Set(vals);
  const sameSuit = cards13.every((c) => c.suit === cards13[0].suit);

  if (uniqueVals.size === 13 && sameSuit) {
    return { key: 'qinglong', rank: 13, name: '至尊清龙', water: 52, badge: 'special_qinglong' };
  }
  if (uniqueVals.size === 13) {
    return { key: 'yitiaolong', rank: 12, name: '一条龙', water: 26, badge: 'special_yitiaolong' };
  }
  const royalCount = vals.filter((v) => v >= 10).length;
  if (royalCount >= 12) {
    return { key: 'shierhuangzu', rank: 11, name: '十二皇族', water: 24, badge: 'special_shierhuangzu' };
  }
  const sfPartition = findThreeStraightsPartition(cards13, true, 'classic4');
  if (sfPartition) {
    return { key: 'santonghuashun', rank: 10, name: '三同花顺', water: 18, badge: 'special_santonghuashun', partition: sfPartition };
  }

  const freq = {};
  for (const c of cards13) freq[c.val] = (freq[c.val] || 0) + 1;
  const counts = Object.values(freq).sort((a, b) => b - a);

  if (counts.filter((n) => n === 4).length === 3) {
    return { key: 'sanfentianxia', rank: 9, name: '三分天下', water: 16, badge: 'special_sanfentianxia', partition: findSixPairsPartition(cards13, 'classic4') };
  }
  if (vals.every((v) => v >= 8)) {
    return { key: 'quanda', rank: 8, name: '全大', water: 10, badge: 'special_quanda' };
  }
  if (vals.every((v) => v <= 8)) {
    return { key: 'quanxiao', rank: 7, name: '全小', water: 10, badge: 'special_quanxiao' };
  }
  const allRed = cards13.every((c) => c.suit === 'heart' || c.suit === 'diamond');
  const allBlack = cards13.every((c) => c.suit === 'spade' || c.suit === 'club');
  if (allRed || allBlack) {
    return { key: 'couyise', rank: 6, name: '凑一色', water: 10, badge: 'special_couyise' };
  }
  if (counts.filter((n) => n >= 3).length === 4) {
    return { key: 'sitaosantiao', rank: 5, name: '四套三条', water: 8, badge: 'special_sitaosantiao' };
  }

  return detectBaodaoHand(cards13, 'classic4', 4);
}

function heuristicTierStrength(tierKey, ev) {
  const cat = ev.category;
  // encodeScore uses 6 hex digits (`16^6 = 16777216`)
  const sub = (ev.score % 16777216) / 16777216;
  if (tierKey === 'head') {
    if (cat === HAND_CATEGORY.TRIPS) return 6.4 + sub * 1.5; // 头墩三条 +3水
    if (cat === HAND_CATEGORY.PAIR) return 1.8 + sub * 1.6;
    return 0.4 + sub * 0.9;
  }
  if (tierKey === 'mid') {
    const weights = { 1: 0.2, 2: 0.9, 3: 1.8, 4: 2.7, 5: 3.4, 6: 4.1, 7: 5.8, 8: 10.5, 9: 13.0, 10: 14.5 };
    return (weights[cat] || 0) + sub * 0.85;
  }
  const tailWeights = { 1: 0.1, 2: 0.5, 3: 1.1, 4: 1.8, 5: 2.6, 6: 3.3, 7: 4.3, 8: 7.8, 9: 9.8, 10: 14.5 };
  return (tailWeights[cat] || 0) + sub * 0.85;
}

const FULL_HAND_MASK = (1 << 13) - 1;
const TOP_POOL_SIZE = 250;

// One bit per sorted card position, including separate copies of the same card.
// Visit combinations in the original nested-loop order to preserve ties.
function combinationMasks(size) {
  const masks = [];
  function visit(start, left, mask) {
    if (left === 0) {
      masks.push(mask);
      return;
    }
    for (let i = start; i <= 13 - left; i++) {
      visit(i + 1, left - 1, mask | (1 << i));
    }
  }
  visit(0, size, 0);
  return masks;
}

const HEAD_MASKS = combinationMasks(3);
const FIVE_MASKS = combinationMasks(5);
const TIER_MASKS = HEAD_MASKS.concat(FIVE_MASKS);
const TAIL_SPLITS = FIVE_MASKS.map(tail => ({
  tail,
  heads: HEAD_MASKS.filter(head => (head & tail) === 0)
}));

function topArrangements(cards, mode) {
  // Only the indices are shared across deals. Mid and tail use the same 1,287 evaluations.
  const tiers = new Array(FULL_HAND_MASK + 1);
  for (const mask of TIER_MASKS) {
    const hand = cards.filter((_, i) => mask & (1 << i));
    const ev = evaluateTier(hand, mode);
    tiers[mask] = {
      cards: hand,
      ev,
      headStrength: ev.n === 3 ? heuristicTierStrength('head', ev) : 0,
      midStrength: ev.n === 5 ? heuristicTierStrength('mid', ev) : 0,
      tailStrength: ev.n === 5 ? heuristicTierStrength('tail', ev) : 0
    };
  }

  const pool = [];
  for (const { tail: tailMask, heads } of TAIL_SPLITS) {
    const tail = tiers[tailMask];
    if (tail.ev.category < HAND_CATEGORY.PAIR) continue;
    const remaining = FULL_HAND_MASK ^ tailMask;
    for (const headMask of heads) {
      const head = tiers[headMask];
      const mid = tiers[remaining ^ headMask];
      if (head.ev.score > mid.ev.score || mid.ev.score > tail.ev.score) continue;

      const totalValue = head.headStrength + mid.midStrength + tail.tailStrength;
      if (pool.length === TOP_POOL_SIZE && totalValue <= pool[TOP_POOL_SIZE - 1].totalValue) continue;

      // Insert after equal scores, retaining only the original top 250.
      let low = 0;
      let high = pool.length;
      while (low < high) {
        const index = (low + high) >> 1;
        if (pool[index].totalValue >= totalValue) low = index + 1;
        else high = index;
      }
      if (pool.length === TOP_POOL_SIZE) pool.pop();
      pool.splice(low, 0, { head, mid, tail, totalValue });
    }
  }
  return pool;
}

export function findBestArrangements(cards13, mode = 'classic4', playerCount = 4) {
  if (!cards13 || cards13.length !== 13) return [];
  const cards = sortCardsDesc(cards13);
  const special = detectSpecialHand(cards, mode, playerCount);
  const pool = topArrangements(cards, mode);
  if (!pool.length) return [];

  // The names distinguish flush subtypes in mixed decks.
  for (const candidate of pool) {
    const { head, mid, tail } = candidate;
    candidate.signature = `${head.ev.name}-${mid.ev.name}-${tail.ev.name}`;
  }
  const bestOverall = pool[0];
  if (special && !special.partition) {
    special.partition = {
      head: bestOverall.head.cards,
      mid: bestOverall.mid.cards,
      tail: bestOverall.tail.cards
    };
  }

  const strategies = [];
  const usedSigs = new Set();
  function addStrategy({ head, mid, tail, totalValue, signature }, strategy, label) {
    usedSigs.add(signature);
    strategies.push({
      head: head.cards,
      mid: mid.cards,
      tail: tail.cards,
      hEval: head.ev,
      mEval: mid.ev,
      tEval: tail.ev,
      totalValue,
      headStrength: head.headStrength,
      tailStrength: tail.tailStrength,
      signature,
      strategy,
      label,
      special
    });
  }

  // Prefer a different pattern that can win at least one tier against each prior choice.
  function offersTradeoff(candidate) {
    return !usedSigs.has(candidate.signature) && strategies.every(strategy =>
      candidate.head.ev.score > strategy.hEval.score ||
      candidate.mid.ev.score > strategy.mEval.score ||
      candidate.tail.ev.score > strategy.tEval.score
    );
  }

  // Use actual tier comparisons for the label. Equal tier scores favor the higher total.
  function strongestAlternative(tier) {
    let best = bestOverall;
    for (const candidate of pool) {
      if (candidate[tier].ev.score > best[tier].ev.score && offersTradeoff(candidate)) {
        best = candidate;
      }
    }
    return best === bestOverall ? null : best;
  }

  addStrategy(bestOverall, '综合推荐', '推荐一：综合最优');
  const bestHead = strongestAlternative('head');
  if (bestHead) addStrategy(bestHead, '冲头', `推荐二：冲头(${bestHead.head.ev.name})`);
  const bestTail = strongestAlternative('tail');
  if (bestTail) addStrategy(bestTail, '强底', `推荐三：强底(${bestTail.tail.ev.name})`);

  while (strategies.length < 3) {
    const next = pool.find(offersTradeoff) || pool.find(candidate => !usedSigs.has(candidate.signature));
    if (!next) break;
    addStrategy(next, `备选 ${strategies.length}`, `备选：${next.signature}`);
  }

  return strategies;
}

/**
 * Multi-Player (2–8 Players) Round Settlement (`mode = 'classic4' | 'ext8'`)
 * Strictly implements:
 *   - Surrender ("投降默认各家输3水"): surrendered player pays 3 water to each other player and exits regular/报到 comparison.
 *   - "报到" / Special Hands:
 *       - A player who declares 报到 settles directly with each other non-surrendered player (+3 water vs ordinary or lower 报到).
 *       - Declaring 报到 NEVER stops other non-报到 players from comparing their 3 tiers against each other!
 *   - Standard 3-tier comparison + Five-of-a-Kind (+10 water in Mid or Tail) + Shootout (打枪 ×2).
 *   - Homerun ("全垒打"):
 *       - In a round of >=4 total players (`ids.length >= 4`), if 1 regular player shoots ALL regular opponents
 *         (non-surrendered, non-报到 opponents, count >= 2):
 *         1) Every shot regular opponent's loss to the Homerun winner doubles again (打枪 ×2 -> 总计 ×4).
 *         2) Surrender does NOT block Homerun: if a player surrendered, their penalty doubles against EVERY
 *            non-surrendered player from 3 water to 6 water each.
 */
export function settleFourPlayerRound(playersMap, baseStake = 1000, mode = 'classic4') {
  const ids = Object.keys(playersMap);
  const evals = {};
  const tierWater = {};
  const netWater = {};

  let surrenderedPlayer = null;
  let anyBaodaoDeclared = false;

  for (const id of ids) {
    const p = playersMap[id];
    const isSurrendered = Boolean(p.surrendered);
    if (isSurrendered && !surrenderedPlayer) surrenderedPlayer = id;
    const check = validateArrangement(p.head, p.mid, p.tail, mode);
    const activeSpecial = !isSurrendered && p.useSpecial && p.special ? p.special : null;
    if (activeSpecial) {
      anyBaodaoDeclared = true;
    }
    evals[id] = {
      head: check.hEval || evaluateTier(p.head, mode),
      mid: check.mEval || evaluateTier(p.mid, mode),
      tail: check.tEval || evaluateTier(p.tail, mode),
      isFoul: !isSurrendered && !activeSpecial && !check.valid,
      isSurrendered,
      special: activeSpecial
    };
    tierWater[id] = { head: 0, mid: 0, tail: 0, special: 0, surrender: 0 };
    netWater[id] = 0;
  }

  const shootouts = [];
  const shootCountByPlayer = {};
  const pairwiseNet = {};
  for (const id of ids) {
    shootCountByPlayer[id] = 0;
    pairwiseNet[id] = {};
  }

  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const A = ids[i];
      const B = ids[j];
      const eA = evals[A];
      const eB = evals[B];

      // 0. Surrender Direct Settlement ("投降默认各家输3水"):
      if (eA.isSurrendered || eB.isSurrendered) {
        let diff = 0;
        if (eA.isSurrendered && !eB.isSurrendered) diff = -3;
        else if (!eA.isSurrendered && eB.isSurrendered) diff = 3;
        tierWater[A].surrender += diff;
        tierWater[B].surrender -= diff;
        netWater[A] += diff;
        netWater[B] -= diff;
        pairwiseNet[A][B] = diff;
        pairwiseNet[B][A] = -diff;
        continue;
      }

      // 1. Special / "报到" Settlement (ONLY for pairs involving at least one 报到/特殊牌型 player;
      //    two non-报到 players STILL compare their 3 tiers normally below!)
      if (eA.special || eB.special) {
        let diff = 0;
        if (eA.special && eB.special) {
          if (eA.special.rank > eB.special.rank) diff = eA.special.water;
          else if (eB.special.rank > eA.special.rank) diff = -eB.special.water;
          else diff = 0;
        } else if (eA.special) {
          diff = eA.special.water;
        } else {
          diff = -eB.special.water;
        }
        tierWater[A].special += diff;
        tierWater[B].special -= diff;
        netWater[A] += diff;
        netWater[B] -= diff;
        pairwiseNet[A][B] = diff;
        pairwiseNet[B][A] = -diff;
        continue;
      }

      // 2. Foul ("相公 / 倒水") Direct Auto-Loss Penalty (treated as shot ×2 by non-foul opponent)
      if (eA.isFoul && eB.isFoul) {
        pairwiseNet[A][B] = 0;
        pairwiseNet[B][A] = 0;
        continue;
      }
      if (eA.isFoul || eB.isFoul) {
        const winner = eA.isFoul ? B : A;
        const loser = eA.isFoul ? A : B;
        const eWin = evals[winner];
        const wHead = getTierWaterValue('head', eWin.head);
        const wMid = getTierWaterValue('mid', eWin.mid);
        const wTail = getTierWaterValue('tail', eWin.tail);
        const basePenalty = wHead + wMid + wTail;
        tierWater[winner].head += wHead;
        tierWater[winner].mid += wMid;
        tierWater[winner].tail += wTail;
        tierWater[loser].head -= wHead;
        tierWater[loser].mid -= wMid;
        tierWater[loser].tail -= wTail;
        const doubled = basePenalty * 2;
        netWater[winner] += doubled;
        netWater[loser] -= doubled;
        shootCountByPlayer[winner]++;
        shootouts.push({ shooter: winner, target: loser, bonusWater: basePenalty });
        pairwiseNet[winner][loser] = doubled;
        pairwiseNet[loser][winner] = -doubled;
        continue;
      }

      // 3. Standard 3-Tier Pairwise Showdown (头、中、尾三墩两两对撞)
      let winsA = 0;
      let winsB = 0;
      let pairSumA = 0;

      for (const tierKey of ['head', 'mid', 'tail']) {
        const cmp = compareTierEvals(eA[tierKey], eB[tierKey]);
        if (cmp > 0) {
          const w = getTierWaterValue(tierKey, eA[tierKey]);
          winsA++;
          pairSumA += w;
          tierWater[A][tierKey] += w;
          tierWater[B][tierKey] -= w;
        } else if (cmp < 0) {
          const w = getTierWaterValue(tierKey, eB[tierKey]);
          winsB++;
          pairSumA -= w;
          tierWater[A][tierKey] -= w;
          tierWater[B][tierKey] += w;
        }
      }

      let finalPairA = pairSumA;

      if (winsA === 3 && pairSumA > 0) {
        const bonus = pairSumA;
        finalPairA += bonus;
        shootCountByPlayer[A]++;
        shootouts.push({ shooter: A, target: B, bonusWater: bonus });
      } else if (winsB === 3 && pairSumA < 0) {
        const bonus = -pairSumA;
        finalPairA -= bonus;
        shootCountByPlayer[B]++;
        shootouts.push({ shooter: B, target: A, bonusWater: bonus });
      }

      netWater[A] += finalPairA;
      netWater[B] -= finalPairA;
      pairwiseNet[A][B] = finalPairA;
      pairwiseNet[B][A] = -finalPairA;
    }
  }

  // 4. Homerun ("全垒打"):
  //   - Total players >= 4 (`ids.length >= 4`), and 1 regular player shoots ALL regular opponents
  //     (non-surrendered, non-报到 opponents, at least 2 regular opponents).
  //   - Doubles shootout water against each shot regular opponent (×2 -> total ×4).
  //   - Surrender does NOT block Homerun: if a player surrendered, their loss to the Homerun winner
  //     doubles from 3 water to 6 water (still 3 water to all other players).
  let homerunWinner = null;
  let surrenderDoubledByHomerun = false;
  if (ids.length >= 4) {
    const regularIds = ids.filter((id) => !evals[id].isSurrendered && !evals[id].special);
    const requiredShots = regularIds.length - 1;
    if (requiredShots >= 2) {
      for (const id of regularIds) {
        if (shootCountByPlayer[id] === requiredShots) {
          homerunWinner = id;
          break;
        }
      }
    }

    if (homerunWinner) {
      // Double the shootout water between homerunWinner and every shot regular opponent (×2 -> ×4)!
      for (const other of regularIds) {
        if (other !== homerunWinner) {
          const extraDouble = pairwiseNet[homerunWinner][other];
          if (extraDouble > 0) {
            netWater[homerunWinner] += extraDouble;
            netWater[other] -= extraDouble;
            pairwiseNet[homerunWinner][other] += extraDouble;
            pairwiseNet[other][homerunWinner] -= extraDouble;
          }
        }
      }

      // "同时投降的人需要再翻倍每家六水": surrendered player's penalty doubles against EVERY non-surrendered player (3 -> 6 water each)!
      if (surrenderedPlayer) {
        surrenderDoubledByHomerun = true;
        const allOtherIds = ids.filter((id) => id !== surrenderedPlayer);
        for (const other of allOtherIds) {
          tierWater[surrenderedPlayer].surrender -= 3;
          tierWater[other].surrender += 3;
          netWater[surrenderedPlayer] -= 3;
          netWater[other] += 3;
          pairwiseNet[surrenderedPlayer][other] -= 3;
          pairwiseNet[other][surrenderedPlayer] += 3;
        }
      }
    }
  }

  const results = {};
  let topWinner = ids[0];
  for (const id of ids) {
    if (netWater[id] > netWater[topWinner]) topWinner = id;
    results[id] = {
      id,
      evals: evals[id],
      tierWater: tierWater[id],
      netWater: netWater[id],
      coinDelta: netWater[id] * baseStake,
      shotOthers: shootCountByPlayer[id]
    };
  }

  return {
    mode,
    anyBaodaoDeclared,
    anyBaodaoSweep: false,
    surrenderDoubledByHomerun,
    results,
    shootouts,
    homerunWinner,
    surrenderedPlayer,
    topWinner
  };
}
