import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player, PlayerStatus } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

const ELIMINATIONS_PER_USE = 3;

// 원귀 강령 (디버프형) 2/2회
// 사용 조건: 탈락한 플레이어 지정
// 패시브: 원귀 이외의 플레이어가 3명 탈락할 때마다 사용 가능 횟수를 1회 얻습니다. (최대치 초과 불가)
// 효과: 해당 플레이어를 원귀로서 부활시켜 게임에 참가시킵니다. 원귀는 이하의 특징을 갖습니다.
// - 체력 1
// - 체력을 변동시키는 능력의 영향을 받지 않음
// - 매 턴 방어 / 회피를 사용하지 않은 무작위 플레이어를 공격함
export class GhostSummoning extends BaseAbility {
  private ghosts = new Map<Player, number>(); // 원귀 → 참가하는 턴
  private eliminations = 0;

  constructor() {
    super('ghostSummoning', '원귀 강령', '탈락한 플레이어를 원귀로 부활시킵니다.', 0, 2);
    this.priority = PRIORITY.NORMAL;
    this.activeWhileOwnerDead = true; // 소환한 원귀는 주인이 탈락해도 남음
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    if (use.user.status === PlayerStatus.DEAD) return '탈락한 상태에서는 사용할 수 없습니다.';
    const target = ctx.byId(use.targets[0]);
    if (!target || target.status !== PlayerStatus.DEAD) return '탈락한 플레이어를 지정해야 합니다.';
    return null;
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const target = ctx.byId(use.targets[0])!;
    target.status = PlayerStatus.ALIVE;
    target.hp = 1;
    target.isGhost = true;
    ctx.statusEffects.clearPlayerStatusEffects(target.id);
    ctx.applyStatus(null, target, 'ghost');
    this.ghosts.set(target, ctx.turn + 1);
    return `${this.name}: ${target.name}을(를) 원귀로서 부활시킵니다. 다음 턴부터 게임에 참가합니다.`;
  }

  onTurnBegin(ctx: TurnContext, owner: Player): void {
    for (const ghost of this.livingGhosts(ctx)) {
      ctx.flags(ghost).hpAbilityImmune = true;
    }
  }

  // 원귀는 매 턴 방어 / 회피를 사용하지 않은 무작위 플레이어를 공격
  onAbilitiesResolved(ctx: TurnContext, owner: Player): void {
    for (const ghost of this.livingGhosts(ctx)) {
      if ((this.ghosts.get(ghost) ?? Infinity) > ctx.turn) continue;
      const candidates = ctx.alive().filter(player => {
        const action = ctx.actionOf(player);
        return player !== ghost && action !== 'DEFEND' && action !== 'EVADE';
      });
      const target = ctx.pick(candidates);
      if (target) {
        ctx.changeAction(null, ghost, 'ATTACK', [target.id], '원귀');
      } else {
        ctx.changeAction(null, ghost, 'PASS', [], '원귀');
      }
    }
  }

  onTurnFinish(ctx: TurnContext, owner: Player): void {
    for (const ghost of [...this.ghosts.keys()]) {
      if (ghost.status === PlayerStatus.DEAD) this.ghosts.delete(ghost);
    }
    this.eliminations += ctx.eliminated.filter(player => !player.isGhost).length;
    while (this.eliminations >= ELIMINATIONS_PER_USE) {
      this.eliminations -= ELIMINATIONS_PER_USE;
      if (owner.status !== PlayerStatus.DEAD) ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }

  private livingGhosts(ctx: TurnContext): Player[] {
    return [...this.ghosts.keys()].filter(ghost => ctx.isAlive(ghost));
  }
}
