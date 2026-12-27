// Registers Chat & AI providers, services, categories, and parameters into the
// existing /database admin catalog registries (PRD 26-31). No second admin UI or
// duplicate registry is created, and DB0/Neon stays owned by the Database module.

import { CHAT_POLICY } from '../../../modules/core/ai-profile.mjs';
import { resolveAiGatewayBaseUrl,createWorkersAiAdapter } from './ai-model-provider.mjs';
import { configured as googleConfigured } from '../google-store.mjs';

const L = (zhTW, en, fr, ja, es, hi) => Object.freeze({
  'zh-TW': zhTW, en, fr, ja, es, hi,
});

const registeredCatalogs = new WeakSet();
const handlesByCatalog = new WeakMap();
const configCacheByCatalog = new WeakMap();
const metricStateByCatalog = new WeakMap();

const CACHE_TTL_MS = 5000;
// Match DB02 v15 chat_task_sweep retention bound; safe fallback never purges
// earlier than a valid configured retention.
export const CHAT_BG_RETENTION_MAX_MS = 2592000000;

const ICON_AI = Object.freeze({ kind: 'system', name: 'ai' });
const ICON_PROVIDER = Object.freeze({ kind: 'system', name: 'provider' });
const ICON_SERVICE = Object.freeze({ kind: 'system', name: 'service' });
const ICON_PARAM = Object.freeze({ kind: 'system', name: 'parameter' });
const ICON_CAT = Object.freeze({ kind: 'system', name: 'category' });

const SERVICE_PROVIDER = Object.freeze({
  'openai.responses': 'openai',
  'openai.token_count': 'openai',
  'openai.verify': 'openai',
  'cloudflare.agents_runtime': 'cloudflare',
  'cloudflare.ai_gateway': 'cloudflare',
  'cloudflare.workers_ai': 'cloudflare',
  'google.cloud_run_runtime': 'google',
});

const validGcpConfig = (env) => {
  if (typeof env?.CHAT_GCP_RUNTIME_URL !== 'string' || !env?.CHAT_GCP_RUNTIME_TOKEN) return false;
  try {
    const u = new URL(env.CHAT_GCP_RUNTIME_URL.trim());
    return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
};

const emptyMetrics = () => [
  { id: 'latency_ms', name: L('延遲', 'Latency', 'Latence', 'レイテンシ', 'Latencia', 'विलंब'), unit: L('毫秒', 'ms', 'ms', 'ms', 'ms', 'ms'), value: null, order: 1 },
  { id: 'success_count', name: L('成功次數', 'Successes', 'Succès', '成功回数', 'Éxitos', 'सफलता'), value: null, precision: 0, order: 2 },
  { id: 'error_count', name: L('錯誤次數', 'Errors', 'Erreurs', 'エラー回数', 'Errores', 'त्रुटियाँ'), value: null, precision: 0, order: 3 },
];

export const DEFAULT_CHAT_EFFECTIVE_CONFIG = Object.freeze({
  runtimePrimary: 'cloudflare-agents',
  runtimeStandbyEnabled: false,
  maxActiveTasks: CHAT_POLICY.taskActivePerActor,
  guestDailyTokenLimit: CHAT_POLICY.guestLimit,
  memberDailyTokenLimit: CHAT_POLICY.memberLimit,
  streamFlushIntervalMs: 250,
  eventBatchSize: 8,
  failoverErrorThreshold: 2,
  failoverCooldownMs: 30000,
  bgTaskRetentionMs: 86400000,
  hardRequestBytesCeiling: CHAT_POLICY.maxBodyBytes,
  hardTaskTtlMs: CHAT_POLICY.maxTaskMs,
});

function clampConfig(values = {}) {
  const pickInt = (v, fallback, min, max) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  const guest = pickInt(values['chat.ai.guest_daily_token_limit'], CHAT_POLICY.guestLimit, 1024, CHAT_POLICY.guestLimit);
  const member = pickInt(values['chat.ai.member_daily_token_limit'], CHAT_POLICY.memberLimit, 1024, CHAT_POLICY.memberLimit);
  const runtimePrimary = values['chat.ai.runtime_primary'] === 'google-cloud-run' ? 'google-cloud-run' : 'cloudflare-agents';
  const runtimeStandbyEnabled = values['chat.ai.runtime_standby_enabled'] === true;
  return Object.freeze({
    runtimePrimary: runtimePrimary === 'google-cloud-run' && !runtimeStandbyEnabled ? 'cloudflare-agents' : runtimePrimary,
    runtimeStandbyEnabled,
    maxActiveTasks: pickInt(values['chat.ai.max_active_tasks'], CHAT_POLICY.taskActivePerActor, 1, CHAT_POLICY.taskActivePerActor),
    guestDailyTokenLimit: Math.min(guest, member),
    memberDailyTokenLimit: member,
    streamFlushIntervalMs: pickInt(values['chat.ai.stream_flush_interval_ms'], 250, 50, 5000),
    eventBatchSize: pickInt(values['chat.ai.event_batch_size'], 8, 1, 64),
    failoverErrorThreshold: pickInt(values['chat.ai.failover_error_threshold'], 2, 1, 10),
    failoverCooldownMs: pickInt(values['chat.ai.failover_cooldown_ms'], 30000, 5000, 300000),
    bgTaskRetentionMs: pickInt(values['chat.ai.bg_task_retention_ms'], 86400000, 60000, CHAT_BG_RETENTION_MAX_MS),
    hardRequestBytesCeiling: CHAT_POLICY.maxBodyBytes,
    hardTaskTtlMs: CHAT_POLICY.maxTaskMs,
  });
}

export function ensureChatAdminCatalogs(env, catalogs) {
  if (!catalogs?.providers?.forModule || !catalogs?.parameters?.forModule) return null;
  if (registeredCatalogs.has(catalogs)) return handlesByCatalog.get(catalogs) || null;
  registeredCatalogs.add(catalogs);

  const hasOpenAi = Boolean(env?.OPENAI_API_KEY || env?.O2_CHAT_WEB_KEY);
  const hasCfAgent = env?.CHAT_CLOUDFLARE_AGENT_ENABLED === '1' && Boolean(env?.CHAT_TASK_AGENT?.idFromName && env?.CHAT_TASK_AGENT?.get);
  const hasAiGateway = Boolean(resolveAiGatewayBaseUrl(env?.CHAT_AI_GATEWAY_URL, 'openai'));
  const hasWorkersAi = createWorkersAiAdapter({env}).capabilities().configured;
  const hasGcpStandby = validGcpConfig(env);

  const providers = catalogs.providers.forModule('chat-ai');
  providers.registerProvider({
    id: 'openai',
    name: L('OpenAI 模型服務', 'OpenAI Models', 'Modèles OpenAI', 'OpenAI モデル', 'Modelos OpenAI', 'OpenAI मॉडल'),
    description: L('Responses API 推理、精確 Token 計數與能力檢測', 'Responses API inference, exact token counting, and verification', 'Inférence Responses API, comptage exact et vérification', 'Responses API 推論・正確なトークン計測・検証', 'Inferencia Responses API, conteo exacto y verificación', 'Responses API अनुमान, सटीक टोकन गणना और सत्यापन'),
    category: L('AI 供應商', 'AI Provider', 'Fournisseur IA', 'AI プロバイダー', 'Proveedor IA', 'AI प्रदाता'),
    status: hasOpenAi ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_AI,
    metrics: emptyMetrics(),
    metadata: { module: 'chat-ai', protocol: 'openai-responses' },
  });
  providers.registerService('openai', {
    id: 'openai.responses',
    name: L('Responses 串流推理', 'Responses Streaming Inference', 'Inférence en flux Responses', 'Responses ストリーミング推論', 'Inferencia de streaming Responses', 'Responses स्ट्रीमिंग अनुमान'),
    status: hasOpenAi ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { endpoint: '/v1/responses', exactTokenCount: true },
  });
  providers.registerService('openai', {
    id: 'openai.token_count',
    name: L('精確輸入 Token 計數', 'Exact Input Token Counter', 'Compteur de tokens exact', '正確な入力トークン計測', 'Contador exacto de tokens', 'सटीक इनपुट टोकन गणक'),
    status: hasOpenAi ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { endpoint: '/v1/responses/input_tokens', requiredForFreeQuota: true },
  });
  providers.registerService('openai', {
    id: 'openai.verify',
    name: L('模型與能力檢測', 'Model & Capability Verification', 'Vérification des capacités', 'モデル・機能検証', 'Verificación de modelo y capacidades', 'मॉडल और क्षमता सत्यापन'),
    status: hasOpenAi ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { endpoint: '/v1/models' },
  });

  providers.registerProvider({
    id: 'cloudflare',
    name: L('Cloudflare AI 原生執行環境', 'Cloudflare AI Native Runtime', 'Exécution native Cloudflare AI', 'Cloudflare AI ネイティブ実行環境', 'Ejecución nativa Cloudflare AI', 'Cloudflare AI नेटिव रनटाइम'),
    description: L('Agents SDK / SQLite Durable Objects 背景任務、可選 AI Gateway 與 Workers AI', 'Agents SDK / SQLite Durable Objects runtime, optional AI Gateway, and Workers AI', 'Agents SDK / Durable Objects SQLite, AI Gateway et Workers AI optionnels', 'Agents SDK / SQLite Durable Objects 実行基盤、任意 AI Gateway・Workers AI', 'Runtime Agents SDK / Durable Objects SQLite, AI Gateway y Workers AI opcionales', 'Agents SDK / SQLite Durable Objects रनटाइम, वैकल्पिक AI Gateway और Workers AI'),
    category: L('執行環境', 'Runtime', 'Exécution', '実行環境', 'Ejecución', 'रनटाइम'),
    status: hasCfAgent ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_PROVIDER,
    metrics: emptyMetrics(),
    metadata: { module: 'chat-ai', runtimeId: 'cloudflare-agents', authority: 'db02' },
  });
  providers.registerService('cloudflare', {
    id: 'cloudflare.agents_runtime',
    name: L('Agents SQLite Durable Object 執行器', 'Agents SQLite Durable Object Runtime', 'Runtime Durable Object SQLite Agents', 'Agents SQLite Durable Object ランタイム', 'Runtime Durable Object SQLite Agents', 'Agents SQLite Durable Object रनटाइम'),
    status: hasCfAgent ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { binding: 'CHAT_TASK_AGENT', maxAlarmWallTimeMs: 900000, localCacheOnly: true },
  });
  providers.registerService('cloudflare', {
    id: 'cloudflare.ai_gateway',
    name: L('AI Gateway 代理（選用）', 'AI Gateway Proxy (Optional)', 'Proxy AI Gateway (Optionnel)', 'AI Gateway プロキシ（任意）', 'Proxy AI Gateway (Opcional)', 'AI Gateway प्रॉक्सी (वैकल्पिक)'),
    status: hasAiGateway ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { envVar: 'CHAT_AI_GATEWAY_URL', optional: true },
  });
  providers.registerService('cloudflare', {
    id: 'cloudflare.workers_ai',
    name: L('Workers AI 推理（選用）', 'Workers AI Inference (Optional)', 'Inférence Workers AI (Optionnel)', 'Workers AI 推論（任意）', 'Inferencia Workers AI (Opcional)', 'Workers AI अनुमान (वैकल्पिक)'),
    // Binding readiness is not route availability: no production Chat route
    // selects this optional adapter yet.
    status: 'DISABLED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { exactTokenCount: false, optional: true, bindingConfigured: hasWorkersAi, productionRoute: false },
  });

  providers.registerProvider({
    id: 'google',
    name: L('Google OAuth 與 Google Cloud Run', 'Google OAuth & Google Cloud Run', 'Google OAuth et Google Cloud Run', 'Google OAuth と Google Cloud Run', 'Google OAuth y Google Cloud Run', 'Google OAuth और Google Cloud Run'),
    description: L('登入身份服務與選用備援執行環境', 'Sign-in identity service and optional standby runtime', 'Service d’identité et runtime de secours facultatif', 'ログイン認証と任意の予備ランタイム', 'Servicio de identidad y runtime de respaldo opcional', 'साइन-इन पहचान सेवा और वैकल्पिक स्टैंडबाय रनटाइम'),
    category: L('備援執行環境', 'Standby Runtime', 'Exécution de secours', '予備実行環境', 'Ejecución de respaldo', 'स्टैंडबाय रनटाइम'),
    status: hasGcpStandby || googleConfigured(env??{}) ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_PROVIDER,
    metrics: emptyMetrics(),
    metadata: { module: 'chat-ai', scope: 'identity-and-runtime' },
  });
  providers.registerService('google', {
    id: 'google.cloud_run_runtime',
    name: L('Cloud Run 獨立 AI 執行服務', 'Cloud Run Independent AI Service', 'Service IA indépendant Cloud Run', 'Cloud Run 独立 AI サービス', 'Servicio IA independiente Cloud Run', 'Cloud Run स्वतंत्र AI सेवा'),
    status: hasGcpStandby ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { envVar: 'CHAT_GCP_RUNTIME_URL', maxHttpTimeoutMs: 3600000 },
  });
  providers.registerService('google', {
    id: 'google.cloud_run_health',
    name: L('Cloud Run 回應檢查', 'Cloud Run reachability', 'Disponibilité de Cloud Run', 'Cloud Run 到達性', 'Disponibilidad de Cloud Run', 'Cloud Run पहुँच'),
    status: hasGcpStandby ? 'UNKNOWN' : 'UNCONFIGURED',
    icon: ICON_SERVICE,
    metrics: emptyMetrics(),
    metadata: { endpoint: '/health', envVar: 'CHAT_GCP_RUNTIME_URL', requestMethod: 'GET' },
  });

  const params = catalogs.parameters.forModule('chat-ai');
  params.registerCategory({ id: 'chat.ai.runtime', name: L('Chat/AI 執行環境', 'Chat/AI Runtime', 'Exécution Chat/AI', 'Chat/AI 実行環境', 'Ejecución Chat/AI', 'Chat/AI रनटाइम'), icon: ICON_CAT });
  params.registerCategory({ id: 'chat.ai.execution', name: L('Chat/AI 串流與批次', 'Chat/AI Streaming & Batching', 'Flux et lots Chat/AI', 'Chat/AI ストリーム・バッチ', 'Streaming y lotes Chat/AI', 'Chat/AI स्ट्रीमिंग और बैचिंग'), icon: ICON_CAT });
  params.registerCategory({ id: 'chat.ai.quota', name: L('Chat/AI 配額與上限', 'Chat/AI Quotas & Ceilings', 'Quotas et plafonds Chat/AI', 'Chat/AI クォータ・上限', 'Cuotas y límites Chat/AI', 'Chat/AI कोटा और सीमाएँ'), icon: ICON_CAT });
  params.registerCategory({ id: 'chat.ai.failover', name: L('Chat/AI 故障轉移', 'Chat/AI Failover', 'Basculement Chat/AI', 'Chat/AI フェイルオーバー', 'Conmutación Chat/AI', 'Chat/AI फेलओवर'), icon: ICON_CAT });
  params.registerCategory({ id: 'chat.ai.retention', name: L('Chat/AI 保留期限', 'Chat/AI Retention', 'Rétention Chat/AI', 'Chat/AI 保持期間', 'Retención Chat/AI', 'Chat/AI प्रतिधारण'), icon: ICON_CAT });

  const applyLive = L('即時生效（5 秒快取）', 'Live (5s cache)', 'Immédiat (cache 5s)', '即時反映（5秒キャッシュ）', 'En vivo (caché 5s)', 'लाइव (5 सेकंड कैश)');
  const applyFixed = L('唯讀硬性安全上限', 'Read-only hard safety ceiling', 'Plafond de sécurité en lecture seule', '読み取り専用の上限', 'Límite de seguridad de solo lectura', 'केवल-पठनीय सुरक्षा सीमा');

  params.registerParameters([
    {
      id: 'chat.ai.runtime_primary', categoryId: 'chat.ai.runtime', type: 'enum',
      name: L('主要背景執行環境', 'Primary Background Runtime', 'Exécution principale', '優先バックグラウンド実行環境', 'Runtime principal', 'प्राथमिक बैकग्राउंड रनटाइम'),
      options: ['cloudflare-agents', 'google-cloud-run'], defaultValue: 'cloudflare-agents', currentValue: 'cloudflare-agents',
      mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.runtime_standby_enabled', categoryId: 'chat.ai.runtime', type: 'boolean',
      name: L('啟用獨立備援執行環境', 'Enable Standby Runtime', 'Activer le secours', '予備実行環境を有効化', 'Habilitar runtime de respaldo', 'स्टैंडबाय रनटाइम सक्षम करें'),
      defaultValue: false, currentValue: false, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.max_active_tasks', categoryId: 'chat.ai.quota', type: 'integer',
      name: L('單一帳號同時任務上限', 'Max Active Tasks per Actor', 'Tâches actives max', 'ユーザー同時タスク上限', 'Máximo de tareas activas', 'प्रति उपयोगकर्ता अधिकतम सक्रिय कार्य'),
      defaultValue: CHAT_POLICY.taskActivePerActor, currentValue: CHAT_POLICY.taskActivePerActor,
      validation: { min: 1, max: CHAT_POLICY.taskActivePerActor }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.guest_daily_token_limit', categoryId: 'chat.ai.quota', type: 'integer',
      name: L('訪客每日 Token 上限', 'Guest Daily Token Limit', 'Limite quotidienne invité', 'ゲスト日次トークン上限', 'Límite diario de tokens invitado', 'अतिथि दैनिक टोकन सीमा'),
      defaultValue: CHAT_POLICY.guestLimit, currentValue: CHAT_POLICY.guestLimit,
      validation: { min: 1024, max: CHAT_POLICY.guestLimit }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.member_daily_token_limit', categoryId: 'chat.ai.quota', type: 'integer',
      name: L('會員每日 Token 上限', 'Member Daily Token Limit', 'Limite quotidienne membre', 'メンバー日次トークン上限', 'Límite diario de tokens miembro', 'सदस्य दैनिक टोकन सीमा'),
      defaultValue: CHAT_POLICY.memberLimit, currentValue: CHAT_POLICY.memberLimit,
      validation: { min: 1024, max: CHAT_POLICY.memberLimit }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.stream_flush_interval_ms', categoryId: 'chat.ai.execution', type: 'duration',
      name: L('串流事件批次寫入間隔', 'Stream Event Flush Interval', 'Intervalle de vidage', 'ストリーム書込間隔', 'Intervalo de vaciado', 'स्ट्रीम फ्लश अंतराल'),
      unit: L('毫秒', 'ms', 'ms', 'ms', 'ms', 'ms'),
      defaultValue: 250, currentValue: 250, validation: { min: 50, max: 5000 }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.event_batch_size', categoryId: 'chat.ai.execution', type: 'integer',
      name: L('事件批次大小', 'Event Batch Size', 'Taille du lot', 'イベントバッチサイズ', 'Tamaño de lote', 'इवेंट बैच आकार'),
      defaultValue: 8, currentValue: 8, validation: { min: 1, max: 64 }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.failover_error_threshold', categoryId: 'chat.ai.failover', type: 'integer',
      name: L('故障轉移錯誤門檻', 'Failover Error Threshold', 'Seuil d’erreurs basculement', '切替エラー閾値', 'Umbral de errores', 'फेलओवर त्रुटि सीमा'),
      defaultValue: 2, currentValue: 2, validation: { min: 1, max: 10 }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.failover_cooldown_ms', categoryId: 'chat.ai.failover', type: 'duration',
      name: L('故障轉移冷卻時間', 'Failover Cooldown', 'Délai de refroidissement', '切替クールダウン', 'Enfriamiento de conmutación', 'फेलओवर कूलडाउन'),
      unit: L('毫秒', 'ms', 'ms', 'ms', 'ms', 'ms'),
      defaultValue: 30000, currentValue: 30000, validation: { min: 5000, max: 300000 }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.bg_task_retention_ms', categoryId: 'chat.ai.retention', type: 'duration',
      name: L('背景任務保留時間', 'Background Task Retention', 'Rétention des tâches', 'バックグラウンドタスク保持期間', 'Retención de tareas', 'बैकग्राउंड कार्य प्रतिधारण'),
      unit: L('毫秒', 'ms', 'ms', 'ms', 'ms', 'ms'),
      defaultValue: 86400000, currentValue: 86400000, validation: { min: 60000, max: CHAT_BG_RETENTION_MAX_MS }, mutable: true, exportable: true, applyMode: applyLive, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.hard_request_bytes_ceiling', categoryId: 'chat.ai.quota', type: 'integer',
      name: L('硬性請求位元組上限', 'Hard Request Bytes Ceiling', 'Plafond taille requête', 'リクエストサイズ上限', 'Límite rígido de bytes', 'कठोर अनुरोध बाइट सीमा'),
      unit: L('位元組', 'bytes', 'octets', 'bytes', 'bytes', 'बाइट्स'),
      defaultValue: CHAT_POLICY.maxBodyBytes, currentValue: CHAT_POLICY.maxBodyBytes,
      mutable: false, exportable: false, applyMode: applyFixed, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.hard_task_ttl_ms', categoryId: 'chat.ai.retention', type: 'duration',
      name: L('硬性任務存活時間上限', 'Hard Task TTL Ceiling', 'Plafond TTL tâche', 'タスク TTL 上限', 'Límite TTL de tarea', 'कठोर कार्य TTL सीमा'),
      unit: L('毫秒', 'ms', 'ms', 'ms', 'ms', 'ms'),
      defaultValue: CHAT_POLICY.maxTaskMs, currentValue: CHAT_POLICY.maxTaskMs,
      mutable: false, exportable: false, applyMode: applyFixed, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.openai_credential_ref', categoryId: 'chat.ai.runtime', type: 'string',
      name: L('OpenAI 金鑰參照（受保護）', 'OpenAI Credential Reference (Protected)', 'Référence clé OpenAI (Protégée)', 'OpenAI 認証参照（保護）', 'Referencia OpenAI (Protegida)', 'OpenAI क्रेडेंशियल संदर्भ (सुरक्षित)'),
      currentValue: hasOpenAi ? 'configured' : 'unconfigured',
      sensitive: true, mutable: false, exportable: false, applyMode: applyFixed, icon: ICON_PARAM,
    },
    {
      id: 'chat.ai.gcp_standby_credential_ref', categoryId: 'chat.ai.runtime', type: 'string',
      name: L('GCP 備援憑證參照（受保護）', 'GCP Standby Credential Ref (Protected)', 'Référence GCP (Protégée)', 'GCP 予備認証参照（保護）', 'Referencia GCP (Protegida)', 'GCP स्टैंडबाय संदर्भ (सुरक्षित)'),
      currentValue: hasGcpStandby ? 'configured' : 'unconfigured',
      sensitive: true, mutable: false, exportable: false, applyMode: applyFixed, icon: ICON_PARAM,
    },
  ]);

  params.registerCompatibility((get) => {
    const guest = Number(get('chat.ai.guest_daily_token_limit'));
    const member = Number(get('chat.ai.member_daily_token_limit'));
    if (Number.isFinite(guest) && Number.isFinite(member) && guest > member) return false;
    if (get('chat.ai.runtime_primary') === 'google-cloud-run' && get('chat.ai.runtime_standby_enabled') !== true) return false;
    return true;
  });

  catalogs.parameters.subscribe((ev) => {
    if (ev?.kind === 'values' || ev?.kind === 'updated' || ev?.kind === 'removed') {
      configCacheByCatalog.delete(catalogs);
    }
  });

  const handle = Object.freeze({ providers, params });
  handlesByCatalog.set(catalogs, handle);
  metricStateByCatalog.set(catalogs, new Map());
  return handle;
}

export async function getEffectiveChatConfig(env, { catalogs = null, now = Date.now, requireAuthoritative = false, fresh = false, signal } = {}) {
  if (!catalogs?.parameters?.listParameters) {
    if(requireAuthoritative&&fresh)throw Object.assign(Error('CHAT_STORAGE_UNAVAILABLE'),{code:'CHAT_STORAGE_UNAVAILABLE'});
    return DEFAULT_CHAT_EFFECTIVE_CONFIG;
  }
  ensureChatAdminCatalogs(env, catalogs);
  const ts = now();
  const cached = configCacheByCatalog.get(catalogs);
  if (!fresh && cached && ts - cached.loadedAt < CACHE_TTL_MS) return cached.config;
  try {
    const snap = await catalogs.parameters.listParameters(signal);
    const map = Object.create(null);
    for (const item of snap?.items || []) {
      if (item && item.moduleId === 'chat-ai' && !item.sensitive) {
        map[item.id] = item.currentValue;
      }
    }
    const config = clampConfig(map);
    configCacheByCatalog.set(catalogs, { loadedAt: ts, config });
    return config;
  } catch {
    if(requireAuthoritative && (fresh || !cached || ts-cached.loadedAt>60000))throw Object.assign(Error('CHAT_STORAGE_UNAVAILABLE'),{code:'CHAT_STORAGE_UNAVAILABLE'});
    return cached?.config || DEFAULT_CHAT_EFFECTIVE_CONFIG;
  }
}

export async function recordChatProviderObservation(env, {
  serviceId,
  ok,
  latencyMs = null,
  errorCode = null,
  catalogs = null,
  repository = null,
  now = Date.now,
} = {}) {
  const providerId = SERVICE_PROVIDER[serviceId];
  if (!providerId) return;
  if (catalogs) {
    const handle = ensureChatAdminCatalogs(env, catalogs);
    if (handle) {
      const statsMap = metricStateByCatalog.get(catalogs);
      const prev = statsMap?.get(serviceId) || { successCount: 0, errorCount: 0, lastLatencyMs: null };
      const next = {
        successCount: prev.successCount + (ok ? 1 : 0),
        errorCount: prev.errorCount + (ok ? 0 : 1),
        lastLatencyMs: Number.isFinite(latencyMs) && latencyMs >= 0 ? Math.round(latencyMs * 100) / 100 : prev.lastLatencyMs,
      };
      statsMap?.set(serviceId, next);
      const status = ok ? 'HEALTHY' : (next.successCount > 0 ? 'DEGRADED' : 'UNAVAILABLE');
      const ts = now();
      try {
        handle.providers.updateService(serviceId, {
          status,
          updatedAt: ts,
          metrics: [
            { id: 'latency_ms', name: L('延遲', 'Latency', 'Latence', 'レイテンシ', 'Latencia', 'विलंब'), unit: L('毫秒', 'ms', 'ms', 'ms', 'ms', 'ms'), value: next.lastLatencyMs, updatedAt: ts, order: 1 },
            { id: 'success_count', name: L('成功次數', 'Successes', 'Succès', '成功回数', 'Éxitos', 'सफलता'), value: next.successCount, precision: 0, updatedAt: ts, order: 2 },
            { id: 'error_count', name: L('錯誤次數', 'Errors', 'Erreurs', 'エラー回数', 'Errores', 'त्रुटियाँ'), value: next.errorCount, precision: 0, updatedAt: ts, order: 3 },
          ],
        });
      } catch { /* catalog update must never break request path */ }
    }
  }
  if (repository?.recordProviderMetric) {
    // This request owns a DB02 permit until the repository's bounded cleanup
    // settles. Never detach its promise from the Worker invocation.
    try {
      await repository.recordProviderMetric({
      providerId,
      serviceId,
      ok: Boolean(ok),
      status: ok ? 'HEALTHY' : 'DEGRADED',
      latencyMs: Number.isFinite(latencyMs) && latencyMs >= 0 ? Math.round(latencyMs) : null,
      errorCode: errorCode || null,
      });
    } catch { /* optional observations must not change the model result */ }
  }
}
