import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, Attack, PRIORITY } from '../engine/TurnContext';

// 상처 파악 (공격형) 3/3회
// 사용 조건: 없음
// 패시브: 공격 성공시 타겟에게 균열이 있다면 균열을 1회 부여합니다.
// 효과: 이번 턴 이하의 효과를 얻습니다.
// - 공격 성공시 균열을 부여합니다.
// - 자신에게 균열이 있다면, 균열을 1 얻고 가하는 피해가 1 증가합니다.
// - 자신이 균열로 피해를 받았다면, 체력을 1 회복합니다.
export class WoundAnalysis extends BaseAbility {
  private activeTurn: number | null = null;

  constructor() {
    super('woundAnalysis', '상처 파악', '이번 턴 공격 성공시 균열을 부여하고, 자신의 균열에 따라 피해 증가 / 회복을 얻습니다.', 0, 3);
    this.priority = PRIORITY.NORMAL;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    this.activeTurn = ctx.turn;

    if (ctx.statusEffects.hasStatusEffect(user.id, 'crack')) {
      ctx.applyStatus(null, user, 'crack', 1);
      ctx.applyStatus(null, user, 'dealt_damage_increase', 1);
      return `${this.name}: 균열을 1 얻고 이번 턴 가하는 피해가 1 증가합니다.`;
    }
    return `${this.name}: 이번 턴 공격 성공시 균열을 부여합니다.`;
  }

  onAttackResolved(ctx: TurnContext, owner: Player, attack: Attack): void {
    if (attack.attacker !== owner || attack.outcome !== 'hit') return;

    const targetHadCrack = ctx.statusEffects.hasStatusEffect(attack.target.id, 'crack');
    if (this.activeTurn === ctx.turn) {
      ctx.applyStatus(owner, attack.target, 'crack', 1, 'now', this.name);
    }
    if (targetHadCrack) {
      ctx.applyStatus(owner, attack.target, 'crack', 1, 'now', `${this.name} 패시브`);
    }
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    if (this.activeTurn !== ctx.turn) return;
    const tookCrackDamage = ctx.statusDamage.some(record => record.player === owner && record.source === '균열' && record.amount > 0);
    if (tookCrackDamage) {
      ctx.heal(owner, 1, this.name);
    }
  }
}
