import { Suspense, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Layers,
  Link2,
  Maximize2,
  Minimize2,
  RotateCcw,
} from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { catalog, useStudio } from './store';
import type { Choice } from './route';

function Picker({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: readonly Choice[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="relative flex items-center rounded-md bg-muted text-[13px]">
      <select
        className="h-9 w-full appearance-none rounded-md bg-transparent pr-8 pl-3 font-medium"
        aria-label={label}
        value={value}
        onChange={event => onChange(event.target.value)}
      >
        {choices.map(item => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 size-3.5 text-muted-foreground" />
    </label>
  );
}

function CopyLink() {
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(''), 2400);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(location.href);
      setFeedback('链接已复制');
    } catch {
      setFeedback('请复制浏览器地址栏中的链接');
    }
  }

  return (
    <div className="relative">
      <Button variant="ghost" size="icon" onClick={copy} title="复制链接" aria-label="复制链接">
        {feedback === '链接已复制' ? <Check /> : <Link2 />}
      </Button>
      <span
        role="status"
        className="absolute top-11 right-0 z-10 w-max rounded-md bg-foreground px-3 py-2 text-sm text-background empty:hidden"
      >
        {feedback}
      </span>
    </div>
  );
}

export default function Studio() {
  const { route, revision, focused, navigate, reset, focus } = useStudio();
  const current = catalog.find(entry => entry.id === route.prototype)!;
  const { Preview, versions, scenes } = current;

  useEffect(() => {
    document.title = `${current.label} · ${scenes.find(item => item.id === route.scene)?.label} | RA3 Agent 原型库`;
  }, [current, scenes, route.scene]);

  useEffect(() => {
    if (!focused) return;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') focus(false);
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [focus, focused]);

  return (
    <>
      {focused ? (
        <Button
          className="fixed right-3 bottom-3 z-10 bg-background"
          variant="outline"
          size="icon"
          onClick={() => focus(false)}
          title="显示工具栏 (Esc)"
          aria-label="显示工具栏"
        >
          <Minimize2 />
        </Button>
      ) : (
        <header className="studio-bar" aria-label="原型工具栏">
          <div className="flex items-center gap-2.5 whitespace-nowrap">
            <Link to="/play" title="返回工作台" aria-label="返回工作台" className="p-1 hover:text-primary">
              <ArrowLeft className="size-4" />
            </Link>
            <Layers aria-hidden className="size-5 text-primary" />
            <strong className="text-[15px] font-semibold">
              <span className="hidden lg:inline">RA3 Agent </span>原型库
            </strong>
            <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
            {catalog.length > 1 ? (
              <Picker
                label="原型"
                choices={catalog}
                value={route.prototype}
                onChange={prototype => navigate({ prototype })}
              />
            ) : (
              <span className="text-sm">{current.label}</span>
            )}
          </div>

          <div className="studio-options">
            {versions.length > 3 ? (
              <Picker
                label="方案"
                choices={versions}
                value={route.version}
                onChange={version => navigate({ version })}
              />
            ) : (
              versions.length > 1 && (
                <div
                  role="group"
                  aria-label="方案"
                  className="flex items-center gap-0.5 rounded-lg border border-border p-0.5"
                >
                  {versions.map(version => (
                    <Button
                      key={version.id}
                      size="sm"
                      variant="ghost"
                      aria-pressed={version.id === route.version}
                      className="h-8 px-2.5 aria-pressed:bg-[var(--selected)] aria-pressed:text-primary"
                      onClick={() => navigate({ version: version.id })}
                    >
                      {version.label}
                    </Button>
                  ))}
                </div>
              )
            )}
            <div className="flex items-center gap-2">
              <span className="hidden text-[13px] text-muted-foreground sm:inline">场景</span>
              <Picker label="场景" choices={scenes} value={route.scene} onChange={scene => navigate({ scene })} />
            </div>
          </div>

          <div className="flex justify-end gap-1">
            <Button variant="ghost" size="icon" onClick={reset} title="重置原型" aria-label="重置原型">
              <RotateCcw />
            </Button>
            <CopyLink />
            <Button variant="ghost" size="icon" onClick={() => focus(true)} title="隐藏工具栏" aria-label="隐藏工具栏">
              <Maximize2 />
            </Button>
          </div>
        </header>
      )}
      <main>
        <Suspense
          fallback={
            <p className="p-10 text-center text-muted-foreground" role="status">
              正在载入原型…
            </p>
          }
        >
          <Preview
            key={current.id + ':' + revision}
            version={route.version}
            scene={route.scene}
            params={route.params}
            change={navigate}
          />
        </Suspense>
      </main>
    </>
  );
}
