import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, Attack, PRIORITY } from '../engine/TurnContext';

const MAX_HP_TO_USE = 4;

// 살고자 하면 죽고.. (방어형) 1/1회
// 사용 조건: 체력 4 이하, 공격 행동
// 패시브: 능력 사용 후, 2번째 턴 종료시 사용 횟수를 1회 얻습니다.
// 효과: 죽고자 하면 산다. 이번 턴 자신은 강조되며, 공격 행동은 다른 능력의 영향을 받지 않습니다.
// 공격이 성공했을 경우, 이하의 효과를 전부 적용합니다.
// - 체력 1 회복 / 자신의 모든 부정적 상태이상 제거 / 이번 턴 모든 피해를 받지 않음 / 이번 턴 다른 능력을 받지 않음
export class LiveToDie extends BaseAbility {
  private activeTurn: number | null = null;
  private succeededTurn: number | null = null;

  constructor() {
    super('liveToDie', '살고자 하면 죽고..', '죽고자 하면 산다. 공격이 성공하면 회복하고 이번 턴 모든 피해와 능력을 받지 않습니다.', 0, 1);
    this.priority = PRIORITY.IMMUNITY;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    if (use.user.hp > MAX_HP_TO_USE) return `체력이 ${MAX_HP_TO_USE} 이하여야 합니다.`;
    return this.requireAction(ctx, use, 'ATTACK');
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    this.activeTurn = ctx.turn;
    ctx.emphasize(user);
    ctx.flags(user).actionUnaffected = true;
    return `${this.name}: 죽고자 하면 산다. 이번 턴 공격 행동은 다른 능력의 영향을 받지 않습니다.`;
  }

  onAttackResolved(ctx: TurnContext, owner: Player, attack: Attack): void {
    if (this.activeTurn !== ctx.turn || this.succeededTurn === ctx.turn) return;
    if (attack.attacker !== owner || attack.outcome !== 'hit') return;

    this.succeededTurn = ctx.turn;
    ctx.heal(owner, 1, this.name);
    ctx.statusEffects.removeNegativeEffects(owner.id);
    const flags = ctx.flags(owner);
    flags.damageImmune = true;
    flags.abilityImmune = true;
    ctx.log(`[${this.name}] ${owner.name}의 공격이 성공해 이번 턴 모든 피해와 다른 능력을 받지 않습니다.`);
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    if (this.activeTurn !== null && ctx.turn === this.activeTurn + 2) {
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }
}
