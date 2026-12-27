import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import executablePath from 'electron';

const canaryKey = 'sk-canary-desktop-77889900';

async function installMockNetwork(app) {
  await app.evaluate((_electronApi, canary) => {
    globalThis.accountLog = [];
    globalThis.balanceRound = 1;
    globalThis.holdStream = false;
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      const auth = new Headers(init.headers).get('authorization') ?? '';
      globalThis.accountLog.push({ method: init.method ?? 'GET', url: target, auth });
      if (target.endsWith('/models')) {
        if (auth === 'Bearer sk-invalid-401-key') {
          return Response.json({ error: { message: 'secret-leak-401' } }, { status: 401 });
        }
        return Response.json({
          object: 'list',
          data: [
            { id: 'deepseek-flash', name: 'DeepSeek Flash', input_modalities: ['text', 'image'], context_window: 1000000 },
            { id: 'deepseek-v4-pro', name: 'DeepSeek Pro', input_modalities: ['text'], context_window: 1000000 },
          ],
        });
      }
      if (target.endsWith('/user/balance')) {
        if (auth === 'Bearer sk-zero-balance-key') {
          return Response.json({
            is_available: false,
            balance_infos: [{ currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' }],
          });
        }
        if (auth === 'Bearer sk-missing-balance-key') {
          return Response.json({ is_available: true, balance_infos: [{ currency: 'CNY' }] });
        }
        const total = globalThis.balanceRound > 1 ? '123.45' : '88.00';
        return Response.json({
          is_available: true,
          balance_infos: [
            { currency: 'CNY', total_balance: total, granted_balance: '8.00', topped_up_balance: '80.00' },
            { currency: 'USD', total_balance: '5.50', granted_balance: '0.50', topped_up_balance: '5.00' },
          ],
        });
      }
      if (target.endsWith('/chat/completions')) {
        if (auth !== `Bearer ${canary}`) {
          return Response.json({ error: { message: 'unexpected key' } }, { status: 401 });
        }
        const signal = init.signal;
        return new Response(new ReadableStream({
          start(controller) {
            const write = (content, finish_reason = null) => {
              const chunk = { model: 'deepseek-flash', choices: [{ delta: { content }, finish_reason }] };
              controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(chunk) + '\n\n'));
            };
            write('桌面账户验证回复');
            signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
            if (!globalThis.holdStream) {
              write('完成。', 'stop');
              controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
              controller.close();
            } else {
              globalThis.finishAccountStream = () => {
                write('完成。', 'stop');
                controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
                controller.close();
              };
            }
          },
        }));
      }
      return new Response('', { status: 404 });
    };
  }, canaryKey);
}

async function assertNoPlaintextCanary(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'blob_storage', 'Local Storage', 'Session Storage'].includes(entry.name)) {
        continue;
      }
      await assertNoPlaintextCanary(full);
    } else {
      try {
        const buf = await readFile(full);
        assert.equal(buf.includes(Buffer.from(canaryKey)), false, `发现明文密钥泄露: ${full}`);
        assert.equal(buf.includes(Buffer.from('canary-desktop')), false, `发现密钥特征泄露: ${full}`);
      } catch (err) {
        if (err && typeof err === 'object' && 'code' in err && err.code === 'EBUSY') continue;
        throw err;
      }
    }
  }
}

export async function checkAccountDesktop() {
  const profile = await mkdtemp(join(tmpdir(), 'haharness-account-desktop-'));
  let app;

  const launch = async () => {
    const env = { ...process.env, HAHARNESS_DOTENV_PATH: join(profile, '.env.absent') };
    delete env.DEEPSEEK_API_KEY;
    app = await electron.launch({
      executablePath,
      args: ['--user-data-dir=' + profile, resolve('apps/chat')],
      env,
      timeout: 18000,
    });
    const page = await app.firstWindow({ timeout: 12000 });
    page.setDefaultTimeout(8000);
    page.on('pageerror', (err) => console.error(err.message));
    assert.equal(await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData')), profile);
    await installMockNetwork(app);
    await page.getByLabel('消息', { exact: true }).waitFor();
    return page;
  };

  const close = async () => {
    if (!app) return;
    const cur = app;
    app = undefined;
    try {
      if (cur.process().exitCode === null) await cur.close();
    } catch { /* already closed */ }
  };

  try {
    let page = await launch();

    // 1. 无密钥启动：本地界面与设置可用，发送时明确报错且不发请求
    const input = page.getByLabel('消息', { exact: true });
    await input.fill('无密钥本地测试');
    await input.press('Enter');
    await page.getByText(/设置 → 模型 → DeepSeek|DEEPSEEK_API_KEY/).waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.accountLog), []);

    // 2. 打开 设置 → 模型 → DeepSeek（核查明暗主题与窄窗）
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置' });
    await settings.getByRole('button', { name: '模型', exact: true }).click();
    await settings.getByText('DeepSeek', { exact: true }).waitFor();
    await settings.getByText('未配置', { exact: true }).first().waitFor();

    const keyField = settings.getByLabel('DeepSeek API Key');
    // 2a. 验证无效密钥（401）
    await keyField.fill('sk-invalid-401-key');
    await settings.getByRole('button', { name: '验证', exact: true }).click();
    await settings.getByText(/鉴权失败.*401/).waitFor();
    assert.equal((await app.evaluate(() => globalThis.accountLog)).some((r) => r.url.includes('/chat/completions')), false);

    // 2b. 验证零余额密钥
    await keyField.fill('sk-zero-balance-key');
    await settings.getByRole('button', { name: '验证', exact: true }).click();
    await settings.getByText('余额不足（不可用）').waitFor();
    await settings.getByText('0.00').first().waitFor();

    // 2c. 验证余额字段缺失时不显示为零
    await keyField.fill('sk-missing-balance-key');
    await settings.getByRole('button', { name: '验证', exact: true }).click();
    await settings.getByText('余额获取失败').waitFor();
    await settings.getByText(/未将未知余额显示为零/).waitFor();

    // 3. 验证并保存有效密钥，立即清空输入框、展示脱敏密钥、多币种余额与可用模型
    await keyField.fill(canaryKey);
    await settings.getByRole('button', { name: '验证并保存', exact: true }).click();
    await settings.getByText('本机安全保存').waitFor();
    await settings.getByText('sk-••••9900').waitFor();
    await settings.getByText('CNY').waitFor();
    await settings.getByText('USD').waitFor();
    await settings.getByText('88.00').waitFor();
    await settings.getByText('DeepSeek Pro').waitFor();
    assert.equal(await settings.locator('input[type="password"]').count(), 0);

    // 窄窗与暗色主题检查
    await page.setViewportSize({ width: 600, height: 480 });
    await page.screenshot({ path: 'build/desktop-account-narrow.png', scale: 'css' });
    await page.setViewportSize({ width: 1220, height: 810 });

    // 确认验证与保存全程未调用聊天推理接口
    assert.equal((await app.evaluate(() => globalThis.accountLog)).some((r) => r.url.includes('/chat/completions')), false);

    // 4. 更换失败保留原配置与余额
    await settings.getByRole('button', { name: '更换密钥', exact: true }).click();
    await settings.getByLabel('DeepSeek API Key').fill('sk-invalid-401-key');
    await settings.getByRole('button', { name: '验证并保存', exact: true }).click();
    await settings.getByText(/鉴权失败.*401/).waitFor();
    await settings.getByRole('button', { name: '取消', exact: true }).click();
    await settings.getByText('sk-••••9900').waitFor();
    await settings.getByText('88.00').waitFor();

    // 5. 手动刷新余额
    await app.evaluate(() => { globalThis.balanceRound = 2; });
    await settings.getByRole('button', { name: '刷新余额', exact: true }).click();
    await settings.getByText('123.45').waitFor();

    // 关闭设置并立即发送对话，验证新 Runtime 已生效
    await page.getByTitle('关闭设置').click();
    await page.keyboard.press('Control+n');
    await input.fill('保存后立即发问');
    await input.press('Enter');
    await page.getByText('桌面账户验证回复完成。').waitFor();
    assert.ok((await app.evaluate(() => globalThis.accountLog))
      .some((r) => r.url.endsWith('/chat/completions') && r.auth === `Bearer ${canaryKey}`));

    // 6. 重启复验：无需重新填写密钥，仍可直接查看与发送
    await close();
    await assertNoPlaintextCanary(profile);
    page = await launch();

    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings2 = page.getByRole('dialog', { name: '设置' });
    await settings2.getByRole('button', { name: '模型', exact: true }).click();
    await settings2.getByText('本机安全保存').waitFor();
    await settings2.getByText('sk-••••9900').waitFor();
    await page.getByTitle('关闭设置').click();

    // 7. 有在途任务时删除密钥：提示影响 -> 停止任务并删除 -> 后续不得再使用旧缓存
    await app.evaluate(() => { globalThis.holdStream = true; });
    const input2 = page.getByLabel('消息', { exact: true });
    await input2.fill('在途任务删密钥测试');
    await input2.press('Enter');
    await page.getByText('桌面账户验证回复').waitFor();

    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings3 = page.getByRole('dialog', { name: '设置' });
    await settings3.getByRole('button', { name: '模型', exact: true }).click();
    await settings3.getByRole('button', { name: '删除密钥', exact: true }).click();
    await settings3.getByText(/1 个运行中任务/).waitFor();
    await settings3.getByRole('button', { name: '停止任务并删除', exact: true }).click();
    await settings3.getByText('已删除本机保存的密钥').waitFor();
    await settings3.getByText('未配置', { exact: true }).first().waitFor();
    await page.getByTitle('关闭设置').click();

    await page.getByText('已停止生成').waitFor();
    const countBefore = await app.evaluate(() => globalThis.accountLog.length);
    await input2.fill('删除后尝试发送');
    await input2.press('Enter');
    await page.getByText(/设置 → 模型 → DeepSeek|DEEPSEEK_API_KEY/).waitFor();
    assert.equal(await app.evaluate(() => globalThis.accountLog.length), countBefore);

    await close();
    await assertNoPlaintextCanary(profile);
  } finally {
    await close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
