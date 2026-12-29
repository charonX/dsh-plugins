import type {
  AnalyticsAccountDailyInput,
  AnalyticsArticleImportInput,
  AnalyticsSyncPlatformStateView,
  AnalyticsSyncRunResponse,
  AnalyticsSyncStateView,
  AnalyticsSyncSummary,
  ReadSourceMetric,
} from '../shared/api.js'
import type { AnalyticsStore, WechatSyncPlan } from './analyticsStore.js'
import {
  formatLocalDate,
  formatLocalDateTime,
  parseMarkedJsonOutput,
  readSyncPlatformState,
  runEgoBrowserNodejs,
  type EgoBrowserRunner,
} from './egoBrowserSync.js'
import { MediaStationError } from './errors.js'

const RESULT_START = '===XHS_SYNC_RESULT==='
const RESULT_END = '===END_XHS_SYNC_RESULT==='
const META_PREFIX = 'xhs:'
const DEFAULT_SYNC_TIMEOUT_MS = 120_000
const MAX_DETAIL_NOTES = 20
const DETAIL_BUDGET_MS = 60_000

export interface XiaohongshuSyncRawSource {
  readonly title: string
  readonly viewCount?: number
  readonly percentage?: number
}

export interface XiaohongshuSyncRawDailyPoint {
  readonly date?: string
  readonly dateMs?: number
  readonly count: number
}

export interface XiaohongshuSyncRawNote {
  readonly id: string
  readonly title: string
  readonly postTime?: number | string
  readonly impCount?: number | null
  readonly readCount?: number
  readonly coverClickRate?: number | null
  readonly likeCount?: number
  readonly favCount?: number
  readonly commentCount?: number
  readonly shareCount?: number
  readonly increaseFansCount?: number
  readonly viewTimeAvg?: number | null
  readonly sources?: readonly XiaohongshuSyncRawSource[]
  readonly daily?: readonly XiaohongshuSyncRawDailyPoint[]
}

export interface XiaohongshuSyncRawPayload {
  readonly status: 'OK' | 'AUTH_REQUIRED' | 'ERROR'
  readonly errorCode?: string
  readonly message?: string
  readonly skippedFrozen?: number
  readonly notes?: readonly XiaohongshuSyncRawNote[]
  readonly accountDaily?: readonly AnalyticsAccountDailyInput[]
}

export interface XiaohongshuSyncServiceOptions {
  readonly analytics: AnalyticsStore
  readonly runner?: EgoBrowserRunner
  readonly now?: () => Date
  readonly logger?: { warn: (msg: string) => void; info: (msg: string) => void }
}

export function parseXiaohongshuSyncOutput(stdout: string): XiaohongshuSyncRawPayload {
  return parseMarkedJsonOutput<XiaohongshuSyncRawPayload>(stdout, RESULT_START, RESULT_END)
}

export function buildXiaohongshuSyncScript(plan: WechatSyncPlan): string {
  const serializedPlan = JSON.stringify(plan)
  return `
const PLAN = ${serializedPlan};
const START = ${JSON.stringify(RESULT_START)};
const END = ${JSON.stringify(RESULT_END)};
const MAX_DETAILS = ${MAX_DETAIL_NOTES};
const DETAIL_BUDGET_MS = ${DETAIL_BUDGET_MS};
function emit(payload) {
  console.log(START + "\\n" + JSON.stringify(payload) + "\\n" + END);
}
function pad2(n) { return String(n).padStart(2, "0"); }
function fmtLocalDate(ms) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}
async function waitForLog(page, predicate, arg, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matched = await page.evaluate(predicate, arg).catch(() => null);
    if (matched) return matched;
    await new Promise((r) => setTimeout(r, 350));
  }
  return null;
}

const task = await createTaskSpace("media-station-xhs-sync");
try {
  const page = task.page("p1");
  await page.cdp("Page.enable");
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: \`
      window.__xhsApiLog = [];
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function(method, url) {
        this.__xhsUrl = String(url);
        return origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function() {
        this.addEventListener("load", function() {
          if (this.__xhsUrl && this.__xhsUrl.includes("/api/galaxy/")) {
            try {
              window.__xhsApiLog.push({
                url: this.__xhsUrl,
                status: this.status,
                body: typeof this.responseText === "string" ? this.responseText : "",
              });
            } catch {}
          }
        });
        return origSend.apply(this, arguments);
      };
      const origFetch = window.fetch;
      window.fetch = async function(input) {
        const res = await origFetch.apply(this, arguments);
        const url = typeof input === "string" ? input : (input && input.url) || "";
        if (url.includes("/api/galaxy/")) {
          try {
            const text = await res.clone().text();
            window.__xhsApiLog.push({ url, status: res.status, body: text });
          } catch {}
        }
        return res;
      };
    \`,
  });

  await page.goto("https://creator.xiaohongshu.com/statistics/data-analysis");
  await page.waitForLoadState("networkidle").catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));

  const curUrl = await page.url();
  if (curUrl.includes("/login")) {
    emit({
      status: "AUTH_REQUIRED",
      errorCode: "XHS_AUTH_EXPIRED",
      message: "creator.xiaohongshu.com 登录态已过期，请在 ego-browser 中扫码登录后重试",
    });
  } else {
    const firstList = await waitForLog(page, () => {
      const log = window.__xhsApiLog || [];
      return log.find((x) => x.url.includes("note/analyze/list")) || null;
    }, null, 8000);

    if (!firstList) {
      const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => "");
      if (bodyText.includes("登录") || bodyText.includes("扫码")) {
        emit({
          status: "AUTH_REQUIRED",
          errorCode: "XHS_AUTH_EXPIRED",
          message: "creator.xiaohongshu.com 登录态已过期，请在 ego-browser 中扫码登录后重试",
        });
      } else {
        emit({
          status: "ERROR",
          errorCode: "XHS_LIST_EMPTY",
          message: "未捕获到小红书笔记数据列表响应",
        });
      }
    } else {
      let parsedFirst = null;
      try { parsedFirst = JSON.parse(firstList.body); } catch (parseErr) {
        emit({
          status: "ERROR",
          errorCode: "XHS_LIST_PARSE_ERROR",
          message: "小红书笔记列表响应解析失败: " + (parseErr && parseErr.message ? parseErr.message : String(parseErr)),
        });
        parsedFirst = "__PARSE_FAILED__";
      }
      if (parsedFirst === "__PARSE_FAILED__") {
      } else if (firstList.status === 401 || parsedFirst?.code === -100) {
        emit({
          status: "AUTH_REQUIRED",
          errorCode: "XHS_AUTH_EXPIRED",
          message: "creator.xiaohongshu.com 登录态已过期或无权限，请在 ego-browser 中重新登录",
        });
      } else if (firstList.status < 200 || firstList.status >= 300 || !parsedFirst?.success) {
        emit({
          status: "ERROR",
          errorCode: "XHS_LIST_HTTP_ERROR",
          message: "小红书笔记列表接口异常: HTTP " + firstList.status + " code=" + String(parsedFirst?.code ?? "unknown"),
        });
      } else {
        const noteMap = new Map();
        const total = Number(parsedFirst?.data?.total || 0);
        const firstInfos = parsedFirst?.data?.note_infos || [];
        const pageSize = Math.max(1, firstInfos.length || 10);
        const ingestList = (infos) => {
          for (const item of infos || []) {
            if (!item || !item.id) continue;
            noteMap.set(String(item.id), item);
          }
        };
        ingestList(firstInfos);

        const maxPages = Math.min(10, Math.ceil(total / pageSize));
        for (let p = 2; p <= maxPages; p += 1) {
          const prevCount = await page.evaluate(() => (window.__xhsApiLog || []).filter((x) => x.url.includes("note/analyze/list")).length);
          const clicked = await page.evaluate((pageNum) => {
            const items = Array.from(document.querySelectorAll(".d-pagination-page, .el-pager li"));
            const target = items.find((el) => (el.textContent || "").trim() === String(pageNum));
            if (target && target.getAttribute("aria-disabled") !== "true" && !target.classList.contains("disabled")) {
              target.click();
              return true;
            }
            const next = document.querySelector(".d-pagination-next, .btn-next");
            const nextDisabled = !next
              || next.hasAttribute("disabled")
              || next.getAttribute("aria-disabled") === "true"
              || next.classList.contains("disabled");
            if (!nextDisabled) {
              next.click();
              return true;
            }
            return false;
          }, p);
          if (!clicked) break;
          const nextEntry = await waitForLog(page, (count) => {
            const matches = (window.__xhsApiLog || []).filter((x) => x.url.includes("note/analyze/list"));
            return matches.length > count ? matches[matches.length - 1] : null;
          }, prevCount, 5000).catch(() => null);
          if (!nextEntry) break;
          try {
            const nextJson = JSON.parse(nextEntry.body);
            ingestList(nextJson?.data?.note_infos);
          } catch {}
        }

        const rawNotes = Array.from(noteMap.values());
        let skippedFrozen = 0;
        const notesToFetch = [];
        for (const item of rawNotes) {
          const extId = String(item.id);
          const postMs = Number(item.post_time || 0);
          const pubDay = postMs > 0 ? fmtLocalDate(postMs) : "";
          const prev = PLAN.articles[extId];
          if (!PLAN.forceFull && prev && prev.frozen && pubDay && pubDay < PLAN.cutoffDate) {
            skippedFrozen += 1;
            continue;
          }
          notesToFetch.push(item);
        }

        const detailMap = {};
        const detailTargets = notesToFetch.slice(0, MAX_DETAILS);
        const detailDeadline = Date.now() + DETAIL_BUDGET_MS;
        let authExpiredMidRun = false;
        for (const item of detailTargets) {
          if (Date.now() >= detailDeadline) break;
          const noteId = String(item.id);
          await page.goto("https://creator.xiaohongshu.com/statistics/note-detail?noteId=" + encodeURIComponent(noteId));
          const detailUrl = await page.url();
          if (detailUrl.includes("/login")) {
            authExpiredMidRun = true;
            break;
          }
          const remaining = Math.max(1000, Math.min(5000, detailDeadline - Date.now()));
          const captured = await waitForLog(page, (nid) => {
            const log = window.__xhsApiLog || [];
            const srcEntry = log.find((x) => x.url.includes("note/audience/source") && !x.url.includes("/detail") && x.url.includes(nid));
            const baseEntry = log.find((x) => x.url.includes("note/base") && x.url.includes(nid));
            if (srcEntry && baseEntry) {
              return { srcBody: srcEntry.body, srcStatus: srcEntry.status, baseBody: baseEntry.body, baseStatus: baseEntry.status };
            }
            return null;
          }, noteId, remaining).catch(() => null);
          const fallbackCaptured = captured || await page.evaluate((nid) => {
            const log = window.__xhsApiLog || [];
            const srcEntry = log.find((x) => x.url.includes("note/audience/source") && !x.url.includes("/detail") && x.url.includes(nid));
            const baseEntry = log.find((x) => x.url.includes("note/base") && x.url.includes(nid));
            return {
              srcBody: srcEntry ? srcEntry.body : null,
              srcStatus: srcEntry ? srcEntry.status : 0,
              baseBody: baseEntry ? baseEntry.body : null,
              baseStatus: baseEntry ? baseEntry.status : 0,
            };
          }, noteId).catch(() => ({ srcBody: null, srcStatus: 0, baseBody: null, baseStatus: 0 }));

          if (fallbackCaptured.srcStatus === 401 || fallbackCaptured.baseStatus === 401) {
            authExpiredMidRun = true;
            break;
          }
          const sources = [];
          const daily = [];
          if (fallbackCaptured.srcBody) {
            try {
              const srcJson = JSON.parse(fallbackCaptured.srcBody);
              if (srcJson?.code === -100) {
                authExpiredMidRun = true;
                break;
              }
              for (const s of srcJson?.data?.source || []) {
                if (!s || !s.title) continue;
                sources.push({
                  title: String(s.title),
                  viewCount: Number(s.info?.view_count ?? 0),
                  percentage: Number(s.value_with_double ?? s.value ?? 0),
                });
              }
            } catch {}
          }
          if (fallbackCaptured.baseBody) {
            try {
              const baseJson = JSON.parse(fallbackCaptured.baseBody);
              if (baseJson?.code === -100) {
                authExpiredMidRun = true;
                break;
              }
              for (const d of baseJson?.data?.day?.view_list || []) {
                if (d && d.date) {
                  daily.push({ dateMs: Number(d.date), count: Number(d.count || 0) });
                }
              }
            } catch {}
          }
          detailMap[noteId] = { sources, daily };
        }

        if (authExpiredMidRun) {
          emit({
            status: "AUTH_REQUIRED",
            errorCode: "XHS_AUTH_EXPIRED",
            message: "creator.xiaohongshu.com 登录态已过期，请在 ego-browser 中重新登录后重试",
          });
        } else {
          const accountDaily = [];
          await page.goto("https://creator.xiaohongshu.com/statistics/account");
          const accUrl = await page.url();
          if (accUrl.includes("/login")) {
            emit({
              status: "AUTH_REQUIRED",
              errorCode: "XHS_AUTH_EXPIRED",
              message: "creator.xiaohongshu.com 登录态已过期，请在 ego-browser 中重新登录后重试",
            });
          } else {
            const accEntry = await waitForLog(page, () => {
              const log = window.__xhsApiLog || [];
              return log.find((x) => x.url.includes("account/base")) || null;
            }, null, 6000);
            if (accEntry && accEntry.status !== 401) {
              try {
                const accJson = JSON.parse(accEntry.body);
                const bucket = accJson?.data?.thirty || accJson?.data?.seven;
                const byDate = new Map();
                const ensure = (ms) => {
                  const day = fmtLocalDate(Number(ms));
                  if (!byDate.has(day)) {
                    byDate.set(day, { date: day, newFollows: 0, unfollows: 0, netFollows: 0, cumulateFollows: null });
                  }
                  return byDate.get(day);
                };
                for (const row of bucket?.rise_fans_list || []) {
                  if (row?.date) ensure(row.date).newFollows = Number(row.count || 0);
                }
                for (const row of bucket?.loss_fans_count_list || []) {
                  if (row?.date) ensure(row.date).unfollows = Number(row.count || 0);
                }
                for (const row of bucket?.net_rise_fans_count_list || []) {
                  if (row?.date) ensure(row.date).netFollows = Number(row.count || 0);
                }
                for (const entry of byDate.values()) {
                  accountDaily.push(entry);
                }
              } catch {}
            }

            const notes = notesToFetch.map((item) => {
              const id = String(item.id);
              const det = detailMap[id] || { sources: [], daily: [] };
              return {
                id,
                title: String(item.title || "").trim(),
                postTime: Number(item.post_time || 0),
                impCount: item.imp_count == null ? undefined : Number(item.imp_count),
                readCount: Number(item.read_count || 0),
                coverClickRate: item.coverClickRate == null ? undefined : Number(item.coverClickRate),
                likeCount: Number(item.like_count || 0),
                favCount: Number(item.fav_count || 0),
                commentCount: Number(item.comment_count || 0),
                shareCount: Number(item.share_count || 0),
                increaseFansCount: Number(item.increase_fans_count || 0),
                viewTimeAvg: item.view_time_avg == null ? undefined : Number(item.view_time_avg),
                sources: det.sources,
                daily: det.daily,
              };
            });

            emit({
              status: "OK",
              skippedFrozen,
              notes,
              accountDaily,
            });
          }
        }
      }
    }
  }
} catch (err) {
  emit({
    status: "ERROR",
    errorCode: "XHS_SCRIPT_ERROR",
    message: err && err.message ? err.message : String(err),
  });
} finally {
  await task.finish({ keep: [] }).catch(() => {});
}
`.replace(/\n$/, '\n')
}

export class XiaohongshuSyncService {
  private readonly analytics: AnalyticsStore
  private readonly runner: EgoBrowserRunner
  private readonly now: () => Date
  private activeSync: Promise<AnalyticsSyncRunResponse> | null = null
  private activeAbort: AbortController | null = null
  private syncInFlight = false
  private disposed = false

  constructor(options: XiaohongshuSyncServiceOptions) {
    this.analytics = options.analytics
    this.runner = options.runner ?? ((script, timeoutMs, signal) => runEgoBrowserNodejs(script, timeoutMs, signal, RESULT_START))
    this.now = options.now ?? (() => options.analytics.getNow())
  }

  dispose(): void {
    this.disposed = true
    this.activeAbort?.abort()
    this.activeAbort = null
  }

  getPlatformState(): AnalyticsSyncPlatformStateView {
    return readSyncPlatformState(this.analytics, META_PREFIX, this.syncInFlight)
  }

  getStatus(): AnalyticsSyncStateView {
    const platformState = this.getPlatformState()
    const hourMeta = this.analytics.getSyncMeta('autoSyncHour')
    const minuteMeta = this.analytics.getSyncMeta('autoSyncMinute')
    const hourRaw = hourMeta === null || hourMeta === '' ? Number.NaN : Number(hourMeta)
    const minuteRaw = minuteMeta === null || minuteMeta === '' ? Number.NaN : Number(minuteMeta)
    return {
      ...platformState,
      autoSyncEnabled: this.analytics.getSyncMeta('autoSyncEnabled') === '1',
      autoSyncHour: Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : 8,
      autoSyncMinute: Number.isInteger(minuteRaw) && minuteRaw >= 0 && minuteRaw <= 59 ? minuteRaw : 30,
      lastAutoSyncDate: this.analytics.getSyncMeta(`${META_PREFIX}lastAutoSyncDate`),
    }
  }

  syncNow(options?: { forceFull?: boolean; markAutoSyncDate?: string }): Promise<AnalyticsSyncRunResponse> {
    if (this.disposed) {
      return Promise.reject(new MediaStationError(503, 'SYNC_DISPOSED', 'Xiaohongshu sync service is disposed'))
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
    this.analytics.setSyncMeta(`${META_PREFIX}syncStatus`, 'running')
    try {
      const plan = this.analytics.getSyncPlan({ forceFull: options?.forceFull, platform: 'xiaohongshu' })
      const script = buildXiaohongshuSyncScript(plan)
      const stdout = await this.runner(script, DEFAULT_SYNC_TIMEOUT_MS, controller.signal)
      if (this.disposed) {
        throw new MediaStationError(499, 'SYNC_DISPOSED', 'Xiaohongshu sync service disposed while waiting for runner')
      }
      const parsed = parseXiaohongshuSyncOutput(stdout)

      if (parsed.status === 'AUTH_REQUIRED') {
        this.analytics.setSyncMeta(`${META_PREFIX}syncStatus`, 'auth_expired')
        this.analytics.setSyncMeta(`${META_PREFIX}lastErrorCode`, parsed.errorCode ?? 'XHS_AUTH_EXPIRED')
        this.analytics.setSyncMeta(
          `${META_PREFIX}lastErrorMessage`,
          parsed.message ?? 'creator.xiaohongshu.com 登录态已过期，请在 ego-browser 中扫码登录后重试',
        )
        this.syncInFlight = false
        return { syncState: this.getStatus(), summary: null }
      }

      if (parsed.status === 'ERROR') {
        throw new MediaStationError(502, parsed.errorCode ?? 'XHS_SCRIPT_ERROR', parsed.message ?? 'Xiaohongshu sync error')
      }

      const rawNotes = parsed.notes ?? []
      const importArticles: AnalyticsArticleImportInput[] = rawNotes.map((note) => {
        const postTime = typeof note.postTime === 'number' && note.postTime > 0
          ? formatLocalDateTime(note.postTime)
          : (typeof note.postTime === 'string' && note.postTime.trim() !== ''
              ? note.postTime.trim()
              : formatLocalDate(this.now().getTime()))
        const readSources: ReadSourceMetric[] | null = Array.isArray(note.sources) && note.sources.length > 0
          ? note.sources.map((s) => ({
              label: s.title,
              reads: Math.max(0, Math.round(Number(s.viewCount ?? 0))),
              percentage: Number((Number(s.percentage ?? 0)).toFixed(1)),
            }))
          : null
        const daily = Array.isArray(note.daily)
          ? note.daily
              .map((d) => ({
                date: d.date ? d.date.slice(0, 10) : (d.dateMs ? formatLocalDate(d.dateMs) : ''),
                reads: Math.max(0, Math.round(Number(d.count || 0))),
                readUsers: null,
                shares: 0,
                netFollows: 0,
              }))
              .filter((d) => d.date !== '')
          : []
        const rawClick = note.coverClickRate
        const coverClickRate = typeof rawClick === 'number' && Number.isFinite(rawClick) && rawClick >= 0
          ? Number((rawClick <= 1 ? rawClick * 100 : rawClick).toFixed(1))
          : null
        const rawAvgSeconds = note.viewTimeAvg
        const avgReadSeconds = typeof rawAvgSeconds === 'number' && Number.isFinite(rawAvgSeconds) && rawAvgSeconds >= 0
          ? Math.round(rawAvgSeconds)
          : null

        return {
          externalId: note.id,
          platform: 'xiaohongshu',
          title: note.title || `笔记 ${note.id}`,
          url: `https://www.xiaohongshu.com/explore/${note.id}`,
          publishedAt: postTime,
          impressions: typeof note.impCount === 'number' && Number.isFinite(note.impCount) && note.impCount >= 0
            ? Math.round(note.impCount)
            : null,
          reads: Math.max(0, Math.round(note.readCount ?? 0)),
          coverClickRate,
          avgReadSeconds,
          likes: Math.max(0, Math.round(note.likeCount ?? 0)),
          favorites: Math.max(0, Math.round(note.favCount ?? 0)),
          commentsCount: Math.max(0, Math.round(note.commentCount ?? 0)),
          shares: Math.max(0, Math.round(note.shareCount ?? 0)),
          netFollows: Math.max(0, Math.round(note.increaseFansCount ?? 0)),
          readSources,
          daily,
        }
      })

      const rawDaily = (parsed.accountDaily ?? []).map((row) => ({
        ...row,
        platform: 'xiaohongshu' as const,
      }))

      let importedArticles = 0
      if (importArticles.length > 0 || rawDaily.length > 0) {
        const importRes = this.analytics.importData({
          format: 'json',
          platform: 'xiaohongshu',
          syncSource: 'ego-browser',
          articles: importArticles,
          accountDaily: rawDaily,
        })
        importedArticles = importRes.importedArticles
      } else {
        this.analytics.setSyncMeta(`${META_PREFIX}lastSyncedAt`, this.now().toISOString())
        this.analytics.setSyncMeta(`${META_PREFIX}syncSource`, 'ego-browser')
      }

      const summary: AnalyticsSyncSummary = {
        fetchedArticles: rawNotes.length,
        importedArticles,
        importedComments: 0,
        skippedFrozen: Number(parsed.skippedFrozen ?? 0),
        skippedUnchangedComments: 0,
        skippedCursorStop: false,
        durationMs: Date.now() - startedAt,
      }
      this.analytics.setSyncMeta(`${META_PREFIX}syncStatus`, 'idle')
      this.analytics.setSyncMeta(`${META_PREFIX}lastErrorCode`, '')
      this.analytics.setSyncMeta(`${META_PREFIX}lastErrorMessage`, '')
      this.analytics.setSyncMeta(`${META_PREFIX}lastSyncSummary`, JSON.stringify(summary))
      if (options?.markAutoSyncDate) {
        this.analytics.setSyncMeta(`${META_PREFIX}lastAutoSyncDate`, options.markAutoSyncDate)
      }
      this.syncInFlight = false
      return { syncState: this.getStatus(), summary }
    } catch (error) {
      this.syncInFlight = false
      if (this.disposed) {
        throw error
      }
      const code = error instanceof MediaStationError ? error.code : 'XHS_SYNC_ERROR'
      const message = error instanceof Error ? error.message : String(error)
      this.analytics.setSyncMeta(`${META_PREFIX}syncStatus`, 'error')
      this.analytics.setSyncMeta(`${META_PREFIX}lastErrorCode`, code)
      this.analytics.setSyncMeta(`${META_PREFIX}lastErrorMessage`, message)
      throw error
    } finally {
      this.syncInFlight = false
    }
  }

  async runAutoSyncTickIfDue(todayOverride?: string): Promise<boolean> {
    const state = this.getStatus()
    if (!state.autoSyncEnabled) return false
    if (state.status === 'auth_expired' || this.activeSync !== null) return false

    const now = this.now()
    const today = todayOverride ?? formatLocalDate(now.getTime())
    if (state.lastAutoSyncDate === today) return false

    const currentMinutes = now.getHours() * 60 + now.getMinutes()
    const targetMinutes = state.autoSyncHour * 60 + state.autoSyncMinute
    if (currentMinutes < targetMinutes) return false

    await this.syncNow({ forceFull: false, markAutoSyncDate: today })
    return true
  }
}
