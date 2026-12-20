import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import Bots from './Bots';

function screen(path: string) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/bots/*" element={<Bots />} />
      </Routes>
    </MemoryRouter>,
  );
}

it('从列表到编辑器一直使用同一机器人路径，切换标签不会叠加子路径', () => {
  expect(screen('/bots')).toContain('href="/bots/baseline"');
  const editor = screen('/bots/baseline/profiles/steady?from=play');
  expect(editor).toContain('value="稳健运营"');
  expect(editor).toContain('href="/bots/baseline/versions"');
  expect(editor).toContain('href="/bots/baseline/debug"');
  expect(editor).toContain('仅本地策略');
});

it('版本可以带入方案编辑页，保存前保留原值', () => {
  expect(screen('/bots/rush/versions')).toContain('href="/bots/rush/profiles/default?version=v0.9.0"');
  expect(screen('/bots/rush/profiles/default?version=v0.9.0')).toContain('selected="">v0.9.0');
  expect(screen('/bots/rush/profiles/default')).toContain('selected="">v1.0.0');
});
