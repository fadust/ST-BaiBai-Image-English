/**
 * Update check: compares the local version with the version in the remote GitHub repo's manifest.json.
 * If a newer version exists, prompts the user; on confirmation, updates through ST's extension update API and reloads.
 */

import { getContext } from '@/st/context';
import { PLUGIN_VERSION } from '@/version';
import { reactive } from 'vue';

const CURRENT_VERSION = PLUGIN_VERSION;
export const REMOTE_MANIFEST_URL = 'https://raw.githubusercontent.com/fadust/ST-BaiBai-Image-English/main/manifest.json';

export const updateState = reactive({
  current: CURRENT_VERSION,
  latest: '',
  available: false,
  checking: false,
  checked: false,
  upstream: '',
  warning: '',
  installBlocked: false,
  updating: false,
});

let checkedThisSession = false;

export function isNewer(a: string, b: string): boolean {
  if (!a || !b) return false;
  const parse = (raw: string) => /^(\d+(?:\.\d+)*)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(raw.trim());
  const remote = parse(a);
  const current = parse(b);
  if (!remote || !current) return false;
  const left = remote[1].split('.').map(Number);
  const right = current[1].split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff) return diff > 0;
  }
  // A stable release supersedes every release candidate with the same core version.
  if (!remote[2] || !current[2]) return !remote[2] && !!current[2];
  const pre = remote[2].split('.');
  const installed = current[2].split('.');
  for (let i = 0; i < Math.min(pre.length, installed.length); i++) {
    if (pre[i] === installed[i]) continue;
    const n = /^\d+$/.test(pre[i]);
    const m = /^\d+$/.test(installed[i]);
    if (n !== m) return !n;
    return n ? Number(pre[i]) > Number(installed[i]) : pre[i] > installed[i];
  }
  return pre.length > installed.length;
}

async function readRemoteVersion(): Promise<string> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`${REMOTE_MANIFEST_URL}?t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) return '';
      const manifest = (await response.json()) as { version?: string };
      return String(manifest.version ?? '').trim();
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return '';
  }
}

// Advance only after an upstream reconciliation, including changes without a version bump.
export const RECONCILED_UPSTREAM = '65350fa55077057fff80a38289641513ead2d11a';
export const UPSTREAM_HEAD_URL = 'https://api.github.com/repos/baibai-git/ST-BaiBai-Image/commits/HEAD';

async function readUpstream(): Promise<string> {
  try {
    const response = await fetch(UPSTREAM_HEAD_URL, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return '';
    const { sha } = await response.json();
    return /^[a-f0-9]{40}$/i.test(sha) ? sha : '';
  } catch { return ''; }
}

export async function checkForUpdate(force = false): Promise<void> {
  if (updateState.checking || updateState.updating || (checkedThisSession && !force)) return;
  updateState.checking = true;
  try {
    const [latest, upstream] = await Promise.all([readRemoteVersion(), readUpstream()]);
    updateState.latest = latest;
    updateState.upstream = upstream;
    updateState.available = isNewer(latest, CURRENT_VERSION);
    updateState.warning = /[-+]local/i.test(CURRENT_VERSION) ? 'This is a local build. Back up your changes before updating.' : '';
    updateState.installBlocked = false;
    if (updateState.available) {
      try {
        const { commit } = await verifyInstallation();
        const changed = await changedAssets(commit);
        if (changed.length) updateState.warning = 'Local modifications detected in ' + changed.join(', ') + '. Back them up before updating.';
      } catch (error) {
        updateState.warning = error instanceof Error ? error.message : String(error);
        updateState.installBlocked = true;
      }
    }
    checkedThisSession = true;
    updateState.checked = true;
  } finally {
    updateState.checking = false;
  }
}

function extensionFolderName(): string {
  try {
    const path = new URL(import.meta.url).pathname;
    const marker = '/third-party/';
    const markerIndex = path.indexOf(marker);
    if (markerIndex >= 0) {
      const folder = path.slice(markerIndex + marker.length).split('/')[0];
      if (folder) return decodeURIComponent(folder);
    }
  } catch {
    // Fall back to a fixed folder name when parsing fails.
  }
  return 'ST-BaiBai-Image-English';
}

async function discoverExtensionType(folder: string): Promise<'global' | 'local' | 'system' | null> {
  try {
    const headers = getContext()?.getRequestHeaders?.() ?? {};
    const response = await fetch('/api/extensions/discover', {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const extensions = (await response.json()) as Array<{ name?: string; type?: string }>;
    const extension = extensions.find(item => item.name === `third-party/${folder}`);
    return extension?.type === 'global' || extension?.type === 'local' || extension?.type === 'system'
      ? extension.type
      : null;
  } catch {
    return null;
  }
}

async function verifyInstallation() {
  const folder = extensionFolderName();
  const type = await discoverExtensionType(folder);
  if (type !== 'local' && type !== 'global') throw new Error('Could not identify the installation in SillyTavern.');
  const body = JSON.stringify({ extensionName: folder, global: type === 'global' });
  const headers = getContext()?.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' };
  const response = await fetch('/api/extensions/version', { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('SillyTavern could not verify the installed repository.');
  const { remoteUrl, currentBranchName, currentCommitHash } = await response.json();
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:)fadust\/ST-BaiBai-Image-English(?:\.git)?\/?$/i.test(remoteUrl)
      || currentBranchName !== 'main' || !/^[a-f0-9]{40}$/i.test(currentCommitHash)) {
    throw new Error('Update unavailable for this installation. SillyTavern must be tracking the English repository on main.');
  }
  return { body, headers, commit: currentCommitHash as string };
}

async function changedAssets(commit: string): Promise<string[]> {
  const files = ['manifest.json', 'dist/index.js', 'dist/index.css'];
  const text = async (url: string) => {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Could not check installed assets for local changes. Verify your backup before updating.');
    return (await response.text()).replace(/\r\n/g, '\n');
  };
  const checks = await Promise.allSettled(files.map(async file => {
    const [local, published] = await Promise.all([
      text(new URL('../' + file, import.meta.url).href),
      text('https://raw.githubusercontent.com/fadust/ST-BaiBai-Image-English/' + commit + '/' + file),
    ]);
    return local !== published;
  }));
  const changed = files.filter((_, index) => checks[index].status === 'fulfilled' && checks[index].value);
  if (!changed.length && checks.some(check => check.status === 'rejected')) {
    updateState.warning = 'Local changes could not be ruled out. Back up your installation before updating.';
  }
  return changed;
}

export async function performUpdate(): Promise<void> {
  if (updateState.updating || updateState.checking || !updateState.available || updateState.installBlocked) throw new Error('No verified English update is ready.');
  updateState.updating = true;
  try {
    const { body, headers } = await verifyInstallation();
    const response = await fetch('/api/extensions/update', {
      method: 'POST',
      headers,
      body,
    });
    if (!response.ok) {
      const message = await response.text().catch(() => '');
      throw new Error(message || response.statusText || `HTTP ${response.status}`);
    }
    updateState.available = false;
    setTimeout(() => location.reload(), 800);
  } finally {
    updateState.updating = false;
  }
}
