import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkForUpdate, isNewer, performUpdate, RECONCILED_UPSTREAM, REMOTE_MANIFEST_URL, UPSTREAM_HEAD_URL, updateState } from './update';

describe('isNewer', () => {
  it('compares numeric version segments', () => {
    expect(isNewer('0.6.0', '0.6.0-rc.1')).toBe(true);
    expect(isNewer('0.6.0-rc.2', '0.6.0')).toBe(false);
    expect(isNewer('0.6.0-rc.10', '0.6.0-rc.2')).toBe(true);
    expect(isNewer('0.1.3', '0.1.2')).toBe(true);
    expect(isNewer('0.1', '0.1.0')).toBe(false);
    expect(isNewer('1.0.0', '1.0.1')).toBe(false);
  });
});

vi.mock('@/st/context', () => ({ getContext: () => ({ getRequestHeaders: () => ({}) }) }));

describe('read-only monitoring and confirmed English updates', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function server(version: string, remoteUrl = 'https://github.com/fadust/ST-BaiBai-Image-English.git') {
    const fetchMock = vi.fn(async (url: string, _opts?: RequestInit) => {
      if (url.startsWith(REMOTE_MANIFEST_URL)) return Response.json({ version });
      if (url === UPSTREAM_HEAD_URL) return Response.json({ sha: '7'.repeat(40) });
      if (url === '/api/extensions/discover') return Response.json([{ name: 'third-party/ST-BaiBai-Image-English', type:'local' }]);
      if (url === '/api/extensions/version') return Response.json({ remoteUrl, currentCommitHash: 'a'.repeat(40), currentBranchName: 'main' });
      if (url === '/api/extensions/update') return Response.json({ shortCommitHash:'1234567' });
      return new Response(url.startsWith('file:') && url.endsWith('index.js') ? 'local' : 'remote');
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('detects an unversioned upstream change without enabling installation', async () => {
    const fetchMock = server(updateState.current);
    await checkForUpdate(true);
    expect(REMOTE_MANIFEST_URL).toBe('https://raw.githubusercontent.com/fadust/ST-BaiBai-Image-English/main/manifest.json');
    expect(updateState.upstream).toBe('7'.repeat(40));
    expect(updateState.upstream).not.toBe(RECONCILED_UPSTREAM);
    expect(updateState.available).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(performUpdate()).rejects.toThrow('No verified');
  });

  it('warns about local changes and requires a separate action before the ST update', async () => {
    const fetchMock = server('99.0.0');
    await checkForUpdate(true);
    expect(updateState.warning).toContain('dist/index.js');
    expect(updateState.available).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/extensions/update')).toBe(false);
    vi.useFakeTimers();
    await performUpdate();
    expect(fetchMock).toHaveBeenCalledWith('/api/extensions/update', expect.objectContaining({
      method: 'POST', body: JSON.stringify({extensionName:'ST-BaiBai-Image-English', global:false}),
    }));
  });

  it('never pulls the original repository', async () => {
    const fetchMock = server('99.0.0','https://github.com/baibai-git/ST-BaiBai-Image.git');
    await checkForUpdate(true);
    expect(updateState.installBlocked).toBe(true);
    await expect(performUpdate()).rejects.toThrow('No verified');
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/extensions/update')).toBe(false);
  });
});
