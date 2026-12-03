import { moment } from 'obsidian';
import type { Settings } from './types';
import { vaultPath } from './utils';

export function journalSettings(settings: Settings): Settings {
  const folder = vaultPath(settings.journalFolder, true);
  const format = settings.journalDateFormat;
  if (!format.trim() || /[\r\n]/.test(format)) throw new Error('请填写有效的 Journal 日记日期格式，例如 YYYY-MM-DD。');
  const samples = ['2026-10-13', '2026-10-14', '2026-11-13', '2027-10-13'];
  const names = samples.map(date => moment(date).format(format));
  if (new Set(names).size !== samples.length) throw new Error('Journal 日期格式必须区分年、月、日。');
  for (let index = 0; index < names.length; index++) {
    vaultPath(`${names[index]}.md`);
    const parsed = moment(names[index], format, true);
    if (!parsed.isValid() || parsed.format('YYYY-MM-DD') !== samples[index]) throw new Error('Journal 日期格式必须能准确解析年月日，例如 YYYY-MM-DD。');
  }
  if (!settings.journalHeading.trim() || /[\r\n]/.test(settings.journalHeading)) throw new Error('Journal 区域标题不能为空或包含换行。');
  return { ...settings, mode: 'daily', followDailyNotes: false, syncFolder: folder, dateFormat: format,
    heading: settings.journalHeading.trim(), templatePath: '', noteProperties: false };
}

/** Resolve the file's date, never its creation/modified time or today's date. */
export function journalDay(path: string, settings: Settings): string {
  const effective = journalSettings(settings);
  const prefix = effective.syncFolder ? `${effective.syncFolder}/` : '';
  if (!path.startsWith(prefix) || !path.endsWith('.md')) throw new Error('请先打开 Journal 目录中的日记文件。');
  const day = path.slice(prefix.length, -3);
  const parsed = moment(day, effective.dateFormat, true);
  if (!parsed.isValid() || parsed.format(effective.dateFormat) !== day) throw new Error(`无法从当前文件名识别日记日期，请检查 Journal 日期格式（${effective.dateFormat}）。`);
  vaultPath(path);
  return day;
}
