import { buildSimpleWorkflow, composeNegative, composePositive } from '@/backends/comfyTemplates';
import { parseSize, pickSize, type Orientation } from '@/backends/size';
import { getContext } from '@/st/context';
import { type ComfyRunConn } from '@/state/settings';
import { encodeLayout, isLayoutText } from './mossLayout';

type JsonObject = Record<string, unknown>;
export type ComfyWorkflow = Record<string, JsonObject>;

export interface ComfyTemplateValues {
  prompt: string;
  /**
   * 角色的中文外貌(插件机械拼接,不来自 AI)。简易模式交给模板组装器;
   * 自定义模式追加在 %prompt% 尾部——那是这条链路上唯一"总是会被用上"的槽。
   * 空串 = 不拼,行为与改动前逐字一致。
   */
  appearance?: string;
  negative_prompt?: string;
  seed?: number;
  /** 自然语言部分;仅写入显式含 %nl% 的工作流,不自动拼进 %prompt%。 */
  nl?: string;
  /** 画面宽高;仅写入显式含 %width%/%height% 的工作流,缺省时工作流里写死的尺寸原样生效。 */
  width?: number;
  height?: number;
  /** 画幅方向;generateComfyImage 据此从渠道配置解析出 width/height。 */
  size?: Orientation;
}

export interface ComfyImageResult {
  url: string;
  filename: string;
  format: string;
  /** 浏览器直连使用 object URL 时释放资源；data URL 无需释放。 */
  revoke(): void;
}

const SUPPORTED_PLACEHOLDERS = new Set(['prompt', 'negative_prompt', 'seed', 'nl', 'width', 'height']);
const PLACEHOLDER_PATTERN = /%([a-z][a-z0-9_]*)%/g;
const SERVER_BASE = '/api/sd/comfy';
const POLL_INTERVAL_MS = 500;
const POLL_TIMEOUT_MS = 10 * 60 * 1000;
const READ_RETRY_DELAYS_MS = [750, 1500, 3000];
const TRANSIENT_READ_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * 生成随机种子（0 ≤ seed < 2^53，与 Python random.randint(0, 2**53 - 1) 同范围）。
 * 必须在发起生成时就生成并显式传值：部分节点（如部分采样器包装）不接受 -1 自动随机。
 */
export function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 53);
}

export class ComfyUIError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ComfyUIError';
  }
}

function isObject(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 解析并做最低限度的 API 工作流结构校验。 */
export function parseWorkflowTemplate(template: string): ComfyWorkflow {
  if (!template.trim()) throw new ComfyUIError('请先粘贴 ComfyUI API 格式工作流');

  let parsed: unknown;
  try {
    parsed = JSON.parse(template);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // 常见笔误：占位符写成了裸值（seed: %seed%），JSON 里必须是字符串（"%seed%"）
    const hint = detail.includes('%')
      ? '；placeholders must be written as strings, e.g. "seed": "%seed%" (quoted)'
      : '';
    throw new ComfyUIError(`Workflow JSON parse error: ${detail}${hint}`);
  }

  if (!isObject(parsed) || Object.keys(parsed).length === 0) {
    throw new ComfyUIError('工作流必须是非空的 JSON 对象');
  }

  const hasApiNode = Object.values(parsed).some(
    node => isObject(node) && typeof node.class_type === 'string' && isObject(node.inputs),
  );
  if (!hasApiNode) {
    throw new ComfyUIError('未找到 API 格式节点，请在 ComfyUI 中使用「Save (API Format)」导出');
  }

  return parsed as ComfyWorkflow;
}

function collectPlaceholders(value: unknown, found: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(PLACEHOLDER_PATTERN)) found.add(match[1]);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach(item => collectPlaceholders(item, found));
    return;
  }
  if (isObject(value)) Object.values(value).forEach(item => collectPlaceholders(item, found));
}

export function getWorkflowPlaceholders(template: string): string[] {
  const workflow = parseWorkflowTemplate(template);
  const found = new Set<string>();
  collectPlaceholders(workflow, found);
  return [...found].sort();
}

function replacePlaceholders(value: unknown, replacements: Record<string, string | number>): unknown {
  if (typeof value === 'string') {
    const exact = value.match(/^%([a-z][a-z0-9_]*)%$/);
    if (exact && Object.hasOwn(replacements, exact[1])) return replacements[exact[1]];

    return value.replace(PLACEHOLDER_PATTERN, (marker, name: string) =>
      Object.hasOwn(replacements, name) ? String(replacements[name]) : marker,
    );
  }
  if (Array.isArray(value)) return value.map(item => replacePlaceholders(item, replacements));
  if (isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replacePlaceholders(item, replacements)]));
  }
  return value;
}

/**
 * 把模板渲染成可提交工作流。先解析后递归替换，提示词中的引号和换行不会破坏 JSON；
 * 精确等于 %seed% / %width% / %height% 的字符串会被替换为数值，而不是字符串
 * （EmptyLatentImage 的 width/height 必须是数字）。
 *
 * 画幅是 opt-in 的：工作流没写 %width%/%height% 时完全不受影响，尺寸仍由工作流自己决定；
 * 写了却拿不到有效尺寸才报错，提示去面板补配置——静默按默认值出图会让用户以为设置生效了。
 */
export function renderWorkflowTemplate(template: string, values: ComfyTemplateValues): ComfyWorkflow {
  const workflow = parseWorkflowTemplate(template);
  const found = new Set<string>();
  collectPlaceholders(workflow, found);

  const unsupported = [...found].filter(name => !SUPPORTED_PLACEHOLDERS.has(name));
  if (unsupported.length) throw new ComfyUIError(`Workflow contains unsupported placeholders: ${unsupported.map(x => `%${x}%`).join(', ')}`);
  if (!found.has('prompt') && !found.has('nl')) {
    throw new ComfyUIError('%prompt% or %nl% placeholder missing from workflow');
  }

  const needsSize = found.has('width') || found.has('height');
  if (needsSize && !(values.width && values.height)) {
    throw new ComfyUIError('Workflow uses %width%/%height%; set portrait and landscape sizes on the ComfyUI channel page first (e.g. 832×1216)');
  }

  const seed = values.seed ?? randomSeed();
  const layout = isLayoutText(values.nl) ? encodeLayout(values.nl) : undefined;
  const rendered = replacePlaceholders(workflow, {
    prompt: values.prompt,
    negative_prompt: values.negative_prompt ?? '',
    // Semantic-only workflows (%nl% without %prompt%): fall back to the prompt value for nl.
    nl: layout ?? (values.nl?.trim() || (!found.has('prompt') ? values.prompt : values.nl ?? '')),
    width: values.width ?? 0,
    height: values.height ?? 0,
    seed,
  }) as ComfyWorkflow;
  if (layout) {
    const positive = nativePositive(workflow, found, values.prompt, layout);
    // Independent tag and layout nodes already received their own values.
    if (!positive.separate) applyNativePositive(workflow, rendered, positive.text, positive.combined);
  }
  return rendered;
}

// A single native slot takes the layout. With both macros present the author
// explicitly requested the character tags too. Preserve the shared field's
// order and separator, including the blank line in Moss 1.
function nativePositive(template: ComfyWorkflow, found: Set<string>, prompt: string, layout: string) {
  if (!found.has('prompt') || !found.has('nl')) return { text: layout, combined: false, separate: false };
  for (const node of Object.values(template)) {
    if (!isObject(node.inputs)) continue;
    for (const value of Object.values(node.inputs)) {
      if (typeof value !== 'string' || !value.includes('%prompt%') || !value.includes('%nl%')) continue;
      const text = value.replace(/%(prompt|nl)%/g, token => token === '%prompt%' ? prompt.trim() : layout).trim();
      return { text, combined: true, separate: false };
    }
  }
  return { text: [prompt.trim(), layout].filter(Boolean).join('\n\n'), combined: false, separate: true };
}

// Resolve positive string slots on the rendered copy only. A common MOSS graph
// joins a fixed style string to a PrimitiveStringMultiline before encoding.
// Replace that join's output for this request, including any SaveText consumer.
function applyNativePositive(template: ComfyWorkflow, rendered: ComfyWorkflow, positive: string, combined: boolean) {
  const nativeStrings = new Set<string>();
  for (const [id, node] of Object.entries(template)) {
    if (!isObject(node.inputs)) continue;
    const inputs = rendered[id].inputs as JsonObject;
    for (const [key, value] of Object.entries(node.inputs)) {
      if (typeof value !== 'string' || !/%(?:prompt|nl)%/.test(value)) continue;
      if (combined && !(value.includes('%prompt%') && value.includes('%nl%'))) continue;
      inputs[key] = positive;
      if (/^(PrimitiveString(Multiline)?|StringConcatenate)$/.test(String(node.class_type))) nativeStrings.add(id);
    }
  }
  for (const node of Object.values(rendered)) {
    if (node.class_type !== 'StringConcatenate' || !isObject(node.inputs)) continue;
    if (!Object.values(node.inputs).some(v => v === positive || (Array.isArray(v) && nativeStrings.has(v[0])))) continue;
    Object.assign(node.inputs, { string_a: positive, string_b: '', delimiter: '' });
  }
}

function endpoint(base: string, path: string): string {
  return `${base.trim().replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

async function responseError(response: Response, label: string): Promise<ComfyUIError> {
  const text = (await response.text().catch(() => '')).trim();
  return new ComfyUIError(`${label} (${response.status})${text ? `：${text.slice(0, 500)}` : ''}`, response.status);
}

/**
 * 请求通道自动选择。策略:
 * 1. 浏览器直连优先(延迟最低,不占 ST 服务端);
 * 2. 仅当请求「根本没送达后端」的网络级失败(fetch TypeError:CORS 拦截/拒连/断网)时,
 *    回退到 ST 后端转发;
 * 3. HTTP 状态错误是服务端真实反馈,不重试——转发过去结果一样;
 * 4. 用户主动取消(AbortError)一律直接抛出。
 * 两个通道都通时「优先浏览器直连」天然成立:直连成功就不试转发,无需探测、无缓存过期问题。
 */
function isNetworkError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return false;
  return error instanceof TypeError;
}

function requireContext() {
  const context = getContext();
  if (!context) throw new ComfyUIError('SillyTavern 上下文不可用');
  return context;
}

export interface ComfyTestResult {
  /** 实际打通的通道:browser=浏览器直连;server=ST 后端转发 */
  mode: 'browser' | 'server';
}

export async function testComfyConnection(conn: ComfyRunConn, signal?: AbortSignal): Promise<ComfyTestResult> {
  if (!conn.url.trim()) throw new ComfyUIError('请先填写 ComfyUI 服务地址');

  // 浏览器直连优先;仅网络级失败(CORS/拒连)才回退 ST 后端转发
  try {
    const response = await fetch(endpoint(conn.url, 'system_stats'), { signal });
    if (!response.ok) throw await responseError(response, '浏览器连接 ComfyUI 失败');
    return { mode: 'browser' };
  } catch (error) {
    if (!isNetworkError(error)) throw error;
  }

  const context = requireContext();
  const response = await fetch(`${SERVER_BASE}/ping`, {
    method: 'POST',
    headers: context.getRequestHeaders(),
    body: JSON.stringify({ url: conn.url.trim() }),
    signal,
  });
  if (!response.ok) throw await responseError(response, 'ST 后端连接 ComfyUI 失败');
  return { mode: 'server' };
}

interface ComfyOutputFile {
  filename: string;
  subfolder?: string;
  type?: string;
}

function findOutputFile(item: unknown): ComfyOutputFile | null {
  if (!isObject(item) || !isObject(item.outputs)) return null;
  for (const output of Object.values(item.outputs)) {
    if (!isObject(output)) continue;
    for (const key of ['images', 'gifs']) {
      const files = output[key];
      if (!Array.isArray(files)) continue;
      const file = files.find(x => isObject(x) && typeof x.filename === 'string');
      if (file) return file as unknown as ComfyOutputFile;
    }
  }
  return null;
}

function executionError(item: unknown): string | null {
  if (!isObject(item) || !isObject(item.status)) return null;
  if (item.status.status_str !== 'error') return null;
  const messages = item.status.messages;
  if (!Array.isArray(messages)) return 'ComfyUI 工作流执行失败';

  const details = messages
    .filter(message => Array.isArray(message) && message[0] === 'execution_error' && isObject(message[1]))
    .map(message => {
      const data = message[1] as JsonObject;
      return `${String(data.node_type ?? '节点')} [${String(data.node_id ?? '?')}]：${String(data.exception_message ?? data.exception_type ?? '执行失败')}`;
    });
  return details.length ? details.join('\n') : 'ComfyUI 工作流执行失败';
}

function executionCompleted(item: unknown): boolean {
  return isObject(item) && isObject(item.status) && item.status.completed === true;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('已取消', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('已取消', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function fileFormat(filename: string, mime = ''): string {
  const extension = filename.split('.').pop()?.toLowerCase();
  if (extension && /^[a-z0-9]+$/.test(extension)) return extension;
  return mime.split('/').pop()?.toLowerCase() || 'png';
}

/** Retry read-only operations after ComfyUI has accepted the render. */
async function retryResultRead<T>(
  task: string,
  signal: AbortSignal | undefined,
  read: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      const status = error instanceof ComfyUIError ? error.status : undefined;
      const transient = error instanceof TypeError || error instanceof SyntaxError
        || (status !== undefined && TRANSIENT_READ_STATUSES.has(status));
      if (signal?.aborted || !transient) throw error;

      const delay = READ_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new ComfyUIError(`Could not retrieve ComfyUI result for ${task}. The render was queued once. ${detail}`, status);
      }
      await abortableDelay(delay, signal);
    }
  }
}

async function readImage(
  conn: ComfyRunConn,
  file: ComfyOutputFile,
  task: string,
  signal?: AbortSignal,
): Promise<ComfyImageResult> {
  const query = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder ?? '',
    type: file.type ?? 'output',
  });
  const blob = await retryResultRead(task, signal, async () => {
    const response = await fetch(`${endpoint(conn.url, 'view')}?${query}`, { signal });
    if (!response.ok) throw await responseError(response, '读取 ComfyUI 输出图片失败');
    const image = await response.blob();
    if (!image.size) throw new TypeError('ComfyUI returned an empty image');
    return image;
  });
  signal?.throwIfAborted();
  const url = URL.createObjectURL(blob);
  return {
    url,
    filename: file.filename,
    format: fileFormat(file.filename, blob.type),
    revoke: () => URL.revokeObjectURL(url),
  };
}

async function generateViaServer(
  conn: ComfyRunConn,
  workflow: ComfyWorkflow,
  signal?: AbortSignal,
): Promise<ComfyImageResult> {
  const context = requireContext();
  const response = await fetch(`${SERVER_BASE}/generate`, {
    method: 'POST',
    headers: context.getRequestHeaders(),
    body: JSON.stringify({
      url: conn.url.trim(),
      prompt: JSON.stringify({ prompt: workflow }),
    }),
    signal,
  });
  if (!response.ok) throw await responseError(response, 'ComfyUI 生图失败');

  const data = (await response.json()) as { format?: unknown; data?: unknown };
  if (typeof data.data !== 'string' || !data.data) throw new ComfyUIError('ST 后端未返回图片数据');
  const format = typeof data.format === 'string' && data.format ? data.format.toLowerCase() : 'png';
  return {
    url: `data:image/${format === 'jpg' ? 'jpeg' : format};base64,${data.data}`,
    filename: `comfy-${Date.now()}.${format}`,
    format,
    revoke() {},
  };
}

async function queueDirect(
  conn: ComfyRunConn,
  workflow: ComfyWorkflow,
  signal?: AbortSignal,
): Promise<string> {
  const queued = await fetch(endpoint(conn.url, 'prompt'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow }),
    signal,
  });
  if (!queued.ok) throw await responseError(queued, 'ComfyUI 拒绝了工作流');
  const queuedData = (await queued.json()) as { prompt_id?: unknown; node_errors?: unknown };
  if (typeof queuedData.prompt_id !== 'string' || !queuedData.prompt_id) {
    throw new ComfyUIError(`ComfyUI 未返回 prompt_id${queuedData.node_errors ? `：${JSON.stringify(queuedData.node_errors).slice(0, 500)}` : ''}`);
  }
  return queuedData.prompt_id;
}

/** GET /queue 的条目形如 [number, prompt_id, prompt, extra_data, outputs_to_execute]。 */
type QueueEntry = [number, string, ...unknown[]];

interface QueuePosition {
  /** 任务正在执行。 */
  running: boolean;
  /** 前面还有几个任务;running 时为 0;任务已不在队列(执行完/被删)为 null。 */
  ahead: number | null;
}

function isQueueEntry(value: unknown): value is QueueEntry {
  return Array.isArray(value) && typeof value[1] === 'string';
}

/**
 * 查任务在 ComfyUI 服务端队列里的位置。
 * 取不到/解析不了一律返回 null——排队位置只是展示信息,不值得中断出图(降级优先)。
 *
 * 「前面几个」按优先级序号(条目 index 0)比较,不用数组下标:
 * queue_pending 是堆结构的原始快照,列表顺序不等于执行顺序。
 */
async function fetchQueuePosition(
  conn: ComfyRunConn,
  promptId: string,
  signal?: AbortSignal,
): Promise<QueuePosition | null> {
  try {
    const response = await fetch(endpoint(conn.url, 'queue'), { signal });
    if (!response.ok) return null;
    const data = (await response.json()) as JsonObject;
    // 两个键都必须是数组才算有效快照(空数组 = 队列真的空了,是有效信息)。
    // 形状不对 = 响应不可信,按「位置未知」处理——不能当成「任务已结束」,
    // 否则取消时会只发 delete,漏掉对正在跑的任务的中断。
    if (!Array.isArray(data.queue_running) || !Array.isArray(data.queue_pending)) return null;
    const running = data.queue_running.filter(isQueueEntry);
    const pending = data.queue_pending.filter(isQueueEntry);

    if (running.some(entry => entry[1] === promptId)) return { running: true, ahead: 0 };
    const mine = pending.find(entry => entry[1] === promptId);
    if (!mine) return { running: false, ahead: null };
    // 正在执行的那个也算在前面
    const ahead = pending.filter(entry => entry[0] < mine[0]).length + running.length;
    return { running: false, ahead };
  } catch {
    return null;
  }
}

/**
 * 取消一个已入队的任务。
 *
 * 必须分情况——ComfyUI 的两个接口各管一段,用错了会取消到别人:
 * - 任务还在排队 → POST /queue {delete:[id]} 把它摘出队列;`/interrupt` 对它无效。
 * - 任务正在执行 → POST /interrupt 中断,并带上 prompt_id。
 * - 队列位置查不到(接口 502/解析失败,position=null):**两条都发**。
 *   delete 摘不到是无害空操作;interrupt 带 prompt_id,新版据此校验,只有确实在跑的
 *   才会被中断。若只发 delete,「正在跑但查不到位置」会漏中断、白烧 GPU 到跑完。
 *
 * 反过来若不查队列就无脑 /interrupt:并发出图时取消排在后面的任务,
 * 打断的会是正在跑的**别的**任务(旧版无视 body 里的 prompt_id,必现)。
 *
 * 残留竞态(已知、可接受):查队列与发 interrupt 之间有一个往返,期间我们的任务可能刚跑完、
 * 下一个刚开始——此时旧版 ComfyUI(无视 prompt_id)会误伤下一个任务。
 * 带上 prompt_id 让新版免疫;旧版无法从客户端根治(没有「按 id 中断」的接口),
 * 故只在确认自己在跑时才发 interrupt,把窗口压到最小。
 */
async function cancelPrompt(conn: ComfyRunConn, promptId: string): Promise<void> {
  // 此处不传 signal:调用方的 signal 正是「已取消」本身,带上会让清理请求当场夭折。
  const position = await fetchQueuePosition(conn, promptId);
  const post = (path: string, body: JsonObject) =>
    fetch(endpoint(conn.url, path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  try {
    if (position?.running) {
      await post('interrupt', { prompt_id: promptId });
      return;
    }
    if (position) {
      // 位置已确认:在排队(ahead>=0)或已结束(ahead=null),都只需摘队列
      await post('queue', { delete: [promptId] });
      return;
    }
    // 位置未知:两条都发,谁生效算谁
    await Promise.allSettled([
      post('queue', { delete: [promptId] }),
      post('interrupt', { prompt_id: promptId }),
    ]);
  } catch {
    /* 取消是尽力而为:网络失败就让它跑完,结果没人接收 */
  }
}

export interface ComfyProgressHooks {
  /** 排队位置变化:0=已在执行,n>0=前面还有 n 个,null=未知。 */
  onQueue?(ahead: number | null): void;
}

async function pollDirectResult(
  conn: ComfyRunConn,
  promptId: string,
  signal?: AbortSignal,
  hooks?: ComfyProgressHooks,
): Promise<ComfyImageResult> {
  const onAbort = () => {
    void cancelPrompt(conn, promptId);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const startedAt = Date.now();
    let file: ComfyOutputFile | null = null;
    // 一旦观察到自己在执行就不再查队列:位置信息已无意义,省掉每轮一次请求
    let watchQueue = !!hooks?.onQueue;
    while (!file) {
      if (Date.now() - startedAt > POLL_TIMEOUT_MS) throw new ComfyUIError('等待 ComfyUI 结果超时（10 分钟）');
      const history = await retryResultRead(`job ${promptId}`, signal, async () => {
        const response = await fetch(endpoint(conn.url, `history/${encodeURIComponent(promptId)}`), { signal });
        if (!response.ok) throw await responseError(response, '读取 ComfyUI 任务状态失败');
        return (await response.json()) as JsonObject;
      });
      const item = history[promptId];
      const error = executionError(item);
      if (error) throw new ComfyUIError(error);
      file = findOutputFile(item);
      if (!file && executionCompleted(item)) {
        throw new ComfyUIError('工作流已执行完成，但没有找到图片输出；请确认工作流包含 SaveImage 或 PreviewImage 节点');
      }
      if (file) break;
      if (watchQueue) {
        const position = await fetchQueuePosition(conn, promptId, signal);
        hooks?.onQueue?.(position?.ahead ?? null);
        if (position?.running || position?.ahead === null) watchQueue = false;
      }
      await abortableDelay(POLL_INTERVAL_MS, signal);
    }

    return await readImage(conn, file, `job ${promptId}`, signal);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Native proxy recovery requires a transport error that identifies an existing result. */
async function recoverServerResult(
  conn: ComfyRunConn,
  error: unknown,
  signal?: AbortSignal,
  hooks?: ComfyProgressHooks,
): Promise<ComfyImageResult> {
  if (!(error instanceof ComfyUIError) || error.status !== 500 || signal?.aborted) throw error;
  const match = /request to (https?:\/\/\S+) failed\b|error sending request for url \((https?:\/\/[^)\s]+)\)/i.exec(error.message);
  if (!match) throw error;

  let base: URL;
  let failed: URL;
  try {
    base = new URL(conn.url.trim());
    failed = new URL(match[1] ?? match[2]);
  } catch {
    throw error;
  }
  const prefix = `${base.pathname.replace(/\/+$/, '')}/`;
  if (failed.origin !== base.origin || !failed.pathname.startsWith(prefix) || failed.username || failed.password) {
    throw error;
  }
  const path = failed.pathname.slice(prefix.length);
  const history = /^history\/([a-zA-Z0-9_-]{1,128})$/.exec(path);
  if (history) return pollDirectResult(conn, history[1], signal, hooks);

  const filename = failed.searchParams.get('filename');
  if (path === 'view' && filename) {
    return readImage(conn, {
      filename,
      subfolder: failed.searchParams.get('subfolder') ?? '',
      type: failed.searchParams.get('type') || 'output',
    }, `file ${filename}`, signal);
  }
  throw error;
}

/**
 * 自定义模式的提示词入参:中文外貌并进 %prompt%(那里一定存在,%nl% 可有可无)。
 *
 * 抽成函数是为了让「记录用的全文」与「真正提交的全文」共用同一处拼装 ——
 * 两处各写一遍同样的 join 迟早会漂,而历史里记错的值比没有更坏。
 */
function previewTemplateValues(values: ComfyTemplateValues): { prompt: string } {
  if (isLayoutText(values.nl)) return { prompt: values.prompt };
  const appearance = (values.appearance ?? '').trim();
  return {
    prompt: appearance ? [values.prompt.trim(), appearance].filter(Boolean).join(', ') : values.prompt,
  };
}

/** 最终提交的提示词全文(供请求历史落账)。 */
export interface ComfyPromptPreview {
  positive: string;
  negative: string;
}

/**
 * 算出这次**将要**提交的提示词全文。纯函数,不碰网络,可在发请求前调用。
 *
 * 简易模式直接走 composePositive/composeNegative(与 buildSimpleWorkflow 同一对函数);
 * 自定义模式没法从工作流反推出「最终文本」(同一段文本可能被多节点共用、也可能被节点
 * 自己加料),故回报**送进占位符的那个值** —— 那才是用户能看懂、也能对照排查的东西。
 */
export function previewComfyPrompt(conn: ComfyRunConn, values: ComfyTemplateValues): ComfyPromptPreview {
  // **本函数绝不抛**:它只服务于「记录」,而提交路径自己会做全部校验并抛出恰当的错。
  // 预览先抛会让「工作流没填好」这类错误的出处变成历史埋点,还会抢在真正的校验之前
  // 把请求拦掉 —— 报错文案与优先级都跟着变。算不出来就给空串,让主流程照常走到它该走的地方。
  try {
    if (conn.mode === 'simple') {
      const simpleValues = {
        prompt: values.prompt,
        nl: values.nl,
        appearance: values.appearance,
        negative: values.negative_prompt,
        seed: values.seed ?? 0,
        width: values.width ?? 0,
        height: values.height ?? 0,
      };
      return {
        positive: composePositive(conn.simple, simpleValues),
        negative: composeNegative(conn.simple, simpleValues),
      };
    }
    if (isLayoutText(values.nl)) {
      const template = parseWorkflowTemplate(conn.workflow);
      const found = new Set<string>();
      collectPlaceholders(template, found);
      const positive = nativePositive(template, found, values.prompt, encodeLayout(values.nl)).text;
      return { positive, negative: (values.negative_prompt ?? '').trim() };
    }
    const { prompt } = previewTemplateValues(values);
    // 工作流用到了 %nl% 才拼进去 —— 与 renderWorkflowTemplate 的实际替换口径一致
    const nl = (values.nl ?? '').trim();
    const usesNl = getWorkflowPlaceholders(conn.workflow).includes('nl');
    return {
      positive: usesNl && nl ? `${prompt}, ${nl}` : prompt,
      negative: (values.negative_prompt ?? '').trim(),
    };
  } catch {
    return { positive: '', negative: '' };
  }
}

export async function generateComfyImage(
  conn: ComfyRunConn,
  values: ComfyTemplateValues,
  signal?: AbortSignal,
  hooks?: ComfyProgressHooks,
): Promise<ComfyImageResult> {
  if (!conn.url.trim()) throw new ComfyUIError('请先填写 ComfyUI 服务地址');
  if (!values.prompt.trim()) throw new ComfyUIError('正向提示词不能为空');
  // 按方向取渠道配置里的尺寸;解析不出就传空,由 renderWorkflowTemplate 决定是报错还是无视
  // (工作流没用 %width%/%height% 时,尺寸配错了也不该妨碍出图)
  const size = values.width && values.height
    ? { width: values.width, height: values.height }
    : parseSize(pickSize(conn, values.size ?? 'portrait'));
  // 两模式互斥的分叉点:simple 由模板组装(无占位符),custom 走宏渲染。
  // 汇合点即「拿到可提交 JSON」,之后的排队/轮询/取消完全共用。
  let workflow: ComfyWorkflow;
  if (conn.mode === 'simple') {
    try {
      workflow = buildSimpleWorkflow(conn.simple, {
        prompt: values.prompt,
        nl: values.nl,
        appearance: values.appearance,
        negative: values.negative_prompt,
        seed: values.seed ?? randomSeed(),
        width: size?.width ?? 0,
        height: size?.height ?? 0,
      });
    } catch (error) {
      throw new ComfyUIError(error instanceof Error ? error.message : String(error));
    }
  } else {
    // 自定义模式没有"角色外貌"这个槽位,只能并进 %prompt%:它至少在工作流里一定存在
    // (renderWorkflowTemplate 强制要求),而 %nl% 是可有可无的。
    const preview = previewTemplateValues(values);
    workflow = renderWorkflowTemplate(conn.workflow, { ...values, ...preview, ...size });
  }

  // Probe connectivity before submission. A failed POST can still have queued a render.
  signal?.throwIfAborted();
  try {
    await fetch(endpoint(conn.url, 'system_stats'), { signal });
  } catch (error) {
    if (signal?.aborted || !isNetworkError(error)) throw error;
    try {
      return await generateViaServer(conn, workflow, signal);
    } catch (serverError) {
      return recoverServerResult(conn, serverError, signal, hooks);
    }
  }

  signal?.throwIfAborted();
  const promptId = await queueDirect(conn, workflow, signal);
  return pollDirectResult(conn, promptId, signal, hooks);
}
