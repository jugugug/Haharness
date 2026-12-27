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
        return Response.json({
          request_id: 'desktop-asr-1',
          text: '@深度研究 整理今日要点',
          duration_ms: 1100,
        });
      }
      if (target.endsWith('/v1/tools/tts')) {
        const body = JSON.parse(String(init.body));
        globalThis.s5Calls.push({ kind: 'tts', text: body.text, voiceId: body.voice_id });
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
        'data: ' + JSON.stringify({ model: body.model, choices: [{ delta: { content: '这是可见回答正文，已记录缓存命中统计。' }, finish_reason: 'stop' }], usage: { prompt_tokens: 180, total_tokens: 240, prompt_cache_hit_tokens: 128, prompt_cache_miss_tokens: 52 } }) + '\n\n' +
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
    await page.getByText(/已转写并写入草稿/).waitFor();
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
  } finally {
    await app.evaluate(() => {
      if (globalThis.s5OriginalFetch) {
        globalThis.fetch = globalThis.s5OriginalFetch;
        delete globalThis.s5OriginalFetch;
      }
    });
  }
}
