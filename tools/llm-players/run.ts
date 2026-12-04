// Claude API 가상 플레이어 대전
// 실행: ANTHROPIC_API_KEY=... npm run llm-sim -- --games 1 --players 10 --models mix --out llm-results
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { mulberry32 } from '../balance/simulate';
import { buildRulesPrompt, buildIdentityPrompt } from './prompt';
import { LlmClient, Semaphore, MODELS, ModelKey, ActDecision, EarlyProtectionDecision } from './agent';
import { LlmGame, NICKNAMES, Seat, markdown } from './game';

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

async function playLlmGame(gameIndex: number, playerCount: number, modelMode: string, maxTurns: number, client: LlmClient, rules: string, onTurn?: (partial: unknown) => void) {
  const models = Array.from({ length: playerCount }, (_, i) => modelMode === 'mix' ? (i % 2 === 0 ? 'sonnet' : 'haiku') : modelMode);
  const game = new LlmGame({ gameIndex, playerCount, maxTurns, models, shuffleModels: modelMode === 'mix' });
  const identity = (s: Seat) => buildIdentityPrompt(s.nickname, s.player.id, s.player.ability);
  const model = (s: Seat) => MODELS[s.model as ModelKey];

  while (!client.exhausted && game.startTurn()) {
    const turn = game.turn;
    const acting = game.acting();
    const talking = game.talking();

    // 1. 공개 채팅 (동시에)
    const said = await Promise.all(talking.map(s =>
      client.callTool<{ message: string }>(model(s), rules, identity(s),
        `${game.view(s)}\n\n지금은 행동 제출 전 공개 채팅 시간이다. 할 말을 say 도구로 하라.`, 'say', 1500)));
    talking.forEach((s, i) => game.say(s, said[i]?.message));

    // 2. 행동 제출 (동시에, 이번 턴 채팅을 본 뒤)
    const decisions = await Promise.all(acting.map(s =>
      client.callTool<ActDecision>(model(s), rules, identity(s),
        `${game.view(s)}\n\n이제 act 도구로 이번 턴 행동을 제출하라.`, 'act', 4000)));

    // 3~4. 처리
    const candidates = await game.resolve(acting.map((seat, i) => ({ seat, decision: decisions[i] })));

    // 5. 초반 보호 선택
    for (const s of candidates) {
      const d = await client.callTool<EarlyProtectionDecision>(model(s), rules, identity(s),
        `${game.view(s)}\n\n초반 보호 조건을 만족했다. early_protection 도구로 선택지를 골라라.`, 'early_protection', 1500);
      game.earlyProtection(s, d);
    }

    process.stdout.write(`  game ${gameIndex} turn ${turn}: alive ${game.alive().length}, spent $${client.spent.toFixed(2)}\n`);
    onTurn?.({ game: gameIndex, turns: turn, partial: true, record: game.turns });
  }

  const result = game.result(client.exhausted);
  game.dispose();
  return result;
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
