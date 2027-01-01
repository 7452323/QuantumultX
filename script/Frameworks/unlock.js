/*
 * Unlock Framework v5
 * 多段URL匹配 + 聚合响应体修改 + Reven 中转架构支持
 * 支持: QX / Surge / Loon / Stash / Shadowrocket
 *
 * v5 改进 (2027-01-01, 对照 152 仓学习):
 * - 修: $request/$response 未做 typeof 守卫, 非重写环境直接崩 -> 全守卫
 * - 修: 改失败回 {} 把原响应弄丢 -> 回原 body 放行 (fail-open)
 * - 补: 中转 Worker 模式支持 Surge/Loon/Stash/小火箭 ($httpClient), 不再只 QX
 * - 补: handler 匹配支持正则 url + method 限定; 多 handler 链式依次改
 * - 补: RevenueCat 订阅网关模板 handler (entitlements 伪造, 解锁类大头)
 * - 补: patch 工具: 深路径赋值 setDeep / 删字段 delFields / 数组广告过滤 filterAds
 * - 改: 日志只打路径不打完整 URL (防 token 进日志)
 *
 * ===== 三种工作模式 =====
 * 模式A: 本地 handler — 直接在本脚本内修改响应体
 * 模式B: 中转 Worker — 类似 Yu9191 Reven 架构，把请求转发到 CF Worker
 * 模式C: 复合 — 先尝试本地修改，失败则 fallback 到中转 (WORKER_FALLBACK=true)
 *
 * ===== 配置示例 =====
 * [rewrite_local]
 * ^https?:\/\/api\.app\.com\/(vip|user|subscription) url script-response-body unlock.js
 * [mitm]
 * hostname = api.app.com
 *
 * ===== 免责声明 =====
 * 仅供学习研究，请于下载后24小时内删除。
 */
(function () {
  // ===================== 配置区 =====================
  // --- 模式A: 本地 handler (url 支持字符串包含或 RegExp; method 可选) ---
  const UNLOCK_CONFIG = [
    {
      url: '/user/vip',
      handler(o) {
        if (o.data) {
          o.data.vip = 1;
          o.data.vip_type = 'svip';
          o.data.expireTime = '4092599349000';
        }
        o.vip = 1;
        return o;
      }
    },
    {
      // RevenueCat 订阅网关: api.revenuecat.com/v1/(subscribers|receipts)
      // 用法: 把 RC_ENTITLEMENTS 改成目标 App 的 entitlement 名 (抓包看 subscriber.entitlements 的 key)
      url: /api\.revenuecat\.com\/v1\/(subscribers|receipts)/,
      handler(o) {
        return revenueCatHandler(o, ['premium', 'pro', 'vip']);
      }
    },
    {
      url: '/subscription',
      handler() {
        return {
          data: {
            processAppleReceipt: {
              __typename: 'SubscriptionResult',
              error: 0,
              subscription: {
                status: 'active',
                expirationDate: '9999-12-31T23:59:59.000Z',
                productId: 'com.example.premium',
                tier: 'premium',
                refundedDate: null,
              }
            }
          }
        };
      }
    },
    {
      url: '/usage',
      handler(o) {
        if (o.data) { o.data.remaining = 99999; o.data.quota = 99999; }
        return o;
      }
    },
    {
      url: '/feature',
      handler(o) {
        if (Array.isArray(o.data)) {
          o.data.forEach(item => { item.unlocked = true; item.locked = false; });
        }
        return o;
      }
    },
    {
      url: '/receipt',
      handler() {
        return {
          environment: 'Production',
          status: 0,
          latest_receipt_info: [{
            expires_date_ms: '4092599349000',
            is_trial_period: false,
            product_id: 'com.example.pro.yearly',
            purchase_date_ms: '1700000000000',
            original_purchase_date_ms: '1700000000000',
          }],
          latest_receipt: '',
          pending_renewal_info: [{
            auto_renew_status: '1',
            product_id: 'com.example.pro.yearly',
          }]
        };
      }
    },
  ];

  // --- 模式B: 中转 Worker 配置 ---
  const WORKER_ENABLED = false;     // 设为 true 启用中转
  const WORKER_FALLBACK = false;    // true: 本地无 handler 命中时才走中转 (模式C)
  const WORKER_URL = '';            // 'https://your-worker.workers.dev/path'
  const WORKER_TIMEOUT = 10000;     // 10s

  // ===================== 工具 =====================
  const FAR_FUTURE = '4092599349000'; // 2099 年毫秒时间戳字符串

  // 深路径赋值: setDeep(obj, 'data.user.vip', 1), 中间层不存在自动建
  function setDeep(obj, path, value) {
    const keys = path.split('.');
    let cur = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (typeof cur[keys[i]] !== 'object' || cur[keys[i]] === null) cur[keys[i]] = {};
      cur = cur[keys[i]];
    }
    cur[keys[keys.length - 1]] = value;
    return obj;
  }

  // 批量删字段 (去广告净化): delFields(obj, ['data.ad', 'data.popup'])
  function delFields(obj, paths) {
    for (const path of paths) {
      const keys = path.split('.');
      let cur = obj;
      for (let i = 0; i < keys.length - 1 && cur; i++) cur = cur[keys[i]];
      if (cur) delete cur[keys[keys.length - 1]];
    }
    return obj;
  }

  // 数组广告过滤: filterAds(list, item => item.type === 'ad')
  function filterAds(list, isAd) {
    return Array.isArray(list) ? list.filter(item => !isAd(item)) : list;
  }

  // RevenueCat entitlement 伪造 (保留原有订阅结构, 只补权益与过期时间)
  function revenueCatHandler(o, entitlements) {
    const sub = o && o.subscriber;
    if (!sub) return o;
    sub.entitlements = sub.entitlements || {};
    sub.subscriptions = sub.subscriptions || {};
    const expires = '2099-12-31T23:59:59Z';
    for (const name of entitlements) {
      const productId = (sub.entitlements[name] && sub.entitlements[name].product_identifier) || `com.example.${name}`;
      sub.entitlements[name] = {
        expires_date: expires,
        purchase_date: '2024-01-01T00:00:00Z',
        product_identifier: productId,
        grace_period_expires_date: null,
      };
      sub.subscriptions[productId] = {
        expires_date: expires,
        purchase_date: '2024-01-01T00:00:00Z',
        original_purchase_date: '2024-01-01T00:00:00Z',
        is_sandbox: false,
        ownership_type: 'PURCHASED',
        store: 'app_store',
        unsubscribe_detected_at: null,
        billing_issues_detected_at: null,
      };
    }
    return o;
  }

  // ===================== 主逻辑 =====================
  const hasRequest = typeof $request !== 'undefined';
  const hasResponse = typeof $response !== 'undefined';
  const url = hasRequest ? ($request.url || '') : '';
  const method = hasRequest ? ($request.method || 'GET').toUpperCase() : 'GET';
  const pathOnly = url.split('?')[0];
  console.log(`[Unlock] ${method} ${pathOnly}`);

  function matchConfig() {
    return UNLOCK_CONFIG.filter(c => {
      if (c.method && c.method.toUpperCase() !== method) return false;
      return c.url instanceof RegExp ? c.url.test(url) : url.indexOf(c.url) !== -1;
    });
  }

  // 模式A: 本地 handler (多命中链式依次改; 无命中/解析失败回原 body 放行)
  function fallbackLocal() {
    if (!hasResponse || !$response.body) { $done({}); return false; }
    const hits = matchConfig();
    if (!hits.length) { $done({ body: $response.body }); return false; }
    try {
      let obj = JSON.parse($response.body);
      for (const hit of hits) obj = hit.handler(obj) ?? obj;
      $done({ body: JSON.stringify(obj) });
      console.log(`[Unlock] ✓ ${hits.length} handler(s) ${pathOnly}`);
      return true;
    } catch (e) {
      console.log(`[Unlock] ✗ ${e.message}, 放行原响应`);
      $done({ body: $response.body });
      return false;
    }
  }

  // 模式B: 中转 Worker (QX $task / 其他 $httpClient, 失败 fallback 本地)
  function viaWorker() {
    const headers = { ...(hasRequest ? $request.headers || {} : {}) };
    delete headers['Host'];
    delete headers['host'];
    const opts = {
      url: `${WORKER_URL}?url=${encodeURIComponent(url)}`,
      method,
      headers,
      body: (hasResponse && $response.body) || (hasRequest && $request.body) || '',
      timeout: WORKER_TIMEOUT
    };
    const onOk = (body) => $done({ body });
    const onFail = () => fallbackLocal();
    if (typeof $task !== 'undefined') {
      $task.fetch(opts).then(resp => onOk(resp.body), onFail);
    } else if (typeof $httpClient !== 'undefined') {
      const fn = method === 'GET' ? $httpClient.get : $httpClient.post;
      fn(opts, (err, resp, body) => err ? onFail() : onOk(body));
    } else {
      fallbackLocal();
    }
  }

  if (!hasRequest) { $done({}); return; }
  if (WORKER_ENABLED && WORKER_URL && !WORKER_FALLBACK) { viaWorker(); return; }
  if (WORKER_ENABLED && WORKER_URL && WORKER_FALLBACK && !matchConfig().length) { viaWorker(); return; }
  fallbackLocal();
})();
