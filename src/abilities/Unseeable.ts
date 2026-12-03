import { BaseAbility, ActivationResult } from './BaseAbility';
import { Player } from '../types/game.types';
import { TurnContext, AbilityUse, PRIORITY } from '../engine/TurnContext';

// 직시 불가 (디버프형) 1/2회
// 사용 조건: 자신 이외의 대상 지정
// 패시브:
// 1. 자신이 능력의 영향을 받는다면, 그 능력 사용이 전체 로그에 나타납니다.
// 2. 자신이 다른 능력의 영향을 누적 2회 받을 때마다 사용 가능 횟수를 1회 얻습니다. (최대치 초과 불가)
// 효과: 대상의 이번 행동을 실패시킵니다. 이번 턴 자신이 다른 플레이어에게 피해를 받거나 능력의 영향을
// 받았다면, 이하의 효과를 대상과 해당 플레이어들에게 추가로 전부 적용합니다.
// - 1의 피해 / 전체 로그상 나타난 행동을 다음 턴에 봉인 / 이번 턴 강조 / 다음 턴 능력 봉인 / 다음 턴 받는 피해 1 증가
export class Unseeable extends BaseAbility {
  private timesAffected = 0;
  private activeTurn: number | null = null;
  private target: Player | null = null;

  constructor() {
    super('unseeable', '직시 불가', '대상의 행동을 실패시키고, 자신에게 피해나 능력을 준 플레이어에게 보복합니다.', 0, 2);
    this.startUses = 1;
    this.priority = PRIORITY.FAIL_ACTION;
  }

  onAffectedByAbility(ctx: TurnContext, owner: Player, source: Player): void {
    ctx.revealAbility(source);
    this.timesAffected++;
    if (this.timesAffected % 2 === 0) {
      ctx.gainUses(owner, 1, `${this.name} 패시브`);
    }
  }

  checkRequirement(ctx: TurnContext, use: AbilityUse): string | null {
    return this.requireOtherTarget(ctx, use);
  }

  async activate(ctx: TurnContext, use: AbilityUse): Promise<ActivationResult> {
    const target = ctx.byId(use.targets[0])!;
    this.activeTurn = ctx.turn;
    this.target = target;
    ctx.failAction(use.user, target, this.name);
    return `${this.name}: ${target.name}의 행동을 실패시킵니다.`;
  }

  onBeforeDamage(ctx: TurnContext, owner: Player): void {
    if (this.activeTurn !== ctx.turn || !this.target) return;

    const offenders = [...ctx.damageSourcesOf(owner), ...ctx.abilitySourcesOf(owner)];
    if (offenders.length === 0) return;

    for (const player of new Set([this.target, ...offenders])) {
      if (player === owner || !ctx.isAlive(player)) continue;
      if (!ctx.affect(owner, player, this.name)) continue;

      ctx.dealDamage(owner, player, 1, this.name);
      const intent = ctx.intentOf(player);
      const loggedAction = intent.action;
      if (loggedAction !== 'PASS' && !intent.failed && !ctx.flags(player).hidden) {
        ctx.sealNextTurn(owner, player, loggedAction, this.name);
      }
      ctx.emphasize(player);
      ctx.sealNextTurn(owner, player, 'ABILITY', this.name);
      ctx.applyStatus(owner, player, 'damage_increase', 1, 'next', this.name);
    }
  }
}
