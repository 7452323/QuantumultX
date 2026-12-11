/*
 * 赏颜壁纸 / 闪屏壁纸 · 原图解禁 v1.0
 * 支持: Surge / Quantumult X / Loon / Stash
 *
 * ===== 它做什么 =====
 * 这个小程序的「会员专属」是纯前端判断（点下载不发任何请求，整站 0 个会员接口），
 * 所以代理脚本改不了那个弹窗。它能做的是：把小程序下发的「处理后预览图」
 * (?imageView2/2/w/900/format/webp/q/75) 还原成存储桶里的【原始文件】，
 * 并把浏览过的每一张的对象路径记录到 persistentStore，方便后续批量取原图。
 *
 * 实测换来的差别（同一张脸图）：
 *   ?imageView2/2/w/900/...  ->  900 x 1917 / 50 KB
 *   裸地址                    -> 1080 x 2340 / 117 KB（部分隐藏款 1375 x 2979）
 *
 * ===== 配置 =====
 * [Script]
 * Shanyan = type=http-request, pattern=^https?:\/\/636c-cloud1-.*\.tcb\.qcloud\.la\/, script-path=https://raw.githubusercontent.com/7452323/QuantumultX/main/script/Shanyan.js, timeout=30
 * [MITM]
 * hostname = %APPEND% 636c-cloud1-d1grjfffqdd98b96c-1521917294.tcb.qcloud.la
 *
 * ===== 免责声明 =====
 * 仅供学习研究，请于下载后24小时内删除。
 */

(function () {
  // ===================== 配置区 =====================
  const HOST = '636c-cloud1-d1grjfffqdd98b96c-1521917294.tcb.qcloud.la';
  const BASE = 'https://' + HOST;

  // 需要被剥掉的图片处理参数（腾讯云 COS 图片处理）
  const TRANSFORM_RE = /(imageView2|imageMogr2|imageslim|watermark|watermark2|imageInfo)/i;

  // 是否把 `thumbs/` 缩略图也升级成原图（默认 false：列表页会变慢）
  const UPGRADE_THUMBS = false;

  // 记录最近浏览过的对象路径（用于事后批量下载）
  const KEY_STORE = 'shanyan_wallpaper_keys';
  const KEY_MAX = 800;

  // ===================== 平台适配 =====================
  const isQX = typeof $task !== 'undefined';
  const store = {
    get(k) {
      return isQX ? ($prefs.valueForKey(k) || '') : ($persistentStore.read(k) || '');
    },
    set(v, k) {
      return isQX ? $prefs.setValueForKey(v, k) : $persistentStore.write(v, k);
    },
  };
  const log = (msg) => (typeof console !== 'undefined' && console.log ? console.log(msg) : null);

  // ===================== 逻辑 =====================
  function splitUrl(url) {
    const q = url.indexOf('?');
    return q === -1 ? [url, ''] : [url.slice(0, q), url.slice(q + 1)];
  }

  function remember(path) {
    if (!path || path.indexOf('/thumbs/') !== -1) return;
    try {
      const raw = store.get(KEY_STORE);
      const list = raw ? JSON.parse(raw) : [];
      if (list.indexOf(path) !== -1) return;
      list.push(path);
      while (list.length > KEY_MAX) list.shift();
      store.set(JSON.stringify(list), KEY_STORE);
      log('[Shanyan] key saved: ' + path + ' (' + list.length + ')');
    } catch (e) {
      // 存储异常不影响请求
    }
  }

  function run() {
    const url = $request.url || '';
    if (url.indexOf(HOST) === -1) return $done({});

    let [path, query] = splitUrl(url);
    const isTransform = TRANSFORM_RE.test(query);

    // 从路径里取出对象名（去掉 /sp/ 之前的部分）
    const m = path.match(/\/sp\/(.+)$/);
    let obj = m ? m[1] : '';
    if (obj && obj.indexOf('thumbs/') === 0) obj = obj.slice(7);

    if (obj && !/\/thumbs\//.test(path)) remember(obj);

    // 1) 带处理参数 -> 换成裸地址（原图）
    if (isTransform) {
      const target = path;
      log('[Shanyan] original: ' + target.split('/sp/')[1]);
      return $done({ url: target });
    }

    // 2) 纯缩略图 -> 可选升级为原图
    if (UPGRADE_THUMBS && /\/thumbs\//.test(path)) {
      const upgraded = path.replace('/thumbs/', '/');
      log('[Shanyan] thumb->origin: ' + upgraded.split('/sp/')[1]);
      return $done({ url: upgraded });
    }

    // 3) 其它（已经是原图）-> 放行
    return $done({});
  }

  try {
    run();
  } catch (e) {
    log('[Shanyan] error: ' + e);
    $done({});
  }
})();
