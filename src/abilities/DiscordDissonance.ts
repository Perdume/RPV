import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

const PASSIVE_COOLDOWN_TURNS = 2;
const MAX_REFUND_USES = 3;

// 불협화음 (방어형) 2/2회
// 사용 조건: 공격 행동
// 패시브: 자신을 공격한 플레이어가 2명 이상이라면, 그 공격의 타겟들은 해당 플레이어들끼리 내림차순으로
// 공격하도록 변경됩니다. 이 패시브는 2턴의 재사용 기간을 가집니다.
// 효과: 이번 턴 이하의 효과를 적용합니다.
// - 받는 피해가 1 감소합니다.
// - 공격 타겟이 공격 행동을 했다면, 그 대상을 자신에게로 옮깁니다.
// - 재사용 기간에 상관없이 즉시 패시브를 활성화시킵니다.
// - 공격 타겟이 공격 외의 행동을 했다면 능력 사용 횟수를 1회 돌려받습니다. (최대 3회)
export class DiscordDissonance extends BaseAbility {
  private lastPassiveTurn = -Infinity;
  private forcedPassiveTurn: number | null = null;

  constructor() {
    super('discordDissonance', '불협화음', '자신을 공격한 플레이어들끼리 서로 공격하게 만듭니다.', 0, 2);
    this.priority = PRIORITY.REDIRECT;
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireAction(ctx, use, 'ATTACK');
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const user = use.user;
    ctx.applyStatus(null, user, 'taken_damage_reduction', 1);
    this.forcedPassiveTurn = ctx.turn;

    const target = ctx.byId(ctx.intentOf(user).targets[0]);
    if (ctx.isAlive(target) && ctx.actionOf(target) === 'ATTACK') {
      ctx.changeAttackTargets(user, target, [user.id], this.name);
      return `${this.name}: ${target.name}의 공격 대상을 자신에게로 옮깁니다.`;
    }
    ctx.gainUses(user, 1, this.name, MAX_REFUND_USES);
    return `${this.name}: 공격 타겟이 공격하지 않아 사용 횟수를 돌려받습니다.`;
  }

  onAbilitiesResolved(ctx: TurnContext, owner: Player): void {
    const forced = this.forcedPassiveTurn === ctx.turn;
    if (!forced && ctx.turn - this.lastPassiveTurn <= PASSIVE_COOLDOWN_TURNS) return;

    const attackers = ctx.alive()
      .filter(player => player !== owner)
      .filter(player => {
        const intent = ctx.intentOf(player);
        return intent.action === 'ATTACK' && !intent.failed && intent.targets.includes(owner.id);
      })
      .sort((a, b) => b.id - a.id);
    if (attackers.length < 2) return;

    this.lastPassiveTurn = ctx.turn;
    attackers.forEach((attacker, index) => {
      const next = attackers[(index + 1) % attackers.length];
      const targets = ctx.intentOf(attacker).targets.map(id => (id === owner.id ? next.id : id));
      ctx.changeAttackTargets(owner, attacker, targets, this.name);
    });
    ctx.log(`[${this.name}] ${owner.name}을(를) 공격한 플레이어들이 서로 공격합니다. (${attackers.map(p => p.id).join(' → ')} → ${attackers[0].id})`);
  }
}
