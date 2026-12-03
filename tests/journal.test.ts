import { describe, expect, it, vi } from 'vitest';
import { MemosClient } from '../src/client';
import { SyncEngine } from '../src/sync';
import { emptyState } from '../src/types';
import { journalDay, journalSettings } from '../src/journal';
import { dates, MemoryVault, now, rawMemo, response, settings, transportFor } from './helpers';

const path = 'Journal/2026-10-13.md';
const original = '---\ntags: [日记]\n---\n\n# 今天\n\n我的手写内容。  \n';
function setup(remote: unknown[] = [rawMemo()], io = new MemoryVault()) {
  io.files.set(path, original);
  const config = journalSettings(settings({ mode: 'individual' }));
  const engine = new SyncEngine(io, new MemosClient(config, transportFor(remote)), dates, now);
  return { io, config, engine };
}

describe('Journal date resolution and managed append', () => {
  it('defaults to disabled and resolves an old journal date independently of today', () => {
    expect(settings().journalEnabled).toBe(false);
    expect(journalDay('Journal/2026-01-03.md', settings())).toBe('2026-01-03');
    expect(journalDay('Journal/2026/01/2026-01-03.md', settings({ journalDateFormat: 'YYYY/MM/YYYY-MM-DD' }))).toBe('2026/01/2026-01-03');
    expect(journalDay('2026-01-03.md', settings({ journalFolder: '' }))).toBe('2026-01-03');
  });
  it('rejects non-journals, invalid dates, incorrect nesting and ambiguous formats', () => {
    for (const candidate of ['JournalOther/2026-10-13.md', 'Journal/notes.md', 'Journal/2026-02-30.md', 'Journal/2026/2026-10-13.md']) {
      expect(() => journalDay(candidate, settings())).toThrow();
    }
    expect(() => journalSettings(settings({ journalDateFormat: 'YYYY-MM' }))).toThrow();
    expect(() => journalSettings(settings({ journalDateFormat: '[YYYY-MM-DD]' }))).toThrow();
  });
  it('appends after all existing content, preserves YAML and updates without duplicate blocks', async () => {
    const { io, config, engine } = setup();
    const first = await engine.run(config, emptyState(), { day: '2026-10-13', journal: { path } });
    expect(io.files.get(path)!.startsWith(original)).toBe(true);
    expect(io.files.get(path)).toContain('## 当天 Memos');
    expect(io.files.get(path)).not.toContain('memos_id:');
    const writes = io.writes;
    const second = await engine.run(config, first.state, { day: '2026-10-13', journal: { path } });
    expect(second.report.unchanged).toBe(1); expect(io.writes).toBe(writes);
    expect(io.files.get(path)!.match(/:start -->/g)).toHaveLength(1);
    const changed = new SyncEngine(io, new MemosClient(config, transportFor([rawMemo('one', { content: '更新后的记录' })])), dates, now);
    await changed.run(config, second.state, { day: '2026-10-13', journal: { path } });
    expect(io.files.get(path)).toContain('更新后的记录'); expect(io.files.get(path)).not.toContain('Memo one');
  });
  it('uses local midnight boundaries and ignores daysLimit for the selected historical day', async () => {
    const remote = [
      rawMemo('before', { createTime: '2026-10-12T15:59:59Z' }),
      rawMemo('start', { createTime: '2026-10-12T16:00:00Z' }),
      rawMemo('end', { createTime: '2026-10-13T15:59:59Z' }),
      rawMemo('after', { createTime: '2026-10-13T16:00:00Z' })
    ];
    const { io, config } = setup(remote);
    config.daysLimit = 1;
    const engine = new SyncEngine(io, new MemosClient(config, transportFor(remote)), dates, () => new Date('2026-12-03T04:00:00Z'));
    const result = await engine.run(config, emptyState(), { day: '2026-10-13', journal: { path } });
    expect(result.report.selected).toBe(2);
    expect(io.files.get(path)).toContain('Memo start'); expect(io.files.get(path)).toContain('Memo end');
    expect(io.files.get(path)).not.toContain('Memo before'); expect(io.files.get(path)).not.toContain('Memo after');
  });
  it('does not create a heading for an empty day or any missing journal', async () => {
    const { io, config, engine } = setup([]);
    await engine.run(config, emptyState(), { day: '2026-10-13', journal: { path } });
    expect(io.files.get(path)).toBe(original);
    io.files.clear();
    const missing = await new SyncEngine(io, new MemosClient(config, transportFor([rawMemo()])), dates, now).run(config, emptyState(), { journal: {} });
    expect(missing.report.selected).toBe(0); expect(io.files.size).toBe(0); expect(io.folders.size).toBe(0);
  });
  it('rejects a moved manual target before fetching or downloading', async () => {
    const { io, config } = setup(); io.files.clear();
    const transport = vi.fn(transportFor([rawMemo()]));
    const engine = new SyncEngine(io, new MemosClient(config, transport), dates, now);
    await expect(engine.run(config, emptyState(), { day: '2026-10-13', journal: { path } })).rejects.toThrow('当前日记');
    expect(transport).not.toHaveBeenCalled(); expect(io.files.size).toBe(0);
  });
  it('preserves concurrent handwriting but reports local modifications to the managed region', async () => {
    const { io, config, engine } = setup();
    const first = await engine.run(config, emptyState(), { day: '2026-10-13', journal: { path } });
    const changed = new SyncEngine(io, new MemosClient(config, transportFor([rawMemo('one', { content: '远端更新' })])), dates, now);
    io.beforeProcess = note => { io.files.set(note, `手写补充\n\n${io.files.get(note)}`); };
    const second = await changed.run(config, first.state, { day: '2026-10-13', journal: { path } });
    expect(second.report.written).toBe(1); expect(io.files.get(path)).toContain('手写补充'); expect(io.files.get(path)).toContain('远端更新');
    io.beforeProcess = undefined;
    io.files.set(path, io.files.get(path)!.replace('远端更新', '我的区域内修改'));
    const third = await engine.run(config, second.state, { day: '2026-10-13', journal: { path } });
    expect(third.report.conflicts).toEqual([path]); expect(io.files.get(path)).toContain('我的区域内修改');
  });
  it('does not recreate a journal deleted during an attachment download', async () => {
    const { io, config } = setup();
    const transport = async (request: { url: string }) => {
      if (request.url.includes('/api/v1/memos?')) return response({ memos: [rawMemo('one', { attachments: [{ name: 'attachments/a', filename: 'a.png', type: 'image/png' }] })] });
      io.files.delete(path); return response({});
    };
    const result = await new SyncEngine(io, new MemosClient(config, transport), dates, now).run(config, emptyState(), { day: '2026-10-13', journal: { path } });
    expect(io.files.has(path)).toBe(false); expect(result.report.failures.some(f => f.kind === 'note')).toBe(true);
  });
  it('reuses the main snapshot and attachment paths while keeping independent managed state', async () => {
    const io = new MemoryVault(); io.files.set(path, original);
    const config = settings({ mode: 'individual' });
    const transport = vi.fn(async (request: { url: string }) => request.url.includes('/api/v1/memos?')
      ? response({ memos: [rawMemo('one', { content: '![](/file/attachments/a)', attachments: [{ name: 'attachments/a', filename: 'a.png', type: 'image/png' }] })] }) : response({}));
    const primary = await new SyncEngine(io, new MemosClient(config, transport), dates, now).run(config, emptyState());
    const journal = await new SyncEngine(io, new MemosClient(config, transport), dates, now).run(journalSettings(config), emptyState(), { journal: {}, snapshot: primary.snapshot, attachments: primary.state.attachments });
    expect(transport).toHaveBeenCalledTimes(2); expect(io.binaries.size).toBe(1); expect(journal.report.downloaded).toBe(0);
    expect(journal.state.scope).not.toBe(primary.state.scope);
    expect(io.files.get(path)).toContain(Object.values(primary.state.attachments!)[0]);
  });
  it('previews Journal changes without writing notes, downloading attachments or mutating the input state', async () => {
    const { io, config, engine } = setup();
    const previous = emptyState();
    const preview = await engine.preview(config, previous, { day: '2026-10-13', journal: { path } });
    expect(preview.changes).toEqual([{ action: 'update', path }]);
    expect(io.files.get(path)).toBe(original); expect(io.writes).toBe(0); expect(previous).toEqual(emptyState());
  });
});
