let loading;
export function loadTurnstile() {
  if (loading) return loading;
  if (window.turnstile?.render) return Promise.resolve(window.turnstile);
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => fail(), 20000);
    const fail = () => { clearTimeout(timer); script.remove(); loading = undefined; reject(Error('人机验证服务加载失败，请检查网络连接后重试。')); };
    window.archiveTurnstileLoaded = () => { clearTimeout(timer); resolve(window.turnstile); };
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=archiveTurnstileLoaded';
    script.async = true;
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

function verificationMessage(code) {
  if (code === '110200') return '当前域名未获授权，请联系站方。';
  if (['110100','110110','400020','400021','400070'].includes(code)) return '验证服务配置异常，请联系站方。';
  if (code === '200100') return '请检查设备时间是否正确，然后重试。';
  if (code === '200500') return '验证窗口加载失败，请检查网络连接或内容拦截设置后重试。';
  if (code === '110600' || code === '110620') return '验证超时，请重新验证。';
  return '人机验证未通过，请检查网络连接后重试。';
}

export async function verifyTurnstile(sitekey, action, host) {
  const operation = action === 'comment_image' ? '图片上传' : '评论提交';
  const api = await loadTurnstile().catch(() => {
    throw Error(operation + '未完成。人机验证服务加载失败，请检查网络连接后重试。');
  });
  const container = document.createElement('div');
  container.className = 'archive-upload-verification';
  (host || document.body).append(container);
  return new Promise((resolve, reject) => {
    let id, settled = false, retried = false;
    const finish = (token, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (id !== undefined) api.remove(id);
      container.remove();
      if (error || !token) reject(Error(operation + '未完成。' + (error || '请重新验证。')));
      else resolve(token);
    };
    const timeout = () => finish(null, '人机验证超时，请重试。');
    const timer = setTimeout(timeout, 120000);
    try {
      id = api.render(container, {
        sitekey, action, size: 'compact', retry: 'auto', 'retry-interval': 3000,
        callback: token => finish(token),
        'before-interactive-callback': () => container.scrollIntoView?.({block:'nearest'}),
        'error-callback': value => {
          const code = /^[0-9]{6}$/.test(String(value)) ? String(value) : '';
          // Only the widget may retry. A comment or file is never posted twice.
          if (!settled && !retried && /^(?:200500|110600|300\d{3}|600\d{3})$/.test(code)) {
            retried = true;
            return false;
          }
          finish(null, verificationMessage(code) + (code ? '（' + code + '）' : ''));
          return true;
        },
        'timeout-callback': timeout,
        'unsupported-callback': () => finish(null, '当前浏览器不支持人机验证，请改用系统浏览器。'),
        'expired-callback': () => finish(null, '人机验证已过期，请重试。'),
      });
      if (settled && id !== undefined) api.remove(id);
    } catch { finish(null, '验证服务初始化失败，请重试。'); }
  });
}
