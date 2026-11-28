import type { Feed, Snapshot, Status } from '../feed';

function element<T extends HTMLElement>(id: string): T {
  const target = document.getElementById(id);
  if (!target) throw new Error(`Missing element #${id}`);
  return target as T;
}

const connection = element('connection');
const sourceLabel = element('source-label');
const phase = element('phase');
const credits = element('credits');
const unitCount = element('unit-count');
const build = element('build');
const sampleInfo = element('sample-info');
const notice = element('notice');
const unitsTable = element<HTMLTableElement>('units-table');
const unitsBody = element<HTMLTableSectionElement>('units-body');
const unitLimit = element('unit-limit');

const phases: Record<Status['gamePhase'], string> = {
  waiting_for_game: '等待游戏',
  unknown: '未识别',
  menu: '游戏菜单',
  loading: '载入中',
  in_match: '对局中',
};
const counts = new Intl.NumberFormat('zh-CN');
const coordinate = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });
const sampleTime = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false });

function render(feed: Feed): void {
  connection.dataset.state = feed.connection;
  connection.textContent = {
    connecting: '正在连接',
    disconnected: '启动器未连接',
    connected: '启动器已连接',
  }[feed.connection];

  const status = feed.connection === 'connected' ? feed.status : null;
  const snapshot = feed.connection === 'connected' ? feed.snapshot : null;
  sourceLabel.hidden = !status;
  sourceLabel.textContent = status?.source === 'demo' ? '演示数据' : '原生检测';
  phase.textContent = status ? phases[status.gamePhase] : '—';
  build.textContent = status?.gameBuild ?? '—';
  const currentCredits = snapshot?.player.credits ?? status?.localPlayerCredits;
  credits.textContent = currentCredits === undefined ? '—' : counts.format(currentCredits);
  unitCount.textContent = snapshot ? counts.format(snapshot.unitCount) : '—';
  renderSnapshot(snapshot, waitingMessage(feed));
}

function waitingMessage(feed: Feed): string {
  if (feed.connection === 'connecting') return '正在连接本地启动器…';
  if (feed.connection === 'disconnected') return '请启动 RA3 Agent Launcher。连接建立后会自动更新。';
  if (feed.status.buildSupport === 'unsupported') return '当前游戏构建暂未适配。';
  if (feed.status.gamePhase === 'waiting_for_game') return '等待 Windows 上的红色警戒 3 游戏进程。';
  if (feed.status.source === 'native' && feed.status.gamePhase === 'unknown') {
    return '已检测到游戏进程，当前对局状态待确认。';
  }
  if (feed.status.gamePhase === 'in_match') {
    if (feed.snapshotReason === 'capture_unavailable') {
      return feed.status.localPlayerCredits === undefined
        ? '实时资金和单位数据尚不可用。'
        : '单位数据尚不可用。';
    }
    return feed.snapshotReason === 'temporarily_unavailable' ? '暂时无法取得当前快照。' : '正在等待当前对局的第一份快照。';
  }
  return '进入对局后会显示己方资金和单位。';
}

let previousSample = '';
function renderSnapshot(snapshot: Snapshot | null, waiting: string): void {
  const hasRows = Boolean(snapshot?.units.length);
  notice.hidden = hasRows;
  notice.textContent = snapshot
    ? (snapshot.unitCount > 0 ? '这一份快照暂时没有可显示的单位坐标。' : '当前没有己方单位。')
    : waiting;
  unitsTable.hidden = !hasRows;
  sampleInfo.textContent = snapshot
    ? `${snapshot.freshness === 'stale' ? '快照已过期 · ' : '更新于 '}${sampleTime.format(new Date(snapshot.capturedAt))}`
    : '';
  sampleInfo.dataset.stale = String(snapshot?.freshness === 'stale');
  unitLimit.hidden = !(snapshot && hasRows && snapshot.unitCount > snapshot.units.length);
  unitLimit.textContent = snapshot ? `已显示 ${snapshot.units.length} / ${snapshot.unitCount} 个单位` : '';

  const sampleKey = snapshot ? `${snapshot.matchId}:${snapshot.sequence}` : '';
  if (sampleKey === previousSample) return;
  previousSample = sampleKey;
  const rows = snapshot?.units.map((unit) => {
    const row = document.createElement('tr');
    const name = row.insertCell();
    name.textContent = unit.name === '?' ? unit.typeId : unit.name;
    name.title = unit.typeId;
    for (const value of [unit.position.x, unit.position.y, unit.position.z]) {
      row.insertCell().textContent = coordinate.format(value);
    }
    return row;
  }) ?? [];
  unitsBody.replaceChildren(...rows);
}

if (window.ra3) {
  let receivedUpdate = false;
  const unsubscribe = window.ra3.onFeedChanged((feed) => {
    receivedUpdate = true;
    render(feed);
  });
  window.addEventListener('pagehide', unsubscribe, { once: true });
  void window.ra3.getFeed().then((feed) => {
    if (!receivedUpdate) render(feed);
  }, () => render({ connection: 'disconnected' }));
}
