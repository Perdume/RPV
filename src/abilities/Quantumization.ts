import { BaseAbility, ActivationResult } from './BaseAbility';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 양자화 (공격형) 3/3회
// 사용 조건: 없음
// 효과: 이 능력은 봉인된 상태에서도 사용할 수 있습니다. 이번 턴, 자신의 모든 부정적 상태이상을 제거하며
// 이하의 효과를 전부 얻습니다.
// - 이번 턴 강조됩니다.
// - 다른 플레이어들이 사용한 능력의 영향을 받지 않습니다.
// - 자신의 공격 행동은 타겟의 방어 / 회피 행동 및 받는 피해 감소 계열 효과를 무시합니다.
export class Quantumization extends BaseAbility {
  constructor() {
    super('quantumization', '양자화', '봉인된 상태에서도 사용 가능. 부정적 상태이상을 제거하고 능력 면역, 방어 / 회피 / 피해 감소를 무시하는 공격을 얻습니다.', 0, 3);
    this.priority = PRIORITY.IMMUNITY;
    this.usableWhileSealed = true;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const removed = ctx.statusEffects.removeNegativeEffects(user.id);
    ctx.emphasize(user);
    const flags = ctx.flags(user);
    flags.abilityImmune = true;
    flags.pierce = true;

    const removedText = removed.length > 0 ? ` (제거: ${removed.join(', ')})` : '';
    return `${this.name}: 이번 턴 다른 능력의 영향을 받지 않으며, 공격이 방어 / 회피 / 피해 감소를 무시합니다.${removedText}`;
  }
}
