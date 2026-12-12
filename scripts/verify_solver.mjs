// node scripts/verify_solver.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RANKS, createShuffledDeck, findBestArrangements, isSeq3, isSeq5, validateArrangement
} from '../src/engine/ShisanshuiEngine.js';

// 按牌面取牌，洗牌顺序不影响样例。* 表示加色副本，保留牌堆里的实体 ID。
function cardReader(players) {
  const deck = players === 4 ? createShuffledDeck() : createShuffledDeck(players, 'ext8');
  const byFace = new Map(deck.map(card => [
    card.rank + card.suit[0] + (card.isDuplicate ? '*' : ''), Object.freeze(card)
  ]));
  const suits = ['s', 'h', 'c', 'd', 'd*', 'c*', 'h*', 's*'].slice(0, players);
  assert.equal(deck.length, 13 * players);
  assert.equal(new Set(deck.map(card => card.id)).size, deck.length);
  assert.deepEqual([...byFace.keys()].sort(), suits.flatMap(s => RANKS.map(r => r.key + s)).sort());
  return text => text.split(' ').map(code => {
    assert.ok(byFace.has(code), `${players} 人牌堆缺少 ${code}`);
    return byFace.get(code);
  });
}

function strengths({ hEval, mEval, tEval }) {
  return [hEval, mEval, tEval].map(({ n, category, score }) => [n, category, score]);
}

function checkPartition({ head, mid, tail }, hand, mode, special) {
  const tiers = [head, mid, tail];
  assert.deepEqual(tiers.map(tier => tier.length), [3, 5, 5]);
  assert.deepEqual(new Set(tiers.flat()), new Set(hand), '必须恰好用完原手牌');
  const checked = validateArrangement(head, mid, tail, mode);
  assert.ok(checked.valid, checked.reason);
  if (special === 'santonghua') {
    assert.ok(tiers.every(tier => tier.every(c => c.suit === tier[0].suit)), '三花报到须每墩同花');
  }
  if (special === 'sanshunzi') {
    const [h, m, t] = tiers.map(tier => tier.map(c => c.val));
    assert.ok(isSeq3(h, mode) && isSeq5(m) && isSeq5(t), '三顺报到须每墩成顺');
  }
  return checked;
}

function layout({ head, mid, tail }) {
  return [head, mid, tail].map(tier => tier.map(card => card.id).sort().join(',')).join('/');
}

// 基线穷举得到的首选（头 / 中 / 尾）。只比较三墩牌力，允许等值实体牌互换。
const threeFlushes = 'Kh 6c 2h / Jc 10h 9s 8c 7h / Ac 5s 4h 3c 2s';
const threeStraights = 'Qh 8h 4s / 6c 5h 4c 3h 2s / Js 10d 9c 8s 7d';
const cases = [
  // 只换 J 的花色，A2345 从中墩移到尾墩。
  [4, null, 'As Ah Ks / Ad 5s 4s 3c 2h / Kd Qd Jd 10d 9d'],
  [4, null, 'As Ah Ks / Kd Qd Jh 10d 9d / Ad 5s 4s 3c 2h'],
  // 中尾墩共用五张牌的评估，但混用两墩的启发式权重会改变这一手的首选。
  [4, null, 'Ah Kh 4c / Js Jh Jd 9h 3s / 10c 9s 8h 7d 6d'],
  [4, null, 'As Ah Ac / 9h 9d 8s 8c 8d / 7s 7h 7c 7d 4s'],
  [4, 'qinglong', 'Kh 7h 6h / Qh Jh 10h 9h 8h / Ah 5h 4h 3h 2h'],
  [4, 'santonghua', threeFlushes],
  [4, 'sanshunzi', threeStraights],
  [4, 'liuduiban', 'Ah Ac 2c / Jc 10d 9c 8d 7d / Js 10s 9s 8s 7s'],
  [5, null, threeStraights],
  [5, null, '6s 6h 6c / Jd 10d 9d 8d 7d / 3s 3h 3c 3d 3d*'],
  [6, null, threeFlushes],
  [6, null, 'Ah Ad 5s / Kd Jd 9d 9d* 5d / 6c 4c 4c* 2c 2c*'],
  [7, 'liuduiban', 'As 4c 4d / 10s 8c 8d 6s 2s / Qh Qh* 10h 6h 2h'],
  // 两墩同分也合法，十张同花顺必须各用一次。
  [8, null, '4d 3d 2d / As* Ks* Qs* Js* 10s* / As Ks Qs Js 10s']
];

for (const [players, special, fixture] of cases) {
  test(`${players} 人 ${special ?? '普通'} ${fixture}`, () => {
    const mode = players === 4 ? 'classic4' : 'ext8';
    const expected = fixture.split(' / ').map(cardReader(players));
    const hand = Object.freeze(expected.flat().sort((a, b) => a.val - b.val));
    assert.equal(new Set(hand).size, 13, '样例须有 13 张不同实体牌');
    const best = strengths(validateArrangement(...expected, mode));

    function solve() {
      const plans = players === 4 ? findBestArrangements(hand) : findBestArrangements(hand, mode, players);
      assert.ok(plans.length > 0);
      assert.deepEqual(strengths(plans[0]), best, '首选牌力偏离基线');
      for (const plan of plans) {
        const checked = checkPartition(plan, hand, mode);
        assert.deepEqual(strengths(plan), strengths(checked), '缓存牌力与实际分墩不符');
        assert.equal(plan.special && plan.special.key, special);
        if (special) checkPartition(plan.special.partition, hand, mode, special);
      }
      const layouts = plans.map(layout);
      assert.equal(new Set(layouts).size, plans.length, '推荐方案重复');
      return [layouts, plans.map(plan => plan.special && layout(plan.special.partition))];
    }

    assert.deepEqual(solve(), solve(), '相同输入的推荐方案或顺序发生变化');
  });
}

test('同为一对时，分别拒绝头大于中、中大于尾的倒水', () => {
  const cards = cardReader(4);
  const low = cards('2s 2h 3c');
  const mid = cards('8s 8h 7d 6d 5c');
  const tail = cards('10s 10h Kd Jc 4d');
  assert.ok(validateArrangement(low, mid, tail).valid);
  assert.equal(validateArrangement(cards('9s 9h 3c'), mid, tail).valid, false);
  assert.equal(validateArrangement(low, tail, mid).valid, false);
});
