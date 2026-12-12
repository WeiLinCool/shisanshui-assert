import { SUIT_SYMBOL, evaluateTier, sortCardsDesc, validateArrangement } from '../engine/ShisanshuiEngine.js';
import './practice.css';

const tiers = ['head', 'mid', 'tail'];
const samples = 64;

function sameArrangement(a, b) {
  return tiers.every(key => a[key].every(card => b[key].some(other => other.id === card.id)));
}

function renderTier(cards) {
  const faces = sortCardsDesc(cards).map(({ suit, rank }) => {
    const red = suit === 'heart' || suit === 'diamond';
    return `<span class="practice-card${red ? ' red' : ''}">${SUIT_SYMBOL[suit]}${rank}</span>`;
  });
  return `<td><span class="practice-type">${evaluateTier(cards).name}</span>
    <div class="practice-cards">${faces.join('')}</div></td>`;
}

function describeComparison(plans, totals, currentIndex) {
  const best = Math.max(...totals);
  const leader = plans[totals.indexOf(best)].strategy;
  const prefix = `已模拟 ${samples} 桌`;
  if (plans.length === 1) return `${prefix} · 只有一种候选牌型组合`;
  if (currentIndex < 0) return `${prefix} · ${leader}的场均净水最高`;
  const gain = best - totals[currentIndex];
  if (gain === 0) return `${prefix} · 当前摆法的场均净水最高`;
  return `${prefix} · ${leader}比当前摆法平均多得 ${(gain / samples).toFixed(2)} 水`;
}

export class PracticeComparison {
  constructor(scene) {
    this.scene = scene;
    this.request = 0;
  }

  remember(plan) {
    // Retain the last full manual layout while the player cycles AI options.
    if (!this.scene.smartPlans.some(choice => sameArrangement(choice, plan))) {
      this.manual = { ...plan, strategy: '我的摆法' };
    }
  }

  open(overlay) {
    const scene = this.scene;
    if (!overlay || overlay.isOpen() || scene.isMultiplayer || scene.phase !== 'arranging') return;
    const plans = [...scene.smartPlans];
    if (this.manual) plans.unshift(this.manual);
    const currentIndex = plans.findIndex(plan => tiers.every(key =>
      plan[key].every(card => scene.tierSlots[key].some(slot => slot.card?.id === card.id))
    ));
    const rows = plans.map((plan, i) => {
      const current = i === currentIndex;
      const { valid } = validateArrangement(plan.head, plan.mid, plan.tail);
      const action = current
        ? '<span class="practice-active">使用中</span>'
        : `<button class="gf-btn" type="button" data-plan="${i}" aria-label="采用${plan.strategy}">采用</button>`;
      return `<tr${current ? ' class="current"' : ''}>
        <th scope="row">${plan.strategy}${valid ? '' : '<small>倒水</small>'}</th>
        ${tiers.map(key => renderTier(plan[key])).join('')}
        <td class="practice-score">…</td><td>${action}</td>
      </tr>`;
    });
    overlay.open({
      title: '单机练习 · 摆法对比',
      bodyHtml: `<section class="practice-view">
        <div class="practice-summary" role="status">正在模拟同一批对手…</div>
        <table>
          <thead><tr><th>方案</th><th>头墩</th><th>中墩</th><th>尾墩</th><th>场均净水</th><th></th></tr></thead>
          <tbody>${rows.join('')}</tbody>
        </table>
        <p>用剩余 39 张牌模拟同一批对手，按单机规则计入打枪和全垒打。${scene.detectedSpecial ? '特殊牌报到另行结算。' : ''}结果仅供参考。</p>
      </section>`,
      footerButtons: [{ label: '返回牌桌', onClick: () => overlay.close() }]
    });
    this.overlay = overlay;
    this.view = overlay.bodyEl.querySelector('.practice-view');
    this.view.querySelectorAll('[data-plan]').forEach(button => {
      button.addEventListener('click', () => {
        if (scene.practice !== this || scene.phase !== 'arranging' || scene.isMultiplayer) return;
        const plan = plans[Number(button.dataset.plan)];
        overlay.close();
        if (plan === this.manual) {
          scene.applyExplicitPlanToSlots(plan);
        } else {
          const index = scene.smartPlans.indexOf(plan);
          scene.autoArrangeCards(index);
          scene.smartPlanIdx = (index + 1) % scene.smartPlans.length;
        }
      });
    });
    this.simulate(plans, currentIndex);
  }

  simulate(plans, currentIndex) {
    const summary = this.view.querySelector('.practice-summary');
    const scores = this.view.querySelectorAll('.practice-score');
    const unavailable = () => {
      this.worker?.terminate();
      this.worker = null;
      scores.forEach(cell => { cell.textContent = '—'; });
      summary.textContent = '模拟暂时不可用，仍可查看和采用不同摆法。';
    };
    try {
      this.worker ??= new Worker(new URL('../engine/practice.worker.js', import.meta.url), { type: 'module' });
      this.worker.onerror = unavailable;
      this.worker.onmessage = ({ data }) => {
        if (data.request !== this.request) return;
        const { completed, totals } = data;
        scores.forEach((cell, i) => {
          cell.textContent = (totals[i] > 0 ? '+' : '') + (totals[i] / completed).toFixed(2);
          cell.classList.toggle('best', completed === samples && totals[i] === Math.max(...totals));
        });
        summary.textContent = completed === samples
          ? describeComparison(plans, totals, currentIndex)
          : `模拟中 · ${completed} / ${samples} 桌`;
      };
      this.worker.postMessage({
        request: ++this.request,
        plans: plans.map(({ head, mid, tail }) => ({ head, mid, tail })),
        samples
      });
    } catch {
      unavailable();
    }
  }

  destroy() {
    this.worker?.terminate();
    if (this.view?.isConnected && this.overlay.isOpen()) this.overlay.close();
  }
}
