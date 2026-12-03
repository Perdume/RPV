import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

const MAX_DAMAGE_BONUS = 5;

// 끝의 파멸 (공격형) 3/3회
// 사용 조건: 공격 행동
// 패시브: 자신이 공격을 행동하지 않을 때마다 파멸의 징조를 1 얻습니다. 공격을 행동하면 턴 종료시 초기화됩니다.
// 효과: 이번 턴 파멸의 징조를 전부 소모하고 이하의 효과를 전부 적용합니다.
// - 이번 턴 강조됩니다.
// - 소모한 파멸의 징조만큼 공격 타겟을 추가로 지정할 수 있습니다. (중복 지정 불가능)
// - 소모한 파멸의 징조만큼 가하는 피해가 증가합니다. (최대 5)
// - 소모한 파멸의 징조/2만큼 체력을 회복합니다. (소숫점 올림)
export class EndOfDestruction extends BaseAbility {
  constructor() {
    super('endOfDestruction', '끝의 파멸', '파멸의 징조를 전부 소모해 추가 타겟, 가하는 피해 증가, 회복을 얻습니다.', 0, 3);
    this.priority = PRIORITY.NORMAL;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireAction(ctx, use, 'ATTACK');
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const doom = ctx.statusEffects.getStacks(user.id, 'doom_sign');
    ctx.statusEffects.removeStatusEffect(user.id, 'doom_sign');
    ctx.emphasize(user);

    // 추가 타겟: 지정한 번호 중 기존 타겟과 겹치지 않는 생존자, 소모한 징조 수만큼
    const intent = ctx.intentOf(user);
    const extraTargets = [...new Set(use.targets)]
      .filter(id => id !== user.id && !intent.targets.includes(id) && ctx.isAlive(ctx.byId(id)))
      .slice(0, doom);
    intent.targets.push(...extraTargets);

    const bonus = Math.min(doom, MAX_DAMAGE_BONUS);
    if (bonus > 0) ctx.applyStatus(null, user, 'dealt_damage_increase', bonus);
    ctx.heal(user, Math.ceil(doom / 2), this.name);

    const extraText = extraTargets.length > 0 ? `, 추가 타겟 ${extraTargets.join(', ')}` : '';
    return `${this.name}: 파멸의 징조 ${doom}을(를) 소모합니다. (가하는 피해 +${bonus}${extraText})`;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    if (ctx.actionOf(owner) === 'ATTACK') {
      ctx.statusEffects.removeStatusEffect(owner.id, 'doom_sign');
    } else {
      ctx.applyStatus(null, owner, 'doom_sign', 1);
    }
  }
}
