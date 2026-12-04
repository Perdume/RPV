// 밸런스 조정안 검증용 변형: 능력 클래스의 메서드를 실행 중에만 바꿔 끼운다 (원본 코드는 그대로).
import { LiveToDie } from '../../src/abilities/LiveToDie';
import { DiscordDissonance } from '../../src/abilities/DiscordDissonance';
import { PainfulMemory } from '../../src/abilities/PainfulMemory';
import { GhostSummoning } from '../../src/abilities/GhostSummoning';
import { RisingAshes } from '../../src/abilities/RisingAshes';
import { MultipleStrike } from '../../src/abilities/MultipleStrike';
import { EndOfDestruction } from '../../src/abilities/EndOfDestruction';
import { Player, PlayerStatus } from '../../src/types/game.types';
import { TurnContext, AbilityUse } from '../../src/engine/TurnContext';
import { TurnProcessor } from '../../src/utils/turnProcessor';
import { simOptions } from './simulate';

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

// 끝의 파멸: 징조 상한 2 (5턴 패스 후 6명 동시 즉사 방지)
VARIANTS.doom_cap2 = {
  description: '끝의 파멸: 소모하는 파멸의 징조 최대 2 (추가 타겟 최대 2, 피해 +2)',
  apply: () => {
    const original = EndOfDestruction.prototype.activate;
    EndOfDestruction.prototype.activate = async function (this: any, ctx: TurnContext, use: AbilityUse) {
      const doom = ctx.statusEffects.getStacks(use.user.id, 'doom_sign');
      if (doom > 2) {
        ctx.statusEffects.removeStatusEffect(use.user.id, 'doom_sign');
        ctx.applyStatus(null, use.user, 'doom_sign', 2);
      }
      return original.call(this, ctx, use);
    };
  }
};

// 무승부 처리: 후반 압박(20턴부터 매 턴 생존자 전원 체력 1 감소) + 최종 동시 탈락 시 오버킬 비교, 동점이면 서든데스
VARIANTS.draw_resolve = {
  description: '무승부 처리: 20턴부터 매 턴 전원 1 피해, 마지막 동시 탈락은 오버킬이 가장 적은 사람 생존, 동점이면 체력 1로 부활해 계속',
  apply: () => {
    const PRESSURE_START = 20;
    const originalZone = (TurnProcessor.prototype as any).applyDeathZone;
    (TurnProcessor.prototype as any).applyDeathZone = function (this: any, turnNumber: number, logs: string[]) {
      originalZone.call(this, turnNumber, logs);
      if (turnNumber < PRESSURE_START || this.gameState.suddenDeathUsed) return; // 서든데스 중에는 압박 없이 직접 승부
      for (const player of this.gameState.players as Player[]) {
        if (player.status === PlayerStatus.DEAD) continue;
        player.hp -= 1;
        logs.push(`[후반 압박] ${player.name}의 체력이 1 감소했습니다. (현재 체력: ${player.hp})`);
      }
    };
    const originalElim = (TurnProcessor.prototype as any).resolveEliminations;
    (TurnProcessor.prototype as any).resolveEliminations = async function (this: any, ctx: TurnContext) {
      const players = this.gameState.players as Player[];
      const before = new Map<Player, number>();
      for (const p of players) if (p.status !== PlayerStatus.DEAD) before.set(p, p.hp);
      await originalElim.call(this, ctx);
      const anyAlive = players.some(p => p.status !== PlayerStatus.DEAD);
      const justDied = [...before.keys()].filter(p => p.status === PlayerStatus.DEAD);
      if (anyAlive || justDied.length < 2) return;
      const best = Math.max(...justDied.map(p => before.get(p)!));
      const revived = justDied.filter(p => before.get(p) === best);
      // 서든데스는 게임당 한 번: 다시 동점이면 그대로 함께 탈락 (공동 1위로 기록)
      if (revived.length > 1) {
        if (this.gameState.suddenDeathUsed) {
          ctx.log(`[동시 탈락 판정] 서든데스 후에도 동점이라 ${revived.map(p => p.name).join(', ')}이(가) 공동 1위로 끝납니다.`);
          return;
        }
        this.gameState.suddenDeathUsed = true;
      }
      for (const p of revived) {
        p.hp = 1;
        p.status = PlayerStatus.ALIVE;
        const i = ctx.eliminated.indexOf(p);
        if (i >= 0) ctx.eliminated.splice(i, 1);
      }
      ctx.log(revived.length === 1
        ? `[동시 탈락 판정] 피해를 가장 적게 넘긴 ${revived[0].name}이(가) 체력 1로 살아남았습니다.`
        : `[서든데스] ${revived.map(p => p.name).join(', ')}이(가) 체력 1로 부활해 승부를 이어갑니다.`);
    };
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

// ===== 공개 로그 규칙 변형 =====
const ATTACK_LINE = /^("?)(\d+)("?) => (\d+)$/;

function patchPublicLog(transform: (ctx: TurnContext, lines: string[]) => string[]): void {
  const original = TurnContext.prototype.buildPublicLog;
  TurnContext.prototype.buildPublicLog = function (this: TurnContext, participants: Player[]) {
    return transform(this, original.call(this, participants));
  };
}

// 공격 줄에서 공격자를 지움 (keep이 true인 줄은 그대로)
function hideAttackers(lines: string[], keep: (attacker: number, target: number) => boolean = () => false): string[] {
  return lines.map(line => {
    const m = line.match(ATTACK_LINE);
    if (!m || keep(Number(m[2]), Number(m[4]))) return line;
    return `? => ${m[4]}`;
  });
}

VARIANTS.log_hidden_private = {
  description: '로그: 공격자 비공개 (? => 대상), 피격자에게만 공격자 통보',
  apply: () => {
    simOptions.privateAttackNotice = true;
    patchPublicLog((ctx, lines) => hideAttackers(lines));
  }
};
VARIANTS.log_hidden = {
  description: '로그: 공격자 완전 비공개 (피격자도 모름)',
  apply: () => {
    simOptions.privateAttackNotice = false;
    patchPublicLog((ctx, lines) => hideAttackers(lines));
  }
};
VARIANTS.log_unpaired = {
  description: '로그: 공격한 번호와 공격받은 번호를 따로 나열 (짝 비공개)',
  apply: () => {
    simOptions.privateAttackNotice = false;
    patchPublicLog((ctx, lines) => {
      const attackers: string[] = [];
      const targets: string[] = [];
      const rest: string[] = [];
      for (const line of lines) {
        const m = line.match(ATTACK_LINE);
        if (!m) { rest.push(line); continue; }
        attackers.push(`${m[1]}${m[2]}${m[3]} => ?`);
        targets.push(`? => ${m[4]}`);
      }
      return [...rest, ...[...new Set(attackers)].sort(), ...targets.sort()];
    });
  }
};
VARIANTS.log_blocked_reveal = {
  description: '로그: 맞힌 공격은 공격자 비공개, 방어 / 회피로 막힌 공격만 공격자 공개',
  apply: () => {
    simOptions.privateAttackNotice = false;
    patchPublicLog((ctx, lines) => hideAttackers(lines, (a, b) =>
      ctx.attacks.some(x => x.attacker.id === a && x.target.id === b && (x.outcome === 'defended' || x.outcome === 'evaded'))));
  }
};

// 가려진 공격 줄("? => b")을 대상 번호순으로 맨 뒤에 모음 (줄 위치로 공격자가 드러나지 않게)
function moveHiddenToEnd(lines: string[]): string[] {
  const hidden = lines.filter(l => l.startsWith('? => ')).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));
  return [...lines.filter(l => !l.startsWith('? => ')), ...hidden];
}
const GUARD_LINE = /^"?\d+"? (Def|Evade)$/;

VARIANTS.log_blocked_sorted = {
  description: '로그: log_blocked_reveal + 가려진 공격 줄을 끝으로 모아 위치로 공격자 추정 불가',
  apply: () => {
    simOptions.privateAttackNotice = false;
    patchPublicLog((ctx, lines) => moveHiddenToEnd(hideAttackers(lines, (a, b) =>
      ctx.attacks.some(x => x.attacker.id === a && x.target.id === b && (x.outcome === 'defended' || x.outcome === 'evaded')))));
  }
};
VARIANTS.log_blocked_noguard = {
  description: '로그: log_blocked_sorted + 방어 / 회피 줄 비공개 (소거법으로 공격자 추정 불가)',
  apply: () => {
    simOptions.privateAttackNotice = false;
    patchPublicLog((ctx, lines) => moveHiddenToEnd(hideAttackers(lines, (a, b) =>
      ctx.attacks.some(x => x.attacker.id === a && x.target.id === b && (x.outcome === 'defended' || x.outcome === 'evaded')))
      .filter(l => !GUARD_LINE.test(l))));
  }
};
VARIANTS.log_anonymous = {
  description: '로그: 모든 공격자 비공개 + 방어 / 회피 줄 비공개 (대상만 공개)',
  apply: () => {
    simOptions.privateAttackNotice = false;
    patchPublicLog((ctx, lines) => moveHiddenToEnd(hideAttackers(lines)).filter(l => !GUARD_LINE.test(l)));
  }
};

// ===== 데스존 규칙 변형 =====
function patchDeathZone(isZoneTurn: (turn: number) => boolean, extra?: (self: any, turn: number, player: Player) => number): void {
  (TurnProcessor.prototype as any).applyDeathZone = function (this: any, turnNumber: number, logs: string[]) {
    if (!isZoneTurn(turnNumber)) return;
    for (const player of this.gameState.players as Player[]) {
      if (player.status === PlayerStatus.DEAD) continue;
      const amount = 1 + (extra ? extra(this, turnNumber, player) : 0);
      player.maxHp = Math.max(0, player.maxHp - amount);
      player.hp = Math.min(player.hp, player.maxHp);
    }
    logs.push(`[데스존] ${turnNumber}턴 종료`);
  };
}

// 플레이어별 마지막 공격 턴 기록
const lastAttackTurn = new WeakMap<Player, number>();
function trackAttacks(): void {
  const original = (TurnProcessor.prototype as any).buildBasicAttacks;
  (TurnProcessor.prototype as any).buildBasicAttacks = function (this: any, ctx: TurnContext) {
    original.call(this, ctx);
    for (const attack of ctx.attacks) if (!attack.extra) lastAttackTurn.set(attack.attacker, ctx.turn);
  };
}

VARIANTS.dz_every3 = {
  description: '데스존: 5턴부터 3턴마다',
  apply: () => patchDeathZone(t => t >= 5 && (t - 5) % 3 === 0)
};
VARIANTS.dz_accel = {
  description: '데스존: 10턴까지 5턴마다, 이후 2턴마다',
  apply: () => patchDeathZone(t => (t <= 10 ? t % 5 === 0 : t % 2 === 0))
};
VARIANTS.dz_idle = {
  description: '데스존: 5턴마다, 최근 5턴 동안 공격하지 않은 플레이어는 최대 체력 1 추가 감소',
  apply: () => {
    trackAttacks();
    patchDeathZone(t => t % 5 === 0, (self, turn, player) => ((lastAttackTurn.get(player) ?? 0) <= turn - 5 ? 1 : 0));
  }
};
VARIANTS.dz_idle3 = {
  description: '데스존: 5턴마다 + 매 턴, 연속 3턴 공격하지 않은 플레이어는 균열 1',
  apply: () => {
    trackAttacks();
    const original = (TurnProcessor.prototype as any).applyDeathZone;
    (TurnProcessor.prototype as any).applyDeathZone = function (this: any, turnNumber: number, logs: string[]) {
      original.call(this, turnNumber, logs);
      for (const player of this.gameState.players as Player[]) {
        if (player.status === PlayerStatus.DEAD || turnNumber < 3) continue;
        if ((lastAttackTurn.get(player) ?? 0) <= turnNumber - 3) this.statusEffectManager.applyStatusEffect(player.id, 'crack', 3, 1);
      }
    };
  }
};

// 연속 N턴 공격하지 않은 플레이어는 턴 종료시 균열 1 (N = 4, 5)
for (const n of [4, 5]) {
  VARIANTS[`dz_idle${n}`] = {
    description: `관망 균열: 연속 ${n}턴 공격하지 않은 플레이어는 턴 종료시 균열 1`,
    apply: () => {
      trackAttacks();
      const original = (TurnProcessor.prototype as any).applyDeathZone;
      (TurnProcessor.prototype as any).applyDeathZone = function (this: any, turnNumber: number, logs: string[]) {
        original.call(this, turnNumber, logs);
        for (const player of this.gameState.players as Player[]) {
          if (player.status === PlayerStatus.DEAD || turnNumber < n) continue;
          if ((lastAttackTurn.get(player) ?? 0) <= turnNumber - n) this.statusEffectManager.applyStatusEffect(player.id, 'crack', 3, 1);
        }
      };
    }
  };
}

export function applyVariants(names: string[]): void {
  for (const name of names) {
    const variant = VARIANTS[name];
    if (!variant) throw new Error(`알 수 없는 변형: ${name}`);
    variant.apply();
  }
}

void PlayerStatus;
