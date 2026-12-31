import release from '../../../../docs/v1/v0.1.3.json';

export const github = 'https://github.com/costanzo/ra3-agent';
export const source = `${github}/blob/main`;
export const tagline = '红色警戒 3 AI 对战与开发平台';

// Pin the public build. The current branch and its preview packages can be ahead of it.
export const version = release.version;
export const releasePage = `${github}/releases/tag/${version}`;
export const downloads = `${github}/releases/download/${version}`;

// Only read metadata. Template-only bots opt out of the desktop list.
const templates = Object.values(
  import.meta.glob<{ distribution?: { builtin?: boolean } }>('../../../../framework/examples/*/bot.json', {
    eager: true,
    import: 'default',
  }),
);
export const templateCount = templates.length;
export const builtinCount = templates.filter(bot => bot.distribution?.builtin !== false).length;

const base = import.meta.env.BASE_URL.replace(/\/$/, '');
export function route(path = '') {
  return `${base}/${path}`;
}
