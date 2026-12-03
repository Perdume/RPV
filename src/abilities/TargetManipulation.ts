import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 타겟 조작 (디버프형) 1/1회
// 사용 조건: 없음
// 효과: 자신을 제외한 모든 플레이어의 공격 타겟을 전체 로그 기준 ±1로 조정합니다.
// 추가 입력으로 방향("+" 또는 "-")을 정할 수 있으며, 없으면 플레이어마다 무작위로 정합니다.
export class TargetManipulation extends BaseAbility {
  constructor() {
    super('targetManipulation', '타겟 조작', '자신을 제외한 모든 플레이어의 공격 타겟을 ±1로 조정합니다. 추가 입력: "+" / "-"', 0, 1);
    this.priority = PRIORITY.SHIFT_TARGET;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    const fixedDirection = use.input.includes('-') || use.input.includes('−') ? -1 : use.input.includes('+') ? 1 : 0;
    const changes: string[] = [];

    for (const attacker of ctx.alive()) {
      if (attacker === user || ctx.actionOf(attacker) !== 'ATTACK') continue;
      const direction = fixedDirection || (ctx.random() < 0.5 ? -1 : 1);
      const oldTargets = ctx.intentOf(attacker).targets;
      const newTargets = oldTargets.map(targetId => this.shift(ctx, attacker, targetId, direction));
      if (ctx.changeAttackTargets(user, attacker, newTargets, this.name)) {
        changes.push(`${attacker.id}: ${oldTargets.join(',')} → ${newTargets.join(',')}`);
      }
    }
    return `${this.name}: 공격 타겟을 조정합니다. ${changes.length > 0 ? `(${changes.join(' / ')})` : '(대상 없음)'}`;
  }

  // 생존한 번호 중 방향으로 다음 번호 (자신은 건너뜀, 끝에서는 반대편으로)
  private shift(ctx: TurnContext, attacker: Player, targetId: number, direction: number): number {
    const numbers = ctx.alive().map(p => p.id).filter(id => id !== attacker.id).sort((a, b) => a - b);
    if (numbers.length === 0) return targetId;
    if (direction > 0) {
      return numbers.find(id => id > targetId) ?? numbers[0];
    }
    return [...numbers].reverse().find(id => id < targetId) ?? numbers[numbers.length - 1];
  }
}
