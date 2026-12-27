import { useEffect, useRef, useState } from 'react';
import { Mic, Square, Upload, Volume2 } from 'lucide-react';
import type { TtsVoiceId } from '../src/desktop/protocol.js';

function cleanError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const msg = err.message.split('Error: ').at(-1)?.trim();
  return msg || fallback;
}

function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try { track.stop(); } catch { /* ignore */ }
  }
}

export function encodeMonoPcmWav(chunks: readonly Float32Array[], inputRate: number, targetRate = 16000): Uint8Array {
  const totalSamples = chunks.reduce((n, c) => n + c.length, 0);
  const merged = new Float32Array(totalSamples);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }
  const ratio = inputRate > 0 ? inputRate / targetRate : 1;
  const outLength = Math.max(1, Math.floor(merged.length / ratio));
  const dataBytes = outLength * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < outLength; i++) {
    const sample = Math.max(-1, Math.min(1, merged[Math.min(merged.length - 1, Math.floor(i * ratio))] ?? 0));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

interface RecorderSession {
  readonly id: number;
  stream: MediaStream | null;
  ctx: AudioContext | null;
  source: MediaStreamAudioSourceNode | null;
  proc: ScriptProcessorNode | null;
  chunks: Float32Array[];
  sampleRate: number;
  timer: ReturnType<typeof setInterval> | null;
  disposed: boolean;
}

export function VoiceInputPanel({ disabled, sendSeq = 0, onTranscript, onClose }: {
  disabled: boolean;
  sendSeq?: number | undefined;
  onTranscript: (text: string) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<'idle' | 'authorizing' | 'recording' | 'submitting'>('idle');
  const [seconds, setSeconds] = useState(0);
  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const [deferredTranscript, setDeferredTranscript] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const fileRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const sessionRef = useRef(0);
  const sendSeqRef = useRef(sendSeq);
  sendSeqRef.current = sendSeq;
  const opRef = useRef<string | null>(null);
  const activeRecorderRef = useRef<RecorderSession | null>(null);
  const micArmOwnerRef = useRef(0);

  function disarmMicFor(ownerId?: number) {
    if (ownerId === undefined) {
      if (micArmOwnerRef.current !== 0) {
        micArmOwnerRef.current = 0;
        void window.chat.setMicArmed(false).catch(() => {});
      }
      return;
    }
    if (micArmOwnerRef.current === ownerId) {
      micArmOwnerRef.current = 0;
      void window.chat.setMicArmed(false).catch(() => {});
    }
  }

  function disposeSession(rec: RecorderSession | null) {
    if (!rec) return;
    if (rec.timer) {
      clearInterval(rec.timer);
      rec.timer = null;
    }
    try { rec.proc?.disconnect(); } catch { /* ignore */ }
    try { rec.source?.disconnect(); } catch { /* ignore */ }
    rec.proc = null;
    rec.source = null;
    stopStreamTracks(rec.stream);
    rec.stream = null;
    if (rec.ctx) {
      void rec.ctx.close().catch(() => {});
      rec.ctx = null;
    }
    rec.chunks = [];
    rec.disposed = true;
    if (activeRecorderRef.current === rec) {
      activeRecorderRef.current = null;
    }
    disarmMicFor(rec.id);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRef.current++;
      disposeSession(activeRecorderRef.current);
      disarmMicFor();
      if (opRef.current) {
        const activeOp = opRef.current;
        opRef.current = null;
        void window.chat.cancelMediaOp(activeOp);
      }
    };
  }, []);

  async function submitAudio(fileName: string, mimeType: string, bytes: Uint8Array) {
    if (!mountedRef.current) return;
    const opId = crypto.randomUUID();
    const startSendSeq = sendSeqRef.current;
    opRef.current = opId;
    setPhase('submitting');
    setDeferredTranscript('');
    setError('');
    setNotice('');
    try {
      const res = await window.chat.transcribeAudio(opId, {
        confirmed: true,
        fileName,
        mimeType,
        bytes,
      });
      if (!mountedRef.current || opRef.current !== opId) return;
      setPickedFile(null);
      if (fileRef.current) fileRef.current.value = '';
      if (sendSeqRef.current !== startSendSeq) {
        // 转写期间用户已发送/排队消息：暂存结果，不覆盖新状态也不隐藏停止按钮，由用户决定是否合并。
        setDeferredTranscript(res.text);
        setNotice('转写期间已发送消息，结果未自动填入草稿；可点击下方按钮手动合并。');
      } else {
        onTranscript(res.text);
        setNotice('已转写并合并到当前草稿（未自动发送，请核对后再发）。');
      }
      setPhase('idle');
    } catch (err) {
      if (!mountedRef.current || opRef.current !== opId) return;
      setError(cleanError(err, '语音识别失败，请重试。'));
      setPhase('idle');
    } finally {
      if (opRef.current === opId) opRef.current = null;
    }
  }

  async function startRecording() {
    if (disabled || phase !== 'idle') return;
    disposeSession(activeRecorderRef.current);
    const session = ++sessionRef.current;
    const rec: RecorderSession = {
      id: session,
      stream: null,
      ctx: null,
      source: null,
      proc: null,
      chunks: [],
      sampleRate: 16000,
      timer: null,
      disposed: false,
    };
    activeRecorderRef.current = rec;
    setPhase('authorizing');
    setDeferredTranscript('');
    setError('');
    setNotice('');
    setPickedFile(null);
    setSeconds(0);

    let stream: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('当前环境不支持麦克风录音，请改选本地 WAV/Ogg 音频文件。');
      }
      micArmOwnerRef.current = session;
      await window.chat.setMicArmed(true);
      if (!mountedRef.current || sessionRef.current !== session || rec.disposed) {
        disposeSession(rec);
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } finally {
        disarmMicFor(session);
      }
      // 关键竞态保护：若等待授权期间已取消、关闭、卸载或被新录音替代，仅释放自身音轨，绝不干扰后续录音。
      if (!mountedRef.current || sessionRef.current !== session || rec.disposed) {
        stopStreamTracks(stream);
        disposeSession(rec);
        return;
      }
      rec.stream = stream;
      const AudioCtor = window.AudioContext;
      const ctx = new AudioCtor();
      rec.ctx = ctx;
      const src = ctx.createMediaStreamSource(stream);
      rec.source = src;
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      rec.proc = proc;
      rec.sampleRate = ctx.sampleRate || 16000;
      proc.onaudioprocess = (event) => {
        if (!mountedRef.current || sessionRef.current !== session || rec.disposed) return;
        const input = event.inputBuffer.getChannelData(0);
        if (input.length) rec.chunks.push(new Float32Array(input));
      };
      src.connect(proc);
      proc.connect(ctx.destination);

      setPhase('recording');
      const startedAt = Date.now();
      rec.timer = setInterval(() => {
        if (!mountedRef.current || sessionRef.current !== session || rec.disposed) {
          disposeSession(rec);
          return;
        }
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        setSeconds(elapsed);
        if (elapsed >= 119) {
          void finishRecording(session);
        }
      }, 250);
    } catch (err) {
      // 仅清理当前会话自身持有的资源；绝不能触碰已启动的新录音会话。
      stopStreamTracks(stream);
      disposeSession(rec);
      if (!mountedRef.current || sessionRef.current !== session) return;
      setPhase('idle');
      const msg = err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
        ? '未获得麦克风权限，已取消录音。你也可以选择本地 WAV/Ogg 音频文件转写。'
        : cleanError(err, '无法启动录音，请检查麦克风权限或改选本地音频文件。');
      setError(msg);
    }
  }

  async function finishRecording(expectedSession?: number) {
    if (!mountedRef.current) return;
    const rec = activeRecorderRef.current;
    if (!rec || rec.disposed) return;
    if (expectedSession !== undefined && (sessionRef.current !== expectedSession || rec.id !== expectedSession)) return;
    sessionRef.current++;
    const captured = rec.chunks.slice();
    const rate = rec.sampleRate;
    disposeSession(rec);
    if (!captured.length) {
      setPhase('idle');
      setError('未采集到有效音频，请重试。');
      return;
    }
    const wav = encodeMonoPcmWav(captured, rate, 16000);
    await submitAudio('recording.wav', 'audio/wav', wav);
  }

  function cancelOperation() {
    if (phase === 'authorizing' || phase === 'recording') {
      sessionRef.current++;
      disposeSession(activeRecorderRef.current);
      disarmMicFor();
      setPhase('idle');
      setNotice('已取消录音并释放麦克风。');
      return;
    }
    if (phase === 'submitting' && opRef.current) {
      const id = opRef.current;
      opRef.current = null;
      void window.chat.cancelMediaOp(id);
      setPhase('idle');
      setNotice('已取消语音识别。');
      return;
    }
    sessionRef.current++;
    disposeSession(activeRecorderRef.current);
    disarmMicFor();
    setPickedFile(null);
    setDeferredTranscript('');
    if (fileRef.current) fileRef.current.value = '';
    onClose();
  }

  async function confirmPickedFile() {
    if (!pickedFile || disabled || phase !== 'idle') return;
    if (pickedFile.size > 8 * 1024 * 1024) {
      setError('音频文件超过 8 MiB 上限，请裁剪或压缩后重试。');
      return;
    }
    const bytes = new Uint8Array(await pickedFile.arrayBuffer());
    await submitAudio(pickedFile.name, pickedFile.type || 'audio/wav', bytes);
  }

  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');

  return <div className="voice-panel" role="region" aria-label="语音输入">
    <p>
      语音识别会将所选音频或本次录音发送至 DeepSeek（支持 16-bit PCM WAV / Ogg Opus，≤ 8 MB、≤ 120 秒）。
      转写结果只填入下方草稿供核对，不会自动发送，也不授予任何提及权限，可能产生额外费用。
    </p>
    <input ref={fileRef} type="file" hidden accept=".wav,.ogg,.opus,audio/wav,audio/ogg,audio/opus"
      aria-label="选择音频文件"
      onChange={(e) => {
        setError('');
        setNotice('');
        setDeferredTranscript('');
        setPickedFile(e.currentTarget.files?.[0] ?? null);
      }}/>
    <div className="voice-controls">
      {phase === 'idle' && <>
        <button type="button" disabled={disabled} onClick={() => void startRecording()}>
          <Mic/>开始录音
        </button>
        <button type="button" disabled={disabled} onClick={() => fileRef.current?.click()}>
          <Upload/>选择音频文件
        </button>
        {pickedFile && <>
          <span className="voice-file">{pickedFile.name}（{Math.max(1, Math.round(pickedFile.size / 1024))} KB）</span>
          <button type="button" className="confirm-media" disabled={disabled} onClick={() => void confirmPickedFile()}>
            确认转写
          </button>
        </>}
        <button type="button" onClick={cancelOperation}>收起</button>
      </>}
      {phase === 'authorizing' && <>
        <span className="voice-status" role="status">正在请求麦克风权限…</span>
        <button type="button" onClick={cancelOperation}>取消录音</button>
      </>}
      {phase === 'recording' && <>
        <span className="voice-status" role="status">正在录音 · {mm}:{ss}</span>
        <button type="button" className="confirm-media" onClick={() => void finishRecording(sessionRef.current)}>
          <Square/>停止并转写
        </button>
        <button type="button" onClick={cancelOperation}>取消录音</button>
      </>}
      {phase === 'submitting' && <>
        <span className="voice-status" role="status">正在识别语音…</span>
        <button type="button" onClick={cancelOperation}>停止</button>
      </>}
    </div>
    {deferredTranscript && <div className="voice-deferred" role="region" aria-label="暂存的语音转写">
      <small>{deferredTranscript}</small>
      <div className="voice-controls">
        <button type="button" className="confirm-media" disabled={disabled} onClick={() => {
          onTranscript(deferredTranscript);
          setDeferredTranscript('');
          setNotice('已合并暂存的转写文字到当前草稿。');
        }}>合并到当前草稿</button>
        <button type="button" onClick={() => { setDeferredTranscript(''); setNotice(''); }}>丢弃</button>
      </div>
    </div>}
    {error && <small className="error media-feedback" role="alert">{error}</small>}
    {notice && <small className="media-feedback" role="status">{notice}</small>}
  </div>;
}

export function SpeakControls({ text, disabled }: { text: string; disabled?: boolean | undefined }) {
  const [open, setOpen] = useState(false);
  const [voiceId, setVoiceId] = useState<TtsVoiceId>('stella');
  const [phase, setPhase] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [error, setError] = useState('');
  const opRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  function stopPlayback() {
    if (opRef.current) {
      const id = opRef.current;
      opRef.current = null;
      void window.chat.cancelMediaOp(id);
    }
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setPhase('idle');
  }

  useEffect(() => () => stopPlayback(), []);

  async function startSpeak() {
    if (disabled || phase !== 'idle') return;
    stopPlayback();
    if (!text.trim()) {
      setError('当前回答没有可朗读的可见正文。');
      return;
    }
    const opId = crypto.randomUUID();
    opRef.current = opId;
    setPhase('loading');
    setError('');
    try {
      // 交由宿主 runHostTts 执行单次 Markdown 可见正文提取，避免前后端重复清理破坏可见代码正文
      const res = await window.chat.synthesizeSpeech(opId, {
        confirmed: true,
        text,
        voiceId,
        format: 'wav',
        filterMarkdown: false,
      });
      if (opRef.current !== opId) return;
      opRef.current = null;
      const copy = new Uint8Array(res.audio.byteLength);
      copy.set(res.audio);
      const blob = new Blob([copy], { type: res.mimeType || 'audio/wav' });
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => stopPlayback();
      audio.onerror = () => {
        stopPlayback();
        setError('音频播放失败或格式不受支持，请重试。');
      };
      setPhase('playing');
      await audio.play();
    } catch (err) {
      if (opRef.current === opId) opRef.current = null;
      stopPlayback();
      setError(cleanError(err, '语音朗读失败，请重试。'));
    }
  }

  return <>
    <button type="button" className="icon speak-btn" disabled={disabled}
      title={phase === 'playing' || phase === 'loading' ? '停止朗读' : '朗读回答'}
      aria-label={phase === 'playing' || phase === 'loading' ? '停止朗读' : '朗读回答'}
      aria-expanded={open}
      onClick={() => {
        if (phase === 'playing' || phase === 'loading') {
          stopPlayback();
          return;
        }
        setError('');
        setOpen((v) => !v);
      }}>
      {phase === 'playing' || phase === 'loading' ? <Square/> : <Volume2/>}
    </button>
    {open && <div className="tts-panel" role="region" aria-label="朗读回答确认">
      <span>仅提取并发送本条回答的可见正文至 DeepSeek 语音合成（不含 HTML 注释、隐藏链接目标、内部思考与工具记录），可能产生额外费用。</span>
      <div className="tts-controls">
        <label>音色
          <select aria-label="朗读音色" value={voiceId} disabled={phase !== 'idle'}
            onChange={(e) => setVoiceId(e.target.value as TtsVoiceId)}>
            <option value="stella">Stella（女声）</option>
            <option value="tide">Tide（男声）</option>
          </select>
        </label>
        {phase === 'idle' ? <>
          <button type="button" onClick={() => { setError(''); setOpen(false); }}>取消</button>
          <button type="button" className="confirm-media" disabled={disabled} onClick={() => void startSpeak()}>
            确认朗读
          </button>
        </> : <>
          <span className="voice-status" role="status">{phase === 'loading' ? '正在合成…' : '正在朗读…'}</span>
          <button type="button" onClick={stopPlayback}>停止朗读</button>
        </>}
      </div>
      {error && <small className="error media-feedback" role="alert">{error}</small>}
    </div>}
  </>;
}
