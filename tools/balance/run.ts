// 밸런스 시뮬레이션 실행기: node build/tools/balance/run.js --games 2000 --players 10
import { playGame, PROFILES, RANDOM_POOL, GameRecord, setAbilityStyles } from './simulate';
import { writeFileSync } from 'fs';
import { applyVariants } from './variants';

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

interface Stat { games: number; wins: number; rank: number; survived: number; uses: number }

async function main() {
  const games = Number(arg('games', '1000'));
  const playerCounts = arg('players', '10').split(',').map(Number);
  const profiles = arg('profiles', 'normal').split(',');
  const out = arg('out', 'balance-results.json');
  const variants = arg('variants', '').split(',').filter(Boolean);
  applyVariants(variants);
  setAbilityStyles(process.argv.includes('--styles'));

  // 엔진/능력 로그 끄기
  console.log = () => {};
  console.warn = () => {};
  const print = (s: string) => process.stdout.write(s + '\n');

  const results: Record<string, unknown> = {};
  for (const profileName of profiles) {
    for (const playerCount of playerCounts) {
      const stats = new Map<string, Stat>();
      const specials = new Map<string, Stat>();
      let totalTurns = 0, timeouts = 0, draws = 0;
      const gameRecords: GameRecord[] = [];
      for (let g = 0; g < games; g++) {
        const record = await playGame(1000 + g, playerCount, PROFILES[profileName]);
        gameRecords.push(record);
        totalTurns += record.turns;
        if (record.timedOut) timeouts++;
        else if (!record.winner) draws++;
        for (const p of record.players) {
          const add = (map: Map<string, Stat>, key: string) => {
            const s = map.get(key) ?? { games: 0, wins: 0, rank: 0, survived: 0, uses: 0 };
            s.games++; s.wins += p.won ? 1 : 0; s.rank += p.rank; s.survived += p.survivedTurns; s.uses += p.abilityUses;
            map.set(key, s);
          };
          add(stats, p.ability);
          if (p.earlyProtection === 'replace') add(specials, p.finalAbility);
          if (p.earlyProtection !== 'none') add(specials, `__ep_${p.earlyProtection}`);
        }
      }
      const fair = 1 / playerCount;
      const rows = [...stats.entries()].map(([ability, s]) => ({
        ability,
        games: s.games,
        winRate: s.wins / s.games,
        winIndex: s.wins / s.games / fair,
        avgRank: s.rank / s.games,
        avgSurvived: s.survived / s.games,
        usesPerGame: s.uses / s.games
      })).sort((a, b) => b.avgRank - a.avgRank);
      const specialRows = [...specials.entries()].map(([ability, s]) => ({
        ability, games: s.games, winRate: s.wins / s.games, avgRank: s.rank / s.games
      }));
      const key = `${profileName}-${playerCount}`;
      results[key] = {
        games, playerCount, profile: profileName,
        avgTurns: totalTurns / games, timeoutRate: timeouts / games, drawRate: draws / games,
        rows, specialRows
      };
      print(`\n=== ${key}: ${games} games, avg ${(totalTurns / games).toFixed(1)} turns, timeout ${(100 * timeouts / games).toFixed(1)}%, draw ${(100 * draws / games).toFixed(1)}% ===`);
      print('ability               games  win%   winIdx avgRank survived uses/g');
      for (const r of rows) {
        print(`${r.ability.padEnd(21)} ${String(r.games).padStart(5)}  ${(100 * r.winRate).toFixed(1).padStart(5)}  ${r.winIndex.toFixed(2).padStart(6)}  ${r.avgRank.toFixed(3)}  ${r.avgSurvived.toFixed(1).padStart(6)}  ${r.usesPerGame.toFixed(2)}`);
      }
      for (const r of specialRows) print(`  [special] ${r.ability.padEnd(18)} ${String(r.games).padStart(5)}  win ${(100 * r.winRate).toFixed(1)}%  avgRank ${r.avgRank.toFixed(3)}`);
    }
  }
  writeFileSync(out, JSON.stringify(results, null, 2));
  void RANDOM_POOL;
}

(globalThis as any).window = (globalThis as any).window ?? {};
main().catch(error => { process.stderr.write(String(error?.stack ?? error) + '\n'); process.exit(1); });
