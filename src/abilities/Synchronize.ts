import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 동기화 (공격형) 3/3회
// 사용 조건: 다른 두 대상 지정
// 효과: 이번 턴 이하의 효과를 전부 적용합니다.
// - 자신은 가하는 피해가 1 증가합니다.
// - 두 대상은 강조됩니다.
// - 두 대상이 받는 피해는, 턴 종료시 최종적으로 받을 피해의 합의 평균 값으로 동일하게 받습니다. (소숫점 버림)
export class Synchronize extends BaseAbility {
  constructor() {
    super('synchronize', '동기화', '두 대상이 받는 최종 피해를 평균값으로 동일하게 만들고, 자신은 가하는 피해가 1 증가합니다.', 0, 3);
    this.priority = PRIORITY.NORMAL;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    const targets = this.getTargets(ctx, use);
    return targets.length === 2 ? null : '자신 이외의 두 대상을 지정해야 합니다.';
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const [first, second] = this.getTargets(ctx, use);
    ctx.applyStatus(null, user, 'dealt_damage_increase', 1);

    const affected = [first, second].filter(target => ctx.affect(user, target, this.name));
    affected.forEach(target => ctx.emphasize(target));
    if (affected.length === 2) {
      ctx.linkDamage(first, second);
    }
    return `${this.name}: ${first.name}과(와) ${second.name}을(를) 동기화합니다.`;
  }

  private getTargets(ctx: TurnContext, use: AbilityUse): Player[] {
    return [...new Set(use.targets)]
      .map(id => ctx.byId(id))
      .filter((target): target is Player => ctx.isAlive(target) && target !== use.user)
      .slice(0, 2);
  }
}
