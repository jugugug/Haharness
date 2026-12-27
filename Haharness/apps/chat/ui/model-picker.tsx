import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Lightbulb } from 'lucide-react';
import type { DeepSeekModelId, ModelOption, ReasoningEffort } from '../src/desktop/protocol.js';

export const effortOrder: readonly ReasoningEffort[] = ['off', 'low', 'high', 'max'];

export const effortFullLabels: Record<ReasoningEffort, string> = {
  off: '关闭',
  low: '低',
  high: '高',
  max: '最高',
};

const effortTriggerLabels: Record<ReasoningEffort, string> = {
  off: '思考关',
  low: '思考低',
  high: '思考高',
  max: '思考最高',
};

const effortCompactLabels: Record<ReasoningEffort, string> = {
  off: '关',
  low: '低',
  high: '高',
  max: '最高',
};

function effortRangeSummary(efforts: readonly ReasoningEffort[]): string {
  const active = efforts.filter((e) => e !== 'off');
  if (!active.length) return '仅关闭思考';
  return '思考：' + active.map((e) => effortFullLabels[e]).join(' / ');
}

export function ModelEffortPicker({
  model,
  effort,
  modelOptions,
  disabled = false,
  compact = false,
  ariaLabel = '模型与思考设置',
  title,
  onChangeModel,
  onChangeEffort,
}: {
  model: DeepSeekModelId;
  effort: ReasoningEffort;
  modelOptions: readonly ModelOption[];
  disabled?: boolean | undefined;
  compact?: boolean | undefined;
  ariaLabel?: string | undefined;
  title?: string | undefined;
  onChangeModel: (model: DeepSeekModelId) => void;
  onChangeEffort: (effort: ReasoningEffort) => void;
}) {
  const [open, setOpen] = useState(false);
  const [modelsExpanded, setModelsExpanded] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number }>({
    left: 8,
    bottom: 56,
    width: 268,
    maxHeight: 360,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const currentOption = modelOptions.find((m) => m.id === model) ?? modelOptions[0];
  const supportedEfforts = currentOption?.efforts ?? effortOrder;
  const modelUnavailable = !!currentOption && !currentOption.available;
  const effortUnsupported = !!currentOption && currentOption.available && !supportedEfforts.includes(effort);
  const thinkingActive = effort !== 'off';
  const hasIssue = modelUnavailable || effortUnsupported;

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
      setModelsExpanded(false);
    }
  }, [disabled, open]);

  function computePosition() {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const margin = 8;
    const gap = 6;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(280, Math.max(180, vw - margin * 2));
    const left = Math.max(margin, Math.min(vw - width - margin, Math.round(rect.right - width)));

    const spaceAbove = Math.max(0, Math.floor(rect.top - gap - margin));
    const spaceBelow = Math.max(0, Math.floor(vh - rect.bottom - gap - margin));
    const maxViewportHeight = Math.max(120, vh - margin * 2);

    const popEl = popoverRef.current;
    const borderY = popEl ? Math.max(0, popEl.offsetHeight - popEl.clientHeight) : 2;
    const naturalHeight = popEl
      ? Math.ceil(popEl.scrollHeight + borderY)
      : (modelsExpanded ? 320 : 210);

    let next: { left: number; top?: number; bottom?: number; width: number; maxHeight: number };
    if (spaceAbove >= naturalHeight) {
      next = { left, bottom: Math.max(margin, Math.ceil(vh - rect.top + gap)), width, maxHeight: spaceAbove };
    } else if (spaceBelow >= naturalHeight) {
      next = { left, top: Math.max(margin, Math.floor(rect.bottom + gap)), width, maxHeight: spaceBelow };
    } else if (Math.max(spaceAbove, spaceBelow) >= 160) {
      if (spaceAbove >= spaceBelow) {
        next = { left, bottom: Math.max(margin, Math.ceil(vh - rect.top + gap)), width, maxHeight: spaceAbove };
      } else {
        next = { left, top: Math.max(margin, Math.floor(rect.bottom + gap)), width, maxHeight: spaceBelow };
      }
    } else {
      next = { left, top: margin, width, maxHeight: maxViewportHeight };
    }

    setPos((prev) => (
      prev.left === next.left &&
      prev.width === next.width &&
      prev.maxHeight === next.maxHeight &&
      prev.top === next.top &&
      prev.bottom === next.bottom
        ? prev
        : next
    ));
  }

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [open, modelsExpanded, modelOptions.length, effortUnsupported]);

  useEffect(() => {
    if (!open || !modelsExpanded) return;
    requestAnimationFrame(() => {
      const pop = popoverRef.current;
      if (pop && pop.scrollHeight > pop.clientHeight) {
        pop.scrollTop = pop.scrollHeight;
      }
    });
  }, [open, modelsExpanded]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const target = popoverRef.current?.querySelector<HTMLButtonElement>('.mp-stop.selected:not(:disabled)')
        ?? popoverRef.current?.querySelector<HTMLButtonElement>('.mp-stop:not(:disabled)');
      target?.focus({ preventScroll: true });
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setModelsExpanded(false);
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && (popoverRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (modelsExpanded) {
          setModelsExpanded(false);
        } else {
          close();
          triggerRef.current?.focus();
        }
      }
    };
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      close();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, modelsExpanded]);

  function toggle() {
    if (disabled) return;
    if (open) {
      setOpen(false);
      setModelsExpanded(false);
      return;
    }
    computePosition();
    setModelsExpanded(false);
    setOpen(true);
  }

  function selectEffort(next: ReasoningEffort, moveFocus = false) {
    onChangeEffort(next);
    if (moveFocus) {
      requestAnimationFrame(() => {
        popoverRef.current?.querySelector<HTMLButtonElement>(`.mp-stop[data-effort="${next}"]:not(:disabled)`)?.focus({ preventScroll: true });
      });
    }
  }

  function stepEffort(delta: number) {
    const valid = effortOrder.filter((e) => supportedEfforts.includes(e));
    if (!valid.length) return;
    const idx = valid.indexOf(effort);
    if (idx < 0) {
      selectEffort(delta > 0 ? valid[valid.length - 1]! : valid[0]!, true);
      return;
    }
    const nextIdx = Math.max(0, Math.min(valid.length - 1, idx + delta));
    selectEffort(valid[nextIdx]!, true);
  }

  function handleSliderKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      stepEffort(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      stepEffort(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      const first = effortOrder.find((item) => supportedEfforts.includes(item));
      if (first) selectEffort(first, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = [...effortOrder].reverse().find((item) => supportedEfforts.includes(item));
      if (last) selectEffort(last, true);
    }
  }

  const activeIdx = Math.max(0, effortOrder.indexOf(effort));
  const fillPercent = (activeIdx / (effortOrder.length - 1)) * 100;
  const fullLabel = currentOption?.label ?? (model === 'deepseek-v4-pro' ? 'DeepSeek Pro' : 'DeepSeek Flash');
  const shortLabel = currentOption?.shortLabel ?? (model === 'deepseek-v4-pro' ? 'Pro' : 'Flash');
  const triggerEffort = compact ? effortCompactLabels[effort] : effortTriggerLabels[effort];

  return <>
    <button
      ref={triggerRef}
      type="button"
      className={
        'model-picker-trigger' +
        (thinkingActive ? ' active' : '') +
        (hasIssue ? ' warn' : '') +
        (compact ? ' compact' : '')
      }
      data-model={model}
      data-effort={effort}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      title={title ?? `${fullLabel} · 思考${effortFullLabels[effort]}`}
      onClick={toggle}
    >
      <span className="mp-trigger-model">{compact ? shortLabel : fullLabel}</span>
      <span className="mp-trigger-sep" aria-hidden="true">·</span>
      <span className={'mp-trigger-effort' + (thinkingActive ? ' on' : '') + (effortUnsupported ? ' warn' : '')}>
        {thinkingActive && <Lightbulb className="mp-trigger-bulb" aria-hidden="true"/>}
        {triggerEffort}
      </span>
      <ChevronDown className={'mp-trigger-chevron' + (open ? ' open' : '')} aria-hidden="true"/>
    </button>

    {open && createPortal(
      <div
        ref={popoverRef}
        className="model-popover"
        role="dialog"
        aria-label={ariaLabel}
        style={{
          left: pos.left,
          width: pos.width,
          maxHeight: pos.maxHeight,
          ...(pos.top !== undefined ? { top: pos.top } : { bottom: pos.bottom }),
        }}
      >
        <div className="mp-effort-section">
          <div className="mp-effort-head">
            <span className="mp-section-label">思考强度</span>
            <div className="mp-effort-current">
              <strong className={'mp-effort-value' + (thinkingActive ? ' on' : '') + (effortUnsupported ? ' warn' : '')}>
                {effortFullLabels[effort]}
              </strong>
              {effortUnsupported && <span className="mp-badge-warn">不支持</span>}
            </div>
          </div>

          <div
            className="mp-slider"
            role="radiogroup"
            aria-label="思考强度"
            onKeyDown={handleSliderKeyDown}
          >
            <div className="mp-track" aria-hidden="true">
              <div
                className={'mp-track-fill' + (effortUnsupported ? ' warn' : '')}
                style={{ width: `${fillPercent}%` }}
              />
            </div>
            <div className="mp-stops">
              {effortOrder.map((level, idx) => {
                const supported = supportedEfforts.includes(level);
                const selected = effort === level;
                const filled = idx <= activeIdx && supported;
                const isTabStop = (selected && supported) || (effortUnsupported && level === supportedEfforts[0]);
                return (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    data-effort={level}
                    tabIndex={supported ? (isTabStop ? 0 : -1) : -1}
                    className={
                      'mp-stop' +
                      (selected ? ' selected' : '') +
                      (filled ? ' filled' : '') +
                      (!supported ? ' unsupported' : '') +
                      (selected && !supported ? ' warn' : '')
                    }
                    aria-checked={selected}
                    aria-label={effortFullLabels[level]}
                    disabled={!supported}
                    title={supported ? `思考强度：${effortFullLabels[level]}` : `当前模型不支持「${effortFullLabels[level]}」`}
                    onClick={() => {
                      if (!supported) return;
                      selectEffort(level, true);
                    }}
                  >
                    <span className="mp-dot" aria-hidden="true"/>
                    <span className="mp-stop-label">{effortFullLabels[level]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <small className={'mp-hint' + (effortUnsupported ? ' warn' : '')}>
            {effortUnsupported
              ? `当前模型仅支持：${supportedEfforts.map((e) => effortFullLabels[e]).join(' / ')}，请调整档位或切换模型。`
              : supportedEfforts.length <= 1
                ? '当前模型暂不支持开启深度思考。'
                : '关闭即不思考 · 高档位增加耗时，不授予联网。'}
          </small>
        </div>

        <div className="mp-divider" aria-hidden="true"/>

        <div className="mp-model-section">
          <button
            type="button"
            className={'mp-model-row' + (modelsExpanded ? ' expanded' : '') + (modelUnavailable ? ' warn' : '')}
            aria-expanded={modelsExpanded}
            aria-label="切换模型"
            onClick={() => setModelsExpanded((v) => !v)}
          >
            <div className="mp-model-row-main">
              <span className="mp-section-label">模型</span>
              <strong className="mp-model-name">
                {fullLabel}
                {modelUnavailable && <span className="mp-badge-warn">不可用</span>}
              </strong>
            </div>
            <span className="mp-model-switch-hint">
              {currentOption?.supportsImage ? '图文' : '文本'}
              <ChevronDown className={'mp-row-chevron' + (modelsExpanded ? ' open' : '')} aria-hidden="true"/>
            </span>
          </button>

          {modelsExpanded && (
            <div className="mp-model-list" role="listbox" aria-label="选择模型">
              {modelOptions.map((opt) => {
                const selected = opt.id === model;
                const capSummary = !opt.available
                  ? '当前账户不可用'
                  : `${opt.supportsImage ? '支持识图' : '纯文本 · 长上下文'} · ${effortRangeSummary(opt.efforts)}`;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={'mp-model-option' + (selected ? ' selected' : '') + (!opt.available ? ' unavailable' : '')}
                    onClick={() => {
                      onChangeModel(opt.id);
                      setModelsExpanded(false);
                    }}
                  >
                    <div className="mp-option-text">
                      <strong>{opt.label}{!opt.available ? '（不可用）' : ''}</strong>
                      <small>{capSummary}</small>
                    </div>
                    {selected && <Check className="mp-option-check" aria-hidden="true"/>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>,
      document.body,
    )}
  </>;
}
