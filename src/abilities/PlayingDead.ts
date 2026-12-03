import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player, PlayerStatus } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY, CAN_USE_ABILITY_WHILE_DEAD_FLAG } from '../engine/TurnContext';

const AUTO_RETURN_TURNS = 5;

// 죽은 척 (특수) 1/1회
// 사용 조건: 없음
// 패시브: 이 능력으로 인한 탈락 상태일 때, 능력을 재사용할 수 있습니다. 재사용시 탈락 상태로 경과한 턴 수
// 만큼 체력을 회복하여 다음 턴에 다시 참가하며, 5번째 턴 종료시엔 자동으로 재사용됩니다.
// 효과: 즉시 탈락 상태가 되며, 이번 턴 로그에는 행동하지 않은 것으로 기록됩니다.
export class PlayingDead extends BaseAbility {
  private deadSince: number | null = null;
  private returning = false;

  constructor() {
    super('playingDead', '죽은 척', '즉시 탈락 상태가 되며, 이후 재사용해 다시 참가합니다.', 0, 1);
    this.priority = PRIORITY.IMMUNITY;
    this.activeWhileOwnerDead = true;
  }

  usableWhileDead(ctx: TurnContext, owner: Player): boolean {
    return this.deadSince !== null;
  }

  isFreeUse(ctx: TurnContext, user: Player): boolean {
    return this.deadSince !== null; // 재사용은 횟수를 소모하지 않음
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    if (this.deadSince !== null) {
      this.returning = true;
      return `${this.name}: 다음 턴에 다시 참가합니다.`;
    }

    this.deadSince = ctx.turn;
    user.status = PlayerStatus.DEAD;
    user.customFlags?.set(CAN_USE_ABILITY_WHILE_DEAD_FLAG, true);
    ctx.hideAction(user);
    ctx.intentOf(user).action = 'PASS';
    ctx.eliminated.push(user);
    ctx.log(`${user.name}이(가) 사망했습니다!`);
    return `${this.name}: 탈락 상태가 됩니다.`;
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    if (this.deadSince === null) return;
    const elapsed = ctx.turn - this.deadSince;
    if (elapsed >= AUTO_RETURN_TURNS) this.returning = true;
    if (!this.returning || elapsed === 0) return;

    owner.status = PlayerStatus.ALIVE;
    owner.hp = Math.min(owner.maxHp, owner.hp + elapsed);
    owner.customFlags?.delete(CAN_USE_ABILITY_WHILE_DEAD_FLAG);
    this.deadSince = null;
    this.returning = false;
    ctx.log(`[${this.name}] ${owner.name}이(가) 체력을 ${elapsed} 회복하고 다음 턴에 다시 참가합니다. (체력: ${owner.hp})`);
  }
}
