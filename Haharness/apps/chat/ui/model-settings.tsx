import { useEffect, useState } from 'react';
import { Check, KeyRound, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type { AccountBalanceState, AccountStatus, VerifyKeyResult } from '../src/desktop/protocol.js';

function formatTime(timestamp?: number): string {
  if (!timestamp) return '';
  return new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function BalanceDetails({ balance, balanceError }: {
  balance?: AccountBalanceState | undefined;
  balanceError?: { code: string; message: string } | undefined;
}) {
  if (balanceError) {
    return <div className="account-balance-error" role="alert">
      <strong>余额获取失败</strong>
      <span>{balanceError.message} 未将未知余额显示为零。</span>
    </div>;
  }
  if (!balance) {
    return <small>点击“刷新余额”查看当前账户额度。</small>;
  }
  return <div className="account-balance-body">
    <div className="account-balance-head">
      <span className={'account-pill ' + (balance.isAvailable ? 'ok' : 'warn')}>
        {balance.isAvailable ? '余额可用' : '余额不足（不可用）'}
      </span>
    </div>
    {!balance.balances.length ? (
      <small>服务端未返回币种余额明细。</small>
    ) : (
      <div className="balance-list">
        {balance.balances.map((item) => (
          <div className="balance-row" key={item.currency}>
            <strong>{item.currency}</strong>
            <div className="balance-metrics">
              <span>可用 <b>{item.totalBalance}</b></span>
              {item.grantedBalance !== undefined && <span>赠金 {item.grantedBalance}</span>}
              {item.toppedUpBalance !== undefined && <span>充值 {item.toppedUpBalance}</span>}
            </div>
          </div>
        ))}
      </div>
    )}
  </div>;
}

export function ModelSettings({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [status, setStatus] = useState<AccountStatus>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'verify' | 'save' | 'refresh' | 'delete' | ''>('');
  const [editing, setEditing] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [preview, setPreview] = useState<VerifyKeyResult>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [blockedTasks, setBlockedTasks] = useState(0);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    onDirtyChange?.(!!keyInput.trim());
  }, [keyInput, onDirtyChange]);

  useEffect(() => {
    let active = true;
    window.chat.accountStatus().then((next) => {
      if (!active) return;
      setStatus(next);
      setEditing(!next.savedExists);
      setLoading(false);
    }).catch(() => {
      if (!active) return;
      setFeedback({ text: '读取模型账户状态失败。', error: true });
      setLoading(false);
    });
    return () => {
      active = false;
      setKeyInput('');
      setPreview(undefined);
    };
  }, []);

  async function refreshStatus() {
    if (busy) return;
    setBusy('refresh');
    setFeedback(undefined);
    try {
      const next = await window.chat.accountRefresh();
      setStatus(next);
      if (next.refreshError) {
        setFeedback({ text: next.refreshError.message, error: true });
      }
    } catch {
      setFeedback({ text: '刷新余额失败，请检查网络连接。', error: true });
    } finally {
      setBusy('');
    }
  }

  async function verifyKey() {
    if (!keyInput.trim() || busy) return;
    setBusy('verify');
    setFeedback(undefined);
    setPreview(undefined);
    try {
      const result = await window.chat.accountVerify(keyInput);
      setPreview(result);
      if (!result.ok) {
        setFeedback({ text: result.error?.message ?? '验证失败。', error: true });
      }
    } catch {
      setFeedback({ text: '无法验证 API Key，请检查格式或网络。', error: true });
    } finally {
      setBusy('');
    }
  }

  async function saveKey() {
    if (!keyInput.trim() || busy) return;
    setBusy('save');
    setFeedback(undefined);
    try {
      const result = await window.chat.accountSave(keyInput);
      setStatus(result.status);
      if (result.ok) {
        setKeyInput('');
        setPreview(undefined);
        setEditing(false);
        setConfirmDelete(false);
        setBlockedTasks(0);
      } else {
        setFeedback({ text: result.error?.message ?? '保存失败，已保留原有配置。', error: true });
      }
    } catch {
      setFeedback({ text: '保存失败，已保留原有配置。', error: true });
    } finally {
      setBusy('');
    }
  }

  async function deleteKey(stopActive = false) {
    if (busy) return;
    setBusy('delete');
    setFeedback(undefined);
    try {
      const result = await window.chat.accountDelete(stopActive ? { stopActive: true } : undefined);
      setStatus(result.status);
      if (!result.deleted && result.blockedByActiveTasks) {
        setBlockedTasks(result.blockedByActiveTasks);
        setConfirmDelete(true);
        setFeedback({
          text: `当前有 ${result.blockedByActiveTasks} 个运行中任务，请先停止任务再删除密钥，或取消本次操作。`,
          error: true,
        });
      } else if (result.deleted) {
        setConfirmDelete(false);
        setBlockedTasks(0);
        setKeyInput('');
        setPreview(undefined);
        setEditing(true);
        setFeedback({
          text: result.status.source !== 'none'
            ? '已删除本机密钥，当前已切换为外部配置的密钥。'
            : '已删除本机密钥。',
        });
      }
    } catch {
      setFeedback({ text: '删除密钥失败，请稍后重试。', error: true });
    } finally {
      setBusy('');
    }
  }

  if (loading) return <p className="account-loading">正在读取模型配置…</p>;
  if (!status) return <p role="alert" className="account-inline-error">{feedback?.text ?? '无法读取模型配置。'}</p>;

  const activeCount = Math.max(status.activeTasks, blockedTasks);
  const showForm = editing || !status.savedExists;

  return <div className="model-settings">
    <div className="provider-head">
      <div className="provider-title">
        <KeyRound/>
        <strong>DeepSeek</strong>
      </div>
      <span className={'account-pill ' + (status.configured ? 'ok' : 'muted')}>
        {status.configured ? '已配置' : '未配置'}
      </span>
    </div>

    {feedback && (
      <p role={feedback.error ? 'alert' : 'status'}
        className={feedback.error ? 'account-inline-error' : 'account-inline-ok'}>
        {feedback.text}
      </p>
    )}

    {status.savedCorrupted && (
      <div className="account-warning" role="alert">
        <ShieldAlert/>
        <span>本机已保存的密钥无法解密，请重新输入并保存，或删除已损坏记录。</span>
      </div>
    )}

    {status.masked && (
      <div className="account-card">
        <div className="account-row">
          <span>当前密钥</span>
          <code>{status.masked}</code>
        </div>
        {status.savedExists && !showForm && (
          <div className="account-inline-actions">
            <button type="button" disabled={!!busy} onClick={() => {
              setEditing(true);
              setConfirmDelete(false);
              setFeedback(undefined);
            }}>更换密钥</button>
            <button type="button" className="danger" disabled={!!busy} onClick={async () => {
              const latest = await window.chat.accountStatus().catch(() => status);
              setStatus(latest);
              setBlockedTasks(latest.activeTasks);
              setConfirmDelete(true);
              setFeedback(undefined);
            }}><Trash2/>删除密钥</button>
          </div>
        )}
        {confirmDelete && status.savedExists && (
          <div className="confirm-memory account-confirm">
            <div>
              {status.fallbackSource !== 'none'
                ? '删除本机保存的密钥？删除后将改用外部配置的密钥。'
                : '删除本机保存的密钥？删除后需重新配置才可发送对话，本地历史不受影响。'}
              {activeCount > 0 && (
                <small className="account-warn-text">
                  当前有 {activeCount} 个运行中任务，删除密钥前需停止运行中任务。
                </small>
              )}
            </div>
            <div className="account-confirm-buttons">
              <button type="button" disabled={!!busy} onClick={() => { setConfirmDelete(false); setBlockedTasks(0); }}>取消</button>
              <button type="button" className="danger" disabled={!!busy} onClick={() => void deleteKey(activeCount > 0)}>
                {busy === 'delete' ? '删除中…' : activeCount > 0 ? '停止任务并删除' : '确认删除'}
              </button>
            </div>
          </div>
        )}
      </div>
    )}

    {status.configured && (
      <div className="account-card">
        <div className="account-section-head">
          <strong>账户余额</strong>
          <button type="button" className="account-link-btn" disabled={!!busy} onClick={() => void refreshStatus()}>
            <RefreshCw className={busy === 'refresh' ? 'spin' : ''}/>
            {busy === 'refresh' ? '刷新中…' : '刷新余额'}
          </button>
        </div>
        <BalanceDetails balance={status.balance} balanceError={status.balanceError}/>
        {status.checkedAt && <small className="account-checked">最近更新：{formatTime(status.checkedAt)}</small>}
      </div>
    )}

    {showForm && (
      <div className="account-card">
        <div className="account-form">
          {!status.encryptionAvailable && (
            <div className="account-warning" role="alert">
              <ShieldAlert/>
              <span>当前环境不支持系统安全存储，无法在本机加密保存密钥。</span>
            </div>
          )}
          <label>
            DeepSeek API Key
            <small>验证仅检查密钥与余额，保存后不回显明文。</small>
            <input
              type="password"
              aria-label="DeepSeek API Key"
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-..."
              value={keyInput}
              disabled={!!busy}
              onChange={(e) => {
                setKeyInput(e.target.value);
                setPreview(undefined);
              }}
            />
          </label>
          {preview?.ok && (
            <div className="account-preview" role="status">
              <div className="account-preview-head">
                <Check/>
                <span>验证通过（{preview.masked}）</span>
              </div>
              <BalanceDetails balance={preview.balance} balanceError={preview.balanceError}/>
            </div>
          )}
          <div className="account-form-actions">
            {status.savedExists && (
              <button type="button" className="cancel" disabled={!!busy} onClick={() => {
                setKeyInput('');
                setPreview(undefined);
                setEditing(false);
                setFeedback(undefined);
              }}>取消</button>
            )}
            <button type="button" className="account-secondary" disabled={!keyInput.trim() || !!busy}
              onClick={() => void verifyKey()}>
              {busy === 'verify' ? '验证中…' : '验证'}
            </button>
            <button type="button" className="save" disabled={!keyInput.trim() || !!busy || !status.encryptionAvailable}
              onClick={() => void saveKey()}>
              {busy === 'save' ? '保存中…' : '验证并保存'}
            </button>
          </div>
        </div>
      </div>
    )}
  </div>;
}
