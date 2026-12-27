import { useEffect, useState } from 'react';
import { Check, KeyRound, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type { AccountBalanceState, AccountModelInfo, AccountStatus, VerifyKeyResult } from '../src/desktop/protocol.js';

const sourceLabels: Record<AccountStatus['source'], string> = {
  saved: '本机安全保存',
  env: '环境变量 DEEPSEEK_API_KEY',
  dotenv: '.env 文件',
  none: '未配置',
};

const fallbackLabels: Record<AccountStatus['fallbackSource'], string> = {
  env: '环境变量 DEEPSEEK_API_KEY',
  dotenv: '.env 文件',
  none: '无外部配置',
};

function modelDisplayName(item: AccountModelInfo): string {
  if (item.id === 'deepseek-flash') return 'DeepSeek Flash';
  if (item.id === 'deepseek-v4-pro') return 'DeepSeek Pro';
  return item.name || item.id;
}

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
    return <small>尚未查询余额，可点击“刷新余额”核对账户可用额度。</small>;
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
              <span>可用总额 <b>{item.totalBalance}</b></span>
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
      } else {
        setFeedback({ text: '已刷新 DeepSeek 模型与余额状态。' });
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
        setFeedback({ text: '已验证并安全保存 DeepSeek API Key，新对话将立即生效。' });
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
        const fallbackNote = result.status.source !== 'none'
          ? `当前已回退使用${sourceLabels[result.status.source]}。`
          : '当前未配置可用密钥。';
        setFeedback({ text: `已删除本机保存的密钥。${fallbackNote}` });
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
        <div>
          <strong>DeepSeek</strong>
          <small>仅接入官方 DeepSeek API，账户与凭据不向 Agent 开放。</small>
        </div>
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

    <div className="account-card">
      <div className="account-row">
        <span>当前凭据来源</span>
        <strong>{sourceLabels[status.source]}</strong>
      </div>
      {status.masked && (
        <div className="account-row">
          <span>当前密钥</span>
          <code>{status.masked}</code>
        </div>
      )}
      {status.source === 'saved' && status.fallbackSource !== 'none' && (
        <small>桌面已保存密钥优先于{fallbackLabels[status.fallbackSource]}，不会改写外部配置。</small>
      )}
      {status.source !== 'saved' && status.configured && (
        <small>当前读取自外部配置；如在此保存新密钥，将优先使用本机加密保存的密钥。</small>
      )}
      {!status.configured && (
        <small>未配置密钥时仍可查看、搜索和导出本地历史会话。</small>
      )}
    </div>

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
        {status.checkedAt && <small>最近检查：{formatTime(status.checkedAt)}</small>}
      </div>
    )}

    {status.models.length > 0 && (
      <div className="account-card">
        <div className="account-section-head">
          <strong>可用模型 · {status.models.length}</strong>
        </div>
        <div className="model-tags">
          {status.models.map((item) => (
            <span className="model-tag" key={item.id} title={item.id}>
              {modelDisplayName(item)}
              {item.inputModalities?.includes('image') && <small>图文</small>}
            </span>
          ))}
        </div>
      </div>
    )}

    <div className="account-card">
      <div className="account-section-head">
        <strong>{status.savedExists ? '管理本机密钥' : '配置 API Key'}</strong>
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
      </div>

      {confirmDelete && status.savedExists && (
        <div className="confirm-memory account-confirm">
          <div>
            {status.fallbackSource !== 'none'
              ? `删除本机保存的密钥？删除后将回退使用${fallbackLabels[status.fallbackSource]}，不会改写外部配置。`
              : '删除本机保存的密钥？删除后需重新配置才可调用 DeepSeek，本地会话不受影响。'}
            {activeCount > 0 && (
              <small className="account-warn-text">
                当前有 {activeCount} 个运行中任务。删除密钥前需停止运行中任务，避免继续使用旧凭据缓存。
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

      {showForm && (
        <div className="account-form">
          {!status.encryptionAvailable && (
            <div className="account-warning" role="alert">
              <ShieldAlert/>
              <span>当前环境不支持系统安全存储，无法在本机加密保存密钥（不会写入明文）。仍可点击验证，或改用环境变量 / .env 配置。</span>
            </div>
          )}
          <label>
            DeepSeek API Key
            <small>验证仅调用模型列表与余额接口，不发送聊天内容。保存后界面不回显明文。</small>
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
                <span>验证通过（{preview.masked}）· 检测到 {preview.models?.length ?? 0} 个模型</span>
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
      )}
    </div>
  </div>;
}
