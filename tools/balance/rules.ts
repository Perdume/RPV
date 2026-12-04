// 규칙 변형 비교: 성향을 섞은 판을 돌려 "누가 이기는가"와 게임 흐름을 측정한다.
// 실행: npm run balance:rules -- --games 3000 --mix turtle,hawk --variants log_hidden_private
import { playGame, PROFILES, simOptions, GameRecord } from './simulate';
import { applyVariants } from './variants';
import { writeFileSync } from 'fs';

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const sd = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map(x => (x - m) ** 2)));
};

async function main() {
  const games = Number(arg('games', '2000'));
  const playerCount = Number(arg('players', '10'));
  const mix = arg('mix', 'turtle,hawk').split(',').map(name => PROFILES[name]);
  const variants = arg('variants', '').split(',').filter(Boolean);
  const label = arg('label', variants.join('+') || 'baseline');
  simOptions.policeScale = Number(arg('police-scale', '1'));
  applyVariants(variants);
  console.log = () => {};
  console.warn = () => {};

  const records: GameRecord[] = [];
  for (let g = 0; g < games; g++) records.push(await playGame(7000 + g, playerCount, mix));

  const byProfile = new Map<string, { ranks: number[]; wins: number }>();
  const byAbility = new Map<string, number[]>();
  const ret = { aa: 0, an: 0, na: 0, nn: 0 };
  for (const r of records) {
    ret.aa += r.retaliation.afterAttack[0];
    ret.an += r.retaliation.afterAttack[1];
    ret.na += r.retaliation.afterNoAttack[0];
    ret.nn += r.retaliation.afterNoAttack[1];
    for (const p of r.players) {
      const s = byProfile.get(p.profile) ?? { ranks: [], wins: 0 };
      s.ranks.push(p.rank);
      s.wins += p.won ? 1 : 0;
      byProfile.set(p.profile, s);
      byAbility.set(p.ability, [...(byAbility.get(p.ability) ?? []), p.rank]);
    }
  }
  const turns = records.map(r => r.turns).sort((a, b) => a - b);
  const result = {
    label,
    games,
    profiles: Object.fromEntries([...byProfile].map(([k, v]) => [k, { avgRank: +mean(v.ranks).toFixed(3), winRate: +(v.wins / v.ranks.length).toFixed(4) }])),
    attackedAfterAttack: +(ret.aa / ret.an).toFixed(3),
    attackedAfterNoAttack: +(ret.na / ret.nn).toFixed(3),
    avgTurns: +mean(turns).toFixed(1),
    medianTurns: turns[Math.floor(turns.length / 2)],
    firstDeath: +mean(records.map(r => r.firstDeathTurn ?? r.turns)).toFixed(1),
    drawRate: +(records.filter(r => !r.winner && !r.timedOut).length / games).toFixed(3),
    timeoutRate: +(records.filter(r => r.timedOut).length / games).toFixed(3),
    abilitySd: +sd([...byAbility.values()].map(mean)).toFixed(3)
  };
  process.stdout.write(JSON.stringify(result) + '\n');
  const out = arg('out', '');
  if (out) writeFileSync(out, JSON.stringify(result, null, 2));
}

(globalThis as any).window = (globalThis as any).window ?? {};
main().catch(error => { process.stderr.write(String(error?.stack ?? error) + '\n'); process.exit(1); });
