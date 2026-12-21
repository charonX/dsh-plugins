import { spawn } from 'node:child_process'
import type {
  AnalyticsAccountDailyInput,
  AnalyticsArticleImportInput,
  AnalyticsCommentImportInput,
  AnalyticsSyncConfigPatch,
  AnalyticsSyncRunResponse,
  AnalyticsSyncStateView,
  AnalyticsSyncStatus,
  AnalyticsSyncSummary,
} from '../shared/api.js'
import type { AnalyticsStore, WechatSyncPlan } from './analyticsStore.js'
import { MediaStationError } from './errors.js'

const RESULT_START = '===WECHAT_MP_SYNC_RESULT==='
const RESULT_END = '===END_WECHAT_MP_SYNC_RESULT==='
const DEFAULT_SYNC_TIMEOUT_MS = 90_000
const AUTO_SYNC_INTERVAL_MS = 15 * 60 * 1000

export interface WechatSyncRawArticle {
  readonly externalId: string
  readonly commentId?: string | null
  readonly title: string
  readonly url?: string
  readonly publishedAt: string
  readonly reads: number
  readonly readUsers?: number | null
  readonly deliveries?: number | null
  readonly shares?: number
  readonly likes?: number
  readonly favorites?: number
  readonly commentsCount?: number
  readonly tendencyList?: string
}

export interface WechatSyncRawPayload {
  readonly status: 'OK' | 'AUTH_REQUIRED' | 'ERROR'
  readonly errorCode?: string
  readonly message?: string
  readonly skippedFrozen?: number
  readonly skippedUnchangedComments?: number
  readonly skippedCursorStop?: boolean
  readonly articles?: readonly WechatSyncRawArticle[]
  readonly comments?: readonly AnalyticsCommentImportInput[]
  readonly cursors?: readonly {
    readonly externalId: string
    readonly commentId?: string | null
    readonly lastCommentCursor?: string | null
  }[]
  readonly accountDaily?: readonly AnalyticsAccountDailyInput[]
}

export type WechatSyncRunner = (script: string, timeoutMs: number, signal?: AbortSignal) => Promise<string>

export interface WechatSyncServiceOptions {
  readonly analytics: AnalyticsStore
  readonly runner?: WechatSyncRunner
  readonly now?: () => Date
  readonly autoStartTimer?: boolean
  readonly logger?: { warn: (msg: string) => void; info: (msg: string) => void }
}

export function parseTendencySeries(
  tendencyList: string | undefined,
  minDate?: string,
): Array<{ date: string; reads: number; readUsers: number; shares: number; netFollows: number }> {
  if (!tendencyList || typeof tendencyList !== 'string') return []
  const underscore = tendencyList.indexOf('_')
  if (underscore !== 8) return []
  const endCompact = tendencyList.slice(0, 8)
  if (!/^\d{8}$/.test(endCompact)) return []
  const endYear = Number(endCompact.slice(0, 4))
  const endMonth = Number(endCompact.slice(4, 6)) - 1
  const endDay = Number(endCompact.slice(6, 8))
  const endUtc = Date.UTC(endYear, endMonth, endDay)
  const values = tendencyList
    .slice(underscore + 1)
    .split(',')
    .map((v) => Math.max(0, Math.round(Number(v) || 0)))

  const minDay = minDate ? minDate.slice(0, 10) : ''
  const out: Array<{ date: string; reads: number; readUsers: number; shares: number; netFollows: number }> = []
  for (let i = 0; i < values.length; i += 1) {
    const offsetDays = values.length - 1 - i
    const dayDate = new Date(endUtc - offsetDays * 86_400_000).toISOString().slice(0, 10)
    const count = values[i]!
    if (minDay && dayDate < minDay) continue
    if (count === 0 && out.length === 0) continue
    out.push({ date: dayDate, reads: count, readUsers: count, shares: 0, netFollows: 0 })
  }
  return out
}

export function parseWechatSyncOutput(stdout: string): WechatSyncRawPayload {
  const startIdx = stdout.lastIndexOf(RESULT_START)
  const endIdx = stdout.indexOf(RESULT_END, startIdx === -1 ? 0 : startIdx + RESULT_START.length)
  if (startIdx === -1 || endIdx === -1) {
    throw new MediaStationError(502, 'SYNC_RUNNER_NO_RESULT', 'ego-browser did not emit a valid sync result block')
  }
  const rawJson = stdout.slice(startIdx + RESULT_START.length, endIdx).trim()
  try {
    const parsed = JSON.parse(rawJson) as WechatSyncRawPayload
    if (!parsed || typeof parsed !== 'object' || typeof parsed.status !== 'string') {
      throw new Error('Missing status')
    }
    return parsed
  } catch (err) {
    throw new MediaStationError(
      502,
      'SYNC_PARSE_ERROR',
      `Failed to parse ego-browser sync JSON: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export function buildWechatSyncScript(plan: WechatSyncPlan): string {
  const serializedPlan = JSON.stringify(plan)
  return `
const PLAN = ${serializedPlan};
const START = ${JSON.stringify(RESULT_START)};
const END = ${JSON.stringify(RESULT_END)};
function emit(payload) {
  console.log(START + "\\n" + JSON.stringify(payload) + "\\n" + END);
}
const task = await createTaskSpace("media-station-wechat-sync");
try {
  const page = task.page("p1");
  await page.goto("https://mp.weixin.qq.com/");
  await page.waitForLoadState("networkidle").catch(() => {});
  const curUrl = await page.url();
  let token = "";
  try { token = new URL(curUrl).searchParams.get("token") || ""; } catch {}
  if (!token) {
    emit({
      status: "AUTH_REQUIRED",
      errorCode: "SYNC_AUTH_EXPIRED",
      message: "mp.weixin.qq.com 登录态已过期，请在 ego-browser 中扫码登录后重试",
    });
  } else {
    const data = await page.evaluate(async ({ plan, token }) => {
      const getJson = async (url) => {
        const res = await fetch(url);
        const text = await res.text();
        try { return JSON.parse(text); } catch { return null; }
      };
      const isAuthError = (res) => {
        if (!res || typeof res !== "object") return true;
        const ret = res.base_resp?.ret;
        return ret === 200003 || ret === 200040 || ret === 200013;
      };
      const authExpiredResult = () => ({
        status: "AUTH_REQUIRED",
        errorCode: "SYNC_AUTH_EXPIRED",
        message: "mp.weixin.qq.com 登录态已过期，请在 ego-browser 中扫码登录后重试",
      });
      const pad2 = (n) => String(n).padStart(2, "0");
      const fmtDateTime = (sec) => {
        const d = new Date(sec * 1000);
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
      };

      const nowSec = Math.floor(Date.now() / 1000);
      const beginSec = nowSec - 30 * 86400;
      const todayStr = new Date().toISOString().slice(0, 10);

      const analysisRes = await getJson(
        "/misc/appmsganalysis?action=get_article_list&begin_timestamp=" + beginSec + "&end_timestamp=" + nowSec + "&article_source=9999&offset=0&count=50&token=" + encodeURIComponent(token) + "&lang=zh_CN&f=json&ajax=1"
      );
      if (isAuthError(analysisRes)) {
        return authExpiredResult();
      }
      const analysisMap = {};
      for (const item of analysisRes?.article_list || []) {
        const key = String(item.msg_id) + "_" + String(item.item_idx || 1);
        analysisMap[key] = item;
      }

      const userRes = await getJson(
        "/misc/useranalysis?begin_date=" + plan.cutoffDate + "&end_date=" + todayStr + "&token=" + encodeURIComponent(token) + "&lang=zh_CN&f=json"
      );
      if (userRes && (userRes.base_resp?.ret === 200003 || userRes.base_resp?.ret === 200040)) {
        return authExpiredResult();
      }
      const accountDaily = [];
      const allCat = (userRes?.category_list || []).find((c) => Number(c.user_source) === 99999999) || (userRes?.category_list || [])[0];
      for (const row of allCat?.list || []) {
        accountDaily.push({
          date: String(row.date || "").slice(0, 10),
          newFollows: Number(row.new_user || 0),
          unfollows: Number(row.cancel_user || 0),
          netFollows: Number(row.netgain_user ?? (Number(row.new_user || 0) - Number(row.cancel_user || 0))),
          cumulateFollows: row.cumulate_user === undefined ? null : Number(row.cumulate_user),
        });
      }

      const articles = [];
      const commentCandidates = [];
      let skippedFrozen = 0;
      let begin = 0;
      const pageSize = 10;
      for (let pageIdx = 0; pageIdx < 10; pageIdx += 1) {
        const pubRes = await getJson(
          "/cgi-bin/appmsgpublish?sub=list&begin=" + begin + "&count=" + pageSize + "&token=" + encodeURIComponent(token) + "&lang=zh_CN&f=json"
        );
        if (isAuthError(pubRes)) {
          return authExpiredResult();
        }
        let pubPage = null;
        try { pubPage = typeof pubRes?.publish_page === "string" ? JSON.parse(pubRes.publish_page) : pubRes?.publish_page; } catch {}
        const list = pubPage?.publish_list || [];
        if (list.length === 0) break;

        let allBeforeCutoffKnown = true;
        for (const entry of list) {
          let info = null;
          try { info = typeof entry.publish_info === "string" ? JSON.parse(entry.publish_info) : entry.publish_info; } catch {}
          if (!info) continue;
          const sentSec = Number(info.sent_info?.time || info.publish_info?.time || info.create_time || 0);
          const pubDayFallback = todayStr;
          const deliveries = info.sent_status?.succ === undefined ? null : Number(info.sent_status.succ);
          for (const app of info.appmsg_info || []) {
            if (app.is_deleted) continue;
            const extId = String(app.appmsgid) + "_" + String(app.itemidx || 1);
            const ana = analysisMap[extId];
            const anaDate = typeof ana?.ref_date === "string" ? ana.ref_date.replace(/\\//g, "-") : "";
            const appSec = Number(app.line_info?.send_time || app.update_time || 0);
            const pubTime = sentSec > 0 ? fmtDateTime(sentSec) : (appSec > 0 ? fmtDateTime(appSec) : (anaDate || pubDayFallback));
            const pubDay = pubTime.slice(0, 10);
            const prev = plan.articles[extId];
            if (!plan.forceFull && prev && prev.frozen && pubDay < plan.cutoffDate) {
              skippedFrozen += 1;
              continue;
            }
            allBeforeCutoffKnown = false;
            const commentId = app.comment_id ? String(app.comment_id) : null;
            const commentsCount = Number(app.comment_num || 0);
            articles.push({
              externalId: extId,
              commentId,
              title: String(app.title || "").trim(),
              url: String(app.content_url || "").trim(),
              publishedAt: pubTime,
              reads: Number(app.read_num || 0),
              readUsers: ana?.total_read_uv === undefined ? null : Number(ana.total_read_uv),
              deliveries,
              shares: Number(app.share_num || 0),
              likes: Number(app.like_num || 0),
              favorites: Number(app.old_like_num || 0),
              commentsCount,
              tendencyList: typeof ana?.tendency_list === "string" ? ana.tendency_list : undefined,
            });
            if (commentId && commentsCount > 0) {
              commentCandidates.push({ externalId: extId, commentId, commentsCount, title: String(app.title || "") });
            }
          }
        }
        if (!plan.forceFull && allBeforeCutoffKnown) break;
        if (list.length < pageSize) break;
        begin += pageSize;
      }

      const comments = [];
      const cursors = [];
      let skippedUnchangedComments = 0;
      let skippedCursorStop = false;

      for (const cand of commentCandidates) {
        const prev = plan.articles[cand.externalId];
        if (!plan.forceFull && prev && prev.commentsCount === cand.commentsCount && prev.lastCommentCursor) {
          skippedUnchangedComments += 1;
          continue;
        }
        let newestCursor = prev?.lastCommentCursor || null;
        let hitCursor = false;
        let cBegin = 0;
        for (let cPage = 0; cPage < 5; cPage += 1) {
          const cmtRes = await getJson(
            "/misc/appmsgcomment?action=list_comment&begin=" + cBegin + "&count=20&comment_id=" + encodeURIComponent(cand.commentId) + "&filtertype=0&day=0&type=2&token=" + encodeURIComponent(token) + "&lang=zh_CN&f=json"
          );
          let cList = null;
          try { cList = typeof cmtRes?.comment_list === "string" ? JSON.parse(cmtRes.comment_list) : cmtRes?.comment_list; } catch {}
          const rows = cList?.comment || [];
          if (rows.length === 0) break;
          for (const row of rows) {
            const cid = String(row.user_comment_id ?? row.comment_id ?? "");
            if (!cid) continue;
            if (cPage === 0 && rows[0] === row) {
              newestCursor = cid;
            }
            if (!plan.forceFull && prev?.lastCommentCursor && cid === prev.lastCommentCursor) {
              hitCursor = true;
              skippedCursorStop = true;
              break;
            }
            const contentText = String(row.content || "").trim();
            if (!contentText) continue;
            const replyText = row.reply?.reply_list?.[0]?.content || row.reply?.content || null;
            comments.push({
              externalCommentId: cid,
              externalArticleId: cand.externalId,
              articleTitle: cand.title,
              author: String(row.nick_name || "匿名读者"),
              content: contentText,
              likes: Number(row.like_num || 0),
              elected: Number(row.is_elected || row.comment_type || 0) === 1,
              replied: Boolean(replyText),
              existingReply: replyText ? String(replyText) : null,
              createdAt: row.create_time ? fmtDateTime(Number(row.create_time)) : todayStr,
            });
          }
          if (hitCursor || rows.length < 20) break;
          cBegin += 20;
        }
        if (newestCursor) {
          cursors.push({
            externalId: cand.externalId,
            commentId: cand.commentId,
            lastCommentCursor: newestCursor,
          });
        }
      }

      return {
        status: "OK",
        skippedFrozen,
        skippedUnchangedComments,
        skippedCursorStop,
        articles,
        comments,
        cursors,
        accountDaily,
      };
    }, { plan: PLAN, token });
    emit(data);
  }
} catch (err) {
  emit({
    status: "ERROR",
    errorCode: "SYNC_SCRIPT_ERROR",
    message: err && err.message ? err.message : String(err),
  });
} finally {
  await task.finish({ keep: [] }).catch(() => {});
}
`;
}

function runEgoBrowserNodejs(script: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(new MediaStationError(499, 'SYNC_ABORTED', 'WeChat sync aborted during shutdown'))
      return
    }
    const child = spawn('ego-browser', ['nodejs'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill('SIGTERM')
      rejectPromise(new MediaStationError(499, 'SYNC_ABORTED', 'WeChat sync aborted during shutdown'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      child.kill('SIGTERM')
      rejectPromise(new MediaStationError(504, 'SYNC_TIMEOUT', `ego-browser sync timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      rejectPromise(new MediaStationError(502, 'SYNC_EXEC_ERROR', `Failed to spawn ego-browser: ${err.message}`))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      const combined = `${stdout}\n${stderr}`
      if (code !== 0 && !combined.includes(RESULT_START)) {
        rejectPromise(new MediaStationError(
          502,
          'SYNC_EXIT_ERROR',
          stderr.trim().slice(-600) || `ego-browser exited with code ${String(code)}`,
        ))
        return
      }
      resolvePromise(combined)
    })

    child.stdin.write(script)
    child.stdin.end()
  })
}

export class WechatSyncService {
  private readonly analytics: AnalyticsStore
  private readonly runner: WechatSyncRunner
  private readonly now: () => Date
  private readonly logger?: { warn: (msg: string) => void; info: (msg: string) => void }
  private activeSync: Promise<AnalyticsSyncRunResponse> | null = null
  private activeAbort: AbortController | null = null
  private syncInFlight = false
  private disposed = false
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(options: WechatSyncServiceOptions) {
    this.analytics = options.analytics
    this.runner = options.runner ?? runEgoBrowserNodejs
    this.now = options.now ?? (() => options.analytics.getNow())
    this.logger = options.logger
    if (options.autoStartTimer) {
      this.timer = setInterval(() => {
        void this.runAutoSyncTickIfDue().catch((err) => {
          this.logger?.warn(`media-station: auto-sync tick failed: ${err instanceof Error ? err.message : String(err)}`)
        })
      }, AUTO_SYNC_INTERVAL_MS)
      this.timer.unref?.()
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.activeAbort?.abort()
    this.activeAbort = null
  }

  getStatus(): AnalyticsSyncStateView {
    const rawStatus = this.analytics.getSyncMeta('syncStatus') as AnalyticsSyncStatus | null
    const status: AnalyticsSyncStatus = this.syncInFlight
      ? 'running'
      : (rawStatus === 'auth_expired' || rawStatus === 'error' ? rawStatus : 'idle')
    const summaryRaw = this.analytics.getSyncMeta('lastSyncSummary')
    let lastSummary: AnalyticsSyncSummary | null = null
    if (summaryRaw) {
      try {
        lastSummary = JSON.parse(summaryRaw) as AnalyticsSyncSummary
      } catch {
      }
    }
    const hourMeta = this.analytics.getSyncMeta('autoSyncHour')
    const minuteMeta = this.analytics.getSyncMeta('autoSyncMinute')
    const hourRaw = hourMeta === null || hourMeta === '' ? Number.NaN : Number(hourMeta)
    const minuteRaw = minuteMeta === null || minuteMeta === '' ? Number.NaN : Number(minuteMeta)

    return {
      status,
      lastSyncedAt: this.analytics.getSyncMeta('lastSyncedAt'),
      lastErrorCode: this.analytics.getSyncMeta('lastErrorCode'),
      lastErrorMessage: this.analytics.getSyncMeta('lastErrorMessage'),
      lastSummary,
      autoSyncEnabled: this.analytics.getSyncMeta('autoSyncEnabled') === '1',
      autoSyncHour: Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : 8,
      autoSyncMinute: Number.isInteger(minuteRaw) && minuteRaw >= 0 && minuteRaw <= 59 ? minuteRaw : 30,
      lastAutoSyncDate: this.analytics.getSyncMeta('lastAutoSyncDate'),
    }
  }

  updateConfig(patch: AnalyticsSyncConfigPatch): AnalyticsSyncStateView {
    if (patch.autoSyncEnabled !== undefined) {
      this.analytics.setSyncMeta('autoSyncEnabled', patch.autoSyncEnabled ? '1' : '0')
    }
    if (patch.autoSyncHour !== undefined) {
      if (!Number.isInteger(patch.autoSyncHour) || patch.autoSyncHour < 0 || patch.autoSyncHour > 23) {
        throw new MediaStationError(400, 'INVALID_SYNC_CONFIG', 'autoSyncHour must be an integer 0..23')
      }
      this.analytics.setSyncMeta('autoSyncHour', String(patch.autoSyncHour))
    }
    if (patch.autoSyncMinute !== undefined) {
      if (!Number.isInteger(patch.autoSyncMinute) || patch.autoSyncMinute < 0 || patch.autoSyncMinute > 59) {
        throw new MediaStationError(400, 'INVALID_SYNC_CONFIG', 'autoSyncMinute must be an integer 0..59')
      }
      this.analytics.setSyncMeta('autoSyncMinute', String(patch.autoSyncMinute))
    }
    return this.getStatus()
  }

  syncNow(options?: { forceFull?: boolean; markAutoSyncDate?: string }): Promise<AnalyticsSyncRunResponse> {
    if (this.disposed) {
      return Promise.reject(new MediaStationError(503, 'SYNC_DISPOSED', 'WeChat sync service is disposed'))
    }
    if (this.activeSync !== null) {
      return this.activeSync
    }
    const run = this.executeSync(options).finally(() => {
      this.activeSync = null
      this.activeAbort = null
    })
    this.activeSync = run
    return run
  }

  private async executeSync(options?: { forceFull?: boolean; markAutoSyncDate?: string }): Promise<AnalyticsSyncRunResponse> {
    const startedAt = Date.now()
    const controller = new AbortController()
    this.activeAbort = controller
    this.syncInFlight = true
    this.analytics.setSyncMeta('syncStatus', 'running')
    try {
      const plan = this.analytics.getSyncPlan({ forceFull: options?.forceFull, platform: 'wechat' })
      const script = buildWechatSyncScript(plan)
      const stdout = await this.runner(script, DEFAULT_SYNC_TIMEOUT_MS, controller.signal)
      if (this.disposed) {
        throw new MediaStationError(499, 'SYNC_DISPOSED', 'WeChat sync service disposed while waiting for runner')
      }
      const parsed = parseWechatSyncOutput(stdout)

      if (parsed.status === 'AUTH_REQUIRED') {
        this.analytics.setSyncMeta('syncStatus', 'auth_expired')
        this.analytics.setSyncMeta('lastErrorCode', parsed.errorCode ?? 'SYNC_AUTH_EXPIRED')
        this.analytics.setSyncMeta(
          'lastErrorMessage',
          parsed.message ?? 'mp.weixin.qq.com 登录态已过期，请在 ego-browser 中扫码登录后重试',
        )
        this.syncInFlight = false
        return { syncState: this.getStatus(), summary: null }
      }

      if (parsed.status === 'ERROR') {
        throw new MediaStationError(502, parsed.errorCode ?? 'SYNC_SCRIPT_ERROR', parsed.message ?? 'WeChat sync error')
      }

      const rawArticles = parsed.articles ?? []
      const importArticles: AnalyticsArticleImportInput[] = rawArticles.map((art) => ({
        externalId: art.externalId,
        platform: 'wechat',
        title: art.title,
        url: art.url,
        publishedAt: art.publishedAt,
        reads: art.reads,
        readUsers: art.readUsers ?? null,
        deliveries: art.deliveries ?? null,
        shares: art.shares ?? 0,
        likes: art.likes ?? 0,
        favorites: art.favorites ?? 0,
        commentsCount: art.commentsCount ?? 0,
        daily: parseTendencySeries(art.tendencyList, art.publishedAt.slice(0, 10)),
      }))

      const rawComments = (parsed.comments ?? []).filter(
        (c) => typeof c.content === 'string' && c.content.trim().length > 0,
      )
      const rawDaily = parsed.accountDaily ?? []
      let importedArticles = 0
      let importedComments = 0

      if (importArticles.length > 0 || rawComments.length > 0 || rawDaily.length > 0) {
        const importRes = this.analytics.importData({
          format: 'json',
          platform: 'wechat',
          syncSource: 'ego-browser',
          articles: importArticles,
          comments: rawComments,
          accountDaily: rawDaily,
        })
        importedArticles = importRes.importedArticles
        importedComments = importRes.importedComments
      } else {
        this.analytics.setSyncMeta('lastSyncedAt', this.now().toISOString())
        this.analytics.setSyncMeta('syncSource', 'ego-browser')
      }

      const cursorUpdates = [
        ...rawArticles
          .filter((a) => a.commentId)
          .map((a) => ({
            externalId: a.externalId,
            platform: 'wechat' as const,
            commentId: a.commentId ?? null,
          })),
        ...(parsed.cursors ?? []).map((c) => ({
          externalId: c.externalId,
          platform: 'wechat' as const,
          commentId: c.commentId ?? null,
          lastCommentCursor: c.lastCommentCursor ?? null,
        })),
      ]
      this.analytics.updateArticleCursors(cursorUpdates)

      const summary: AnalyticsSyncSummary = {
        fetchedArticles: rawArticles.length,
        importedArticles,
        importedComments,
        skippedFrozen: Number(parsed.skippedFrozen ?? 0),
        skippedUnchangedComments: Number(parsed.skippedUnchangedComments ?? 0),
        skippedCursorStop: Boolean(parsed.skippedCursorStop),
        durationMs: Date.now() - startedAt,
      }
      this.analytics.setSyncMeta('syncStatus', 'idle')
      this.analytics.setSyncMeta('lastErrorCode', '')
      this.analytics.setSyncMeta('lastErrorMessage', '')
      this.analytics.setSyncMeta('lastSyncSummary', JSON.stringify(summary))
      if (options?.markAutoSyncDate) {
        this.analytics.setSyncMeta('lastAutoSyncDate', options.markAutoSyncDate)
      }
      this.syncInFlight = false

      return { syncState: this.getStatus(), summary }
    } catch (error) {
      this.syncInFlight = false
      if (this.disposed) {
        throw error
      }
      const code = error instanceof MediaStationError ? error.code : 'SYNC_ERROR'
      const message = error instanceof Error ? error.message : String(error)
      this.analytics.setSyncMeta('syncStatus', 'error')
      this.analytics.setSyncMeta('lastErrorCode', code)
      this.analytics.setSyncMeta('lastErrorMessage', message)
      throw error
    } finally {
      this.syncInFlight = false
    }
  }

  async runAutoSyncTickIfDue(): Promise<boolean> {
    const state = this.getStatus()
    if (!state.autoSyncEnabled) return false
    if (state.status === 'auth_expired' || this.activeSync !== null) return false

    const now = this.now()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    if (state.lastAutoSyncDate === today) return false

    const currentMinutes = now.getHours() * 60 + now.getMinutes()
    const targetMinutes = state.autoSyncHour * 60 + state.autoSyncMinute
    if (currentMinutes < targetMinutes) return false

    await this.syncNow({ forceFull: false, markAutoSyncDate: today })
    return true
  }
}
