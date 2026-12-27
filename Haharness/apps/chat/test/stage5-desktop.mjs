import assert from 'node:assert/strict';

function makePcmWavBuffer(sampleRate = 16000, samples = 1600) {
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

export async function checkStage5Desktop(page, app) {
  // 3 秒 8 kHz 16-bit PCM 静音 WAV，确保播放期间可稳定验证「停止朗读」控制
  const wavBase64 = makePcmWavBuffer(8000, 8000 * 3).toString('base64');

  await app.evaluate((_, encodedWav) => {
    globalThis.s5Calls = [];
    globalThis.s5FailTtsOnce = false;
    globalThis.s5HoldAsr = false;
    globalThis.s5AsrText = '@深度研究 整理今日要点';
    globalThis.s5AsrReplyText = '这是可见回答正文，已记录缓存命中统计。';
    globalThis.s5ReleaseAsr = undefined;
    globalThis.s5AsrAborted = false;
    globalThis.s5OriginalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      if (target.endsWith('/models')) {
        return Response.json({
          object: 'list',
          data: [
            { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'] },
            { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'] },
          ],
        });
      }
      if (target.endsWith('/user/balance')) {
        return Response.json({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '50.00', granted_balance: '0.00', topped_up_balance: '50.00' }],
        });
      }
      if (target.endsWith('/v1/tools/asr')) {
        globalThis.s5Calls.push({ kind: 'asr' });
        if (globalThis.s5HoldAsr) {
          await new Promise((resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              globalThis.s5AsrAborted = true;
              reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
            });
            globalThis.s5ReleaseAsr = resolve;
          });
        }
        return Response.json({
          request_id: 'desktop-asr-1',
          text: globalThis.s5AsrText,
          duration_ms: 1100,
        });
      }
      if (target.endsWith('/v1/tools/tts')) {
        const body = JSON.parse(String(init.body));
        globalThis.s5Calls.push({ kind: 'tts', text: body.text, voiceId: body.voice_id, filterMarkdown: body.filter_markdown });
        if (globalThis.s5FailTtsOnce) {
          globalThis.s5FailTtsOnce = false;
          return new Response('', { status: 503 });
        }
        const raw = Buffer.from(encodedWav, 'base64');
        return new Response(new Blob([raw]), { headers: { 'Content-Type': 'audio/wav' } });
      }
      const body = JSON.parse(String(init.body));
      globalThis.s5Calls.push({
        kind: 'chat',
        model: body.model,
        offeredWeb: !!body.tools?.some((t) => t.function?.name === 'web_search'),
        hasResponseFormat: 'response_format' in body,
      });
      const sse =
        'data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { reasoning_content: 'SECRET-REASONING-NEVER-TTS' }, finish_reason: null }] }) + '\n\n' +
        'data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { content: globalThis.s5AsrReplyText }, finish_reason: 'stop' }], usage: { prompt_tokens: 180, total_tokens: 240, prompt_cache_hit_tokens: 128, prompt_cache_miss_tokens: 52 } }) + '\n\n' +
        'data: [DONE]\n\n';
      return new Response(sse);
    };
  }, wavBase64);

  try {
    const input = page.getByLabel('消息', { exact: true });
    const wavBuf = makePcmWavBuffer(16000, 1600);

    // 1. 语音输入：保留已有草稿、显式确认转写、绝不自动发送、转写中的 @深度研究 不授予联网权限
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await input.fill('原有草稿');
    await page.getByTitle('语音输入').click();
    await page.getByRole('region', { name: '语音输入' }).waitFor();

    // 模拟麦克风权限被拒 -> 明确报错且不崩溃
    await page.evaluate(() => {
      const orig = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
      globalThis.__origGetUserMedia = orig;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            const err = new Error('Permission denied');
            err.name = 'NotAllowedError';
            throw err;
          },
        },
      });
    });
    await page.getByRole('button', { name: '开始录音' }).click();
    await page.getByText(/未获得麦克风权限/).waitFor();

    // 选择合成 WAV 文件 -> 未点确认前零外发 -> 点确认转写后并入草稿且不自动发送
    await page.getByLabel('选择音频文件').setInputFiles({
      name: 'note.wav',
      mimeType: 'audio/wav',
      buffer: wavBuf,
    });
    assert.equal((await app.evaluate(() => globalThis.s5Calls)).length, 0);
    await page.getByRole('button', { name: '确认转写', exact: true }).click();
    await page.getByText(/已转写并合并到当前草稿/).waitFor();
    assert.equal(await input.textContent(), '原有草稿 @深度研究 整理今日要点');
    assert.equal(await input.locator('.mention').count(), 0, '转写文字中的 @深度研究 不得变成授权提及');
    assert.equal(await page.locator('article').count(), 0, '转写后绝不自动发送');

    // 用户核对编辑后再手动发送 -> 确认普通发送未开启联网且未发多余选项
    await input.press('Enter');
    await page.getByText('这是可见回答正文，已记录缓存命中统计。').waitFor();
    const afterSend = await app.evaluate(() => globalThis.s5Calls);
    const chatCall = afterSend.find((c) => c.kind === 'chat');
    assert.equal(chatCall?.offeredWeb, false);
    assert.equal(chatCall?.hasResponseFormat, false);

    // 2. 上下文报告展示 KV Cache 命中/未命中统计
    await page.getByTitle('查看上下文用量').click();
    await page.locator('#context-report').getByText(/服务端缓存 · 命中 128 · 未命中 52 tokens/).waitFor();
    await page.keyboard.press('Escape');

    // 3. 主动朗读回答：取消零外发 -> 失败重试 -> 确认只发送可见正文（不含内部思考）-> 停止朗读
    await app.evaluate(() => { globalThis.s5Calls = []; globalThis.s5FailTtsOnce = true; });
    await page.getByLabel('朗读回答').click();
    await page.getByRole('region', { name: '朗读回答确认' }).waitFor();
    await page.locator('.tts-panel').getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await app.evaluate(() => globalThis.s5Calls)).length, 0);

    await page.getByLabel('朗读回答').click();
    await page.getByLabel('朗读音色').selectOption('tide');
    await page.getByRole('button', { name: '确认朗读', exact: true }).click();
    await page.locator('.tts-panel .error').waitFor();

    // 重试成功并可停止播放
    await page.getByRole('button', { name: '确认朗读', exact: true }).click();
    await page.locator('.tts-panel').getByRole('button', { name: '停止朗读', exact: true }).waitFor();
    const ttsCalls = await app.evaluate(() => globalThis.s5Calls);
    assert.equal(ttsCalls.length, 2);
    assert.equal(ttsCalls[1].kind, 'tts');
    assert.equal(ttsCalls[1].voiceId, 'tide');
    assert.equal(ttsCalls[1].text, '这是可见回答正文，已记录缓存命中统计。');
    assert.ok(!ttsCalls[1].text.includes('SECRET-REASONING'));
    await page.locator('.tts-panel').getByRole('button', { name: '停止朗读', exact: true }).click();
    await page.locator('.tts-panel').getByRole('button', { name: '确认朗读', exact: true }).waitFor();

    // 4. Issue #4: 回答含跨行引用、未使用脚注、HTML 注释与内联代码中的 Markdown 时，TTS 单次解析仅发送可见正文且不二次破坏代码
    await app.evaluate(() => {
      globalThis.s5Calls = [];
      globalThis.s5AsrReplyText = [
        '可见第一句 <!-- SECRET-COMMENT --> 见 [资料][test] 与 ![配图说明](https://cdn.invalid/pic.png)，代码 `[keep](https://code.example/ok)` 保留。',
        '',
        '[test]:',
        '  https://example.org/REF-MARKER',
        '',
        '[^note]: UNUSED-FOOTNOTE',
      ].join('\n');
    });
    await input.fill('测试朗读可见正文提取');
    await input.press('Enter');
    await page.getByText(/可见第一句/).waitFor();
    const lastArticle = page.locator('article').last();
    const renderedVisible = await lastArticle.locator('.markdown').innerText();
    assert.ok(!renderedVisible.includes('REF-MARKER'));
    assert.ok(!renderedVisible.includes('UNUSED-FOOTNOTE'));
    assert.ok(renderedVisible.includes('[keep](https://code.example/ok)'));

    await lastArticle.getByLabel('朗读回答').click();
    await lastArticle.getByRole('button', { name: '确认朗读', exact: true }).click();
    await lastArticle.locator('.tts-panel').getByRole('button', { name: '停止朗读', exact: true }).waitFor();
    const visibleTtsCall = (await app.evaluate(() => globalThis.s5Calls)).find((c) => c.kind === 'tts');
    assert.equal(visibleTtsCall?.text, '可见第一句 见 资料 与 配图说明，代码 [keep](https://code.example/ok) 保留。');
    assert.equal(visibleTtsCall?.filterMarkdown, false);
    assert.ok(!visibleTtsCall?.text.includes('SECRET-COMMENT'));
    assert.ok(!visibleTtsCall?.text.includes('REF-MARKER'));
    assert.ok(!visibleTtsCall?.text.includes('UNUSED-FOOTNOTE'));
    assert.ok(!visibleTtsCall?.text.includes('cdn.invalid'));
    await lastArticle.locator('.tts-panel').getByRole('button', { name: '停止朗读', exact: true }).click();

    // 5. Issue #1: getUserMedia 未返回时关闭语音面板 / 点击取消，迟到授权必须立即释放音轨且零 AudioContext / 零 ASR 外发
    await app.evaluate(() => { globalThis.s5Calls = []; });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await page.evaluate(() => {
      globalThis.__micTest = { stopped: 0, audioCtxCreated: 0, resolveGum: null };
      globalThis.__origAudioContext = window.AudioContext;
      window.AudioContext = class FakeAudioContext {
        constructor() { globalThis.__micTest.audioCtxCreated++; }
      };
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: () => new Promise((resolve) => {
            globalThis.__micTest.resolveGum = () => resolve({
              getTracks: () => [{ stop: () => { globalThis.__micTest.stopped++; } }],
            });
          }),
        },
      });
    });
    try {
      // 5a. 等待授权时点击「取消录音」再收到迟到授权
      await page.getByTitle('语音输入').click();
      await page.getByRole('button', { name: '开始录音' }).click();
      await page.getByText('正在请求麦克风权限…').waitFor();
      await page.getByRole('button', { name: '取消录音' }).click();
      await page.getByText('已取消录音并释放麦克风。').waitFor();
      await page.evaluate(() => globalThis.__micTest.resolveGum?.());
      await page.waitForTimeout(50);
      assert.deepEqual(
        await page.evaluate(() => ({ stopped: globalThis.__micTest.stopped, audioCtxCreated: globalThis.__micTest.audioCtxCreated })),
        { stopped: 1, audioCtxCreated: 0 },
      );
      assert.equal((await app.evaluate(() => globalThis.s5Calls)).length, 0);

      // 5b. 等待授权时直接收起/卸载语音面板，再收到迟到授权
      await page.getByRole('button', { name: '开始录音' }).click();
      await page.getByText('正在请求麦克风权限…').waitFor();
      await page.getByTitle('语音输入').click(); // 卸载面板
      await page.locator('.voice-panel').waitFor({ state: 'detached' });
      await page.evaluate(() => globalThis.__micTest.resolveGum?.());
      await page.waitForTimeout(50);
      assert.deepEqual(
        await page.evaluate(() => ({ stopped: globalThis.__micTest.stopped, audioCtxCreated: globalThis.__micTest.audioCtxCreated })),
        { stopped: 2, audioCtxCreated: 0 },
      );
      assert.equal((await app.evaluate(() => globalThis.s5Calls)).length, 0);

      // 5c. 连续两次录音竞态（Codex 复现）：启动 A -> 取消 A -> 启动 B 进入录音 -> A 授权迟到失败 -> B 的流/AudioContext/音频数据不受影响且正常转写；
      // 另测启动 C -> 取消 C -> 启动 D 等待授权 -> C 授权迟到失败/成功时不得提前撤掉 D 的麦克风放行
      await app.evaluate(() => {
        globalThis.s5Calls = [];
        globalThis.s5HoldAsr = false;
        globalThis.s5AsrText = '录音B完整转写结果';
      });
      await page.evaluate(() => {
        const pending = [];
        const bState = { trackStopped: 0, ctxClosed: 0, procDisconnected: 0, emitAudio: null };
        globalThis.__raceTest = { pending, bState };
        window.AudioContext = class RaceAudioContext {
          constructor() { this.sampleRate = 16000; }
          createMediaStreamSource() {
            return { connect() {}, disconnect() {} };
          }
          createScriptProcessor() {
            const node = {
              onaudioprocess: null,
              connect() {},
              disconnect() { bState.procDisconnected++; },
            };
            bState.emitAudio = () => {
              node.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(320).fill(0.25) } });
            };
            return node;
          }
          close() { bState.ctxClosed++; return Promise.resolve(); }
        };
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: () => new Promise((resolve, reject) => {
              pending.push({ resolve, reject });
            }),
          },
        });
      });
      await page.getByTitle('语音输入').click();
      // 步骤 1-2: 启动 A 并取消 A
      await page.getByRole('button', { name: '开始录音' }).click();
      await page.getByText('正在请求麦克风权限…').waitFor();
      await page.getByRole('button', { name: '取消录音' }).click();
      await page.getByText('已取消录音并释放麦克风。').waitFor();
      // 步骤 3: 启动 B 并正常进入录音
      await page.getByRole('button', { name: '开始录音' }).click();
      await page.getByText('正在请求麦克风权限…').waitFor();
      await page.evaluate(() => {
        const { pending, bState } = globalThis.__raceTest;
        pending[1].resolve({ getTracks: () => [{ stop: () => { bState.trackStopped++; } }] });
      });
      await page.getByText(/正在录音 ·/).waitFor();
      // 步骤 4: A 的授权请求迟到并返回失败 -> B 不得被释放或报错
      await page.evaluate(() => {
        const err = new Error('Late permission denied');
        err.name = 'NotAllowedError';
        globalThis.__raceTest.pending[0].reject(err);
      });
      await page.waitForTimeout(50);
      assert.deepEqual(
        await page.evaluate(() => ({
          trackStopped: globalThis.__raceTest.bState.trackStopped,
          ctxClosed: globalThis.__raceTest.bState.ctxClosed,
          procDisconnected: globalThis.__raceTest.bState.procDisconnected,
        })),
        { trackStopped: 0, ctxClosed: 0, procDisconnected: 0 },
        '旧录音 A 的迟到失败绝不能释放正在进行的录音 B 资源',
      );
      assert.equal(await page.locator('.voice-panel .error').count(), 0);
      // B 继续采集音频并点击停止转写 -> 正常提交 ASR 并写入草稿，此时才释放 B 的音轨与 AudioContext
      await page.evaluate(() => globalThis.__raceTest.bState.emitAudio?.());
      await page.getByRole('button', { name: '停止并转写' }).click();
      await page.getByText(/已转写并合并到当前草稿/).waitFor();
      assert.equal(await input.textContent(), '录音B完整转写结果');
      assert.deepEqual(
        await page.evaluate(() => ({
          trackStopped: globalThis.__raceTest.bState.trackStopped,
          ctxClosed: globalThis.__raceTest.bState.ctxClosed,
        })),
        { trackStopped: 1, ctxClosed: 1 },
      );

      // 步骤 5d: 启动 C -> 取消 C -> 启动 D（等待授权中）-> C 迟到成功 -> C 仅释放自身音轨，D 仍正常完成录音与转写
      await app.evaluate(() => { globalThis.s5AsrText = '录音D完整转写结果'; });
      await input.fill('');
      await page.evaluate(() => {
        globalThis.__raceTest.cStopped = 0;
        globalThis.__raceTest.dStopped = 0;
      });
      await page.getByRole('button', { name: '开始录音' }).click();
      await page.getByText('正在请求麦克风权限…').waitFor();
      await page.getByRole('button', { name: '取消录音' }).click();
      await page.getByRole('button', { name: '开始录音' }).click();
      await page.getByText('正在请求麦克风权限…').waitFor();
      await page.evaluate(() => {
        const { pending } = globalThis.__raceTest;
        pending[2].resolve({ getTracks: () => [{ stop: () => { globalThis.__raceTest.cStopped++; } }] });
      });
      await page.waitForTimeout(50);
      assert.equal(await page.evaluate(() => globalThis.__raceTest.cStopped), 1, '迟到成功的 C 必须立即释放自身音轨');
      await page.getByText('正在请求麦克风权限…').waitFor();
      await page.evaluate(() => {
        const { pending } = globalThis.__raceTest;
        pending[3].resolve({ getTracks: () => [{ stop: () => { globalThis.__raceTest.dStopped++; } }] });
      });
      await page.getByText(/正在录音 ·/).waitFor();
      await page.evaluate(() => globalThis.__raceTest.bState.emitAudio?.());
      await page.getByRole('button', { name: '停止并转写' }).click();
      await page.getByText(/已转写并合并到当前草稿/).waitFor();
      assert.equal(await input.textContent(), '录音D完整转写结果');
      assert.equal(await page.evaluate(() => globalThis.__raceTest.dStopped), 1);
      await page.getByTitle('语音输入').click();
      await page.locator('.voice-panel').waitFor({ state: 'detached' });
    } finally {
      await page.evaluate(() => {
        if (globalThis.__origAudioContext) window.AudioContext = globalThis.__origAudioContext;
      });
    }

    // 6. Issue #3: 转写期间编辑草稿（含 @Task 提及）、切换会话与期间发送均安全合并且不覆盖新输入
    await app.evaluate(() => {
      globalThis.s5Calls = [];
      globalThis.s5HoldAsr = true;
      globalThis.s5AsrText = '语音补充尾巴';
      globalThis.s5AsrReplyText = '收到普通回复。';
    });
    await page.keyboard.press('Control+n');
    await page.locator('.intro').waitFor();
    await input.fill('先写');
    await page.keyboard.insertText('@Ta');
    await page.getByRole('option', { name: /Task/ }).waitFor();
    await input.press('Enter');
    await input.locator('.mention').waitFor();
    await page.keyboard.insertText(' 初稿');
    await page.getByTitle('语音输入').click();
    await page.getByLabel('选择音频文件').setInputFiles({ name: 'merge.wav', mimeType: 'audio/wav', buffer: wavBuf });
    await page.getByRole('button', { name: '确认转写', exact: true }).click();
    await page.getByText('正在识别语音…').waitFor();
    // 转写期间继续编辑草稿
    await input.click();
    await page.keyboard.insertText('加上新编辑');
    await app.evaluate(() => globalThis.s5ReleaseAsr?.());
    await page.getByText(/已转写并合并到当前草稿/).waitFor();
    assert.equal(await input.locator('.mention').count(), 1, '合并语音转写不得破坏已有 @Task 提及');
    assert.match(await input.textContent(), /先写Task 初稿加上新编辑 语音补充尾巴/);

    // 6b. 转写期间切换会话 -> 取消旧转写且绝不污染新会话草稿
    await app.evaluate(() => {
      globalThis.s5HoldAsr = true;
      globalThis.s5AsrAborted = false;
      globalThis.s5AsrText = '不应跨会话泄露的转写';
    });
    await page.getByLabel('选择音频文件').setInputFiles({ name: 'switch.wav', mimeType: 'audio/wav', buffer: wavBuf });
    await page.getByRole('button', { name: '确认转写', exact: true }).click();
    await page.getByText('正在识别语音…').waitFor();
    // 先把当前对话发出去形成独立会话，或切换到已存在会话
    await page.locator('aside .thread').first().click();
    await page.waitForTimeout(50);
    await app.evaluate(() => globalThis.s5ReleaseAsr?.());
    await page.waitForTimeout(50);
    assert.equal(await app.evaluate(() => globalThis.s5AsrAborted), true);
    assert.ok(!(await input.textContent()).includes('不应跨会话泄露的转写'));

    // 6c. 同会话转写期间发送消息 -> 不自动覆盖/顶掉输入框，暂存结果供手动合并
    await app.evaluate(() => {
      globalThis.s5HoldAsr = true;
      globalThis.s5AsrAborted = false;
      globalThis.s5AsrText = '发送后才到达的转写';
    });
    await input.fill('期间直接发出的提问');
    await page.getByTitle('语音输入').click();
    await page.getByLabel('选择音频文件').setInputFiles({ name: 'midsend.wav', mimeType: 'audio/wav', buffer: wavBuf });
    await page.getByRole('button', { name: '确认转写', exact: true }).click();
    await page.getByText('正在识别语音…').waitFor();
    await input.click();
    await input.press('Enter');
    await page.getByText('收到普通回复。').waitFor();
    await app.evaluate(() => globalThis.s5ReleaseAsr?.());
    await page.getByText(/转写期间已发送消息/).waitFor();
    assert.equal(await input.textContent(), '', '迟到转写不应擅自覆盖已发送后的空输入框');
    await page.getByRole('button', { name: '合并到当前草稿', exact: true }).click();
    assert.equal(await input.textContent(), '发送后才到达的转写');
  } finally {
    await app.evaluate(() => {
      if (globalThis.s5OriginalFetch) {
        globalThis.fetch = globalThis.s5OriginalFetch;
        delete globalThis.s5OriginalFetch;
      }
    });
  }
}
