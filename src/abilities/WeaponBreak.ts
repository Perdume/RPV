import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, Attack, PRIORITY } from '../engine/TurnContext';

// 무장 파열 (디버프형) 2/2회
// 사용 조건: 방어 행동
// 패시브:
// 1. 능력을 사용하는 턴, 받는 피해가 1 감소합니다.
// 2. 방어를 행동한 플레이어를 누적 2번 공격할 때마다 사용 가능 횟수를 1회 얻습니다. (최대치 초과 불가)
// 효과: 자신을 포함한 모든 플레이어의 행동에 따라 각각 적용합니다.
// - 공격: 다음 턴 가하는 피해가 2 감소합니다.
// - 방어: 이번 방어 행동은 실패하고, 다음 턴 방어 행동이 봉인됩니다.
// - 회피: 이번 회피 행동은 실패하고, 다음 턴 가하는 피해가 1 감소합니다.
export class WeaponBreak extends BaseAbility {
  private defenderHits = 0;

  constructor() {
    super('weaponBreak', '무장 파열', '모든 플레이어의 행동에 따라 다음 턴 피해 감소, 방어 / 회피 실패와 봉인을 적용합니다.', 0, 2);
    this.priority = PRIORITY.FAIL_ACTION;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireAction(ctx, use, 'DEFEND');
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    ctx.applyStatus(null, user, 'taken_damage_reduction', 1);

    for (const player of ctx.alive()) {
      switch (ctx.actionOf(player)) {
        case 'ATTACK':
          ctx.applyStatus(user, player, 'damage_reduction', 2, 'next', this.name);
          break;
        case 'DEFEND':
          if (ctx.failAction(user, player, this.name)) {
            ctx.sealNextTurn(user, player, 'DEFEND', this.name);
          }
          break;
        case 'EVADE':
          if (ctx.failAction(user, player, this.name)) {
            ctx.applyStatus(user, player, 'damage_reduction', 1, 'next', this.name);
          }
          break;
      }
    }
    return `${this.name}: 모든 플레이어의 무장을 파열시킵니다.`;
  }

  onAttackResolved(ctx: TurnContext, owner: Player, attack: Attack): void {
    if (attack.attacker !== owner || ctx.actionOf(attack.target) !== 'DEFEND') return;
    this.defenderHits++;
    if (this.defenderHits % 2 === 0) {
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }
}
