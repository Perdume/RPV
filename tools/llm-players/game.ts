// 가상 플레이어 대전의 게임 진행 (누가 결정하는지와 무관)
// run.ts(Claude API)와 session.ts(세션 안 하위 에이전트)가 함께 쓴다.
import { TurnProcessor } from '../../src/utils/turnProcessor';
import { EventSystem } from '../../src/utils/eventSystem';
import { StatusEffectManager } from '../../src/utils/StatusEffectManager';
import { AbilityManager } from '../../src/abilities/AbilityManager';
import { Player, PlayerAction, PlayerStatus } from '../../src/types/game.types';
import { CAN_USE_ABILITY_WHILE_DEAD_FLAG } from '../../src/engine/TurnContext';
import { RANDOM_POOL, mulberry32, createPlayer, createGameState } from '../balance/simulate';
import { renderTurn, TurnView } from './prompt';
import type { ActDecision, EarlyProtectionDecision } from './agent';

export const NICKNAMES = ['여우', '수달', '까마귀', '고슴도치', '부엉이', '너구리', '고양이', '사슴', '늑대', '두더지', '참새', '거북', '해달', '족제비'];
const POOL = RANDOM_POOL.filter(id => id !== 'none');

export interface Seat {
  index: number;          // 0부터, 시작 번호 - 1 (번호가 바뀌어도 그대로)
  player: Player;
  nickname: string;
  model: string;
  persona?: string;
  ability: string;
  finalAbility: string;
  memo: string;
  notes: string[];
  hpAtStart: number;
  deathTurn?: number;
  earlyProtection?: EarlyProtectionDecision;
}

export interface TurnRecord {
  turn: number;
  chat: Array<{ nickname: string; number: number; message: string }>;
  decisions: Array<{ nickname: string; number: number; model: string; decision: ActDecision | null }>;
  publicLog: string[];
  gmLog: string[];
}

export interface GameOptions {
  gameIndex: number;
  playerCount: number;
  maxTurns: number;
  // 자리별 모델 (rng로 섞기 전 기본 배정). mix면 run.ts가 넘긴다.
  models: string[];
  shuffleModels?: boolean;
  personas?: string[];   // 자리별 성향 (rng로 섞어서 배정)
}

// 엔진 로그 속 플레이어 이름(@k)을 현재 번호로 바꿈 (번호 교체 후에도 정확하게)
function toNumbers(text: string, seats: Seat[]): string {
  return text.replace(/@(\d+)/g, (_, k) => `${seats[Number(k)].player.id}번`);
}

function abilityUsesText(player: Player): string {
  return player.abilityUses < 0 ? '무제한' : `${player.abilityUses}/${player.maxAbilityUses}회`;
}

export class LlmGame {
  readonly rng: () => number;
  readonly seats: Seat[];
  readonly players: Player[];
  readonly publicLogs: Array<{ turn: number; lines: string[] }> = [];
  readonly chat: Array<{ turn: number; nickname: string; message: string }> = [];
  readonly turns: TurnRecord[] = [];
  turn = 0;
  private turnChat: TurnRecord['chat'] = [];
  private eventSystem: EventSystem;
  private statuses: StatusEffectManager;
  private abilityManager: AbilityManager;
  private processor: TurnProcessor;

  constructor(readonly options: GameOptions) {
    const { gameIndex, playerCount } = options;
    this.rng = mulberry32(5000 + gameIndex);
    const rng = this.rng;
    this.eventSystem = new EventSystem();
    this.statuses = StatusEffectManager.initializeWithEventSystem(this.eventSystem);
    this.statuses.clearAllStatusEffects();
    this.abilityManager = new AbilityManager(this.eventSystem);

    this.players = Array.from({ length: playerCount }, (_, i) => createPlayer(i + 1));
    this.processor = new TurnProcessor(createGameState(this.players), this.eventSystem, this.abilityManager, { random: rng });

    const shuffled = [...POOL].sort(() => rng() - 0.5);
    const nicknames = [...NICKNAMES].sort(() => rng() - 0.5);
    this.seats = this.players.map((player, index) => {
      const abilityId = shuffled[index % shuffled.length];
      this.abilityManager.assignAbility(player.id, abilityId);
      const instance = this.abilityManager.getPlayerAbility(player.id)!;
      player.name = `@${index}`;
      player.abilityId = abilityId;
      player.ability = instance.name;
      player.abilityUses = instance.startUses;
      player.maxAbilityUses = instance.maxUses;
      return { index, player, nickname: nicknames[index], model: options.models[index], ability: abilityId, finalAbility: abilityId, memo: '', notes: [], hpAtStart: player.hp };
    });
    // 모델 배정도 섞음
    if (options.shuffleModels) {
      const models = this.seats.map(s => s.model).sort(() => rng() - 0.5);
      this.seats.forEach((s, i) => (s.model = models[i]));
    }
    if (options.personas) {
      const personas = [...options.personas].sort(() => rng() - 0.5);
      this.seats.forEach((s, i) => (s.persona = personas[i % personas.length]));
    }
  }

  alive(): Player[] {
    return this.players.filter(p => p.status !== PlayerStatus.DEAD);
  }

  get over(): boolean {
    return this.alive().length <= 1 || this.turn >= this.options.maxTurns;
  }

  // 다음 턴 시작. 게임이 끝났으면 false
  startTurn(): boolean {
    if (this.alive().length <= 1 || this.turn >= this.options.maxTurns) return false;
    this.turn++;
    this.turnChat = [];
    return true;
  }

  evadeChance(p: Player): number {
    return (this.processor as any).calculateEvadeChance(p);
  }

  canAct(s: Seat): boolean {
    return !s.player.isGhost && (s.player.status !== PlayerStatus.DEAD || !!s.player.customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG));
  }

  acting(): Seat[] {
    return this.seats.filter(s => this.canAct(s));
  }

  talking(): Seat[] {
    return this.acting().filter(s => s.player.status !== PlayerStatus.DEAD);
  }

  view(s: Seat): string {
    const p = s.player;
    const turn = this.turn;
    const alive = this.alive();
    const effects = this.statuses.getPlayerStatusEffects(p.id)
      .filter(e => e.id !== 'emphasis')
      .map(e => `${e.name}${e.stacks > 1 || e.stackable ? ` ${e.stacks}` : ''}${e.duration > 0 ? ` (${e.duration}턴)` : ''}`);
    const sealed: string[] = [];
    if (p.isAbilitySealed || this.statuses.hasStatusEffect(p.id, 'ability_seal')) sealed.push('능력');
    if (p.isDefenseSealed || this.statuses.hasStatusEffect(p.id, 'defend_seal')) sealed.push('방어');
    if (this.statuses.hasStatusEffect(p.id, 'attack_seal')) sealed.push('공격');
    if (this.statuses.hasStatusEffect(p.id, 'evade_seal')) sealed.push('회피');
    const rulesActive: string[] = [];
    if (turn <= 2) rulesActive.push('초반 보호 (체력이 1 아래로 내려가지 않음)');
    if (turn % 5 === 0) rulesActive.push('이번 턴 종료시 데스존 (최대 체력 1 감소)');
    if (turn >= 10 && alive.length <= 5) rulesActive.push('극한');
    const tv: TurnView = {
      turn,
      alive: alive.map(a => a.id).sort((a, b) => a - b),
      number: p.id,
      abilityName: p.ability,
      abilityUses: abilityUsesText(p),
      hp: p.hp,
      maxHp: p.maxHp,
      defenseGauge: p.defenseGauge,
      maxDefenseGauge: p.maxDefenseGauge,
      evadeChance: Math.max(0, this.evadeChance(p)),
      evadeCount: p.evadeCount,
      statusEffects: effects.length > 0 ? effects.join(', ') : '없음',
      sealedNow: sealed,
      fakeDead: p.status === PlayerStatus.DEAD,
      privateNotes: s.notes,
      publicLogs: this.publicLogs,
      chat: this.chat,
      rulesActive
    };
    const memo = s.memo ? `\n\n[너의 메모]\n${s.memo}` : '';
    return renderTurn(tv) + memo;
  }

  // 1. 공개 채팅
  say(s: Seat, message: string | undefined | null): void {
    const text = message?.trim().slice(0, 200);
    if (!text) return;
    this.chat.push({ turn: this.turn, nickname: s.nickname, message: text });
    this.turnChat.push({ nickname: s.nickname, number: s.player.id, message: text });
  }

  // 2~4. 행동 처리. 초반 보호 후보 자리를 돌려준다.
  async resolve(decisions: Array<{ seat: Seat; decision: ActDecision | null }>): Promise<Seat[]> {
    const actions: PlayerAction[] = [];
    const turnDecisions: TurnRecord['decisions'] = [];
    for (const { seat: s, decision: d } of decisions) {
      turnDecisions.push({ nickname: s.nickname, number: s.player.id, model: s.model, decision: d });
      if (!d) continue; // 실패 = 무응답
      s.memo = (d.memo ?? s.memo).slice(0, 400);
      const p = s.player;
      if (d.use_ability) {
        const targets = (d.ability_targets ?? []).filter(n => Number.isInteger(n));
        actions.push({
          playerId: p.id,
          targetId: targets[0] ?? p.id,
          untargeted: targets.length === 0,
          additionalTargets: targets.slice(1),
          abilityInput: d.ability_input ?? '',
          actionType: 'ABILITY'
        });
      }
      if (p.status !== PlayerStatus.DEAD) {
        const target = d.action === 'ATTACK' ? d.target ?? -1 : p.id;
        actions.push({ playerId: p.id, targetId: target, actionType: d.action });
      }
    }

    for (const s of this.seats) s.hpAtStart = s.player.hp;
    const result = await this.processor.processTurn(actions);
    this.publicLogs.push({ turn: this.turn, lines: result.publicLog ?? [] });

    // 각자에게 알려지는 결과 (자기 체력 변화, 자기 능력 결과)
    for (const s of this.seats) {
      const p = s.player;
      const notes: string[] = [];
      const delta = p.hp - s.hpAtStart;
      if (delta !== 0) notes.push(`체력 ${s.hpAtStart} → ${p.hp}`);
      for (const line of result.logs) {
        if (line.startsWith(`${p.name}: `)) notes.push(toNumbers(line.slice(p.name.length + 2), this.seats));
      }
      if (p.status === PlayerStatus.DEAD && s.deathTurn === undefined && !p.customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG)) {
        s.deathTurn = this.turn;
      }
      if (p.status !== PlayerStatus.DEAD && s.deathTurn !== undefined) s.deathTurn = undefined; // 부활
      s.notes = notes;
    }

    this.turns.push({ turn: this.turn, chat: this.turnChat, decisions: turnDecisions, publicLog: result.publicLog ?? [], gmLog: result.logs.map(l => toNumbers(l, this.seats)) });
    return (result.earlyProtectionCandidates ?? []).map(id => this.seats.find(seat => seat.player.id === id)!);
  }

  // 5. 초반 보호 선택
  earlyProtection(s: Seat, d: EarlyProtectionDecision | null): void {
    s.earlyProtection = d ?? { choice: 'heal', reason: '응답 없음' };
    if (d?.choice === 'replace' && d.ability) {
      this.processor.applyEarlyProtection(s.player.id, { type: 'replace', abilityId: d.ability });
      s.finalAbility = d.ability;
      s.notes.push(`초반 보호: 능력이 ${s.player.ability}(으)로 교체됨`);
    } else {
      this.processor.applyEarlyProtection(s.player.id, { type: 'heal' });
      s.notes.push('초반 보호: 체력 5까지 회복, 다음 턴 운명 교차 사용 가능');
    }
  }

  result(aborted = false) {
    const { playerCount, maxTurns, gameIndex } = this.options;
    const seats = this.seats;
    // 순위 (늦게 탈락할수록 높음)
    const key = (s: Seat) => s.deathTurn ?? Infinity;
    const order = [...seats].sort((a, b) => key(a) - key(b));
    const ranks = new Map<Seat, number>();
    for (let i = 0; i < order.length;) {
      let j = i;
      while (j + 1 < order.length && key(order[j + 1]) === key(order[i])) j++;
      for (let k = i; k <= j; k++) ranks.set(order[k], (i + j) / 2 / (playerCount - 1));
      i = j + 1;
    }
    const survivors = seats.filter(s => s.player.status !== PlayerStatus.DEAD);
    return {
      game: gameIndex,
      turns: this.turn,
      timedOut: this.turn >= maxTurns && survivors.length > 1,
      aborted,
      winner: survivors.length === 1 ? survivors[0].nickname : null,
      players: seats.map(s => ({
        nickname: s.nickname, startNumber: s.index + 1, finalNumber: s.player.id, model: s.model, persona: s.persona ?? null,
        ability: s.ability, finalAbility: s.finalAbility, rank: ranks.get(s)!, won: survivors.length === 1 && survivors[0] === s,
        deathTurn: s.deathTurn ?? null, earlyProtection: s.earlyProtection ?? null
      })),
      record: this.turns
    };
  }

  dispose(): void {
    this.processor.dispose();
    this.abilityManager.dispose();
    this.eventSystem.dispose();
  }
}

export type GameResult = ReturnType<LlmGame['result']>;

export function markdown(game: GameResult): string {
  const lines = [`# 게임 ${game.game} — ${game.turns}턴, 우승: ${game.winner ?? '없음'}`, ''];
  const withPersona = game.players.some(p => p.persona);
  lines.push(`| 닉네임 | 시작 번호 | 모델${withPersona ? ' | 성향' : ''} | 능력 | 탈락 턴 | 순위 |`, `| --- | --- | ---${withPersona ? ' | ---' : ''} | --- | --- | --- |`);
  for (const p of [...game.players].sort((a, b) => b.rank - a.rank)) {
    lines.push(`| ${p.nickname} | ${p.startNumber} | ${p.model}${withPersona ? ` | ${p.persona}` : ''} | ${p.finalAbility === p.ability ? p.ability : `${p.ability} → ${p.finalAbility}`} | ${p.deathTurn ?? '생존'} | ${p.rank.toFixed(2)} |`);
  }
  for (const t of game.record) {
    lines.push('', `## Turn ${t.turn}`, '', '**채팅**');
    for (const c of t.chat) lines.push(`- ${c.nickname}(${c.number}): ${c.message}`);
    lines.push('', '**행동 (비공개)**');
    for (const d of t.decisions) {
      const x = d.decision;
      if (!x) { lines.push(`- ${d.nickname}(${d.number}, ${d.model}): 무응답`); continue; }
      const act = x.action === 'ATTACK' ? `ATTACK → ${x.target}` : x.action;
      const ab = x.use_ability ? ` + 능력 [${(x.ability_targets ?? []).join(', ')}${x.ability_input ? ` / ${x.ability_input}` : ''}]` : '';
      lines.push(`- ${d.nickname}(${d.number}, ${d.model}): ${act}${ab} — ${x.reason}`);
    }
    lines.push('', '**전체 로그**', '```', ...t.publicLog, '```');
  }
  return lines.join('\n');
}
