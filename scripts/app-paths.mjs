import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, resolve } from 'node:path';

function absolute(value) {
  // A single leading slash on Windows is relative to the current drive.
  return (
    typeof value === 'string' && isAbsolute(value) && (process.platform !== 'win32' || parse(value).root.length > 1)
  );
}

// Keep these paths independent of the executable, package name and working directory.
export function agentHome(override = process.env.RA3_AGENT_HOME) {
  if (!override) return join(homedir(), '.ra3-agent');
  if (!absolute(override)) throw new Error('RA3_AGENT_HOME 需要绝对路径。');
  return resolve(override);
}

export function appPaths(root = agentHome()) {
  const config = join(root, 'config');
  const history = join(root, 'history');
  const settings = join(config, 'settings.json');
  let preferences = {};
  try {
    preferences = JSON.parse(readFileSync(settings, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('无法读取 ' + settings);
  }
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) {
    throw new Error('请检查 ' + settings);
  }
  function directory(name) {
    const value = preferences[name + 'Directory'];
    if (value === undefined) return join(root, name);
    if (!absolute(value)) {
      throw new Error(settings + ' 中的 ' + name + 'Directory 需要绝对路径。');
    }
    return resolve(value);
  }
  return {
    root,
    config,
    settings,
    robots: join(config, 'robots.json'),
    advisor: join(config, 'advisor.json'),
    history,
    matches: join(history, 'matches.json'),
    bots: directory('bots'),
    recordings: directory('recordings'),
    reports: directory('reports'),
    diagnostics: join(root, 'diagnostics'),
    logs: join(root, 'logs'),
    cache: join(root, 'cache'),
  };
}
