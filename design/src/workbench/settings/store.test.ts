import { expect, it } from 'vitest';
import { modelError, presets } from './store';

const local = { id: 'sample', name: '本地模型', model: 'demo-model', ...presets.本地服务 };

it('同名模型可编辑，不可重复添加', () => {
  expect(modelError(local, [local])).toBe('');
  expect(modelError({ ...local, id: '', name: ' 本地模型 ' }, [local])).toContain('名称已存在');
  expect(modelError({ ...local, model: ' ' }, [])).toContain('模型 ID');
});

it.each(['invalid', 'file:///test', 'https://user:demo@example.com', 'https://example.com?key=demo'])(
  '拒绝不适合保存在原型里的接口地址 %s',
  endpoint => expect(modelError({ ...local, endpoint }, [])).not.toBe(''),
);
