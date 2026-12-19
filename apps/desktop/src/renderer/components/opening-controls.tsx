import { useState, type FormEvent } from 'react';
import type { OpeningStatus } from '../../agent-api';
import { parseOpeningPlan, type OpeningPlan } from '../../opening-plan';

const axes = ['x', 'y', 'z'] as const;
const coordinate = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0, useGrouping: false });
const descriptions: Record<OpeningStatus['state'], string> = {
  idle: '',
  paused: '开局建造已暂停',
  waiting_for_snapshot: '等待完整的建筑快照',
  waiting_for_yard: '等待建造场观测',
  waiting_for_funds: '等待资金',
  waiting_for_queue: '等待建造场空闲',
  building: '建造中',
  ready_to_build: '待建造',
  ready_to_place: '待放置',
  complete: '开局建造已完成',
  manual: '建造场已交还手动控制',
  rejected: '游戏拒绝了建造或放置指令',
  unavailable: '本局暂不可自动建造',
  unknown: '建造结果未确认，请检查队列和建筑',
};

function report(status: OpeningStatus): string {
  const name = status.steps.find(step => step.kind === status.kind)?.name;
  const command = status.command;
  if (name && (command?.state === 'sending' || command?.state === 'submitted')) {
    return `${name} · ${command.action === 'place' ? '等待落地确认' : '等待建造队列确认'}`;
  }
  const description = descriptions[status.state];
  return name && !['paused', 'manual'].includes(status.state) ? `${name} · ${description}` : description;
}

export function OpeningControls({
  status,
  disabled,
  onPlan,
}: {
  status: OpeningStatus;
  disabled: boolean;
  onPlan: (plan: OpeningPlan | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const yard = selected ? status.yards.find(yard => yard.id === selected) : status.yards[0];
  if (!editing && !status.configured && !status.yards.length) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!yard || disabled || !status.canConfigure) return;
    const fields = new FormData(event.currentTarget);
    const locations = Object.fromEntries(
      status.steps.map(({ kind }) => [
        kind,
        Object.fromEntries(
          axes.map(axis => {
            const value = fields.get(`${kind}-${axis}`);
            return [axis, typeof value === 'string' && value.trim() ? Number(value) : NaN];
          }),
        ),
      ]),
    );
    const plan = parseOpeningPlan({ yardId: yard.id, locations }, status.steps);
    setInvalid(!plan);
    if (plan) onPlan(plan);
  }

  return (
    <div className="agent-opening">
      {status.configured ? (
        <div className="agent-opening-actions">
          <span
            className="agent-detail"
            role="status"
            data-error={['unknown', 'rejected', 'unavailable'].includes(status.state)}
          >
            {report(status)}
          </span>
          <button className="agent-button" type="button" disabled={disabled} onClick={() => onPlan(null)}>
            结束开局计划
          </button>
        </div>
      ) : (
        <>
          <button
            className="agent-button"
            type="button"
            aria-expanded={editing}
            disabled={!editing && (disabled || !status.canConfigure)}
            onClick={() => {
              if (!editing && !selected) setSelected(yard?.id);
              setEditing(!editing);
            }}
          >
            盟军开局
          </button>
          {editing && (
            <form
              className="agent-opening-form"
              aria-label="盟军开局坐标"
              onSubmit={submit}
              onInput={() => {
                if (invalid) setInvalid(false);
              }}
            >
              <label className="agent-opening-yard">
                建造场
                <select
                  value={yard?.id ?? ''}
                  onChange={event => {
                    setSelected(event.target.value);
                    setInvalid(false);
                  }}
                  disabled={disabled || !status.canConfigure}
                >
                  <option value="" disabled>
                    选择建造场
                  </option>
                  {status.yards.map(({ id, position }) => (
                    <option key={id} value={id}>
                      ({coordinate.format(position.x)}, {coordinate.format(position.y)})
                    </option>
                  ))}
                </select>
              </label>
              <fieldset key={selected} disabled={disabled || !status.canConfigure || !yard}>
                <legend>放置坐标</legend>
                <div className="agent-opening-coordinates">
                  <span aria-hidden="true" />
                  {axes.map(axis => (
                    <span className="agent-opening-axis" aria-hidden="true" key={axis}>
                      {axis.toUpperCase()}
                    </span>
                  ))}
                  {status.steps.map(({ kind, name }) => (
                    <div className="agent-opening-row" key={kind}>
                      <span>{name}</span>
                      {axes.map(axis => (
                        <input
                          key={axis}
                          name={`${kind}-${axis}`}
                          aria-label={`${name} ${axis.toUpperCase()}`}
                          type="number"
                          step="any"
                          min="-65536"
                          max="65536"
                          required
                          defaultValue={axis === 'z' ? yard?.position.z : undefined}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              </fieldset>
              <div className="agent-opening-actions">
                <button className="agent-button" type="submit" disabled={disabled || !status.canConfigure || !yard}>
                  启用开局计划
                </button>
                {invalid && (
                  <span className="agent-detail" role="alert" data-error="true">
                    每座建筑需要不同的平面坐标
                  </span>
                )}
                {!status.canConfigure && (
                  <span className="agent-detail" role="status">
                    等待建造场和新快照
                  </span>
                )}
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
