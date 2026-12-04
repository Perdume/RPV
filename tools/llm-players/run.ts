// Claude API 가상 플레이어 대전
// 실행: ANTHROPIC_API_KEY=... npm run llm-sim -- --games 1 --players 10 --models mix --out llm-results
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { TurnProcessor } from '../../src/utils/turnProcessor';
import { EventSystem } from '../../src/utils/eventSystem';
import { StatusEffectManager } from '../../src/utils/StatusEffectManager';
import { AbilityManager } from '../../src/abilities/AbilityManager';
import { Player, PlayerAction, PlayerStatus } from '../../src/types/game.types';
import { CAN_USE_ABILITY_WHILE_DEAD_FLAG } from '../../src/engine/TurnContext';
import { RANDOM_POOL, mulberry32, createPlayer, createGameState } from '../balance/simulate';
import { buildRulesPrompt, buildIdentityPrompt, renderTurn, TurnView } from './prompt';
import { LlmClient, Semaphore, MODELS, ModelKey, ActDecision, EarlyProtectionDecision } from './agent';

const NICKNAMES = ['여우', '수달', '까마귀', '고슴도치', '부엉이', '너구리', '고양이', '사슴', '늑대', '두더지', '참새', '거북', '해달', '족제비'];
const POOL = RANDOM_POOL.filter(id => id !== 'none');

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

interface Seat {
  player: Player;
  nickname: string;
  model: ModelKey;
  ability: string;
  finalAbility: string;
  memo: string;
  notes: string[];
  hpAtStart: number;
  deathTurn?: number;
  earlyProtection?: EarlyProtectionDecision;
}

interface TurnRecord {
  turn: number;
  chat: Array<{ nickname: string; number: number; message: string }>;
  decisions: Array<{ nickname: string; number: number; model: ModelKey; decision: ActDecision | null }>;
  publicLog: string[];
  gmLog: string[];
}

// 엔진 로그 속 플레이어 이름(@k)을 현재 번호로 바꿈 (번호 교체 후에도 정확하게)
function toNumbers(text: string, seats: Seat[]): string {
  return text.replace(/@(\d+)/g, (_, k) => `${seats[Number(k)].player.id}번`);
}

function abilityUsesText(player: Player): string {
  return player.abilityUses < 0 ? '무제한' : `${player.abilityUses}/${player.maxAbilityUses}회`;
}

async function playLlmGame(gameIndex: number, playerCount: number, modelMode: string, maxTurns: number, client: LlmClient, rules: string, onTurn?: (partial: unknown) => void) {
  const rng = mulberry32(5000 + gameIndex);
  const eventSystem = new EventSystem();
  const statuses = StatusEffectManager.initializeWithEventSystem(eventSystem);
  statuses.clearAllStatusEffects();
  const abilityManager = new AbilityManager(eventSystem);

  const players = Array.from({ length: playerCount }, (_, i) => createPlayer(i + 1));
  const processor = new TurnProcessor(createGameState(players), eventSystem, abilityManager, { random: rng });
  const evadeChance = (p: Player): number => (processor as any).calculateEvadeChance(p);

  const shuffled = [...POOL].sort(() => rng() - 0.5);
  const nicknames = [...NICKNAMES].sort(() => rng() - 0.5);
  const seats: Seat[] = players.map((player, index) => {
    const abilityId = shuffled[index % shuffled.length];
    abilityManager.assignAbility(player.id, abilityId);
    const instance = abilityManager.getPlayerAbility(player.id)!;
    player.name = `@${index}`;
    player.abilityId = abilityId;
    player.ability = instance.name;
    player.abilityUses = instance.startUses;
    player.maxAbilityUses = instance.maxUses;
    const model: ModelKey = modelMode === 'mix' ? (index % 2 === 0 ? 'sonnet' : 'haiku') : (modelMode as ModelKey);
    return { player, nickname: nicknames[index], model, ability: abilityId, finalAbility: abilityId, memo: '', notes: [], hpAtStart: player.hp };
  });
  // 모델 배정도 섞음
  if (modelMode === 'mix') {
    const models = seats.map(s => s.model).sort(() => rng() - 0.5);
    seats.forEach((s, i) => (s.model = models[i]));
  }

  const publicLogs: Array<{ turn: number; lines: string[] }> = [];
  const chat: Array<{ turn: number; nickname: string; message: string }> = [];
  const turns: TurnRecord[] = [];
  const identity = (s: Seat) => buildIdentityPrompt(s.nickname, s.player.id, s.player.ability);

  let turn = 0;
  while (turn < maxTurns) {
    const alive = players.filter(p => p.status !== PlayerStatus.DEAD);
    if (alive.length <= 1 || client.exhausted) break;
    turn++;

    const view = (s: Seat): string => {
      const p = s.player;
      const effects = statuses.getPlayerStatusEffects(p.id)
        .filter(e => e.id !== 'emphasis')
        .map(e => `${e.name}${e.stacks > 1 || e.stackable ? ` ${e.stacks}` : ''}${e.duration > 0 ? ` (${e.duration}턴)` : ''}`);
      const sealed: string[] = [];
      if (p.isAbilitySealed || statuses.hasStatusEffect(p.id, 'ability_seal')) sealed.push('능력');
      if (p.isDefenseSealed || statuses.hasStatusEffect(p.id, 'defend_seal')) sealed.push('방어');
      if (statuses.hasStatusEffect(p.id, 'attack_seal')) sealed.push('공격');
      if (statuses.hasStatusEffect(p.id, 'evade_seal')) sealed.push('회피');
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
        evadeChance: Math.max(0, evadeChance(p)),
        evadeCount: p.evadeCount,
        statusEffects: effects.length > 0 ? effects.join(', ') : '없음',
        sealedNow: sealed,
        fakeDead: p.status === PlayerStatus.DEAD,
        privateNotes: s.notes,
        publicLogs,
        chat,
        rulesActive
      };
      const memo = s.memo ? `\n\n[너의 메모]\n${s.memo}` : '';
      return renderTurn(tv) + memo;
    };

    const canAct = (s: Seat) =>
      !s.player.isGhost && (s.player.status !== PlayerStatus.DEAD || !!s.player.customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG));
    const acting = seats.filter(canAct);
    const talking = acting.filter(s => s.player.status !== PlayerStatus.DEAD);

    // 1. 공개 채팅 (동시에)
    const said = await Promise.all(talking.map(s =>
      client.callTool<{ message: string }>(MODELS[s.model], rules, identity(s),
        `${view(s)}\n\n지금은 행동 제출 전 공개 채팅 시간이다. 할 말을 say 도구로 하라.`, 'say', 1500)));
    const turnChat: TurnRecord['chat'] = [];
    talking.forEach((s, i) => {
      const message = said[i]?.message?.trim().slice(0, 200);
      if (message) {
        chat.push({ turn, nickname: s.nickname, message });
        turnChat.push({ nickname: s.nickname, number: s.player.id, message });
      }
    });

    // 2. 행동 제출 (동시에, 이번 턴 채팅을 본 뒤)
    const decisions = await Promise.all(acting.map(s =>
      client.callTool<ActDecision>(MODELS[s.model], rules, identity(s),
        `${view(s)}\n\n이제 act 도구로 이번 턴 행동을 제출하라.`, 'act', 4000)));

    const actions: PlayerAction[] = [];
    const turnDecisions: TurnRecord['decisions'] = [];
    acting.forEach((s, i) => {
      const d = decisions[i];
      turnDecisions.push({ nickname: s.nickname, number: s.player.id, model: s.model, decision: d });
      if (!d) return; // 실패 = 무응답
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
    });

    // 3. 처리
    for (const s of seats) s.hpAtStart = s.player.hp;
    const result = await processor.processTurn(actions);
    publicLogs.push({ turn, lines: result.publicLog ?? [] });

    // 4. 각자에게 알려지는 결과 (자기 체력 변화, 자기 능력 결과)
    for (const s of seats) {
      const p = s.player;
      const notes: string[] = [];
      const delta = p.hp - s.hpAtStart;
      if (delta !== 0) notes.push(`체력 ${s.hpAtStart} → ${p.hp}`);
      for (const line of result.logs) {
        if (line.startsWith(`${p.name}: `)) notes.push(toNumbers(line.slice(p.name.length + 2), seats));
      }
      if (p.status === PlayerStatus.DEAD && s.deathTurn === undefined && !p.customFlags.get(CAN_USE_ABILITY_WHILE_DEAD_FLAG)) {
        s.deathTurn = turn;
      }
      if (p.status !== PlayerStatus.DEAD && s.deathTurn !== undefined) s.deathTurn = undefined; // 부활
      s.notes = notes;
    }

    // 5. 초반 보호 선택
    for (const id of result.earlyProtectionCandidates ?? []) {
      const s = seats.find(seat => seat.player.id === id)!;
      const d = await client.callTool<EarlyProtectionDecision>(MODELS[s.model], rules, identity(s),
        `${view(s)}\n\n초반 보호 조건을 만족했다. early_protection 도구로 선택지를 골라라.`, 'early_protection', 1500);
      s.earlyProtection = d ?? { choice: 'heal', reason: '응답 없음' };
      if (d?.choice === 'replace' && d.ability) {
        processor.applyEarlyProtection(id, { type: 'replace', abilityId: d.ability });
        s.finalAbility = d.ability;
        s.notes.push(`초반 보호: 능력이 ${s.player.ability}(으)로 교체됨`);
      } else {
        processor.applyEarlyProtection(id, { type: 'heal' });
        s.notes.push('초반 보호: 체력 5까지 회복, 다음 턴 운명 교차 사용 가능');
      }
    }

    turns.push({ turn, chat: turnChat, decisions: turnDecisions, publicLog: result.publicLog ?? [], gmLog: result.logs.map(l => toNumbers(l, seats)) });
    process.stdout.write(`  game ${gameIndex} turn ${turn}: alive ${players.filter(p => p.status !== PlayerStatus.DEAD).length}, spent $${client.spent.toFixed(2)}\n`);
    onTurn?.({ game: gameIndex, turns: turn, partial: true, record: turns });
  }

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

  processor.dispose();
  abilityManager.dispose();
  eventSystem.dispose();

  return {
    game: gameIndex,
    turns: turn,
    timedOut: turn >= maxTurns && survivors.length > 1,
    aborted: client.exhausted,
    winner: survivors.length === 1 ? survivors[0].nickname : null,
    players: seats.map(s => ({
      nickname: s.nickname, startNumber: seats.indexOf(s) + 1, finalNumber: s.player.id, model: s.model,
      ability: s.ability, finalAbility: s.finalAbility, rank: ranks.get(s)!, won: survivors.length === 1 && survivors[0] === s,
      deathTurn: s.deathTurn ?? null, earlyProtection: s.earlyProtection ?? null
    })),
    record: turns
  };
}

function markdown(game: Awaited<ReturnType<typeof playLlmGame>>): string {
  const lines = [`# 게임 ${game.game} — ${game.turns}턴, 우승: ${game.winner ?? '없음'}`, ''];
  lines.push('| 닉네임 | 시작 번호 | 모델 | 능력 | 탈락 턴 | 순위 |', '| --- | --- | --- | --- | --- | --- |');
  for (const p of [...game.players].sort((a, b) => b.rank - a.rank)) {
    lines.push(`| ${p.nickname} | ${p.startNumber} | ${p.model} | ${p.finalAbility === p.ability ? p.ability : `${p.ability} → ${p.finalAbility}`} | ${p.deathTurn ?? '생존'} | ${p.rank.toFixed(2)} |`);
  }
  for (const t of game.record) {
    lines.push('', `## Turn ${t.turn}`, '', '**채팅**');
    for (const c of t.chat) lines.push(`- ${c.nickname}(${c.number}): ${c.message}`);
    lines.push('', '**행동 (비공개)**');
    for (const d of t.decisions) {
      const x = d.decision;
      if (!x) { lines.push(`- ${d.nickname}(${d.number}, ${d.model}): 무응답 (API 실패)`); continue; }
      const act = x.action === 'ATTACK' ? `ATTACK → ${x.target}` : x.action;
      const ab = x.use_ability ? ` + 능력 [${(x.ability_targets ?? []).join(', ')}${x.ability_input ? ` / ${x.ability_input}` : ''}]` : '';
      lines.push(`- ${d.nickname}(${d.number}, ${d.model}): ${act}${ab} — ${x.reason}`);
    }
    lines.push('', '**전체 로그**', '```', ...t.publicLog, '```');
  }
  return lines.join('\n');
}

// API 없이 진행 루프만 확인하는 가짜 플레이어
class DryClient extends LlmClient {
  private rng = mulberry32(42);
  async callTool<T>(model: string, rules: string, identity: string, content: string, tool: 'say' | 'act' | 'early_protection'): Promise<T | null> {
    const alive = (content.match(/생존 플레이어 \(\d+명\): ([\d, ]+)/)?.[1] ?? '').split(',').map(Number).filter(n => !Number.isNaN(n));
    const me = Number(content.match(/▶ 번호: (\d+)/)?.[1]);
    const others = alive.filter(n => n !== me);
    const pick = () => others[Math.floor(this.rng() * others.length)];
    if (process.env.DRY_DUMP && content.includes('=== Turn 6 ===') && tool === 'act') writeFileSync(process.env.DRY_DUMP, `${identity}\n\n----\n${content}`);
    if (tool === 'say') return { message: this.rng() < 0.3 ? `${me}번 아님` : '' } as T;
    if (tool === 'early_protection') return { choice: 'heal', reason: 'dry' } as T;
    const r = this.rng();
    const action = r < 0.55 ? 'ATTACK' : r < 0.7 ? 'DEFEND' : r < 0.85 ? 'EVADE' : 'PASS';
    return { action, target: pick(), use_ability: this.rng() < 0.3, ability_targets: [pick()], reason: 'dry', memo: `turn memo ${me}` } as T;
  }
}

async function main() {
  const games = Number(arg('games', '1'));
  const playerCount = Number(arg('players', '10'));
  const modelMode = arg('models', 'mix');
  const maxTurns = Number(arg('max-turns', '30'));
  const parallelGames = Number(arg('parallel', '2'));
  const outDir = arg('out', 'llm-results');
  const startIndex = Number(arg('start', '0'));
  const dry = process.argv.includes('--dry');
  if (!dry && !process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY가 필요합니다. (API 없이 확인하려면 --dry)');
  if (playerCount > NICKNAMES.length) throw new Error(`최대 ${NICKNAMES.length}명`);

  console.log = () => {};
  console.warn = () => {};
  mkdirSync(outDir, { recursive: true });

  const semaphore = new Semaphore(Number(arg('concurrency', '12')));
  const client = dry ? new DryClient(semaphore) : new LlmClient(semaphore);
  client.budget = Number(arg('budget', '5'));
  const rules = buildRulesPrompt();
  const queue = Array.from({ length: games }, (_, i) => startIndex + i);
  const worker = async () => {
    for (let g = queue.shift(); g !== undefined && !client.exhausted; g = queue.shift()) {
      const game = await playLlmGame(g, playerCount, modelMode, maxTurns, client, rules,
        partial => writeFileSync(join(outDir, `game-${g}.partial.json`), JSON.stringify(partial)));
      if (game.aborted) process.stdout.write(`game ${g} aborted: budget reached ($${client.spent.toFixed(2)})\n`);
      writeFileSync(join(outDir, `game-${g}.json`), JSON.stringify(game, null, 2));
      writeFileSync(join(outDir, `game-${g}.md`), markdown(game));
      process.stdout.write(`game ${g} done: ${game.turns} turns, winner ${game.winner ?? '-'}, spent $${client.spent.toFixed(2)}\n`);
    }
  };
  await Promise.all(Array.from({ length: parallelGames }, worker));
  writeFileSync(join(outDir, `usage-${startIndex}.json`), JSON.stringify(Object.fromEntries(client.usage), null, 2));
  process.stdout.write(`usage: ${JSON.stringify(Object.fromEntries(client.usage))}\nspent: $${client.spent.toFixed(2)}\n`);
}

(globalThis as any).window = (globalThis as any).window ?? {};
main().catch(error => { process.stderr.write(String(error?.stack ?? error) + '\n'); process.exit(1); });
