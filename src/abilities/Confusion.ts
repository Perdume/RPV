import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, BasicActionType, PRIORITY } from '../engine/TurnContext';

// 혼선 (디버프형) 1/2회
// 사용 조건: 대상 지정
// 패시브: 공격 / 방어 / 회피 행동을 전부 1번씩 할 때마다 사용 가능 횟수를 1회 얻습니다. (최대치 초과 불가)
// 효과: 대상에 따라 효과가 적용됩니다.
// - 다른 플레이어: 대상의 행동을 자신의 행동으로 변경하며, 능력을 사용했다면 전체 로그에 나타냅니다.
//   또한, 이번 턴 대상을 강조합니다.
// - 자신: 이번 턴 자신은 행동하지 않은 것으로 로그에 기록되며, 행동의 모든 값이 2배로 적용됩니다.
export class Confusion extends BaseAbility {
  private performed = new Set<BasicActionType>();

  constructor() {
    super('confusion', '혼선', '대상의 행동을 자신의 행동으로 바꾸거나, 자신에게 사용해 행동의 모든 값을 2배로 만듭니다.', 0, 2);
    this.startUses = 1;
    this.priority = PRIORITY.CHANGE_ACTION;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return ctx.isAlive(ctx.byId(use.targets[0])) ? null : '대상을 지정해야 합니다.';
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const target = ctx.byId(use.targets[0])!;

    if (target === user) {
      ctx.hideAction(user);
      ctx.flags(user).valueMultiplier = 2;
      return `${this.name}: 이번 턴 행동하지 않은 것으로 기록되며, 행동의 모든 값이 2배로 적용됩니다.`;
    }

    const ownIntent = ctx.intentOf(user);
    if (!ctx.changeAction(user, target, ownIntent.action, ownIntent.targets, this.name)) {
      return `${this.name}: ${target.name}에게 영향을 주지 못했습니다.`;
    }
    if (ctx.usedAbility(target)) ctx.revealAbility(target);
    ctx.emphasize(target);
    return `${this.name}: ${target.name}의 행동을 자신의 행동으로 변경합니다.`;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    const action = ctx.actionOf(owner);
    if (action !== 'PASS') this.performed.add(action);
    if (this.performed.has('ATTACK') && this.performed.has('DEFEND') && this.performed.has('EVADE')) {
      this.performed.clear();
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }
}
