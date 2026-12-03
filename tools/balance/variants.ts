// 밸런스 조정안 검증용 변형: 능력 클래스의 메서드를 실행 중에만 바꿔 끼운다 (원본 코드는 그대로).
import { LiveToDie } from '../../src/abilities/LiveToDie';
import { DiscordDissonance } from '../../src/abilities/DiscordDissonance';
import { SuppressedFreedom } from '../../src/abilities/SuppressedFreedom';
import { PainfulMemory } from '../../src/abilities/PainfulMemory';
import { GhostSummoning } from '../../src/abilities/GhostSummoning';
import { RisingAshes } from '../../src/abilities/RisingAshes';
import { MultipleStrike } from '../../src/abilities/MultipleStrike';
import { EndOfDestruction } from '../../src/abilities/EndOfDestruction';
import { Player, PlayerStatus } from '../../src/types/game.types';
import { TurnContext, AbilityUse } from '../../src/engine/TurnContext';

type Patch = () => void;

export const VARIANTS: Record<string, { description: string; apply: Patch }> = {
  // 살고자 하면 죽고..: 사용 횟수 재획득을 2번째 → 4번째 턴 종료시로
  liveToDie_regain4: {
    description: '살고자: 사용 후 4번째 턴 종료시 사용 횟수 획득',
    apply: () => {
      LiveToDie.prototype.onTurnFinish = function (this: any, ctx: TurnContext, owner: Player) {
        if (this.activeTurn !== null && ctx.turn === this.activeTurn + 4) ctx.gainUses(owner, 1, this.name);
      };
    }
  },
  // 살고자 하면 죽고..: 공격 성공시 "모든 피해를 받지 않음" → "받는 피해 2 감소"
  liveToDie_reduce2: {
    description: '살고자: 피해 무효 대신 받는 피해 2 감소',
    apply: () => {
      const original = LiveToDie.prototype.onAttackResolved;
      LiveToDie.prototype.onAttackResolved = function (this: any, ctx: TurnContext, owner: Player, attack: any) {
        const flags = ctx.flags(owner);
        const before = flags.damageImmune;
        original.call(this, ctx, owner, attack);
        if (!before && flags.damageImmune) {
          flags.damageImmune = false;
          ctx.applyStatus(null, owner, 'taken_damage_reduction', 2);
        }
      };
    }
  },
  // 불협화음: 패시브 재사용 기간 2 → 3턴
  discord_cooldown3: {
    description: '불협화음: 패시브 재사용 기간 3턴',
    apply: () => {
      const original = DiscordDissonance.prototype.onAbilitiesResolved;
      DiscordDissonance.prototype.onAbilitiesResolved = function (this: any, ctx: TurnContext, owner: Player) {
        const forced = this.forcedPassiveTurn === ctx.turn;
        if (!forced && ctx.turn - this.lastPassiveTurn <= 3) return;
        original.call(this, ctx, owner);
      };
    }
  },
  // 억압된 자유: 끌어온 공격 수만큼 이번 턴 받는 피해 감소
  suppressed_absorb: {
    description: '억압된 자유: 변경한 플레이어 수만큼 받는 피해 감소',
    apply: () => {
      const original = SuppressedFreedom.prototype.activate;
      SuppressedFreedom.prototype.activate = async function (this: any, ctx: TurnContext, use: AbilityUse) {
        const before = ctx.alive().filter(p => p !== use.user && ['DEFEND', 'EVADE'].includes(ctx.actionOf(p))).length;
        const result = await original.call(this, ctx, use);
        if (before > 0) ctx.applyStatus(null, use.user, 'taken_damage_reduction', before);
        return result;
      };
    }
  },
  // 잠식되는 고통의 기억: 임의 체력 감소 0~4 → 0~2
  painful_loss2: {
    description: '잠식: 체력 감소 0~2',
    apply: () => {
      const original = PainfulMemory.prototype.activate;
      PainfulMemory.prototype.activate = async function (this: any, ctx: TurnContext, use: AbilityUse) {
        const random = ctx.random;
        (ctx as any).random = () => random() * 0.6; // floor(r*5) → 0~2
        try {
          return await original.call(this, ctx, use);
        } finally {
          (ctx as any).random = random;
        }
      };
    }
  },
  // 원귀 강령: 원귀는 소환자를 공격하지 않음
  ghost_loyal: {
    description: '원귀: 소환자를 공격하지 않음',
    apply: () => {
      GhostSummoning.prototype.onAbilitiesResolved = function (this: any, ctx: TurnContext, owner: Player) {
        for (const ghost of [...this.ghosts.keys()].filter((g: Player) => ctx.isAlive(g))) {
          if ((this.ghosts.get(ghost) ?? Infinity) > ctx.turn) continue;
          const candidates = ctx.alive().filter(p => p !== ghost && p !== owner && !['DEFEND', 'EVADE'].includes(ctx.actionOf(p)));
          const target = ctx.pick(candidates);
          ctx.changeAction(null, ghost, target ? 'ATTACK' : 'PASS', target ? [target.id] : [], '원귀');
        }
      };
    }
  },
  // 다시 불타는 잿더미: 시즌 3-2 (회복량 2 + 남은 횟수)
  ashes_32: {
    description: '잿더미: 회복 [2 + 남은 횟수] (시즌 3-2)',
    apply: () => {
      RisingAshes.prototype.preventElimination = function (this: any, ctx: TurnContext, owner: Player) {
        if (owner.abilityUses <= 0) return false;
        owner.hp = Math.min(owner.maxHp, 2 + owner.abilityUses);
        owner.abilityUses--;
        return true;
      };
    }
  },
  // 다시 불타는 잿더미: 비활성화 조건 연속 2턴 → 3턴
  ashes_idle3: {
    description: '잿더미: 연속 3턴 피해 없으면 비활성화',
    apply: () => {
      RisingAshes.prototype.onTurnFinish = function (this: any, ctx: TurnContext, owner: Player) {
        this.turnsWithoutDamage = ctx.damageSourcesOf(owner).length > 0 ? 0 : this.turnsWithoutDamage + 1;
        if (this.turnsWithoutDamage >= 3) this.isActive = false;
      };
    }
  },
  // 다중 타격: 추가 공격이 전체 로그에 공개되지 않음 (시즌 3-2 방향)
  multi_hidden: {
    description: '다중 타격: 추가 공격 비공개',
    apply: () => {
      MultipleStrike.prototype.activate = async function (this: any, ctx: TurnContext, use: AbilityUse) {
        const candidates = ctx.alive().filter(p => p !== use.user && !['DEFEND', 'EVADE'].includes(ctx.actionOf(p)));
        const target = ctx.pick(candidates);
        if (target) ctx.addAttack(use.user, target, { label: this.name, extra: false });
        return `${this.name}: 추가 공격`;
      };
    }
  },
  // 끝의 파멸: 시즌 3-2 너프 (다음 턴 소모한 징조만큼 받는 피해 증가)
  doom_32: {
    description: '끝의 파멸: 다음 턴 소모한 징조만큼 받는 피해 증가 (시즌 3-2)',
    apply: () => {
      const original = EndOfDestruction.prototype.activate;
      EndOfDestruction.prototype.activate = async function (this: any, ctx: TurnContext, use: AbilityUse) {
        const doom = ctx.statusEffects.getStacks(use.user.id, 'doom_sign');
        const result = await original.call(this, ctx, use);
        if (doom > 0) ctx.applyStatus(null, use.user, 'damage_increase', doom, 'next');
        return result;
      };
    }
  }
};

// 대조군: 능력 효과 없이 같은 행동 패턴만 (봇 정책의 영향 분리)
VARIANTS.liveToDie_noop = {
  description: '살고자: 효과 없음 (대조군)',
  apply: () => {
    LiveToDie.prototype.activate = async function () { return '효과 없음'; };
    LiveToDie.prototype.onAttackResolved = function () {};
  }
};
VARIANTS.discord_noop = {
  description: '불협화음: 효과 없음 (대조군)',
  apply: () => {
    DiscordDissonance.prototype.activate = async function () { return '효과 없음'; };
    DiscordDissonance.prototype.onAbilitiesResolved = function () {};
  }
};
VARIANTS.discord_nopassive = {
  description: '불협화음: 패시브 없음 (능동 사용 시에만 발동)',
  apply: () => {
    const original = DiscordDissonance.prototype.onAbilitiesResolved;
    DiscordDissonance.prototype.onAbilitiesResolved = function (this: any, ctx: TurnContext, owner: Player) {
      if (this.forcedPassiveTurn === ctx.turn) original.call(this, ctx, owner);
    };
  }
};
VARIANTS.painful_v2 = {
  description: '잠식: 체력 감소 0~2, 다음 턴 능력 봉인 제거',
  apply: () => {
    VARIANTS.painful_loss2.apply();
    const original = PainfulMemory.prototype.activate;
    PainfulMemory.prototype.activate = async function (this: any, ctx: TurnContext, use: AbilityUse) {
      const result = await original.call(this, ctx, use);
      (ctx.statusEffects as any).scheduledEffects = (ctx.statusEffects as any).scheduledEffects
        .filter((s: any) => !(s.playerId === use.user.id && s.effectId === 'ability_seal' && s.turn === ctx.turn + 1));
      return result;
    };
  }
};
VARIANTS.liveToDie_once = {
  description: '살고자: 패시브 재획득 게임당 1회',
  apply: () => {
    LiveToDie.prototype.onTurnFinish = function (this: any, ctx: TurnContext, owner: Player) {
      if (this.activeTurn !== null && ctx.turn === this.activeTurn + 2 && !this.regained) {
        this.regained = true;
        ctx.gainUses(owner, 1, this.name);
      }
    };
  }
};

VARIANTS.discord_passive3 = {
  description: '불협화음: 패시브는 3명 이상에게 공격받을 때만 (능동 사용 시는 2명)',
  apply: () => {
    const original = DiscordDissonance.prototype.onAbilitiesResolved;
    DiscordDissonance.prototype.onAbilitiesResolved = function (this: any, ctx: TurnContext, owner: Player) {
      const forced = this.forcedPassiveTurn === ctx.turn;
      const attackers = ctx.alive().filter(p => p !== owner && ctx.actionOf(p) === 'ATTACK' && ctx.intentOf(p).targets.includes(owner.id));
      if (!forced && attackers.length < 3) return;
      original.call(this, ctx, owner);
    };
  }
};

export function applyVariants(names: string[]): void {
  for (const name of names) {
    const variant = VARIANTS[name];
    if (!variant) throw new Error(`알 수 없는 변형: ${name}`);
    variant.apply();
  }
}

void PlayerStatus;
