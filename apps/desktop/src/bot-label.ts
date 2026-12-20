import type { LocalBot } from './bot-api';

export function botLabel(bot: LocalBot) {
  const name = bot.metadata ? `${bot.metadata.name} v${bot.metadata.version}` : bot.name;
  return bot.versionLabel ? `${name} · ${bot.versionLabel}` : name;
}
