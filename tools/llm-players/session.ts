// 세션 안 하위 에이전트가 플레이어를 맡는 대전 (API 키 불필요)
//
// 게임 상태는 저장하지 않는다. 매 명령마다 저장된 결정 파일로 1턴부터 다시 재현한다 (난수는 시드 고정).
// 플레이어(하위 에이전트)는 자기 자리 번호로 view를 보고, submit으로 결정을 낸다.
//
//   node ... session.js init   --dir D --game 1 [--players 10] [--max-turns 30] [--variants log_blocked_reveal] [--model opus]
//   node ... session.js view   --dir D --game 1 --seat 3
//   node ... session.js submit --dir D --game 1 --seat 3 --turn 4 --phase act  < decision.json
//   node ... session.js status --dir D --game 1 [--fill-missing]
//   node ... session.js report --dir D --game 1
//
// 자리(seat)는 시작 번호(1부터)다. 번호 교체 능력으로 게임 안의 번호가 바뀌어도 자리는 그대로다.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { mulberry32 } from '../balance/simulate';
import { applyVariants, VARIANTS } from '../balance/variants';
import { buildRulesPrompt } from './prompt';
import { LlmGame, Seat, markdown } from './game';
import type { ActDecision, EarlyProtectionDecision } from './agent';

type Phase = 'chat' | 'act' | 'early' | 'done';

interface Config {
  game: number;
  players: number;
  maxTurns: number;
  variants: string[];
  model: string;
  personas: string[];
}

// 봇 실험의 다섯 성향(normal / aggressive / cautious / turtle / hawk)에 맞춘 플레이 성향
export const PERSONAS: Record<string, string> = {
  균형형: '상황에 따라 공격과 수비를 고르게 섞는다. 이득이 분명할 때 공격하고, 위험이 크면 방어나 회피를 고른다.',
  공격형: '적극적으로 공격해서 체력이 낮거나 위협적인 상대를 먼저 쓰러뜨리려 한다. 능력도 아끼지 않고 쓴다.',
  신중형: '위험을 피하는 것을 우선한다. 방어와 회피를 자주 쓰고, 확실히 이득일 때만 공격한다.',
  관망형: '먼저 나서지 않는다. 대부분의 턴은 미행동이나 수비로 지켜보고, 자신을 공격한 상대에게는 확실히 보복한다.',
  견제형: '공격을 꽤 하는 편이지만, 앞서 나가는 상대나 공격적인 상대를 다른 플레이어와 함께 견제하는 데 집중한다.'
};

function arg(name: string, fallback?: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && index + 1 < process.argv.length) return process.argv[index + 1];
  if (fallback === undefined) throw new Error(`--${name}가 필요합니다`);
  return fallback;
}

const gameDir = () => join(arg('dir'), `game-${arg('game')}`);
const subFile = (dir: string, turn: number, phase: string, seat: number) => join(dir, 'decisions', `t${String(turn).padStart(2, '0')}-${phase}-s${String(seat).padStart(2, '0')}.json`);

function loadConfig(dir: string): Config {
  return JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
}

// undefined = 아직 제출 안 함, null = 무응답
function loadSub<T>(dir: string, turn: number, phase: string, seat: Seat): T | null | undefined {
  const file = subFile(dir, turn, phase, seat.index + 1);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
}

interface State {
  game: LlmGame;
  phase: Phase;
  pending: Seat[];      // 이번 단계에 아직 제출하지 않은 자리
  expected: Seat[];     // 이번 단계에 제출해야 하는 자리 전체
}

let variantsApplied = false;

// 저장된 결정으로 1턴부터 재현해서, 지금 기다리는 단계까지 진행
async function replay(dir: string): Promise<State> {
  const cfg = loadConfig(dir);
  Math.random = mulberry32(90_000 + cfg.game); // 엔진 일부가 Math.random을 쓰므로 재현을 위해 고정
  if (cfg.variants.length > 0 && !variantsApplied) {
    applyVariants(cfg.variants);
    variantsApplied = true;
  }
  const game = new LlmGame({
    gameIndex: cfg.game, playerCount: cfg.players, maxTurns: cfg.maxTurns,
    models: Array(cfg.players).fill(cfg.model), personas: cfg.personas
  });

  for (;;) {
    if (!game.startTurn()) return { game, phase: 'done', pending: [], expected: [] };
    const turn = game.turn;
    const acting = game.acting();
    const talking = game.talking();

    const said = talking.map(s => loadSub<{ message: string }>(dir, turn, 'chat', s));
    const chatMissing = talking.filter((_, i) => said[i] === undefined);
    if (chatMissing.length > 0) return { game, phase: 'chat', pending: chatMissing, expected: talking };
    talking.forEach((s, i) => game.say(s, said[i]?.message));

    const acts = acting.map(s => loadSub<ActDecision>(dir, turn, 'act', s));
    const actMissing = acting.filter((_, i) => acts[i] === undefined);
    if (actMissing.length > 0) return { game, phase: 'act', pending: actMissing, expected: acting };
    const candidates = await game.resolve(acting.map((seat, i) => ({ seat, decision: acts[i] ?? null })));

    if (candidates.length > 0) {
      const early = candidates.map(s => loadSub<EarlyProtectionDecision>(dir, turn, 'early', s));
      const earlyMissing = candidates.filter((_, i) => early[i] === undefined);
      if (earlyMissing.length > 0) return { game, phase: 'early', pending: earlyMissing, expected: candidates };
      candidates.forEach((s, i) => game.earlyProtection(s, early[i] ?? null));
    }
  }
}

function status(state: State) {
  const { game } = state;
  const result = state.phase === 'done' ? game.result() : null;
  return {
    game: game.options.gameIndex,
    turn: game.turn,
    phase: state.phase,
    pending: state.pending.map(s => s.index + 1),
    alive: game.alive().length,
    done: state.phase === 'done',
    winner: result ? result.winner ?? '없음' : null
  };
}

function rulesText(cfg: Config): string {
  const notes: string[] = [];
  const v = cfg.variants;
  if (v.includes('log_blocked_reveal') || v.includes('log_blocked_sorted') || v.includes('log_blocked_noguard')) {
    notes.push('- 이번 게임의 전체 로그 규칙 변경: 공격이 맞으면 공격자는 "? => 대상"으로 가려진다. 방어나 회피로 막힌 공격만 "공격자 => 대상"으로 공개된다.');
  }
  if (v.includes('log_blocked_sorted') || v.includes('log_blocked_noguard') || v.includes('log_anonymous')) {
    notes.push('- 가려진 공격 줄("? => 대상")은 로그 맨 끝에 대상 번호순으로 모아서 보여 준다.');
  }
  if (v.includes('log_blocked_noguard') || v.includes('log_anonymous')) {
    notes.push('- 방어와 회피는 전체 로그에 나오지 않는다 ("N Def", "N Evade" 줄 없음).');
  }
  if (v.includes('log_anonymous')) {
    notes.push('- 이번 게임의 전체 로그 규칙 변경: 모든 공격의 공격자가 가려진다 ("? => 대상"). 막힌 공격도 마찬가지다.');
  }
  if (v.includes('draw_resolve')) {
    notes.push('- 후반 압박: 20턴부터 매 턴 끝에 살아 있는 전원의 체력이 1씩 줄어든다.');
    notes.push('- 동시 탈락 판정: 마지막 생존자들이 같은 턴에 모두 탈락하면, 그 직전 체력이 가장 높았던(피해를 가장 적게 넘긴) 사람이 체력 1로 살아남아 우승한다. 동점이면 그 사람들 모두 체력 1로 부활해 게임을 계속한다(서든데스, 게임당 한 번, 서든데스부터는 후반 압박이 멈춘다). 서든데스 뒤에도 또 동점이면 함께 공동 1위로 끝난다.');
  }
  if (v.includes('doom_cap2')) {
    notes.push('- 끝의 파멸 변경: 한 번에 소모하는 파멸의 징조는 최대 2다 (추가 타겟 최대 2, 가하는 피해 최대 +2, 회복 1).');
  }
  return buildRulesPrompt() + (notes.length ? `\n\n# 이번 게임 규칙 변경\n${notes.join('\n')}` : '');
}

const PHASE_GUIDE: Record<Exclude<Phase, 'done'>, string> = {
  chat: `지금은 행동 제출 전 공개 채팅 시간이다. 모든 플레이어가 닉네임과 함께 본다.
제출 JSON: {"message": "200자 이내. 거짓말, 동맹 제안, 위협 모두 가능. 할 말이 없으면 빈 문자열"}`,
  act: `이제 이번 턴 기본 행동과 능력 사용을 제출하라.
제출 JSON: {"action": "ATTACK" | "DEFEND" | "EVADE" | "PASS", "target": 공격할 번호(ATTACK일 때, 자신 제외 생존자), "use_ability": true | false, "ability_targets": [능력 대상 번호들], "ability_input": "능력 추가 입력 (선제 예측: 공격/방어/회피/미행동/능력, 타겟 조작: + 또는 -)", "reason": "이 선택의 이유 한 문장 (비공개)", "memo": "다음 턴의 너에게 남길 비공개 메모, 300자 이내 (의심 가는 번호, 계획 등)"}
PASS는 미행동이다. 메모는 다음 턴에 그대로 보여 주므로 기억할 것을 꼭 남겨라.`,
  early: `초반 보호 조건을 만족했다. 선택지를 골라라.
제출 JSON: {"choice": "heal" | "replace", "ability": "risingAshes" | "annihilation" | "playingDead" (replace일 때: 다시 불타는 잿더미 / 소멸 / 죽은 척), "reason": "이유 한 문장"}
heal = 체력 5까지 회복 + 다음 턴 운명 교차, replace = 특수형 능력으로 교체`
};

const CLI = 'node -r ./tools/llm-players/session-preload.cjs build/llm/tools/llm-players/session.js';

function identityText(seat: Seat): string {
  return `# 너
너의 닉네임은 "${seat.nickname}"이고, 처음 번호는 ${seat.index + 1}번, 능력은 "${seat.player.ability}"이다. (번호는 능력 효과로 바뀔 수 있다. 지금 번호는 턴 화면의 "▶ 번호"를 보라)
다른 플레이어의 번호와 능력은 모른다. 매 턴 전체 로그, 공개 채팅, 자기 상태만 볼 수 있다.
너의 플레이 성향은 "${seat.persona}"이다: ${PERSONAS[seat.persona ?? ''] ?? ''}
성향을 지키면서도 마지막 생존자가 되기 위해 최선의 판단을 하라.`;
}

function viewText(cfg: Config, state: State, seat: Seat, includeRules: boolean): string {
  const { game } = state;
  const phase = state.phase as Exclude<Phase, 'done'>;
  const head = includeRules ? `${rulesText(cfg)}\n\n${identityText(seat)}\n\n` : '';
  const submit = `${CLI} submit --dir ${arg('dir')} --game ${cfg.game} --seat ${seat.index + 1} --turn ${game.turn} --phase ${phase} <<'JSON'\n{ ... }\nJSON`;
  return `${head}${game.view(seat)}\n\n==================================================\n[지금 할 일: Turn ${game.turn} / ${phase}]\n${PHASE_GUIDE[phase]}\n\n제출 명령:\n${submit}`;
}

// 더 이상 행동할 수 없이 탈락한 자리
function isOut(state: State, seat: Seat): boolean {
  return seat.deathTurn !== undefined && !state.game.canAct(seat);
}

// 이번 단계가 시작된 시각 (마지막으로 쓴 결정 파일 또는 설정 파일)
function phaseStartedAt(dir: string): number {
  const files = readdirSync(join(dir, 'decisions')).map(f => join(dir, 'decisions', f));
  return Math.max(statSync(join(dir, 'config.json')).mtimeMs, ...files.map(f => statSync(f).mtimeMs));
}

function fillMissing(dir: string, state: State): number[] {
  for (const s of state.pending) writeFileSync(subFile(dir, state.game.turn, state.phase, s.index + 1), 'null');
  return state.pending.map(s => s.index + 1);
}

function sanitize(phase: Phase, raw: any): unknown {
  if (raw === null) return null;
  if (typeof raw !== 'object') throw new Error('JSON 객체가 필요합니다');
  if (phase === 'chat') return { message: String(raw.message ?? '').slice(0, 200) };
  if (phase === 'early') {
    if (!['heal', 'replace'].includes(raw.choice)) throw new Error('choice는 heal 또는 replace');
    if (raw.choice === 'replace' && !['risingAshes', 'annihilation', 'playingDead'].includes(raw.ability)) throw new Error('replace일 때 ability가 필요합니다');
    return { choice: raw.choice, ability: raw.ability, reason: String(raw.reason ?? '') };
  }
  const action = String(raw.action ?? '').toUpperCase();
  if (!['ATTACK', 'DEFEND', 'EVADE', 'PASS'].includes(action)) throw new Error('action은 ATTACK / DEFEND / EVADE / PASS');
  const decision: ActDecision = {
    action: action as ActDecision['action'],
    use_ability: !!raw.use_ability,
    reason: String(raw.reason ?? ''),
    memo: raw.memo === undefined ? undefined : String(raw.memo).slice(0, 400)
  };
  if (action === 'ATTACK') {
    if (!Number.isInteger(Number(raw.target))) throw new Error('ATTACK에는 target 번호가 필요합니다');
    decision.target = Number(raw.target);
  }
  if (Array.isArray(raw.ability_targets)) decision.ability_targets = raw.ability_targets.map(Number).filter(Number.isInteger);
  if (raw.ability_input) decision.ability_input = String(raw.ability_input);
  return decision;
}

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

async function main() {
  const command = process.argv[2];
  console.log = () => {};
  console.warn = () => {};
  const out = (text: string) => process.stdout.write(text.endsWith('\n') ? text : text + '\n');
  const dir = gameDir();

  if (command === 'init') {
    if (existsSync(join(dir, 'config.json')) && !process.argv.includes('--force')) throw new Error(`${dir}에 이미 게임이 있습니다 (--force로 덮어쓰기)`);
    const variants = arg('variants', 'log_blocked_reveal').split(',').filter(Boolean);
    for (const v of variants) if (!VARIANTS[v]) throw new Error(`알 수 없는 변형: ${v}`);
    const players = Number(arg('players', '10'));
    const names = Object.keys(PERSONAS);
    const cfg: Config = {
      game: Number(arg('game')), players, maxTurns: Number(arg('max-turns', '30')), variants,
      model: arg('model', 'opus'),
      personas: Array.from({ length: players }, (_, i) => names[i % names.length])
    };
    mkdirSync(join(dir, 'decisions'), { recursive: true });
    writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg, null, 2));
    const state = await replay(dir);
    out(JSON.stringify({ ...status(state), seats: state.game.seats.map(s => ({ seat: s.index + 1, nickname: s.nickname, persona: s.persona, ability: s.ability })) }));
    return;
  }

  const cfg = loadConfig(dir);
  const state = await replay(dir);

  if (command === 'view') {
    const seatNo = Number(arg('seat'));
    const seat = state.game.seats[seatNo - 1];
    if (!seat) throw new Error(`자리 ${seatNo} 없음`);
    if (state.phase === 'done') return out(`게임이 끝났다. 우승: ${state.game.result().winner ?? '없음'}`);
    if (!state.expected.includes(seat)) return out(`지금(Turn ${state.game.turn} / ${state.phase})은 너의 차례가 아니다. 제출할 것이 없다.`);
    if (!state.pending.includes(seat)) return out(`Turn ${state.game.turn} / ${state.phase} 결정을 이미 제출했다.`);
    return out(viewText(cfg, state, seat, !process.argv.includes('--brief')));
  }

  if (command === 'submit') {
    const seatNo = Number(arg('seat'));
    const turn = Number(arg('turn'));
    const phase = arg('phase') as Phase;
    const seat = state.game.seats[seatNo - 1];
    if (!seat) throw new Error(`자리 ${seatNo} 없음`);
    if (state.phase !== phase || state.game.turn !== turn) throw new Error(`지금은 Turn ${state.game.turn} / ${state.phase} 단계다 (제출: Turn ${turn} / ${phase})`);
    if (!state.pending.includes(seat)) throw new Error('이 단계에 제출할 자리가 아니거나 이미 제출했다');
    const decision = sanitize(phase, JSON.parse(readStdin()));
    writeFileSync(subFile(dir, turn, phase, seatNo), JSON.stringify(decision));
    state.game.dispose();
    return out(JSON.stringify({ submitted: true, ...status(await replay(dir)) }));
  }

  if (command === 'status') {
    if (process.argv.includes('--fill-missing') && state.phase !== 'done') {
      const filled = fillMissing(dir, state);
      state.game.dispose();
      return out(JSON.stringify({ filled, ...status(await replay(dir)) }));
    }
    return out(JSON.stringify(status(state)));
  }

  if (command === 'rules') {
    const seat = state.game.seats[Number(arg('seat')) - 1];
    if (!seat) throw new Error('자리 없음');
    const waitCmd = `cd ${process.cwd()} && ${CLI} wait --dir ${arg('dir')} --game ${cfg.game} --seat ${seat.index + 1}`;
    const howTo = `# 진행 방법 (에이전트 플레이어용)
게임이 끝날 때까지 이 순서를 반복하라:
1. 차례를 기다리며 화면을 받는다:
   ${waitCmd}
   - "WAITING"이 나오면 같은 wait 명령을 바로 다시 실행한다.
   - "GAME_OVER" 또는 "ELIMINATED"가 나오면 반복을 끝낸다.
   - 그 외에는 너의 턴 화면이다. 맨 아래 [지금 할 일]이 chat(공개 채팅), act(행동 제출), early(초반 보호 선택) 중 무엇인지 보여 준다.
2. 상황을 판단해 결정하고, 화면 맨 아래 "제출 명령"으로 JSON을 제출한다 ({ ... } 자리에 JSON). 오류가 나오면 메시지대로 고쳐 다시 제출한다.
3. 1로 돌아간다. 채팅 단계 다음에는 바로 같은 턴의 행동 단계가 온다.

공정성 규칙 (반드시 지킬 것):
- rules, wait, submit 명령만 실행한다. ${arg('dir')} 안의 파일(다른 플레이어의 결정이 들어 있음), 게임 엔진 소스, 다른 어떤 파일도 읽거나 검색하지 않는다. 웹 검색도 하지 않는다.
- 판단은 화면에 보이는 정보, 지난 턴들에서 네가 본 것, 너의 메모만으로 한다.
- 매 결정은 성향과 승리를 생각해 스스로 내린다. 오래 고민하지 마라. 다른 플레이어들이 너의 제출을 기다린다.

게임이 끝나면 결과를 한 줄로만 답하라 (예: "게임 ${cfg.game} 자리 ${seat.index + 1}: 12턴 탈락" 또는 "... 우승").`;
    return out(`${rulesText(cfg)}\n\n${identityText(seat)}\n\n${howTo}`);
  }

  // 내 차례가 올 때까지 기다렸다가 화면을 보여 줌 (최대 --timeout초, 기본 100초)
  // 한 단계가 --stall분(기본 15분) 넘게 멈춰 있으면 제출하지 않은 자리를 무응답으로 처리하고 진행한다.
  if (command === 'wait') {
    const seat = state.game.seats[Number(arg('seat')) - 1];
    if (!seat) throw new Error('자리 없음');
    const deadline = Date.now() + Number(arg('timeout', '100')) * 1000;
    const stallMs = Number(arg('stall', '15')) * 60_000;
    let current = state;
    for (;;) {
      const me = current.game.seats[seat.index];
      if (current.phase === 'done') {
        const result = current.game.result();
        const mine = result.players[seat.index];
        return out(`GAME_OVER 게임이 끝났다. 우승: ${result.winner ?? '없음'}. 너의 순위 점수: ${mine.rank.toFixed(2)} (1 = 우승). 이제 종료하라.`);
      }
      if (isOut(current, me) && !current.expected.includes(me)) {
        return out(`ELIMINATED 너는 Turn ${me.deathTurn}에 탈락했다. 더 할 일이 없다. 이제 종료하라.`);
      }
      if (current.pending.includes(me)) return out(viewText(cfg, current, me, process.argv.includes('--rules')));
      if (Date.now() - phaseStartedAt(dir) > stallMs) fillMissing(dir, current);
      if (Date.now() > deadline) return out(`WAITING 아직 다른 플레이어를 기다리는 중이다 (Turn ${current.game.turn} / ${current.phase}). 같은 wait 명령을 다시 실행하라.`);
      current.game.dispose();
      await new Promise(resolve => setTimeout(resolve, 3000));
      current = await replay(dir);
    }
  }

  if (command === 'report') {
    const result = state.game.result();
    writeFileSync(join(dir, `game-${cfg.game}.json`), JSON.stringify({ ...result, config: cfg, finished: state.phase === 'done' }, null, 2));
    writeFileSync(join(dir, `game-${cfg.game}.md`), markdown(result));
    return out(JSON.stringify(status(state)));
  }

  throw new Error(`알 수 없는 명령: ${command}`);
}

(globalThis as any).window = (globalThis as any).window ?? {};
main().catch(error => { process.stderr.write(`오류: ${error?.message ?? error}\n`); process.exit(1); });
