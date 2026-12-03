import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 어둠 속 그림자 (공격형) 3/3회
// 사용 조건: 공격 행동
// 패시브: 공격 행동을 할 때, 자신의 타겟은 변경되지 않습니다.
// 효과: 이번 턴 이하의 효과를 전부 적용합니다.
// - 가하는 피해 감소의 영향을 받지 않습니다.
// - 타겟이 능력을 사용했다면 사용 여부를 전체 로그에 나타내고, 자신은 체력을 1 회복합니다.
// - 타겟의 회피 확률이 100% 미만이라면, 회피 행동을 무시합니다.
// - 타겟이 방어를 행동했다면 균열을 부여합니다.
export class ShadowInDarkness extends BaseAbility {
  constructor() {
    super('shadowInDarkness', '어둠 속 그림자', '가하는 피해 감소와 100% 미만의 회피를 무시하고, 타겟의 행동에 따라 추가 효과를 얻습니다.', 0, 3);
    this.priority = PRIORITY.NORMAL;
  }

  onTurnBegin(ctx: TurnContext, owner: Player): void {
    if (ctx.actionOf(owner) === 'ATTACK') {
      ctx.flags(owner).targetLocked = true;
    }
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireAction(ctx, use, 'ATTACK');
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const flags = ctx.flags(user);
    flags.ignoreDealtReduction = true;
    flags.ignoreEvadeBelow100 = true;

    const target = ctx.byId(ctx.intentOf(user).targets[0]);
    if (ctx.isAlive(target)) {
      if (ctx.usedAbility(target)) {
        ctx.revealAbility(target);
        ctx.heal(user, 1, this.name);
      }
      if (ctx.actionOf(target) === 'DEFEND') {
        ctx.applyStatus(user, target, 'crack', 1, 'now', this.name);
      }
    }
    return `${this.name}: 이번 턴 가하는 피해 감소와 100% 미만의 회피를 무시합니다.`;
  }
}
