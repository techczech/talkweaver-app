import './security-startup'
// Second: the test-only network overrides are decided here, before the instance lock and any profile read.
import { testNetworkOverride } from './test-network-startup'
import { parseSiteRecord, SITE_RECORD_PATH } from './site-record'
import { readYamlScalarText } from '../../compiler/scripts/lib/simple-yaml.mjs'
import { transcriptPath as transcriptPathForAlignment } from './recording-paths'
import { modelPin as modelPinForAlignment } from './alignment-models'
import { createAlignmentService } from './alignment-service'
import { alignmentUtility } from './alignment-utility'
import { RECORD_AGAIN_ENV, takesEnabled } from '../shared/recording-takes'
import { isGitConflictError } from '../shared/git-conflict'
import { AlignmentModels, readAlignmentManifests } from './alignment-models'
import { cancelRecordingRefresh, prepareRecordingRefresh, registerPresenterRefresh } from './presenter-refresh'
import { ImageEditRecipeSizeError, readImageEdit, saveImageEdit } from './image-edit'
import { captureOfflinePage, offlineSource } from './offline-page-capture'
import type { ResearchSavedView } from '../shared/research-parts'
import { htmlPageImportSupportedOn } from './html-page-import-core'
import { researchUsagePathResolver } from './research-reader'
import { researchWebPicture } from './research-web-picture'
import { artwork as embedPreviewArtwork, captureResearchPageArtwork } from './embed-preview-artwork'
import { scratchSnapshotDirectory, scratchSnapshotUrl, scratchSnapshotFileFor } from './scratchpad-disk'
import { preservationMessage, type PreservationReason } from './publication-preservation'
import { isPublicHandoutUrl, type MediaPublishChoice } from '../shared/publish-status'
import { publicationMediaReview, publicationBuildWarnings } from '../shared/publication-files'
import { getLibraryFiles } from './publishing-library-sync'
import type { OutlineSaveIdentity } from '../shared/outline-save-identity'
import { createPublishHistory } from './publish-history'
import type { PublishSiteCheck } from '../shared/publish-history'
import { readPublishingInventory } from './publishing-inventory'
import { relative } from 'node:path'
import { acquireGallerySite, gallerySiteScope } from './gallery-site'
import { galleryCoverFile, galleryCoverIndex } from './vault-gallery-cover'
import { readGallerySource } from './vault-gallery-read'
import { createGalleryAdmission } from './vault-gallery-admission'
import { registerGalleryStorageIPC } from './vault-gallery-storage-ipc'
import { createGalleryStorage, type InventoryChild } from './vault-gallery-storage'
import { forkUtilityChild } from './prepare-talk-utility-process'
import { createGalleryClaim } from './vault-gallery-open'
import { createGalleryFacts } from './vault-gallery-facts'
import { createGalleryCatalogue } from './vault-gallery'
import { researchDestinations } from './research-writer'
import { researchWriteHandler } from './agent-verbs'
import { RESEARCH_INSERT_VERB, RESEARCH_MAKE_SLIDE_VERB } from './agent-verbs'
import { revealResearchSource } from './research-reader'
import { createLatestThumbnailRequestHandler } from './thumbnail-queue'
import { app, BrowserWindow, clipboard, ipcMain, dialog, Menu, net, protocol, shell, session, screen, powerMonitor, nativeTheme, WebContentsView, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import { join, basename, dirname } from 'path'
import { readPresenterTemplate } from '../../compiler/scripts/lib/presenter-template.mjs'

// EPIPE guard: when the packaged binary is launched with stdout/stderr piped and the pipe
// dies, any console.log (prerenderAllThumbnails logs a lot) would otherwise throw an
// uncaught EPIPE and crash the main process with a dialog. Swallow stream errors — logging
// must never kill the app.
process.stdout.on('error', () => {})
process.stderr.on('error', () => {})

const E2E = process.env.TW_E2E === '1'
// Tests only: a live service at a workers.dev address answered by a stand-in on loopback (live-service-stand-in.ts).
{
  const standIn = liveServiceStandIn({ packaged: app.isPackaged, e2e: E2E, override: testNetworkOverride('TW_E2E_LIVE_SERVICE_URL') })
  if (standIn) globalThis.fetch = fetchWithLiveStandIn(standIn, globalThis.fetch.bind(globalThis))
}
// Record one slide again: available in packaged builds; development builds opt in with TW_RECORD_AGAIN=1.
const TAKES_ENABLED = takesEnabled({ packaged: app.isPackaged, flag: process.env[RECORD_AGAIN_ENV] })

// `TalkWeaver setup …` (ticket 07, spec D14): the set-up command for an agent. Found here, before
// the single-instance lock: it opens no window and shows no Dock icon, runs its one command once the
// app is ready (app.whenReady below) and exits with its code. It takes the same lock as the app
// (Owner, 10 Oct: setup refuses while the app is open), so only one process ever writes this folder.
const SETUP_ARGS = setupArguments(process.argv, Boolean(process.defaultApp))
if (SETUP_ARGS) app.dock?.hide()
// `TalkWeaver settings …` (0.42, settings-cli.ts): the agent's settings path. Like `setup` it opens no
// window, but it takes no single-instance lock: the settings file has its own, so it runs beside an open app.
const SETTINGS_ARGS = SETUP_ARGS ? null : settingsArguments(process.argv, Boolean(process.defaultApp))
if (SETTINGS_ARGS) app.dock?.hide()
// `TalkWeaver agent status|install|remove …` (agent-skill-host.ts): the agent's path to the built-in agent skill, the
// same module as the Settings card. No window and no instance lock, like `settings`: it runs beside an open app.
const AGENT_ARGS = SETUP_ARGS || SETTINGS_ARGS ? null : agentArguments(process.argv, Boolean(process.defaultApp))
if (AGENT_ARGS) app.dock?.hide()
import { parseTalkMetadataArgs, runTalkMetadataCli } from './talk-metadata-cli'
import { createOpenTalkRegistry, runTalkStatusCli } from './open-talks'
const TALK_ARGS = commandArguments(process.argv, Boolean(process.defaultApp), 'talk')
const talkCommand = TALK_ARGS ? parseTalkMetadataArgs(TALK_ARGS) : null
const talkNeedsLock = talkCommand?.kind === 'metadata' && talkCommand.edits.length > 0
if (TALK_ARGS) app.dock?.hide()
const PUBLISH_ARGS = commandArguments(process.argv, Boolean(process.defaultApp), 'publish')
const PUBLISH_COMMAND = PUBLISH_ARGS ? parsePublishArgs(PUBLISH_ARGS) : null
const publishNeedsLock = PUBLISH_COMMAND?.command === 'publish' || PUBLISH_COMMAND?.command === 'dry-run'
if (PUBLISH_ARGS) app.dock?.hide()

// One TalkWeaver per user-data folder (ticket 12): two instances on one folder would share the
// share registry, the owner-token store and every other file there, each holding its own copy in
// memory. The lock is Electron's, held per user-data folder, so a run started with its own
// --user-data-dir (every e2e harness) is unaffected. A second launch on the same folder hands
// over to the first (its window comes forward) and quits before it touches anything.
// Setup, publishing and metadata writes use a quiet lock request. A publish that loses the lock uses
// the primary's local socket for the operation and its replies.
const SETUP_LOCK_DATA = { talkweaverSetup: true }
const holdsInstanceLock = SETTINGS_ARGS || AGENT_ARGS || (PUBLISH_ARGS && !publishNeedsLock) || (TALK_ARGS && !talkNeedsLock)
  ? false : app.requestSingleInstanceLock(SETUP_ARGS || publishNeedsLock || talkNeedsLock ? SETUP_LOCK_DATA : undefined)
if (PUBLISH_COMMAND || SETTINGS_ARGS || AGENT_ARGS || TALK_ARGS) {
  // A command runs without an editor window and exits when it has answered.
} else if (SETUP_ARGS) {
  if (!holdsInstanceLock) {
    // TalkWeaver is open on this folder: refused before anything is parsed, read from standard input
    // or written. Written at once (a few bytes to a pipe or terminal) so the process can go now.
    try { writeSync(1, `${appOpenRefusal(SETUP_ARGS)}\n`) } catch { /* the reader has gone */ }
    app.exit(1)
  }
  // Holding the lock: held until this process exits. A TalkWeaver launched meanwhile loses the lock
  // and exits (below); its 'second-instance' event comes here, where nothing listens for it, so no
  // window ever opens over a half-finished set-up.
} else if (!holdsInstanceLock) {
  app.exit(0)
} else {
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    // Headless setup and publish launches ask quietly, without bringing any window forward.
    if ((data as { talkweaverSetup?: unknown } | null)?.talkweaverSetup === true) return
    // Editor windows only (round 4): a hidden utility window (the thumbnail renderer) is never shown.
    const win = targetEditorFor(null)
    if (!win) { if (app.isReady()) createWindow(); return }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
}

// Renderer heap headroom (2026-07-20). NOTE (2026-09-15): this switch reaches RENDERER processes
// only — Electron honours --js-flags for the main process solely when it is passed on the command
// line that launched the binary, so the main process keeps V8's own ceiling whatever is appended
// here. That ceiling was MEASURED on this build at 4096 MB
// (`ELECTRON_RUN_AS_NODE=1 TalkWeaver -e 'console.log(require("v8").getHeapStatistics().heap_size_limit)'`),
// and the main process died against it twice on 2026-09-15 while the Slide Browser rendered
// thumbnails for the whole vault. The fix is to make main-process work FIT 4096 MB — one deck
// inlined at a time, no video in a thumbnail render, nothing retained after a background pass —
// never to raise the ceiling. See thumbnail-media-policy.ts and [[talkweaver-vault-scale]].
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=8192')

// Crash safety net: Electron embeds Node, whose default --unhandled-rejections=throw turns
// ANY unhandled promise rejection into a fatal abort (SIGTRAP) — e.g. a best-effort cache
// write that fails under file-descriptor pressure during a vault rescan of a large imported
// deck. A presentation tool must never hard-crash on a stray async error, so log and swallow;
// genuine bugs still surface in the log. (The specific offenders are also guarded at source.)
// Swallowing keeps the app alive, but a console the user never sees makes any real crash
// undiagnosable — and a SILENTLY swallowed uncaughtException can leave corrupt state that later
// traps natively (SIGTRAP). So also APPEND every main-process error to a log file on disk with a
// full stack, so the next occurrence is diagnosable from the user's machine (2026-07-19, after a
// SIGTRAP on delete whose symbolicated stack was unusable).
// Bounded (1 MB, trimmed to its last 512 KB) so a crash loop cannot fill the user's disk.
const appendMainError = createErrorLog(() => join(app.getPath('userData'), 'tw-main-errors.log'))
const directoryWatchService = createDirectoryWatchService(
  () => forkUtilityChild(join(__dirname, 'directory-watch-worker.js'), 'TalkWeaver directory watches') as DirectoryWatcherChild,
  error => logMainError('directory watch process', error),
)
configureDirectoryWatch(directoryWatchService.watch)
const quitSequence = createQuitSequence(app, (name, error) => appendMainError(`quit step: ${name}`, error), captureQuitVeto)
function logMainError(kind: string, err: unknown): void {
  try { console.error(`[main] ${kind}:`, err) } catch {}
  appendMainError(kind, err)
}
process.on('unhandledRejection', (reason) => { logMainError('unhandledRejection', reason) })
process.on('uncaughtException', (error) => { logMainError('uncaughtException', error) })

// Custom schemes must be registered as privileged BEFORE app ready so the renderer
// treats twasset:// and twthumb:// as standard secure schemes (CSP matching,
// no mixed-content blocking). The file handlers themselves are registered in whenReady.
protocol.registerSchemesAsPrivileged([
  { scheme: 'twasset', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'twthumb', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Serves read-only image files out of the old-PowerPoint archive (twarchive://<b64url>).
  { scheme: 'twarchive', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Serves local image files referenced by path in an outline (twfile://f/<b64url>), guarded
  // to the vault root. Lets the editor preview path-based images from the dev http origin too.
  { scheme: 'twfile', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Serves a recorded Session's local audio (twrec://<sessionId>?talk=<talkSlug>) to Studio's <audio>. `stream`
  // enables Range requests so the player can seek/scrub without downloading the whole file.
  { scheme: 'twrec', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  // Serves the compiled present HTML and sibling assets for Studio replay iframes.
  { scheme: 'twpresent', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])
// No window navigates away from its own page: a web or mail link goes to the OS, anything else is
// refused (navigation-guard.ts). Installed before the first window; under E2E links are only logged.
installNavigationGuard(app, {
  openExternal: (url) => E2E ? console.log('[navigation] external (E2E):', url) : shell.openExternal(url),
  openPath: (path) => E2E ? console.log('[navigation] local page (E2E):', path) : shell.openPath(path),
  // No window hands the OS a link whose host is local as written, or anything from a blank page
  // (hand-out.ts): the rule is for EVERY window, so a deck renderer added later is covered without
  // being marked. A hidden renderer (thumbnail capture: window-kinds.ts) navigates nowhere and hands
  // out nothing at all.
  refuseHandOut: (_contents, link, from) => contentHandOutRefusal({ url: link, from }),
  isHiddenRenderer: (contents) => isHiddenRenderer((contents as { id?: unknown } | null)?.id),
  // A live web page's own view judges its own navigations and never hands anything to the OS (live-page-host.ts).
  isLivePageContents,
  isAuthoringContents: contents => isAppWindow((contents as { id?: unknown } | null)?.id),
  // A frame showing a Slide Scratchpad page stays on that page: its own script cannot send it to twfile:// or
  // another twpresent:// address (scratchpad-html.ts).
  frameRule: scratchFrameNavigation
})
// No IPC listener answers a frame that is not its window's main frame (ipc-main-frame-only.ts).
// Applied to ipcMain itself, here, BEFORE the first registration below and before any module is
// handed ipcMain: a listener registered earlier would not be covered (a unit test checks the order).
applyMainFrameOnly(ipcMain)
registerPresenterRefresh()
// When a real key or mouse press last reached each window (recent-press.ts): asked by the clipboard
// read and by a deck window's web links. Installed before the first window.
const pressLedger = createPressLedger()
installPressLedger(app, pressLedger)
import { fileURLToPath, pathToFileURL } from 'url'
import { cpus, homedir, hostname, loadavg, tmpdir, totalmem, release } from 'os'
import { installNavigationGuard } from './navigation-guard'
import { applyMainFrameOnly } from './ipc-main-frame-only'
import { contentHandOutRefusal, handOutLink } from './hand-out'
import { decideDownload, helperWindowsAllowed, holdHelperWindows, isAppWindow, isHiddenRenderer, registerWindowKind, windowBlockerOf, windowClassOf, windowKindOf, type WindowKind } from './window-kinds'
import { drainWriteQueues, registerDrainHook, trackWrite, writeQueuesBusy } from './write-queues'
import { createOutlineHistory } from './outline-history'
import { createEditorRevisions } from './editor-revisions'
import { createRestartWindows } from './restart-windows'
import { updateTestSaveDelay, updateTestSettingsDelay } from './update-test-hooks'
import { createPressLedger, installPressLedger } from './recent-press'
import { registerLiveIpc } from './live-ipc'
import { appLocalHostOf, installLocalAddressFilter } from './local-address-filter'
import { createOpenRequests, refuseOpenTarget } from './open-requests'
import { decideOpenInNewWindow, parseOpenInNewWindowTarget } from '../shared/open-in-new-window'
import { canonicalOutlinePath, editorEntryForOutline, outlineIdentity, type EditorWindowEntry } from './outline-identity'
import {
  configureTalkWriter, emptyOverNonemptyMessage, flushTalkForPublish, isStructurallyEmptyOutline, readTalkOutline, withTalkFileLock, writeTalkOutline,
  type EditorBuffer, type TalkWriteOptions, type TalkWriteOrigin,
} from './talk-writer'
import { readAbstract, writeAbstract } from './abstract-ipc'
import { registerScratchpadIpc } from './scratchpad-ipc'
import { createScratchVisualImporter, slideSourceOutline } from './scratchpad-visual-import'
import { createScratchpadHtmlPreviews, scratchFrameNavigation } from './scratchpad-html'
import { createHtmlThumbnailer } from './scratchpad-html-thumb'
import { createHtmlCapture } from './scratchpad-html-capture'
import { researchCaptureHandler, researchRevealHandler, researchReadHandler } from './agent-verbs'
import { createOutlineDiskGuard } from './outline-disk-guard'
import { createOutlineSlideMerge } from './outline-slide-merge'
import { createEditorJournal, editorTextHash, recoveryTalkIdentity } from './editor-journal'
import { createOutlineRecovery } from './outline-recovery'
import { createDirectoryWatcherRegistry } from './talkTextWatchers'
import type { PresenterShareLinkUpdate } from '../preload/index'
import type { OutlineDiskChange } from '../shared/outline-disk-change'
import { type Dirent, fstatSync, existsSync, lstatSync, readdirSync, statSync, readFileSync, writeFileSync, mkdirSync, realpathSync, cpSync, rmSync, renameSync, createReadStream, constants as fsConstants, mkdtempSync, openSync, readSync, closeSync, writeSync, watchFile } from 'fs'
import { createHash, randomBytes, randomUUID } from 'crypto'
import { execFile, execFileSync, spawn, type ChildProcessByStdio } from 'child_process'
import type { Readable } from 'stream'
import { resolve as resolvePath, sep as pathSep, relative as relativePath, isAbsolute } from 'path'
import { cancelAllThumbnailRenders, cancelThumbnailRender, cancelThumbnailRenders, clearThumbnailFocus, recycleRenderWindow, renderThumbnails, renderThumbnailsIdle, renderWindowProcessId, setThumbnailFocus, supersedeThumbnailRender, thumbnailForeground, type ThumbnailDocument } from './thumbnails'
import { createThumbnailPrewarm, type PrewarmTalk } from './thumbnail-prewarm'
import { thumbKeysIn } from './thumb-key-resolution'
import { createVariantThumbnailHandler, createVariantThumbnailRenderer, fitEnvironmentFingerprint, mediaFingerprint, variantThumbnailBatchScope } from './layout-variant-thumbnail'
import {
  assetSidecarPath,
  outlineInVault,
  outlineRefusal,
  outlineSaveRefusal,
  thumbCacheDir
} from './vault-paths'
import { pathStaysInside } from './path-containment'
import { createArchiveProvider } from './image-search/archive-provider'
import { createImageSearch } from './image-search/image-search'
import { createSlideWellProvider, locateSlideWell } from './image-search/slidewell-provider'
import { detectSqlite3 } from './image-search/sqlite-read'
import { fromBase64Url, isInsideRoot } from './image-search/thumb-url'
import { createVaultPictureSearch, twassetFileFor, gatherVaultImages as gatherVaultImagesIn, MAX_VAULT_QUERY } from './image-search/vault-pictures'
import { createOcrIndex, type OcrIndex, type OcrPicture } from './ocr-index'
import { createSlideSearch, normalizeSearchQuery, type ImageTextSource, type SearchQuery } from './slide-search'
import { compactSlideSearchReply } from '../shared/slide-search-reply'
import { currentSearchTalks, scanWithStartStamp, searchIndexStamp } from './search-index-stamp'
import { OCR_PICTURE_EXTS, deckPicturesOf, resolveImagePaths, rowImageRefs, slideImagePaths, talkImagePaths, type DeckPictures, type ImageRef } from './slide-image-refs'
import { createSupersedeTracker } from './search-supersede'
import { importImageForTalk, talkVaultWriteRoot, type ImageImportDeps } from './image-search/image-import'
import type { ImageSearchResult, ImageSearchStatus, ImportedImage, MatchMode, VaultPictureResult } from '../shared/image-search'
import { decideShellPath } from './shell-path-policy'
import { resolveImageRefs } from './image-refs'
import { assetRootsForTalk, talkVaultRoot } from './asset-roots'
import { writeNewFile } from './optimise-images'
import { isSearchIndexEntryFresh } from './search-index-freshness'
import { sweepOrphanedThumbCaches } from './thumbnail-cache-gc'
import { createPreparationRoute, createPreparedTalkCache, memoiseUntilFailure, preparedTalkGroup, type PreparationLane } from './prepared-talk-cache'
import { preparePass, setPreparationReleaseHook, withPrewarmYield } from './preparation-gate'
import {
  BROWSER_THUMBNAIL_LANE,
  heapGuardDecision,
} from './thumbnail-media-policy'
import { createAppendLog, createErrorLog } from './main-log'
import { createQuitSequence } from './quit-sequence'
import { configureDirectoryWatch, createDirectoryWatchService, watchDirectory, type DirectoryWatcherChild } from './directory-watch'
import {
  contentHashForPrerender,
  loadPrerenderLedger,
  recordSuccessfulPrerender,
  savePrerenderLedger,
  shouldPrerenderTalk
} from './prerender-ledger'
import { createVaultListHandler } from './vault-list-handler.mjs'
import { createBackupSweep } from './backup-sweep.mjs'
import {
  loadScope, recordAppEdit, recordAppOpen, recordBackup, setEnrolled, enrolledSlugs,
  appEditedTalks, expireStale, enrolmentDecision, applyEnrolmentChoice, talksNeedingLaunchBackup,
  AUTO_ENROL_LIMIT, SAVE_DEBOUNCE_MS, type BackupScopeState
} from './backup-scope.mjs'
import { pickOutlineName, scanTalkFoldersSync } from './talk-scan.mjs'
import { createConflictScanner, resolveByRealRoot, hasGitConflictMarkers } from './conflict-copies.mjs'
import { createVaultMachines } from './vault-machines'
import { createTalkActivity } from './talk-activity'
import { createConflictCompare } from './conflict-compare'
import { createTalkSearch, handleTalkSearchRequest } from './talk-search'
import { emptyTalkSearchResult, mergeTalkSearchResults } from '../shared/talk-search'
import { createTalkFolderStateStore, type StoredFolderStates } from './talk-folder-state'
import { createVaultRegistry, resolveInVaults, type Vault, type VaultPersonal } from './vault-registry'
import { viewVaults, serviceFor } from './vault-view'
import { createVaultAvailability, nodeAvailabilityProbe, mkdirBelowRoot, writableRoot, type LastGood } from './vault-availability'
import { createVaultFileStore, fileText } from './vault-file'
import { registerVaultSettingsIpc } from './vault-settings-ipc'
import { HTML_PAGE_TEXT, checkHtmlPageSource, createHtmlPageImportRunner, importHtmlPage, registerHtmlPageImportIpc } from './html-page-import'
import { answerEarlierViews, registerObjectStatusIpc } from './object-status'
import { repairSlideWidget, type WidgetRepairOffer } from './widget-repair'
import { copySlideWidgetDependencies } from './slide-local-files'
import { ExampleVault, resolveExampleHome } from './example-vault'
import { ExampleVaultRemoval, windowsOnExample, type OpenAppWindow } from './example-vault-removal'
import { resolveExampleTrash } from './example-trash-harness'
import { pathsInVault, pathsOutsideOpenVaults, searchVaults } from './vault-scope'
import { adoptLegacyThumbDirs, parseThumbUrl, talkThumbDir, thumbFileFor, thumbUrl, touchNamespace } from './thumb-cache-dirs'
import { htmlResponse } from './html-response'
import { createConfigFile, type ConfigFile } from './config-file'
import type { ConfigOverlay } from './settings-overlay'
import { settingsPageUrl, startSettingsHost, type TalkWeaverSettings } from './settings-host'
import { insetWindowOptions } from '../shared/window-chrome'
import { createSetupFolderEngine, lookAtSetupFolder, type SetupFolderEngine } from './setup-folder'
import { startSetupFolderHost, type SetupFolderHost } from './setup-folder-host'
import { OFFER_KINDS, SETUP_FOLDER_SETTING, type SuggestionKind } from '../shared/setup-folder'
import { commandsAdapter } from '@app-patterns/settings'
import { createSecretSlots, recordedKeyChange } from './settings-secret-slots'
import { createSettingsKeymap, legacyOverridesArg, overridesArg, type SettingsKeymap } from './settings-keymap'
import { openSettings, runWithSettings } from './settings-open'
import { RECORDING_SETTINGS_ONLY, settingsWindowOnly } from './settings-window-channels'
import { SECRET_KEYS, THEME_SETTING, schema as settingsSchema } from '../shared/settings-schema'
import { KEYMAP_SETTING } from '../shared/keymap-overrides'
import { bridleIdOfKeymapId, keymapIdOf, registry as commandRegistry } from '../shared/bridle-commands'
import {
  createSlidePreviewStore,
  markSlidePreviewHtml,
  slidePreviewIdFromUrl,
  slidePreviewUrl,
  thumbnailSlides,
  SLIDE_PREVIEW_SURFACES,
  type SlidePreviewSurface,
  type EncodedEditorDeck
} from '../shared/slide-preview'
import { readFile as readFileAsync, readdir as readdirAsync, stat as statAsync, access as accessAsync } from 'fs/promises'
import { savedRecordingHome,
  setupRecordingPermissions,
  installRecordingPermissions,
  setDeviceListWindow,
  registerAppWindowPermissions,
  registerRecordingIpc,
  registerRecordingContext,
  parseRetake,
  verifyRetake,
  unregisterRecordingContext,
  shouldOfferRunSave,
  recordingAudioArmed,
  recordingOpen,
  onRecordingOpenChange,
  recordingRunReference,
  sendRecordingCloseOffer,
  recordingAudioPath,
  recoverInterruptedRecordings
} from './recording'
import { registerHistoryIpc } from './history'
import { listWorkFilesFor, listWorkFilesAcross, workFileWriteRoot } from './work-files'
import { addWorkFileStep, setWorkFileStepLocal, createWorkFile } from './work-file-write'
import { movePreworkToWorkFile } from './prework-move'
import {
  DEFAULT_TRANSCRIPTION_PYTHON,
  DEFAULT_TRANSCRIPTION_SCRIPT,
  registerTranscriptionIpc, stopActiveTranscription, sweepTranscriptionTemps, nativeLocaleAvailable, transcribeSavedRun as runSavedTranscription
} from './transcription'
import { defaultWordsEngine } from '../shared/transcript-contract'
import { recordedSegmentPaths, readRecordingSource } from './recording-paths'
import { createTranscriptionSetup, type TranscriptionSetup } from './transcription-setup'
import { resolveFfmpeg, shippedFfmpegCandidates, systemFfmpegCandidates } from './ffmpeg-path'
import { registerTalkTextIpc } from './talkTextIpc'
import { registerVideoPackageIpc } from './video-package-ipc'
import { registerRecordingVideoIpc } from './recording-video-ipc'
import { playbackFile, removePlaybackCopies } from './recording-video'
import { createTranscription as createRecordingTranscription } from './transcription'
import { registeredKeyNames, openVocabularyFrontmatterKeys, METADATA_REGISTRY } from '../shared/metadata-registry'
import {
  normaliseMetadataDefaults,
  type MetadataDefaults
} from '../shared/metadata-surfaces'
import { WORKSPACE_VIEWS, type SlideTabView, type SlidesPanelView, type WorkspaceView } from '../shared/workspace-view'
import { editFrontmatterText, type FrontmatterEdit } from '../shared/frontmatter-editor'
import { commandElectronAccelerator, menuCommands } from '../shared/command-registry'
import { registerVaultIpc } from './vault-ipc'
import { registerTalkIpc } from './talk-ipc'
import { publishTalkHandout } from './talk-handout-publish'
import { parsePublishArgs, publishConnectionFailure, publishFromRunningApp, resolvePublishTalk, runPublishCli } from './publish-cli'
import { forwardPublish, listenForPublish } from './publish-socket'
import type { AgentCliIO } from './agent-skill/cli'
import { registerPreferencesIpc } from './preferences-ipc'
import type { EditorViewMode } from '../shared/editor-view-mode'
import { actionBarVisibleFrom } from '../shared/action-bar-settings'
import { plainLookFrom, type PlainLook } from '../shared/plain-view-look'
import { placeChipVisibleFrom } from '../shared/place-chip-settings'
import { guideButtonVisibleFrom, guideProgressFrom } from '../shared/guide'
import { GuideLearnStore } from './guide-learn-store'
import { GUIDE_LINKS, isGuideLinkId, probeConnections } from './guide-connections'
import { NO_SOURCES, connectionRows, type ConnectionRow, type ConnectionSources } from '../shared/guide-connections'
import { GUIDE_LEARN_KEY, type GuideLearn } from '../shared/guide-learn'
import { presentGuideView, type PresentGuideView } from '../shared/guide-present'
import { chapterFor } from '../shared/guide-chapters'
import { SHORTCUT_REGISTRY } from '../shared/shortcut-registry'
import { PresenterGuideHost, SHOW_CHAPTER_LIST_CHANNEL, acceptCommandRan, registerPresenterGuideIpc } from './guide-present'
import {
  LAYOUT_DOCTOR_VOCABULARY,
  scanOutlineTriggers,
  unresolvedOutboundFailure,
  unresolvedTriggerBlock,
  type LayoutDoctorFinding
} from '../shared/layout-doctor'
import { competingLayoutFindings, planCompetingLayoutRepair, withCompetingLayoutFindings, type CompetingLayoutSave } from '../shared/competing-layout-repair'
import { DEFAULT_IMPORTER_SETTINGS, type ImporterSettings } from '../shared/importer'
import { registerImporterIpc } from './importer/ipc'
import { vocabularyFromTagLists } from '../shared/tags'
import {
  createPathwayInManifest,
  deletePathwayInManifest,
  injectPathwayRuntime,
  invalidatePathwaySummary,
  readPathwayManifest,
  pathwayManifestPath,
  renamePathwayInManifest,
  resolvePathways,
  setPathwaySlideIdsInManifest,
  injectPresenterNotice,
  presentStartOutsidePrework,
  withoutPresenterSlides,
  writePathwayManifest,
  type PathwaySlideRow
} from './pathways'
import { authoredTalkTitle, presentWindowTitle, withTalkTitle } from './present-title'
import {
  listRuns,
  persistRun,
  readRun,
  readRunForTalk,
  requireRunForTalk,
  runFileProblem,
  runHandoutSlug,
  setRunHandoutUrl,
  stampRunWork,
  type RunRecord
} from './runs'
import { WORK_PAGE_FOLDER, type Phase } from '../shared/run-work'
import {
  SITE_FOLDER_REFUSED,
  siteFolder,
  resolveSiteDir,
  pagesBundlingHazard,
  resolveBase,
  publishUrl,
  readHandoutUrl,
  recoverIdFromUrl,
  generateShortId,
  pickShortId,
  buildRedirects,
  stampHandoutUrl
} from './publishing-logic'
import { endAllWranglerRuns, prepareWranglerRun, type WranglerInstall, type WranglerMissing } from './wrangler-launcher'
import { liveWorkerDeployConfig } from './live-worker-deploy-config'
import { blockingFileText, brokenJsonFileInOutput } from './wrangler-failures'
import { isTerminalLiveStatus, type LiveStatus } from './live-presenter-client'
import { createLiveSessionManager, type LivePresenterContext } from './live-session-manager'
import { createPresenterPublications, liveLinkFolder } from './presenter-publication'
import { presentedTalkVault, type PresentedVaultDeps } from './presented-vault'
import { createLiveSessionStore, type SessionRecoveryRecord } from './live-session-store'
import { secretsSlot, type SecretSlot, type SecretsStore } from './secrets-store'
import { openSecretsStore } from './secrets-store-electron'
import { installUpdateNotices } from './update-notices'
import { restartBlockers, type RestartBlocker } from '../shared/update-install'
import { createRestartHolds, holdOnChannels } from './restart-holds'
import { PRODUCT_NAME, helpMenu, macAppMenu, sendEditorMenuCommand } from './app-menu'
import type { ChannelUpdateState } from '../shared/update-checker'
import { fetchWithLiveStandIn, liveServiceStandIn } from './live-service-stand-in'
import { loopbackOrigin } from './test-network-guard'
import { cloudflareApiBase, createCloudflareConnection, standInApiBase, type CloudflareConnectionService, type ConnectionReply as CloudflareReply } from './cloudflare-connection'
import { LIVE_NOT_SET_UP, LiveServiceError, deployLiveService, lookUpLiveService, surveyLiveService, type DeployPhase, type LiveDeployResult } from './live-service-deploy'
import { KeyStoreUnreadable, computerNameOrNull, createComputerKeyStore, defaultComputerName, keyKind, keyToPresent, type ComputerKeyStore, type KeyKind, type StoredKey } from './live-service-key'
import { changeShareAddress, shareDomainEntries, shareLinkBase, type ShareDomainEntry, type ShareDomainPorts, type ShareDomainRecords, type ShareDomainResult } from './live-service-share-domain'
import type { AdminEndpoint } from './live-admin-request'
import { createLiveService, type LiveService } from './live-service'
import { LIVE_WORKER_NAME, type GoingLiveRow, type LiveSetupPrompt } from '../shared/live-service-status'
import { WORKER_DIST_DIR, readShippedFiles, type ShippedFiles } from './live-service-upload'
import { parseSiteRecoveryProof, siteRecoveryRecord } from './site-adoption'
import { REGISTRY_ORIGIN_UNAVAILABLE, addressKind, createHandoutPublishing, liveAddressForPages, localLiveAllowed, publishedFolders, writableSiteFolder, type HandoutPublishing } from './handout-publishing'
import { loadWranglerBlake3, loadWranglerMime, readLiveAsset, siteAssetAddresses, type Blake3 } from './pages-direct-upload'
import { readRegistryStrict, registryOrigin, type RegistryOrigin } from './registry-origin'
import { slimHandoutHtml } from './handout-slimming'
import { buildRunHandoutHtml, placedRunExtras, runCompileOption, runForHandoutOf, runHandoutSourceFrom, withRunExtraIds, type HandoutPagesJob, type HandoutPagesResult, type RunExtrasModel, type RunCompileOption, type RunForHandout, type RunHandoutSource } from './handout-pages'
import { createPrepareTalkOffThread } from './prepare-talk-off-thread'
import { createPreviewVariantFiles } from './preview-variant'
import { createSearchIndexPersistence, sweepStaleSearchIndexTemps } from './search-index-persistence'
import { createSearchRowsPreparation, StaleSearchRowsError } from './search-rows-off-process'
import { writeGeneratedFile } from './generated-file-write'
import { forkCompileChild, forkHandoutPagesChild, forkHtmlPageImportChild, forkLivePageCaptureChild } from './prepare-talk-utility-process'
import { captureFirstResearchView, createLivePageCaptureRunner, createLivePageCaptureSaver, encodeCapture, placeSavedView } from './live-page-capture'
import { CAPTURE_EMBED_TEXT, captureEmbedInitScript, captureEmbedPageUrl, checkCaptureEmbedRequest, readCaptureEmbedViews } from './live-page-capture-window'
import { slideSavedViews } from './live-page-saved-views'
import { createHandoutPagesOffProcess } from './handout-pages-off-process'
import { SHARE_LINK_NOT_NOW, type CloudflareStatus } from '../shared/cloudflare-status'
import { LEGACY_OUTLINE_ADAPTER } from '../shared/run-extra-slides'
import { createRecordingStorage, type RecordingStorage } from './recording-storage'
import type { RecordingStorageRow } from '../shared/recording-storage-status'
import { appOpenRefusal, commandArguments, runSetup, setupArguments, type ImporterRow } from './setup-cli'
import { runTalkWeaverSettings, settingsArguments } from './settings-cli'
import { agentArguments, agentIdsArg, agentSkillStateStore, createTalkWeaverAgentSkills, decideOnboarding, runTalkWeaverAgent } from './agent-skill-host'
import { folderInside, separateFolderProblem } from '../shared/settings-folders'
import { createSetupOperations, type PublishSettings, type RecordingSettings } from './setup-operations'
import { readSecretInput } from './setup-stdin'
import { discoverRenderer } from './importer/pptx'
import { PPT_EXTRACTOR_POINTER, PPT_EXTRACTOR_URL, rendererNotice } from '../shared/importer-renderer-notice'
import { createOwnerTokens, incompleteOwnerTokenRestores, migrateOwnerTokens, restorePlainOwnerTokens, RESTORE_PLAIN_OWNER_TOKENS_SWITCH, type OwnerTokens } from './owner-tokens'
import { closeLiveBoardsLeftOpen, flushLiveSessionHistory, recoverFinalLiveHistory } from './live-session-history'
import { registerRunBoardIpc } from './run-board-ipc'
import { registerSessionsListIpc } from './sessions-list'
import { openVaults, registerPublishedPagesIpc, siteClaims, type PublishedPagesDeps } from './published-pages'
import { TALK_NOT_FOUND, talkByOutline, talkLinkNotCleared, talkUnpublishJob } from './talk-unpublish'
import { registerRunPageIpc, runVaultRoot } from './run-page'
import { createRunResultsShares } from './run-results-share'
import { seedPollForRun } from './run-prework-seed'
import { preworkTrayForLiveSession } from './prework-tray'
import type { PollDefinition } from '../../worker/protocol'
import type { PreworkFeed } from '../../compiler/scripts/lib/prework.mjs'
import { createRunPrework, registerRunPreworkIpc, startRunPreworkTimer, type RunPreworkService } from './run-prework'
import { buildRunWorkPreview, planRunWork, runLineFor, sendRunWork, writeRunWorkPages, type SentWork } from './run-work-publish'
import { RUN_FOLDER_UNCLEAR, RUN_FOLDER_UNPROVEN, legacyRunUnproven, runPublishFolder, runSiteFolder, runUnpublishJob, sentPhases } from './run-unpublish'
import { createPostWorkOpener, startPostWorkOpenTimer, type PostWorkOpener } from './post-work-open'
import { buildNotAvailablePage } from './work-page'
import { LIVE_WORKER_BUILD } from '../../worker/recovery-protocol'
import { decodeToWebp, storePastedImage } from './pasted-image-asset'
import { type CrossVaultTools, type SlideOrigin } from './cross-vault-insert'
import { createProvenanceStore } from './provenance-store'
import {
  addRunInstantSlide, fileOutlineDocument, loadOutlineTools, OutlineRefusal, resolveInstantAnchors,
  type OutlineDocument, type OutlineTools
} from './instant-slide-insert'
import { changeNoun, INSTANT_SLIDE_ORIGIN, type EditorDocumentReply, type EditorDocumentRequestBody } from '../shared/editor-document'
import { createSharedTalks, readRevisionSnapshot, type SharedTalks } from './shared-talk'
import { createFeedbackMirror } from './feedback-mirror'
import { createSharedTalkFeedback, type SharedTalkFeedback } from './shared-talk-feedback'
import { parseAcceptRecord, type FeedbackStatus } from '../shared/feedback'
// What the rail may set: Done, Dismiss, Accept (with the splice it made, for Undo) and back to new
// (Undo). Every status reaches the Worker from here, never from the renderer.
const RAIL_STATUSES: readonly FeedbackStatus[] = ['done', 'dismissed', 'accepted', 'new']
import { buildInGate, buildSharedTalkPayload, ownerNameFrom } from './shared-talk-build'
import { isSharedTalkStopped, isValidShareDomain } from '../shared/shared-talk'
import { OPEN_AUDIENCE_SCRIPT } from './deck-window-keys'
import { appWindowOpenHandler, guardDeckWindowTree, isAppAudienceUrl } from './present-window-open'
import { createLivePageHost, disposeAllLivePageHosts, isLivePageContents, type DeckWindow, type LivePageHost, type LivePageRole, type LivePageSession, type LiveView } from './live-page-host'
import { testLoopbackAllowance } from './live-page-policy'
import { handoutHomeDetails, handoutHomePostwork, handoutHomePrework } from '../shared/handout-home'
import { canonicalToolsView, historyResultsRefusal, isOpenableToolsView, parseToolsRunRef, type ToolsRunRef, type ToolsView } from '../shared/tools-views'

const slidePreviewStore = createSlidePreviewStore(2, 48 * 1024 * 1024)
const authoringPreviewStore = createSlidePreviewStore(4, 16 * 1024 * 1024)

// Simple JSON config — avoids ESM/CJS issues with electron-store
type Config = {
  // Vault list (several vaults, ticket 01). Owned by the VaultRegistry (src/main/vault-registry.ts):
  // nothing else reads `vaultRoot` or `vaults`. `vaultRoot` stays as a mirror of the first open vault
  // so older builds on the same user-data dir still find it; `vaultRootMirrored` lets the registry
  // tell its own mirror from a root an older build (or a test harness) wrote.
  vaultRoot?: string
  vaults?: Vault[]
  vaultRootMirrored?: string
  // Personal per-vault settings (several-vaults ticket 04): vault id → author, badge colour, badge
  // initial. "Just for me" in Edit this vault; never written into a vault.
  vaultPersonal?: Record<string, VaultPersonal>
  // The name and service each vault had when it was last reachable (ticket 07), so a vault that is
  // unavailable at launch keeps its name. Local to this Mac, never written into a vault.
  vaultLastSeen?: Record<string, LastGood>
  openInView?: WorkspaceView
  slidesPanelView?: SlidesPanelView
  slideTabView?: SlideTabView
  windowBounds?: { x?: number; y?: number; width: number; height: number }
  toolsWindowBounds?: { x?: number; y?: number; width: number; height: number }
  archiveRoot?: string
  // Cloudflare Pages publishing (Settings → Cloudflare). NON-SECRET config only — the API token is
  // kept by the secrets store (secrets-store.ts, slot `cloudflare-token`), encrypted by the operating
  // system, NEVER in this file.
  cfAccountId?: string
  cfPagesProject?: string
  publishBaseUrl?: string // optional custom domain, e.g. https://handouts.example.com
  liveWorkerBaseUrl?: string // deployed Worker origin; empty means auto-deploy or local wrangler dev
  liveWorkerVersion?: string // LIVE_WORKER_VERSION last deployed to liveWorkerBaseUrl; mismatch → re-deploy
  liveWorkerAccountId?: string // the Cloudflare account liveWorkerBaseUrl was deployed for (unset on installs from before it was recorded)
  computerName?: string // the name this computer is listed under; default: the host name without .local. (The computer's id is NOT here: it is made with its key and kept with it in the secrets store.)
  liveComputerRecordedFor?: string // the Cloudflare account whose live service has this computer on its list, under the name recorded with it
  liveWorkerShareDomains?: { hostname: string; wanted: boolean }[] // every hostname THIS computer asked Cloudflare to attach to the live service and has not been shown detached; `wanted`: the share-link address in use (at most one); written only by live-service-share-domain.ts through applyShareAddress
  liveWorkerShareDomain?: string // before the list above: the one hostname recorded. Read once as its `wanted` entry, and removed by the list's first write
  liveWorkerShareDomainPrevious?: string // before the list above: the address whose removal had failed. Read once as an entry of the list, and removed by its first write
  // Share for comments: the host colleagues' links use (ticket 07 sets https://drafts.handouts.fyi once
  // the Worker has that route). Empty = the Worker origin serves shares at /shares/<id>.
  sharedTalkLinkBase?: string
  publishUseShortIds?: boolean // <base>/<id> links instead of <base>/<slug>/
  publishSiteDir?: string // advanced override; default {userData}/cloudflare-pages-site
  publishProdBranch?: string // advanced override; default 'main'
  // Presentation backup (a "present from anywhere" safety net): periodically write each Talk's
  // full self-contained presenter HTML to a folder the user puts inside OneDrive/Dropbox, so a
  // forgotten laptop never blocks presenting. TalkWeaver only writes files; the sync client syncs.
  // Background image-text reading for image search. On unless false (default flipped to on 2026-10-20;
  // the palette command "Index image text" runs whatever this says).
  ocrEnabled?: boolean
  backupEnabled?: boolean
  backupFolder?: string
  backupIntervalMin?: number
  // Presenter clock amber/dark-amber thresholds (Task 3 — Settings → Timer). Whole minutes before
  // the deadline; a deck's own frontmatter `warn-at:`/`urgent-at:` overrides these per-talk.
  timerWarnAtMinutes?: number
  timerUrgentAtMinutes?: number
  // Presentation recording (ADR-0035). A run shorter than this is auto-discarded as an accidental
  // open (Settings → Recording). The R2 destination is Settings-configurable; the access keys are
  // NEVER in this file — they are typed into Settings and kept by the secrets store (slot
  // `recording-keys`, recording-storage.ts). Two keys of an earlier source of them are read once
  // and dropped (recording-storage.ts, retireRecordingConfig); they are not part of this type.
  recordingDiscardMs?: number
  recordingCapture?: string
  recordingCamera?: string
  recordingDevices?: unknown
  recordingMicrophone?: string
  recordingR2Endpoint?: string
  recordingR2Bucket?: string
  // Transcription engine (Settings → Get started → Transcription; optional, spec D16). Non-secret local paths:
  // the Python of an environment and the script (both set up from resources/agent-setup/transcription),
  // and an ffmpeg of the person's own (unset: the one that ships with the app). `~` is expanded at runtime.
  transcriptionEngine?: 'auto' | 'native' | 'parakeet'
  transcriptionLocale?: string
  transcriptionPython?: string
  transcriptionScript?: string
  transcriptionFfmpeg?: string
  importerSettings?: ImporterSettings
  // Presenter identity and deck defaults (Ticket 9b — Settings). One map of metadata-registry key
  // → the value to pre-fill into NEW talks, so the author line, affiliation, licence and house
  // style are not retyped per talk. Only registry keys marked `defaultable` are ever stored, and
  // a blank default is deleted rather than kept as an empty string. Applying a default NEVER
  // overwrites an authored value except on an explicit click in Deck settings.
  metadataDefaults?: MetadataDefaults
  // Action bar (ADR-0025): one app-wide visibility flag, OFF until switched on in Settings, plus
  // the bar's ordered button list (command ids with '|' separator tokens). Only the default
  // populates the list today — the configure sheet is a later parcel. Both are read tolerantly on
  // the renderer side (src/shared/action-bar-settings.ts); a malformed list falls back to the
  // default rather than breaking the bar.
  actionBarVisible?: boolean
  editorViewMode?: EditorViewMode
  // Plain tab font and text size (spec T13); read tolerantly through src/shared/plain-view-look.ts.
  plainViewFont?: string
  plainViewTextSize?: number
  actionBarItems?: string[]
  // The example vault was removed (onboarding ticket 12): Settings → Get started offers it again.
  // Beside the vault registry, outside every vault; progress is kept under its own keys.
  exampleVaultRemoved?: boolean
  // The editor keymap's overrides were moved from the renderer's localStorage into the settings store (0.42), once.
  keymapOverridesMoved?: boolean
  // The status-bar place chip, "Show where I am in the status bar" (onboarding ticket 02): ON
  // until switched off; read tolerantly (src/shared/place-chip-settings.ts).
  placeChipVisible?: boolean
  // Updates (ADR-0044): the settings `updates.checkForNewVersions` (on until switched off) and
  // `updates.alphaVersions` (off until switched on), and the check's state (last result, the channels it read,
  // skipped version, last version run); all read in src/main/update-notices.ts. Per Mac.
  updatesCheckForNewVersions?: boolean
  updatesAlphaVersions?: boolean
  updateNotices?: ChannelUpdateState
  // The Guide (onboarding ticket 07): "Show the Guide button in the sidebar" (ON until switched off)
  // and the Guide's progress. Both read tolerantly (src/shared/guide.ts); progress lives here,
  // beside the vault registry and outside every vault.
  guideButtonVisible?: boolean
  guideProgress?: { exampleTalkOpened?: boolean }
  // Chapter progress (onboarding ticket 08): ticks, chapter opens, read marks. Its own record with a
  // version; read tolerantly (src/shared/guide-learn.ts), beside the vault registry, outside every vault.
  guideLearn?: unknown
  // Talks browser folders left open or closed (ADR-0029 §3): vault root → vault-relative folder
  // path → open. Only the user's choices; read tolerantly (src/main/talk-folder-state.ts).
  talkListFolders?: StoredFolderStates
}
export type { Config }

function configPath() {
  return join(app.getPath('userData'), 'config.json')
}
// Atomic (temp file + rename, config-file.ts): a crash mid-write leaves the old config.json, never a
// truncated one that reads back as {} and loses the vault list.
function configFile(): ConfigFile<Config> {
  return createConfigFile<Config>(configPath())
}
// Since 0.42 the preferences live in the settings store (settings-host.ts); readConfig / writeConfig
// go through its overlay once it is open, so every reader below is unchanged. The app opens it in
// startSharedSettings and the setup command in runSetupCommand (both through settings-open.ts, after
// the migration); nothing reads a preference before that.
let settingsOverlay: ConfigOverlay | null = null
function readConfig(): Config {
  return (settingsOverlay ? settingsOverlay.read() : configFile().read()) as Config
}
function writeConfig(patch: Partial<Config>) {
  if (settingsOverlay) settingsOverlay.write(patch as Record<string, unknown>)
  else configFile().write(patch)
}
function getConfig<K extends keyof Config>(key: K, fallback: Config[K]): Config[K] {
  return readConfig()[key] ?? fallback
}

// ── Vaults ────────────────────────────────────────────────────────────────────
// Every main-process vault lookup goes through the registry. Until vault-scoped handlers take a
// vaultId (later several-vaults tickets), vault-wide work uses the first open vault, and talk-scoped
// work resolves the vault from the talk's path. With one vault both are that vault.
// The vault file (<root>/.talkweaver/vault.json) is read for names, ids and defaults, and written
// only by Create vault and Edit this vault › Save (ticket 04).
const vaultFiles = createVaultFileStore()
const vaultRegistry = createVaultRegistry({ read: () => readConfig(), write: (patch) => writeConfig(patch), realpath: (p) => realpathSync(p), files: vaultFiles })
// Availability (ticket 07): whether each open vault's folder answers, checked asynchronously with a
// timeout and throttled (vault-availability.ts). An unavailable vault is skipped by every vault-wide
// lookup below and refused by every write (invariant 5); the answer is a cache, so a write also looks
// at the folder right before it (writableRoot / mkdirBelowRoot): a moved vault folder is never
// re-created.
const vaultServiceProbe = { home: homedir(), exists: (p: string) => existsSync(p), realpath: (p: string) => realpathSync(p) }
const vaultFolderProbe = nodeAvailabilityProbe(homedir())
// Fixture runs can touch this file after opening an editor to exercise the real probe timeout.
const vaultProbeTrigger = (!app.isPackaged || E2E) ? process.env.TW_TEST_VAULT_PROBE_TRIGGER : undefined
let vaultProbePausedUntil = 0
const vaultAvailability = createVaultAvailability({
  probe: vaultProbeTrigger ? {
    ...vaultFolderProbe,
    async state(path) {
      const remaining = vaultProbePausedUntil - Date.now()
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining))
      return vaultFolderProbe.state(path)
    },
  } : vaultFolderProbe,
  serviceOf: (root) => serviceFor(root, vaultServiceProbe),
  serviceFromPath: (root) => serviceFor(root, { home: homedir(), exists: () => false }),
  readLastGood: () => readConfig().vaultLastSeen,
  writeLastGood: (all) => writeConfig({ vaultLastSeen: all })
})
const rootFs = {
  isDirectory: (p: string): boolean => { try { return statSync(p).isDirectory() } catch { return false } },
  mkdir: (p: string): void => { mkdirSync(p, { recursive: true }) }
}
/** An open vault whose folder answered the last check (or has not been checked yet). */
function vaultAvailable(v: Vault | null | undefined): v is Vault {
  return !!v && v.open && !vaultAvailability.isUnavailable(v.id)
}
/** The open vaults whose folders are there: what is scanned, indexed and searched. */
function availableVaults(): Vault[] {
  return vaultRegistry.list().filter(vaultAvailable)
}
/** The first open vault whose folder is there (the single-vault shims' vault), or null. */
function primaryVault(): Vault | null {
  return availableVaults()[0] ?? null
}
/** Root of the first open, available vault (what vault:get-root answers), or undefined when none.
 *  Goes when vault-wide handlers take a vaultId. */
function currentVaultRoot(): string | undefined {
  return primaryVault()?.root
}
/** Root of the open vault holding absPath; undefined when that vault is unavailable; a path in no
 *  open vault falls back to the current vault. */
function vaultRootFor(absPath: string | null | undefined): string | undefined {
  const hit = typeof absPath === 'string' && absPath ? vaultRegistry.resolve(absPath) : null
  if (hit && hit.vault.open) return vaultAvailable(hit.vault) ? hit.vault.root : undefined
  return currentVaultRoot()
}
/** The folders the compiler may read a talk's media from (ADR-0036; passed as `allowedAssetRoots` on
 *  EVERY prepareSource call): the registered vault holding the talk, else the talk's own folder.
 *  Unlike vaultRootFor there is no fallback to the current vault: a talk outside every vault is never
 *  given a vault to read from. Pooled `_assets` media sits at the vault root, so a compile that
 *  omitted this would lose its pooled pictures (the compiler's default is the talk's folder alone). */
function assetRootsFor(outlinePath: string, extra: string[] = []): string[] {
  return assetRootsForTalk(vaultRegistry, outlinePath, extra)
}
/** A talk's text with its pooled ids (`img-…`, `vid-…`) pointed at the pool of the talk's OWN vault:
 *  the registered vault that holds it, open or closed, current or not (the same vault assetRootsFor
 *  allows). A talk in no vault keeps its ids as written. Never the current vault's pool. */
function resolvePooledRefs(content: string, outlinePath: string, loadedRoot?: string): string {
  const root = loadedRoot ?? talkVaultRoot(vaultRegistry, outlinePath)
  return root ? resolveImageRefs(content, root, outlinePath) : content
}
/** vaultRootFor for a write: a path in no open vault falls back to writableVaultRoot(), never to the
 *  next available vault. */
function writableTalkRoot(absPath: string | null | undefined): string | undefined {
  const hit = typeof absPath === 'string' && absPath ? vaultRegistry.resolve(absPath) : null
  if (hit && hit.vault.open) return vaultAvailable(hit.vault) ? writableRoot(hit.vault.root, rootFs) ?? undefined : undefined
  return writableVaultRoot()
}
/** The current vault's root for a write: the FIRST OPEN vault, and only while its folder is there.
 *  When that vault is unavailable the write is refused, never re-targeted to the next vault (reads
 *  and lists skip to the next available vault through currentVaultRoot()). */
function writableVaultRoot(): string | undefined {
  const first = vaultRegistry.primary()
  if (!first || vaultAvailability.isUnavailable(first.id)) return undefined
  return writableRoot(first.root, rootFs) ?? undefined
}
/** presented-vault.ts over the live registry: where a presenter window's writes go. */
const presentedVaultDeps: PresentedVaultDeps = {
  resolve: (absPath) => vaultRegistry.resolve(absPath),
  available: (vault) => vaultAvailable(vault as Vault),
  writable: (root) => writableRoot(root, rootFs) ?? undefined,
  openVaults: () => vaultRegistry.list().filter((v) => v.open).length,
  current: () => writableVaultRoot() ?? null,
}
/** The vault a Run publish or unpublish names (run-page.ts runVaultRoot): that open vault only, never another. */
function runVaultFor(vaultId: unknown): { root: string | undefined } | { error: string } {
  return runVaultRoot(availableVaults().map((v) => ({ id: v.id, root: v.root })), vaultId, writableVaultRoot, (root) => writableRoot(root, rootFs) ?? undefined)
}
/** A talk of one vault, by its slug. */
function talkInVault(vaultRoot: string, slug: string): TalkInfo | null {
  return findTalks(vaultRoot).find((talk) => talk.slug === slug) ?? null
}
/** The root of the vault holding absPath for a write (see vaultRootFor): only when it is there now. */
function writableRootFor(absPath: string | null | undefined): string | undefined {
  return writableTalkRoot(absPath)
}
/** Create dir below root (never root itself or above it, and only while root is there). */
function mkdirInVault(root: string, dir: string): void {
  if (!existsSync(dir)) mkdirBelowRoot(root, dir, rootFs)
}
/** This person's author name for the vault holding absPath ('' when none is set). */
function vaultPersonalAuthor(absPath: string | null | undefined): string {
  const id = vaultIdOf(absPath)
  return id ? vaultRegistry.personal(id).author ?? '' : ''
}
/** The vault whose root is exactly root (open or closed), or null. */
function vaultOfRoot(root: string | null | undefined): Vault | null {
  const hit = typeof root === 'string' && root ? vaultRegistry.resolve(root) : null
  return hit && hit.rel === '' ? hit.vault : null
}
/** Id of the vault holding absPath (open or closed), or null for a path in no vault. */
function vaultIdOf(absPath: string | null | undefined): string | null {
  return typeof absPath === 'string' && absPath ? vaultRegistry.resolve(absPath)?.vault.id ?? null : null
}

/** Root of the open vault named by vaultId; the current vault when no id is given; undefined for an
 *  unknown, closed or unavailable vault. The vault-wide folder handlers take an optional vault id this way. */
function rootOfVault(vaultId: unknown): string | undefined {
  if (typeof vaultId !== 'string' || !vaultId) return currentVaultRoot()
  const vault = vaultRegistry.get(vaultId)
  return vaultAvailable(vault) ? vault.root : undefined
}
/** rootOfVault for a write: only when the folder is there right now; with no id, the current vault
 *  as writableVaultRoot() binds it (refused while the first open vault is unavailable). */
function writableRootOfVault(vaultId: unknown): string | undefined {
  if (typeof vaultId !== 'string' || !vaultId) return writableVaultRoot()
  return writableRoot(rootOfVault(vaultId), rootFs) ?? undefined
}

// Vault list changes (Add vault, open/close, a set-root, and a root an older build chose that the
// registry adopts on read) reach the caches here. A new first open vault is today's "change vault":
// the whole slide-text cache and the talk caches go and the warm pass restarts, as vault:set-root
// has always done. Any other change drops only slide text of talks in no open vault.
let lastPrimaryRoot: string | null | undefined
let vaultWarmTimer: ReturnType<typeof setTimeout> | null = null
function onVaultsChanged(vaults: Vault[]): void {
  const primaryRoot = vaults.find((v) => vaultAvailable(v))?.root ?? null
  if (primaryRoot !== lastPrimaryRoot) searchCache.clear()
  else for (const key of pathsOutsideOpenVaults(searchCache.keys(), vaults)) searchCache.delete(key)
  lastPrimaryRoot = primaryRoot
  invalidateTalkCache()
  scheduleVaultWarm()
}
/** One warm pass 200 ms after the last vault change (a set-root also emits a registry change). */
function scheduleVaultWarm(): void {
  if (vaultWarmTimer) clearTimeout(vaultWarmTimer)
  vaultWarmTimer = setTimeout(() => { vaultWarmTimer = null; warmSearchIndex().catch(() => {}) }, 200)
}
vaultRegistry.onChange(onVaultsChanged)

registerImporterIpc({
  ipcMain: { handle(channel, handler) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!['importer:start','importer:resume'].includes(channel)) return handler(event, ...args)
      const root = writableVaultRoot()
      const release = root ? reserveManagementMutation(event.sender.id, [root]) : null
      if (!release) throw new Error('Vault mutation pending')
      try { return await handler(event, ...args) } finally { release() }
    })
  } },
  dialog,
  shell,
  platform: process.platform,
  getVaultRoot: () => writableVaultRoot() ?? null, // imports write talks: only into a vault folder that is there
  getSettings: () => getConfig('importerSettings', DEFAULT_IMPORTER_SETTINGS) ?? DEFAULT_IMPORTER_SETTINGS,
  setSettings: (settings) => writeConfig({ importerSettings: settings }),
  resourcesDir: app.isPackaged ? join(process.resourcesPath, 'agent-import') : join(process.cwd(), 'resources', 'agent-import'),
  onVaultChanged: () => invalidateTalkCache()
})
// Window drags fire resize/move continuously, and each writeConfig is a synchronous
// read+rewrite of config.json on the main process — jank for the whole drag. Coalesce to a
// single write after the drag settles. Callers must guard against a destroyed window.
// An update's restart writes every waiting one at once before the native call (write-queues.ts 'config-debounce').
const debouncedConfigWrites = new Set<() => void>()
function debouncedConfigWrite(read: () => Partial<Config>): () => void {
  let timer: NodeJS.Timeout | null = null
  const writeNow = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    debouncedConfigWrites.delete(writeNow)
    try { writeConfig(read()) } catch { /* window gone mid-debounce */ }
  }
  return () => {
    if (timer) clearTimeout(timer)
    debouncedConfigWrites.add(writeNow)
    timer = setTimeout(writeNow, 500)
  }
}
registerDrainHook('config-debounce', {
  idle: () => debouncedConfigWrites.size === 0,
  drain: async () => { for (const writeNow of [...debouncedConfigWrites]) writeNow(); return debouncedConfigWrites.size === 0 },
})
function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return path
}

// ── Secrets: every one sits in the secrets store (secrets-store.ts; spec decision D3) ─────────────
// The operating system's own encryption, one named slot per secret, nothing in config.json and
// nothing sent to a window but a "has it" boolean. Opened lazily: app.getPath needs a ready app.
let secretsStore: SecretsStore | null = null
function secrets(): SecretsStore {
  secretsStore ??= openSecretsStore(app.getPath('userData'))
  return secretsStore
}
/** A slot's text, or null when it holds nothing or cannot be read just now. Never throws. */
function secretOrNull(slot: SecretSlot): string | null {
  try { return secrets().read(slot) } catch { return null }
}
/** Owner tokens for shares, run-results links and pre-work (owner-tokens.ts), in the secrets store. */
let ownerTokenStore: OwnerTokens | null = null
function ownerTokens(): OwnerTokens {
  ownerTokenStore ??= createOwnerTokens(secrets())
  return ownerTokenStore
}

// ── The Settings window's own changes (Sol review 1, #2) ─────────────────────────────────────────
/** True when a call came from the Settings window's own page, in its top frame (the settings host's rule, given the whole event). */
function fromSettingsWindow(event: IpcMainInvokeEvent): boolean {
  return sharedSettings?.host.isSettingsWindowSender(event) === true
}
/** A change only the Settings window's pages make (settings-window-channels.ts SETTINGS_WINDOW_ONLY): any other sender gets `refused()`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handleFromSettingsWindow(channel: string, refused: () => unknown, handler: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, settingsWindowOnly(fromSettingsWindow, refused, handler))
}

// ── Cloudflare: the one token (slot `cloudflare-token`) and the connection made with it ──────────
// The token is saved, replaced, checked and removed only through cloudflare-connection.ts (spec
// decisions D1, D4, D5, D6), and handed out only inside its authorisations (a publish, the live
// service's set-up or lookup). Nothing else is a source of a Cloudflare token: not Bitwarden, not
// the Keychain command, not an environment variable.
function tokenExists(): boolean {
  return secrets().has('cloudflare-token')
}
/** The environment override for tests (cloudflare-connection.ts), read only through the shared guard (test-network-guard.ts). */
function cloudflareTestContext(): { packaged: boolean; e2e: boolean; override: unknown } {
  return { packaged: app.isPackaged, e2e: E2E, override: testNetworkOverride('TW_E2E_CLOUDFLARE_API_BASE_URL') }
}
let cloudflareService: CloudflareConnectionService | null = null
function cloudflareConnection(): CloudflareConnectionService {
  cloudflareService ??= createCloudflareConnection({
    secrets: secrets(),
    settings: {
      read: () => ({
        accountId: getConfig('cfAccountId', undefined) ?? '',
        project: getConfig('cfPagesProject', undefined) ?? '',
        baseUrl: getConfig('publishBaseUrl', undefined) ?? '',
        shareDomain: shareDomainFromLinkBase(),
        productionBranch: getConfig('publishProdBranch', undefined) ?? 'main',
      }),
      write: (patch) => writeConfig({
        ...(patch.accountId ? { cfAccountId: patch.accountId } : {}),
        ...(patch.project ? { cfPagesProject: patch.project } : {}),
      }),
    },
    fetch: (input, init) => fetch(input, init),
    apiBase: () => cloudflareApiBase(cloudflareTestContext()),
    onChange: (status: CloudflareStatus) => {
      for (const win of BrowserWindow.getAllWindows()) {
        try { if (!win.isDestroyed()) win.webContents.send('cloudflare:status', status) } catch { /* window closing */ }
      }
      // The Going live and sharing row is worked out from the connection too (live-service.ts).
      liveServiceInstance?.refresh()
    },
  })
  return cloudflareService
}
// Settings → Cloudflare. Every reply is a status (states, an account's name and id, fixed
// sentences): never the token. None of these waits on a window or holds one up: they run in the
// main process's own queue while editing and presenting go on.
ipcMain.handle('cloudflare:status', () => cloudflareConnection().status())
ipcMain.handle('cloudflare:check', async (_event, reason: unknown) => {
  const why = reason === 'opened' ? 'opened' : 'asked'
  const reply = await cloudflareConnection().check(why)
  // Opening the screen, or Check again, also looks the live service up at Cloudflare (a Worker
  // deleted in the dashboard reads Not set up). It does not hold the reply up.
  void liveService().look(why).catch(() => {})
  return reply
})
// Saving, replacing and removing the token, and choosing the account, are the Settings window's own
// (settings-window-channels.ts): any other window or frame is refused. Save and Disconnect log the
// token's change in Changes as Accounts and keys does: connected or missing, never the value.
const cloudflareSettingsOnly = (): CloudflareReply => ({ ok: false, error: 'This can be changed only in the Settings window.', status: cloudflareConnection().status() })
function recordedCloudflareKeyChange(run: () => Promise<CloudflareReply> | CloudflareReply): Promise<CloudflareReply> {
  return recordedKeyChange({
    has: () => tokenExists(),
    run,
    record: async (from, to) => (sharedSettings ? sharedSettings.store.recordSecret(SECRET_KEYS.cloudflare, from, to) : { ok: false }),
    changed: () => sharedSettings?.host.slotsChanged(),
    log: (line) => console.warn(line)
  })
}
handleFromSettingsWindow('cloudflare:save-token', cloudflareSettingsOnly, (_event, token: unknown) => recordedCloudflareKeyChange(() => cloudflareConnection().saveToken(token)))
handleFromSettingsWindow('cloudflare:choose-account', cloudflareSettingsOnly, (_event, id: unknown) => cloudflareConnection().chooseAccount(id))
// Making the site saves the account and site the publishing goes to: Settings configuration, so the
// Settings window's only (Sol review 4). A publish sheet in an editor window opens Settings → Cloudflare.
handleFromSettingsWindow('cloudflare:create-site', cloudflareSettingsOnly, () => cloudflareConnection().createSite())
handleFromSettingsWindow('cloudflare:disconnect', cloudflareSettingsOnly, () => recordedCloudflareKeyChange(() => cloudflareConnection().disconnect()))
// "Open Settings" on a publish sheet or notice, from whichever window showed it: the editor window
// comes forward with Settings → Cloudflare. Carries nothing.
// "Open Settings" from a publish sheet or notice: the Settings window at its Cloudflare page (0.42).
ipcMain.handle('cloudflare:open-settings', () => openSettingsWindow('cloudflare'))

// Share link domain (ticket 07): Settings shows and takes a bare hostname ("drafts.handouts.fyi");
// the share module and the live-Worker deploy both want it as a full origin, so config keeps the
// one canonical value (`sharedTalkLinkBase`) and this pair converts at the Settings boundary only.
// `hostname` throughout, never `.host` (which can carry a port isValidShareDomain must refuse).
function shareDomainFromLinkBase(): string {
  const base = getConfig('sharedTalkLinkBase', undefined)
  if (!base) return ''
  try { return new URL(base).hostname } catch { return '' }
}

ipcMain.handle('publish:get-config', () => ({
  accountId: getConfig('cfAccountId', undefined) ?? '',
  project: getConfig('cfPagesProject', undefined) ?? '',
  baseUrl: getConfig('publishBaseUrl', undefined) ?? '',
  workerBaseUrl: getConfig('liveWorkerBaseUrl', undefined) ?? '',
  useShortIds: getConfig('publishUseShortIds', false) ?? false,
  shareDomain: shareDomainFromLinkBase(),
  hasToken: tokenExists()
}))

/** What Settings → Cloudflare's fields hold: what the window and `setup` both read. */
function publishSettings(): PublishSettings {
  return {
    accountId: getConfig('cfAccountId', undefined) ?? '',
    project: getConfig('cfPagesProject', undefined) ?? '',
    baseUrl: getConfig('publishBaseUrl', undefined) ?? '',
    workerBaseUrl: getConfig('liveWorkerBaseUrl', undefined) ?? '',
    useShortIds: getConfig('publishUseShortIds', false) ?? false,
    shareDomain: shareDomainFromLinkBase(),
  }
}

handleFromSettingsWindow(
  'publish:set-config',
  () => ({ success: false, error: 'This can be changed only in the Settings window.' }),
  (_event, cfg: { accountId?: string; project?: string; baseUrl?: string; workerBaseUrl?: string; useShortIds?: boolean; shareDomain?: string }):
    { success: true } | { success: false; error: string } => {
    const saved = applyPublishSettings(cfg)
    return saved.success ? { success: true } : saved
  }
)

/**
 * Settings → Cloudflare's Save: the one writer of these fields, for the window and for `setup`
 * (ticket 07). `checked`: the check the connection starts when the account, site, custom domain or
 * share-link address changed (a caller may wait for it; the window does not).
 */
function applyPublishSettings(cfg: { accountId?: string; project?: string; baseUrl?: string; workerBaseUrl?: string; useShortIds?: boolean; shareDomain?: string }):
  { success: true; checked?: Promise<unknown> } | { success: false; error: string } {
    const hostnameInput = (cfg.shareDomain || '').trim().toLowerCase()
    if (hostnameInput && !isValidShareDomain(hostnameInput)) {
      return {
        success: false,
        error: 'Share link domain must be a bare hostname, like drafts.example.com — no https://, port, path, space, wildcard, IP address or localhost.'
      }
    }
    const nextLinkBase = hostnameInput ? `https://${hostnameInput}` : undefined
    const previousLinkBase = getConfig('sharedTalkLinkBase', undefined)
    const previousWorkerBaseUrl = getConfig('liveWorkerBaseUrl', undefined)
    const connectionBefore = [getConfig('cfAccountId', undefined), getConfig('cfPagesProject', undefined), getConfig('publishBaseUrl', undefined), getConfig('sharedTalkLinkBase', undefined)].join('\n')
    writeConfig({
      cfAccountId: (cfg.accountId || '').trim() || undefined,
      cfPagesProject: (cfg.project || '').trim() || undefined,
      publishBaseUrl: (cfg.baseUrl || '').trim() || undefined,
      liveWorkerBaseUrl: (cfg.workerBaseUrl || '').trim().replace(/\/+$/, '') || undefined,
      publishUseShortIds: !!cfg.useShortIds,
      sharedTalkLinkBase: nextLinkBase,
      // A Live Worker URL typed by hand is not known to be any account's deploy.
      ...(((cfg.workerBaseUrl || '').trim().replace(/\/+$/, '') || undefined) !== previousWorkerBaseUrl ? { liveWorkerAccountId: undefined } : {})
    })
    // The Live Worker URL or the share-link address may have changed what the Going live row says.
    liveServiceInstance?.refresh()
    // The account, the site, the custom domain or the share-link address was edited by hand: the Cloudflare rows are asked for again.
    const connectionAfter = [getConfig('cfAccountId', undefined), getConfig('cfPagesProject', undefined), getConfig('publishBaseUrl', undefined), getConfig('sharedTalkLinkBase', undefined)].join('\n')
    // An event of the connection, not a refresh of it: what was being checked or offered for the earlier
    // values is cancelled (a site is never made in an account Settings no longer names).
    // The share-link address is attached or removed HERE, by this Save, and nowhere else (decision R2:
    // a set-up or a code update of the live service never touches a domain). Then the rows are asked again.
    const shareAddress = nextLinkBase !== previousLinkBase || shareAddressDue() ? applyShareAddress() : null
    if (connectionAfter !== connectionBefore || shareAddress) {
      return { success: true, checked: (shareAddress ?? Promise.resolve()).then(() => cloudflareConnection().settingsChanged()) }
    }
    return { success: true }
}

function attachLiveWindow(wcId: number) {
  const context = livePresenterContexts.get(wcId)
  // The vault of the talk this presenter window shows (issue 256), never the current vault.
  if (context) {
    const reference=recordingRunReference(wcId)
    const run=reference && context.vaultRoot ? readRun(context.vaultRoot,reference.talkSlug,reference.runId) : null
    if(run?.sourceOutline && run.sourceOutline!==context.sourceOutline)throw Error('run-source-conflict')
    liveSessions?.attach(wcId, context.talkSlug, context.vaultRoot)
  }
  liveSessions?.bindRun(wcId, recordingRunReference(wcId))
  return liveSessions?.record(wcId) ?? null
}

// A board slide fed by a pre-work step opens with the Run's picked answers (feedback-boards ticket 11);
// the glue is seedPollForRun. Only main adds a seed: a window's own is dropped in the live:poll-open handler.
/** The board slides fed by a step (`model.resultsFeeds`, which also holds the work-file ones), or null when there is no model. */
function feedsOfModel(model: unknown): PreworkFeed[] | null {
  const m = model as { resultsFeeds?: PreworkFeed[]; prework?: { feeds?: PreworkFeed[] } } | null | undefined
  return m ? (m.resultsFeeds ?? m.prework?.feeds ?? []) : null
}
/** A live session's own vault may be read: it is open and its folder answered the last check. */
function liveVaultReadable(root: string): boolean {
  return availableVaults().some((vault) => vault.root === root)
}
function seedFromRunPrework(wcId: number, poll: PollDefinition): Promise<PollDefinition> {
  const outlinePath = presentWindows.get(wcId)?.outlinePath ?? null
  return seedPollForRun(poll, liveSessions?.record(wcId) ?? null, {
    // The session's own vault (record.vaultRoot), read only while it is open and its folder is there;
    // never the current primary vault, which may be another vault with the same talk slug and Run id.
    vaultReadable: liveVaultReadable,
    readOutline: () => (outlinePath ? readFileSync(outlinePath, 'utf8') : null),
    feeds: async (outline) => (outlinePath ? feedsOfModel((await prepareTalk(outlinePath, outline))?.model) : null),
    onFinding: (finding) => console.warn('[board-seed]', finding.code, finding.slideId, finding.detail),
    // The Run page's own pull (same queue and cursor), into the session's vault; offline, the board opens with what is on disk.
    pull: (talkSlug, runId, phase, vaultRoot) => runPrework().pull(talkSlug, runId, phase, vaultRoot),
  })
}

async function instantLinkQrSvg(url: string): Promise<string> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) throw new Error('Compiler not found.')
  const { makeQrSvg } = await import(pathToFileURL(join(compilerDir, 'lib/01-cli-utils.mjs')).href)
  return String(makeQrSvg(url) || '') // '' when the link is longer than a QR code can hold: the slide then shows the link without one
}

registerLiveIpc({
  ipcMain,
  get livePresenterContexts() { return livePresenterContexts },
  get liveSessions() { return liveSessions },
  get liveRecoveryStore() { return liveRecoveryStore },
  attachLiveWindow,
  verifiedRunSource,
  ensureLiveWorker,
  ensureLiveJoinUrl,
  getCompilerPath,
  recordedLiveService,
  liveKeysHeldFor,
  liveHttpError,
  recordingRunReference,
  liveVaultReadable,
  writableLiveRoot: (root) => writableRoot(root, rootFs) ?? null,
  presenterShareLink,
  seedFromRunPrework,
  instantLinkQrSvg,
  isFocused: (sender) => {
    const win = BrowserWindow.fromWebContents(sender as Electron.WebContents)
    return !!win && !win.isDestroyed() && win.isFocused()
  },
  pressedRecently: (wcId) => pressLedger.pressedRecently(wcId),
  clipboard,
})

// ── Recording storage (Settings → Recording) — R2 destination + access keys ──
// Mirrors the publishing-config pattern: non-secret config in config.json; the R2 access keys go
// to the secrets store (slot `recording-keys`) through recording-storage.ts, the only module that
// reads or writes them. They are NEVER returned to a window: it learns a hasKeys boolean and the
// row's state (RecordingStorageRow: states, the bucket's name, fixed sentences).
let recordingStorageService: RecordingStorage | null = null
function recordingStorage(): RecordingStorage {
  recordingStorageService ??= createRecordingStorage({
    secrets: secrets(),
    settings: () => ({ endpoint: getConfig('recordingR2Endpoint', undefined) ?? '', bucket: getConfig('recordingR2Bucket', undefined) ?? '' }),
    // The two config keys of the source that is gone: read once, then removed from config.json.
    retired: {
      read: () => readConfig() as Record<string, unknown>,
      drop: (keys) => {
        // config.json itself, not the overlay's view: the store's preferences are never written into it.
        const kept = { ...(configFile().read() as Record<string, unknown>) }
        for (const key of keys) delete kept[key]
        configFile().replace(kept as Config)
      },
    },
    onChange: (row: RecordingStorageRow) => {
      for (const win of BrowserWindow.getAllWindows()) {
        try { if (!win.isDestroyed()) win.webContents.send('recording:storage-status', row) } catch { /* window closing */ }
      }
    },
  })
  return recordingStorageService
}

ipcMain.handle('recording:get-storage', () => ({
  endpoint: getConfig('recordingR2Endpoint', undefined) ?? '',
  bucket: getConfig('recordingR2Bucket', undefined) ?? '',
  discardSeconds: Math.round((getConfig('recordingDiscardMs', 20000) ?? 20000) / 1000),
  hasKeys: recordingStorage().hasKeys()
}))

handleFromSettingsWindow(
  'recording:set-storage',
  () => RECORDING_SETTINGS_ONLY,
  (
    _event: IpcMainInvokeEvent,
    cfg: {
      endpoint?: string
      bucket?: string
      discardSeconds?: number
    }
  ) => {
    applyRecordingSettings(cfg)
    return { success: true }
  }
)

/** Recording storage's fields: what the window and `setup recording` both read. */
function recordingSettings(): RecordingSettings {
  return {
    endpoint: getConfig('recordingR2Endpoint', undefined) ?? '',
    bucket: getConfig('recordingR2Bucket', undefined) ?? '',
    discardSeconds: Math.round((getConfig('recordingDiscardMs', 20000) ?? 20000) / 1000),
  }
}
/** Recording storage's Save: the one writer of these fields, for the window and for `setup recording` (ticket 07). */
function applyRecordingSettings(cfg: { endpoint?: string; bucket?: string; discardSeconds?: number }): void {
  writeConfig({
    recordingR2Endpoint: (cfg.endpoint || '').trim() || undefined,
    recordingR2Bucket: (cfg.bucket || '').trim() || undefined,
    recordingDiscardMs: Number.isFinite(cfg.discardSeconds)
      ? Math.max(0, Math.round((cfg.discardSeconds as number) * 1000))
      : undefined
  })
  // What a check found was about the endpoint and bucket as they were.
  recordingStorage().settingsChanged()
}

// The recording keys are a secret: only the Settings window may save or remove them (Accounts and
// keys goes through settings-secret-slots.ts; these calls are that window's too).
handleFromSettingsWindow('recording:set-keys', () => RECORDING_SETTINGS_ONLY, (_event, keys: unknown) => recordingStorage().saveKeys(keys))
handleFromSettingsWindow('recording:clear-keys', () => RECORDING_SETTINGS_ONLY, () => recordingStorage().clearKeys())
// The Recording storage row of Settings → Cloudflare, and its Check (one list of the bucket; a read).
ipcMain.handle('recording:storage-status', () => recordingStorage().status())
ipcMain.handle('recording:check-storage', () => recordingStorage().check())
// "Recording storage: enter your access keys", once, for a set-up that took its keys from Bitwarden.
ipcMain.handle('recording:take-setup-notice', () => recordingStorage().takeNotice())

// ── Transcription engine (Settings → Get started → Transcription) ─────────────────────────
// Non-secret local paths only. Optional (spec D16): whether it can run is the one row decided in
// transcription-setup.ts, which Settings shows and Studio's Transcribe obeys. The same operations
// are what the `setup transcription` command will call (ticket 07: setPaths and status).
const userTranscriptionJobOwner = Symbol('user-transcription')
function nativeSpeechHelper(): string | null {
  if (E2E && !app.isPackaged && process.env.TW_REC_TEST === '1' && process.env.TW_E2E_SPEECH_HELPER) return process.env.TW_E2E_SPEECH_HELPER === 'unavailable' ? null : process.env.TW_E2E_SPEECH_HELPER
  return process.platform === 'darwin' && Number(release().split('.')[0]) >= 25 ? transcriptionExecutable() : null
}
function transcriptionExecutable(): string | null {
  if (E2E && !app.isPackaged && process.env.TW_REC_TEST === '1' && process.env.TW_E2E_SPEECH_HELPER) return process.env.TW_E2E_SPEECH_HELPER === 'unavailable' ? null : process.env.TW_E2E_SPEECH_HELPER
  if (process.platform !== 'darwin' || Number(release().split('.')[0]) < 22) return null
  const path = app.isPackaged ? join(process.resourcesPath,'..','Helpers','transcription') : join(app.getAppPath(),'native','transcription')
  return existsSync(path) ? path : null
}
function transcriptionSettings() {
  const choice = getConfig('transcriptionEngine', undefined)
  const python = getConfig('transcriptionPython', undefined) ?? DEFAULT_TRANSCRIPTION_PYTHON
  const script = getConfig('transcriptionScript', undefined) ?? DEFAULT_TRANSCRIPTION_SCRIPT
  return {
    engine: defaultWordsEngine(!!nativeSpeechHelper(),!!python && !!script,choice === 'native' || choice === 'parakeet' ? choice : undefined),
    // In Automatic mode, locale support is checked when the Run is transcribed.
    allowInstalledFallback: choice !== 'native' && choice !== 'parakeet',
    locale: getConfig('transcriptionLocale', undefined) ?? 'en-US',
    python: getConfig('transcriptionPython', undefined) ?? DEFAULT_TRANSCRIPTION_PYTHON,
    script: getConfig('transcriptionScript', undefined) ?? DEFAULT_TRANSCRIPTION_SCRIPT,
    ffmpeg: getConfig('transcriptionFfmpeg', undefined) ?? '',
    defaultPython: DEFAULT_TRANSCRIPTION_PYTHON,
    defaultScript: DEFAULT_TRANSCRIPTION_SCRIPT
  }
}

let transcriptionSetupInstance: TranscriptionSetup | null = null
function transcriptionSetup(): TranscriptionSetup {
  if (transcriptionSetupInstance) return transcriptionSetupInstance
  transcriptionSetupInstance = createTranscriptionSetup({
    read: () => {
      const cfg = transcriptionSettings()
      return { python: expandHomePath(cfg.python.trim()), script: expandHomePath(cfg.script.trim()), ffmpeg: expandHomePath(cfg.ffmpeg.trim()) }
    },
    write: (paths) => writeConfig({
      transcriptionPython: paths.python.trim() || undefined,
      transcriptionScript: paths.script.trim() || undefined,
      transcriptionFfmpeg: paths.ffmpeg.trim() || undefined
    }),
    shippedFfmpeg: () => shippedFfmpegCandidates({ platform: process.platform, resourcesPath: process.resourcesPath ?? null, appPath: app.getAppPath(), packaged: app.isPackaged }),
    systemFfmpeg: () => systemFfmpegCandidates(process.platform),
    setupFolder: () => app.isPackaged
      ? join(process.resourcesPath, 'agent-setup', 'transcription')
      : join(app.getAppPath(), 'resources', 'agent-setup', 'transcription'),
    userData: () => app.getPath('userData')
  })
  return transcriptionSetupInstance
}

// The Transcription row (spec D16), the agent prompt it copies, and the set-up folder it opens.
ipcMain.handle('transcription:native-inventory', async () => {
  const helper = nativeSpeechHelper()
  if (!helper) return {available:false,error:'Built-in words need macOS 26.'}
  try {
    const {execFile} = await import('node:child_process')
    return await new Promise(resolve => execFile(helper,['--inventory'],{timeout:30000,maxBuffer:1024*1024},(error,stdout) => {
      if (error) resolve({available:false,error:'Speech inventory could not be read. Retry.'})
      else { try { resolve({...JSON.parse(stdout),available:true}) } catch { resolve({available:false,error:'Invalid speech inventory.'}) } }
    }))
  } catch { return {available:false,error:'Speech inventory could not be read.'} }
})
ipcMain.handle('transcription:status', () => transcriptionSetup().status())
ipcMain.handle('transcription:agent-prompt', () => transcriptionSetup().agentPrompt())
ipcMain.handle('transcription:open-setup-folder', async () => (await shell.openPath(transcriptionSetup().setupFolder())) === '')

// window.open / target="_blank" in any app window: web and mail links go to the OS (logged instead
// under E2E), nothing else opens in-app except a deck's own pages (present-window-open.ts).
const appWindowOpenOpts = { openExternal: (url: string) => E2E ? console.log('[window-open] external (E2E):', url) : shell.openExternal(url) }
// A deck window hands a link to the OS only after a real press in that window (present-window-open.ts).
// Covered deck windows must keep drawing, including audiences opened by the runtime.
const deckWindowOpenOpts = { ...appWindowOpenOpts, pressedRecently: (contents: { id: number }) => pressLedger.pressedRecently(contents.id), childOpened: (child: unknown) => registerWindowKind(child as BrowserWindow, 'deck-child'), allowOptions: { overrideBrowserWindowOptions: { ...(E2E ? { show: false } : {}), webPreferences: { backgroundThrottling: false } } } }

// The end-of-break chime plays only in the audience (projector) window, and a browser starts audio
// only after a user gesture. Both ways that window comes to exist (the presenter's window.open and
// "Present to audience") end in a page load, so every audience page is unlocked here with a
// user-gesture script. That covers the chime's audio context alone: no autoplay policy is relaxed,
// so videos and iframes in a deck window still need a click.
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-finish-load', () => {
    try {
      // Only the top-level page of an app-created window (not a webview, not an iframe: did-finish-load is the main frame) at the app's own file: deck URL.
      if (contents.getType() !== 'window' || contents.hostWebContents || !isAppAudienceUrl(contents.getURL())) return
      contents.executeJavaScript('window.__twUnlockChime && window.__twUnlockChime()', true).catch(() => {})
    } catch { /* not a page with a URL */ }
  })
})

function createWindow(): BrowserWindow {
  const bounds = getConfig('windowBounds', { width: 1400, height: 900 })

  const win = new BrowserWindow({
    ...bounds,
    ...(E2E ? { show: false } : {}),
    minWidth: 800,
    minHeight: 600,
    ...insetWindowOptions(process.platform),
    backgroundColor: '#f7f3ea',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(E2E ? { backgroundThrottling: false } : {})
    }
  })

  // Cascade a second/third window so it doesn't stack exactly on the first (⌘N, two talks at once).
  if (editorWindows.size > 0) {
    const [x, y] = win.getPosition()
    const step = 32 * editorWindows.size
    win.setPosition(x + step, y + step)
  }

  win.on('resize', debouncedConfigWrite(() => {
    if (win.isDestroyed()) return {}
    const [width, height] = win.getSize()
    return { windowBounds: { width, height } }
  }))

  win.webContents.setWindowOpenHandler(appWindowOpenHandler(appWindowOpenOpts, () => pressLedger.pressedRecently(win.webContents.id)))
  registerAppWindowPermissions(win) // this window's own page may read the clipboard (recording-permissions.ts)
  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // Track every editor window + the talk it currently has active (renderer reports via
  // window:claim-talk). Deck ⌘E/⌘R target the window whose active talk matches; mainWindow is the
  // last-focused editor window, used as the fallback target and by app:activate. Capture the
  // webContents id NOW — in 'closed' the webContents is already destroyed, so reading win.webContents
  // there throws "Object has been destroyed" and aborts app quit (this crashed ⌘Q in 0.9.11).
  const wcId = win.webContents.id
  editorWindows.set(wcId, { win, outlinePath: null })
  registerWindowKind(win, 'editor')
  mainWindow = win
  win.on('focus', () => {
    mainWindow = win
    // External-change guard: a sync client can change the file without a watcher event reaching us
    // (network folders, files on demand); coming back to the window is a natural moment to look.
    const open = editorWindows.get(wcId)?.outlinePath
    if (open) void outlineDiskGuard.check(open).catch(() => undefined)
  })
  // External-change guard: while this window's talk differs from its file on disk (the bar is up), a
  // close — the window's own, or one ⌘Q asks for — waits for the person's choice. The renderer shows
  // the same sheet as a talk switch (Reload / Keep mine / Stay here) and calls window:confirm-close
  // once the choice has completed; Stay here leaves the window (and cancels the quit).
  // If the renderer does not acknowledge the request within 5 s (hung, crashed), main lets the close go
  // ahead after writing the recovery copy from the last text the editor tried to save.
  win.on('close', (event) => {
    // A close the update's restart did not ask for releases any hold a called-off restart left (restart-windows.ts).
    restartWindows.ordinaryClose(wcId)
    const pending = outlineDiskGuard.pendingFor(String(wcId))
    const openOutline = pending?.outlinePath ?? editorWindows.get(wcId)?.outlinePath
    if (closeConfirmed.has(wcId)) return
    // No talk open: nothing to save, so an update's restart may count this close as safe.
    // A plain close also has to flush typing still waiting in the renderer's autosave debounce.
    if (!openOutline && !movedEditorReceipts.has(wcId) && !editorSketchDrafts.has(wcId)) { restartWindows.saved(wcId); return }
    event.preventDefault()
    const quit = quitting
    // Electron closes every window in one quit cycle. Each held editor must retain the
    // quit intent: consuming it here lets the last asynchronous confirmation merely
    // close its window, leaving a windowless process on macOS. Clear after the cycle,
    // without clearing a newer quit; a later ordinary close must not inherit it.
    const cycle = quitCycle
    editorQuitAttempts.set(wcId, quitAttempt)
    setImmediate(() => { if (quitCycle === cycle) quitting = false })
    clearTimeout(closeHolds.get(wcId))
    closeHolds.set(wcId, setTimeout(() => {
      closeHolds.delete(wcId)
      if (win.isDestroyed()) return
      // An update's restart asked for this close: no answer in time leaves the window open with its work, and the
      // restart is off (ADR-0044 §6). Every other close keeps the fallback below.
      if (restartWindows.timedOut(wcId)) return
      if (movedEditorReceipts.has(wcId) || editorSketchDrafts.has(wcId) || !openOutline) { cancelQuitAttempt(); return }
      const real = canonicalOutlinePath(openOutline)
      const text = lastUnsavedText.get(real)
      console.warn(`[outline-guard] the window did not answer the close request within 5 s; closing it${text !== undefined ? ' after keeping its unsaved text in a recovery copy' : ''} (${openOutline})`)
      const finish = (): void => {
        closeConfirmed.add(wcId)
        if (quit) app.quit()
        else if (!win.isDestroyed()) win.close()
      }
      if (text === undefined) { finish(); return }
      outlineRecovery.save(real, text).catch((e) => console.error('[outline-recovery] save', e)).finally(finish)
    }, 5000))
    // The editor freezes (no typing, paste, drag, undo, menu or command edits), saves, and confirms with the revision it
    // saved (editor-revisions.ts). `update`: an update's restart asked for this close ("Saving before the update…").
    const update = restartWindows.waiting(wcId)
    try { win.webContents.send('outline:close-requested', { quit, update }) } catch { /* destroyed: the timer closes it */ }
  })
  win.on('closed', () => {
    abortSlidePreviews(wcId)
    cancelEditorThumbnails(String(wcId))
    clearTimeout(closeHolds.get(wcId))
    closeHolds.delete(wcId)
    closeConfirmed.delete(wcId)
    editorQuitAttempts.delete(wcId)
    lastSaveFailed.delete(wcId)
    editorRevisions.forget(wcId)
    editorSketchDrafts.delete(wcId)
    outlineDiskGuard.release(String(wcId))
    galleryReservations.delete(wcId)
    galleryClaimEpochs.delete(wcId); establishedGalleryClaims.delete(wcId)
    galleryAdmission.cancel(wcId)
    movedEditorReceipts.delete(wcId)
    retiredMovePaths.delete(wcId)
    editorJournalSources.delete(wcId)
    editorWindows.delete(wcId)
    openTalks.set(wcId, null)
    if (mainWindow === win) mainWindow = editorWindows.size ? [...editorWindows.values()][0].win : null
  })

  return win
}

// Editor windows and the talk each currently has active (outlinePath), so a deck's ⌘E/⌘R targets the
// RIGHT window and the same-talk guard can block opening one talk in two windows. mainWindow is the
// last-focused editor window (fallback target + activate). Every "same talk" comparison is by file
// identity (outline-identity.ts), resolved at the comparison, so an alias or a replaced inode matches.
const editorWindows = new Map<number, EditorWindowEntry<BrowserWindow>>()
const openTalkRegistryPath = join(app.getPath('userData'), 'open-talks.json')
const openTalks = createOpenTalkRegistry(openTalkRegistryPath, {
  machine: hostname(), pid: process.pid,
  onError: (error) => console.error('[open-talks]', error),
})
// Main-owned exclusions last across awaited filesystem operations.
type MoveReceipt = {from:string; to:string; root:string; rootKey:string; fileKey:string; epoch:number; settled:boolean; retired?:boolean; adoptionRevision?:number; movedText?:string}
const movedEditorReceipts = new Map<number, MoveReceipt>()
function validMoveReceipt(senderId:number, from:string, to?:string): MoveReceipt | null {
  const receipt = movedEditorReceipts.get(senderId)
  if (!receipt || receipt.retired || receipt.from !== from || (to !== undefined && receipt.to !== to)) return null
  const entry = editorWindows.get(senderId)
  if (!entry || entry.win.isDestroyed() || entry.outlinePath !== receipt.to) return null
  if (writableRootFor(receipt.to) !== receipt.root || canonicalOutlinePath(receipt.root) !== receipt.root) return null
  if (outlineIdentity(receipt.root).key !== receipt.rootKey || outlineIdentity(receipt.to).key !== receipt.fileKey || !existsSync(receipt.to)) return null
  receipt.epoch = galleryEpoch
  return receipt
}
const retiredMovePaths = new Map<number, Set<string>>()
const managementMutations = new Map<symbol, { owner: number; roots: string[] }>()
function mutationBlocks(path: string): boolean {
  const candidates = [resolvePath(path), canonicalOutlinePath(path)]
  return [...managementMutations.values()].some(({roots}) => candidates.some(candidate => roots.some(root => candidate === root || candidate.startsWith(root + pathSep) || root.startsWith(candidate + pathSep))))
}
function reserveManagementMutation(owner: number, paths: string[]): (() => void) | null {
  if (galleryReservations.has(owner) || (movedEditorReceipts.has(owner) && !movedEditorReceipts.get(owner)!.settled) || paths.some(mutationBlocks)) return null
  if (paths.some(path => otherEditorUnder(path, editorWindows.get(owner)?.win))) return null
  const token = Symbol('management-mutation')
  managementMutations.set(token, {owner, roots: paths.flatMap(path => [resolvePath(path), canonicalOutlinePath(path)])})
  return () => { managementMutations.delete(token) }
}
const galleryReservations = new Map<number, string|null>()
const galleryClaimEpochs = new Map<number, number>()
const establishedGalleryClaims = new Map<number, {
  vaultId: string; root: string; path: string; dev: number; ino: number; revoked: boolean; unavailable?: boolean
}>()
function renewEstablishedGalleryClaims() {
  for (const [id, claim] of establishedGalleryClaims) {
    if (claim.revoked) continue
    const entry = editorWindows.get(id)
    const vault = vaultRegistry.get(claim.vaultId)
    const pending = galleryReservations.has(id)
    const registered = vault?.open && vault.root === claim.root
    if (!entry || entry.win.isDestroyed() || (!pending && entry.outlinePath !== claim.path) ||
        (!registered && loadedEditorRoot(id, claim.path, true) !== claim.root)) {
      claim.revoked = true
      continue
    }
    if (registered && vaultAvailability.isUnavailable(claim.vaultId)) {
      claim.unavailable = true
      continue
    }
    try {
      if (realpathSync(claim.root) !== claim.root) {
        claim.revoked = true
        continue
      }
      const root = statSync(claim.root)
      if (!Number.isSafeInteger(root.dev) || !Number.isSafeInteger(root.ino) ||
          root.dev !== claim.dev || root.ino !== claim.ino || otherEditorHolding(claim.path, entry.win)) {
        claim.revoked = true
        continue
      }
    } catch {
      // An identity we cannot check is no permission to write. Try again on the next save.
      claim.unavailable = true
      continue
    }
    claim.unavailable = false
    if (!pending) galleryClaimEpochs.set(id, galleryEpoch)
  }
}
const liveWindow = (win: BrowserWindow): boolean => !win.isDestroyed()
// The editor window, other than `except`, whose open talk is the same file as `outlinePath`.
function otherEditorHolding(outlinePath: string, except: BrowserWindow | undefined): BrowserWindow | null {
  for (const [id, path] of galleryReservations) {
    const entry = editorWindows.get(id)
    if (path && entry && entry.win !== except && liveWindow(entry.win) && outlineIdentity(path).key === outlineIdentity(outlinePath).key) return entry.win
  }
  return editorEntryForOutline(editorWindows.values(), outlinePath, liveWindow, except)?.win ?? null
}
/** Category operations also cover claims still reserved by a gallery open. */
function otherEditorUnder(folder: string, except: BrowserWindow | undefined): boolean {
  if (mutationBlocks(folder)) return true
  const root = canonicalOutlinePath(folder)
  const paths = [...outlineDiskGuard.openUnder(folder), ...galleryReservations.values(), ...[...editorWindows.values()].map(entry => entry.outlinePath)]
  return paths.some(path => path && (canonicalOutlinePath(path).startsWith(root + pathSep)) && otherEditorHolding(path, except))
}
/** Restore, show and focus a window (E2E windows stay hidden). */
function bringToFront(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  if (!E2E) win.show()
  win.focus()
}
let mainWindow: BrowserWindow | null = null

// The editor window currently showing `outlinePath` (a deck's ⌘E/⌘R target), else the last-focused
// editor window, else any. Never returns a destroyed window.
function targetEditorFor(outlinePath: string | null): BrowserWindow | null {
  if (outlinePath) {
    const holder = otherEditorHolding(outlinePath, undefined)
    if (holder) return holder
  }
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  for (const { win } of editorWindows.values()) if (!win.isDestroyed()) return win
  return null
}

// Only when the settings store could not open (startSharedSettings): the menu bar of 0.41, so the app
// stays usable. Normally the shared settings host generates the menu bar from the command registry.
function installFallbackMenu(): void {
  const customMenus = new Map<string, MenuItemConstructorOptions[]>()
  for (const command of menuCommands()) {
    const menuName = command.menu?.path[0]
    if (!menuName) continue
    const items = customMenus.get(menuName) ?? []
    items.push({
      label: command.label,
      accelerator: commandElectronAccelerator(command),
      ...(command.toolbar?.menu === 'present' ? { registerAccelerator: false } : {}),
      click: () => command.id === 'tools-animated-video' ? showAnimatedVideoChoice() : targetEditorFor(null)?.webContents.send('app:command', command.handlerId)
    })
    customMenus.set(menuName, items)
  }
  const template: MenuItemConstructorOptions[] = [
    // The macOS TalkWeaver menu carries Check for Updates… under About; Help is the registry's Help items (app-menu.ts).
    ...(process.platform === 'darwin' ? [macAppMenu(app.name, customMenus.get('Help') ?? [])] : []),
    // File menu: the OS-standard role PLUS a discoverable "New Window" (⌘N). New Window is driven
    // from MAIN so it opens a window regardless of which surface has focus, and is prepended so it
    // reads first. Working on two presentations at once (2026-07-19).
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => { createWindow(); guideLearn.commandRan('new-window', { inExample: false }) } },
        { type: 'separator' },
        { role: 'close' }
      ]
    },
    { role: 'editMenu' },
    ...[...customMenus].filter(([label]) => label !== 'View' && label !== 'Help').map(([label, submenu]) => ({ label, submenu })),
    { label: 'View', submenu: [...(customMenus.get('View') ?? []), { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    helpMenu(customMenus.get('Help') ?? [], process.platform)
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// Live deck windows opened by talk:present, so ⌘R (refresh-in-place) can recompile the right talk
// and reload the deck at its current slide. wcId → { outlinePath, mode }.
const presentWindows = new Map<number, { outlinePath: string; mode: string; pathwayId?: string; runId?: string; retake?: boolean }>()
const presenterAudienceWindows = new WeakMap<BrowserWindow, BrowserWindow>()

async function openDeckAudience(presenter: BrowserWindow): Promise<void> {
  // Use the presenter's own open action so the audience joins its session at the current slide.
  await presenter.webContents.executeJavaScript(OPEN_AUDIENCE_SCRIPT, true)
}
const livePresenterContexts = new Map<number, LivePresenterContext>()
// A publication that succeeds reaches the presenter windows of that Talk or Run that are open by then
// (presenter-publication.ts). Their link changes, and nothing else about them does.
const presenterPublications = createPresenterPublications({
  windows: () => presentWindows,
  contexts: livePresenterContexts,
  isOpen: (wcId) => presenterWindow(wcId) !== null,
  announce: (wcId, change) => { void announcePresenterLink(wcId, change) },
})
function presenterWindow(wcId: number): BrowserWindow | null {
  return BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.webContents.id === wcId) ?? null
}
/** The link and its QR code as the deck stamps them; null for a link no phone can open (a file on this computer). */
async function presenterShareLink(url: string | null): Promise<PresenterShareLinkUpdate> {
  const compilerDir = getCompilerPath()
  if (!url || !/^https?:\/\//i.test(url) || !compilerDir) return null
  const { makeQrSvg } = await import(pathToFileURL(join(compilerDir, 'lib/01-cli-utils.mjs')).href)
  return { url, qrSvg: String(makeQrSvg(url) || '') }
}
async function announcePresenterLink(wcId: number, change: { url: string | null; first: boolean }): Promise<void> {
  const expectedContext = livePresenterContexts.get(wcId)
  try {
    const link = await presenterShareLink(change.url)
    // The window may have closed, or been given another link, while the code was made.
    const win = presenterWindow(wcId)
    if (!win || livePresenterContexts.get(wcId) !== expectedContext || expectedContext?.shortUrl !== change.url || (change.url !== null && !link)) return
    win.webContents.send('present:share-link', link)
    const session = liveSessions?.record(wcId)
    if (change.first && (!session || isTerminalLiveStatus(session.status))) win.webContents.send('present:hint', '✓ Published. You can go live when you are ready.')
  } catch (error) { console.warn('[present] the published link did not reach the window:', error) }
}
let liveSessions: ReturnType<typeof createLiveSessionManager> | null = null
/** The update check, once installed: told whenever a talk opens or closes. */
let updateChecker: ReturnType<typeof installUpdateNotices> | null = null
/** Publishes and exports in flight: a restart into a new version waits for them (ADR-0044). Counted on their IPC
 *  channels (holdOnChannels wraps each handler as it is registered, below), so no handler changes shape. */
const restartHolds = createRestartHolds(() => { updateChecker?.tell() })
holdOnChannels(ipcMain, restartHolds, { 'talk:publish-handout': 'publishing', 'run:publish-handout': 'publishing', 'talk:export-handout': 'exporting' })
let liveRecoveryStore: ReturnType<typeof createLiveSessionStore> | null = null

async function probeLiveSession(record: SessionRecoveryRecord): Promise<LiveStatus | null> {
  if (record.expiresAt <= Date.now()) return 'expired'
  const response = await fetch(`${record.baseUrl}/sessions/${encodeURIComponent(record.sessionId)}/status`, {
    headers: { authorization: `Bearer ${record.presenterToken}` }, signal: AbortSignal.timeout(10_000),
  })
  if (response.status === 401 || response.status === 403) return 'authentication-failed'
  if (response.status === 404) return 'ended'
  if (!response.ok) return null
  const result = await response.json() as { protocol?: number; status?: string }
  if (result.protocol !== 2) return 'incompatible'
  return result.status === 'ended' || result.status === 'expired' ? result.status : null
}
async function closeLiveWorkerSession(record: SessionRecoveryRecord): Promise<'ended' | 'expired'> {
  if (record.expiresAt <= Date.now()) return 'expired'
  // End live's answer about boards still open travels with every retry (ticket 06).
  const response = await fetch(`${record.baseUrl}/sessions/${encodeURIComponent(record.sessionId)}/close`, {
    method: 'POST', headers: { authorization: `Bearer ${record.presenterToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ keepBoardsOpen: record.keepBoardsOpen === true }), signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok && response.status !== 404) throw new Error('Could not confirm that the live session has ended.')
  return 'ended'
}
function initialiseLiveSessions() {
  try {
    liveRecoveryStore = createLiveSessionStore(secretsSlot(secrets(), 'live-sessions'))
    liveSessions = createLiveSessionManager({
      load: () => liveRecoveryStore!.load(), save: (records) => liveRecoveryStore!.save(records),
      endRemote: closeLiveWorkerSession, probe: probeLiveSession,
      recoverFinal: (record, afterReactionSequence) => recoverFinalLiveHistory(record, afterReactionSequence),
      closeBoards: (record) => closeLiveBoardsLeftOpen(record),
      notify: (id, channel, value) => {
        const win = BrowserWindow.getAllWindows().find((item) => item.webContents.id === id)
        if (win && !win.isDestroyed()) win.webContents.send(channel, value)
      },
      flushHistory: flushLiveSessionHistory,
      diagnostic: (event) => console.info('[live-recovery]', JSON.stringify(event)),
      onEnded: ({ talkSlug, runId, vaultRoot }) => openPostWorkFor(talkSlug, runId, vaultRoot),
      onActivity: () => updateChecker?.busyChanged(),
    })
    liveSessions.restore()
    powerMonitor.on('resume', () => liveSessions?.reconnect())
    powerMonitor.on('unlock-screen', () => liveSessions?.reconnect())
  } catch { console.error('[live-recovery] Secure recovery store unavailable; live session creation is disabled.') }
}

// Bumped on every deck reload and appended as a ?_r= cache-buster: reloading to the exact same
// file:// URL + #hash is a same-document no-op in Chromium (the recompiled file never re-reads), so a
// distinct URL each time forces a real navigation that picks up the fresh HTML.
let presentReloadNonce = 0

// ⌘R in a deck window: recompile from the EDITOR's live content (so an unsaved fix is included) and
// reload the deck at its current slide. An armed recording flushes a segment before navigation.
// The actual recompile+reload happens in the present:rebuild handler after the editor hands back its
// current content — this only reads the deck's state and asks the editor for it.
async function refreshDeckFromEditor(win: BrowserWindow): Promise<void> {
  const info = presentWindows.get(win.webContents.id)
  if (!info) return
  // The recorder UI stamps its state onto #twrec-module[data-rec]; read it (+ the current slide id)
  // straight from the deck's DOM — no cross-process recorder state needed.
  let state: { slideId: string; rec: string } = { slideId: '', rec: '' }
  try {
    state = await win.webContents.executeJavaScript(
      "({ slideId: location.hash.startsWith('#') ? decodeURIComponent(location.hash.slice(1)) : '', rec: ((document.getElementById('twrec-module')||{}).dataset||{}).rec || '' })"
    )
  } catch { /* fall through with empty state — refresh from the top */ }
  if (state.rec && !['idle', 'saved', 'error', 'recording', 'paused'].includes(state.rec)) {
    win.webContents.send('present:hint', 'Finish saving the recording before refreshing.')
    return
  }
  const editor = targetEditorFor(info.outlinePath)
  if (!editor || editor.isDestroyed()) {
    win.webContents.send('present:hint', 'Open TalkWeaver to refresh this deck.')
    return
  }
  editor.webContents.send('present:refresh', { outlinePath: info.outlinePath, slideId: state.slideId, deckWcId: win.webContents.id })
}

let toolsWindow: BrowserWindow | null = null
let talkTextIpcController: ReturnType<typeof registerTalkTextIpc> | null = null

function loadRenderer(win: BrowserWindow, view?: ToolsView): void {
  if (process.env['ELECTRON_RENDERER_URL']) {
    const url = new URL(process.env['ELECTRON_RENDERER_URL'])
    if (view) url.searchParams.set('view', view)
    void win.loadURL(url.toString())
  } else if (view) {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { view } })
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function sendToolsShow(win: BrowserWindow, view: ToolsView, sessionId?: string, run?: ToolsRunRef, command?: 'tools-animated-video'): void {
  const payload = { view, sessionId: sessionId || undefined, run, command }
  const send = (): void => {
    if (!win.isDestroyed()) win.webContents.send('tools:show', payload)
  }
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send)
  else send()
}

function showAnimatedVideoChoice(): void {
  const win = toolsWindow && !toolsWindow.isDestroyed() ? toolsWindow : createToolsWindow('studio')
  sendToolsShow(win, 'studio', undefined, undefined, 'tools-animated-video')
  if (!E2E) bringToFront(win)
}

function createToolsWindow(view: ToolsView, sessionId?: string, run?: ToolsRunRef): BrowserWindow {
  const bounds = getConfig('toolsWindowBounds', { width: 1400, height: 900 })
  const win = new BrowserWindow({
    ...bounds,
    ...(E2E ? { show: false } : {}),
    minWidth: 1000,
    minHeight: 680,
    title: 'TalkWeaver Tools',
    ...insetWindowOptions(process.platform),
    backgroundColor: '#f7f3ea',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(E2E ? { backgroundThrottling: false } : {})
    }
  })

  const persistBounds = debouncedConfigWrite(() =>
    win.isDestroyed() ? {} : { toolsWindowBounds: win.getBounds() }
  )
  win.on('resize', persistBounds)
  win.on('move', persistBounds)
  win.on('closed', () => {
    talkTextIpcController?.releaseAllWatchers()
    if (toolsWindow === win) toolsWindow = null
  })
  win.webContents.on('will-prevent-unload', (event) => {
    const attempt = quitAttempt
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: 'Close with unsaved recording edits?',
      detail: 'Stay to retry saving. Discard and close leaves the saved edits as they are.',
      buttons: ['Stay', 'Discard and close'],
      defaultId: 0,
      cancelId: 0,
    })
    // Electron uses preventDefault here to override the renderer's veto and allow the close.
    if (choice === 1) event.preventDefault()
    else cancelQuitAttempt(attempt)
  })

  toolsWindow = win
  registerWindowKind(win, 'tools')
  win.webContents.setWindowOpenHandler(appWindowOpenHandler(appWindowOpenOpts, () => pressLedger.pressedRecently(win.webContents.id)))
  registerAppWindowPermissions(win) // this window's own page may read the clipboard (recording-permissions.ts)
  loadRenderer(win, view)
  sendToolsShow(win, view, sessionId, run)
  return win
}

function openToolsWindow(view: ToolsView, sessionId?: string, run?: ToolsRunRef): void {
  const existing = toolsWindow && !toolsWindow.isDestroyed() ? toolsWindow : null
  const win = existing ?? createToolsWindow(view, sessionId, run)
  if (!E2E) bringToFront(win)
  if (existing) sendToolsShow(win, view, sessionId, run)
}

// The one way into the Tools window: a view, and for Runs optionally a Run by its talk and Run id. History and
// Sessions are the one Runs view (R5): the old names still open it.
ipcMain.handle('tools:open', (_event, requested: unknown, sessionId?: unknown, run?: unknown) => {
  if (!isOpenableToolsView(requested)) return { success: false, error: 'Unknown Tools view.' }
  const view = canonicalToolsView(requested)
  if (view === 'runs' && run && typeof run === 'object' && (run as { home?: unknown }).home === null) {
    return { success: false, error: 'This action requires a Run in an open vault.' }
  }
  const runRef = run === undefined || run === null ? undefined : parseToolsRunRef(run)
  if (runRef === null) return { success: false, error: 'Unknown Run.' }
  // A reference without a vault comes from the editor or the old History, which list the primary vault's Runs
  // (writableVaultRoot): it names that vault, so the Runs view never selects another open vault's Run with the same
  // talk and Run id.
  const historyVaultId = vaultRegistry.primary()?.id
  // Open results names the Run's vault and the Runs view reads that vault's Runs, so any open vault's Run opens;
  // a vault that is not open is refused (issue 256).
  if (view === 'runs' && typeof sessionId === 'string' && sessionId.startsWith('results:')) {
    const refused = historyResultsRefusal(runRef, (id) => rootOfVault(id) !== undefined)
    if (refused) return { success: false, error: refused }
  }
  const named = runRef && !runRef.vaultId && historyVaultId ? { ...runRef, vaultId: historyVaultId } : runRef
  openToolsWindow(view, typeof sessionId === 'string' ? sessionId : undefined, named)
  return { success: true }
})

function notifyPathwaysChanged(outlinePath: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('pathways:changed', { outlinePath })
    } catch { /* window closed during the broadcast; the manifest is already saved */ }
  }
}

function notifyTalkMetaUpdated(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    try { win.webContents.send('vault:talk-meta-updated') } catch { /* window closing */ }
  }
}

// ── Vault list and availability ──────────────────────────────────────────────────────────────





// The Talks panel's vault list (ticket 03): every vault, open or closed, with a name, badge and
// service label derived locally. Adding checks the folder here; the registry refuses nesting and
// duplicates. A path argument skips the folder picker only under TW_E2E; otherwise the picker is
// always used.
const vaultProbe = vaultServiceProbe
// The vault file of each vault, as last read while its folder answered (ticket 07): views built for a
// single field (a name for a provenance line, a service for Open settings) never touch the disk.
// vault:list re-reads the files of available vaults; a registry change drops the cache.
const vaultFileCache = new Map<string, ReturnType<typeof vaultFiles.read>>()
vaultRegistry.onChange((vaults) => {
  vaultFileCache.clear()
  const known = readConfig().vaultLastSeen ?? {}
  for (const id of Object.keys(known)) if (!vaults.some((v) => v.id === id)) vaultAvailability.forget(id)
})
/** Every vault as the panel shows it. fresh: re-read the vault files of available vaults (vault:list);
 *  otherwise the cached reads (no disk for a vault already read). An unavailable vault is never read:
 *  it keeps the name and service it had when it was last reachable. */
const vaultViews = (opts: { fresh?: boolean } = {}) => {
  const vaults = vaultRegistry.list()
  const fileOf = (v: Vault): ReturnType<typeof vaultFiles.read> | null => {
    if (!v.open || vaultAvailability.isUnavailable(v.id)) return vaultFileCache.get(v.id) ?? null
    if (!opts.fresh && vaultFileCache.has(v.id)) return vaultFileCache.get(v.id)!
    const read = vaultFiles.read(v.root)
    vaultFileCache.set(v.id, read)
    return read
  }
  const views = viewVaults(vaults, vaultProbe, (v) => {
    const first = vaultRegistry.duplicateOf(v.id)
    const duplicateOf = first ? { id: first.id, name: basename(first.root) } : null // withDisplayNames names it as the panel does
    const personal = vaultRegistry.personal(v.id)
    const unavailable = v.open ? vaultAvailability.status(v.id) : null
    const service = vaultAvailability.service(v)
    if (unavailable) {
      const kept = vaultAvailability.lastGood(v.id)
      return { file: vaultFileCache.get(v.id) ?? null, name: kept?.name ?? undefined, personal, duplicateOf, unavailable, service: kept?.service ?? service }
    }
    return { file: fileOf(v), personal, duplicateOf, unavailable: null, service }
  })
  for (const view of views) {
    if (view.open && !view.unavailable) vaultAvailability.remember(view.id, { name: view.baseName, service: view.service })
  }
  return views
}
/** Check the open vaults' folders (throttled unless forced). A change reaches the caches, the warm
 *  pass and every window's vault list. */
async function checkVaultAvailability(force = false): Promise<boolean> {
  const changed = await vaultAvailability.check(vaultRegistry.list(), { force })
  if (changed) {
    invalidateTalkCache()
    scheduleVaultWarm()
    // Every window re-reads its vault list (a vault went away or came back), whoever asked.
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (win.isDestroyed()) continue
        win.webContents.send('vault:vaults-changed')
        win.webContents.send('vault:talk-meta-updated')
      } catch { /* window closing */ }
    }
  }
  return changed
}
function watchTestVaultProbeTrigger(path: string): void {
  let resume: ReturnType<typeof setTimeout> | undefined
  watchFile(path, { interval: 250, persistent: false }, (current, previous) => {
    if (!current.isFile() || current.mtimeMs === previous.mtimeMs) return
    vaultProbePausedUntil = Date.now() + 10_000
    void checkVaultAvailability(true).catch(() => false)
    clearTimeout(resume)
    resume = setTimeout(() => { void checkVaultAvailability(true).catch(() => false) }, 10_000)
  })
}
registerVaultSettingsIpc({
  ipcMain,
  dialog,
  windowOf: (sender) => BrowserWindow.fromWebContents(sender),
  registry: vaultRegistry,
  views: vaultViews,
  probe: vaultProbe,
  appAuthor: () => String(metadataDefaults().author ?? ''),
  appDefaults: () => metadataDefaults(),
  e2e: E2E
})

// Insert › HTML page… (src/main/html-page-import.ts). Under TW_E2E the OS picker is never shown: a
// test sets globalThis.__twE2eHtmlPagePick to the file to answer with (null = Cancel) and reads the
// options the picker was opened with from __twE2eHtmlPagePickOptions.
type E2eHtmlPick = { __twE2eHtmlPagePick?: string | null; __twE2eHtmlPagePickOptions?: Electron.OpenDialogOptions }
// Object cards' file status (object-status.ts): only for the talk the asking editor window has open,
// contained in the folders the compiler reads that talk's media from; never a read, listing or fetch.
const objectStatusTalks = {
  currentTalkOf: (senderId: number) => editorWindows.get(senderId)?.outlinePath ?? null,
  contextFor: (outlinePath: string) => ({
    talkDir: dirname(outlinePath),
    roots: assetRootsFor(outlinePath),
    vaultRoot: talkVaultRoot(vaultRegistry, outlinePath) ?? undefined
  })
}
registerObjectStatusIpc({
  ipcMain, ...objectStatusTalks,
  repairOffers: async (outlinePath, refs) => {
    const vault = writableRootFor(outlinePath)
    if (!vault) return new Map()
    return new Promise<Map<string, WidgetRepairOffer>>((resolve) => {
      const worker = forkUtilityChild(join(__dirname, 'widget-repair-worker.js'), 'TalkWeaver widget repair')
      const finish = (offers: Map<string, WidgetRepairOffer>): void => {
        clearTimeout(timer)
        resolve(offers)
        try { worker.kill() } catch { /* already exited */ }
      }
      const timer = setTimeout(() => finish(new Map()), 2500)
      worker.once('message', (offers: Map<string, WidgetRepairOffer>) => finish(offers))
      worker.once('exit', () => { clearTimeout(timer); resolve(new Map()) })
      try { worker.postMessage({ vault, outlinePath, refs }) } catch { finish(new Map()) }
    })
  },
  repairWidget: (outlinePath, ref, expectedTitle) => {
    const root = writableRootFor(outlinePath)
    const target = root && !outlineRefused(outlinePath) && pathStaysInside(root, outlinePath)
    if (!root || !target) return false
    try {
      if (!repairSlideWidget(root, target, readFileSync(target, 'utf8'), ref, findTalks(root), expectedTitle)) return false
      preparedTalkCache.evictOutline(outlinePath)
      invalidateVaultCaches(outlinePath)
      return true
    } catch { return false }
  }
})
// The copy runs in its own process, started in the talk folder (html-page-import-worker.ts). The Slide Scratchpad's
// Insert visual only uses the same copy for an agent's page or SVG (scratchpad-visual-import.ts).
const htmlPageRunImport = createHtmlPageImportRunner(join(__dirname, 'html-page-import-worker.js'), forkHtmlPageImportChild)

registerHtmlPageImportIpc({
  ipcMain,
  dialog: E2E
    ? {
        showOpenDialog: async (...args: unknown[]) => {
          const g = globalThis as typeof globalThis & E2eHtmlPick
          g.__twE2eHtmlPagePickOptions = args[args.length - 1] as Electron.OpenDialogOptions
          const pick = g.__twE2eHtmlPagePick
          return pick ? { canceled: false, filePaths: [pick] } : { canceled: true, filePaths: [] }
        }
      } as unknown as Pick<Electron.Dialog, 'showOpenDialog'>
    : dialog,
  windowOf: (sender) => BrowserWindow.fromWebContents(sender),
  writableTalkRoot: (outlinePath) => writableTalkRoot(outlinePath),
  runImport: htmlPageRunImport
})

// Open example vault (onboarding ticket 06): five talks written from the bundle to
// ~/Documents/TalkWeaver/Example vault on a click, then added to the list flagged as the example.
// No argument: the path is fixed in example-vault.ts. A run with TW_E2E never sees the real home.
const exampleHome = (): string | null => resolveExampleHome({ isPackaged: app.isPackaged, env: process.env, systemHome: homedir, realpath: (p) => realpathSync(p), systemTemp: tmpdir })
const exampleVault = new ExampleVault({
  home: exampleHome,
  bundleDir: app.isPackaged ? join(process.resourcesPath, 'example-vault') : join(app.getAppPath(), 'resources', 'example-vault'),
  registry: vaultRegistry,
  log: (event, details) => console.log(`[${event}]`, JSON.stringify(details))
})
async function afterExampleVaultChange(): Promise<void> {
  searchCache.clear()
  invalidateTalkCache()
  scheduleVaultWarm()
  await checkVaultAvailability(true).catch(() => false)
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed()) win.webContents.send('vault:vaults-changed') } catch { /* window closing */ }
  }
}

// ── Remove the example vault and bring it back (onboarding ticket 12) ──
// The rules are in example-vault-removal.ts. The renderer never passes a path: preview takes nothing,
// remove takes the confirmation's token, restore takes nothing; the sender is main's own number for
// the asking window, and only an app window may ask.
const exampleRemoval = new ExampleVaultRemoval({
  home: exampleHome,
  registry: vaultRegistry,
  record: {
    removed: () => readConfig().exampleVaultRemoved === true,
    setRemoved: (removed) => { try { writeConfig({ exampleVaultRemoved: removed }); return true } catch { return false } }
  },
  writer: exampleVault,
  trash: resolveExampleTrash({ isPackaged: app.isPackaged, env: process.env, systemTrash: (path) => shell.trashItem(path) }),
  openWindows: windowsShowingExample,
  log: (event, details) => console.log(`[${event}]`, JSON.stringify(details))
})
// Rule I's port: the names of every window that shows, or might show, an example talk, from main's
// own bookkeeping (editorWindows, presentWindows). The Tools window
// and any window opened from a deck window (Presenter from a presentation, Audience, a board) are not
// tied to a talk here and are judged by windowsOnExample's conservative rule. Removal closes nothing.
function windowsShowingExample(root: string): string[] {
  const inExample = (path: string): boolean => {
    if (vaultRegistry.resolve(path)?.vault.example === true) return true
    const p = resolvePath(path)
    return p === root || p.startsWith(root + pathSep)
  }
  const talkTitle = (outlinePath: string | null): string => {
    if (!outlinePath) return ''
    try { return outlineFrontmatter(outlinePath, statSync(outlinePath).mtimeMs).title ?? basename(outlinePath).replace(/-outline\.md$/, '') } catch { return basename(outlinePath).replace(/-outline\.md$/, '') }
  }
  const windows: OpenAppWindow[] = []
  const placed = new Set<number>()
  for (const { win, outlinePath } of editorWindows.values()) {
    if (win.isDestroyed()) continue
    placed.add(win.webContents.id)
    windows.push({ kind: 'editor', outlinePath, title: talkTitle(outlinePath) })
  }
  const tools = toolsWindow
  if (tools && !tools.isDestroyed()) {
    placed.add(tools.webContents.id)
    windows.push({ kind: 'tools', title: 'TalkWeaver Tools' })
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    const id = win.webContents.id
    if (placed.has(id) || isHiddenRenderer(id)) continue
    const deck = presentWindows.get(id)
    if (deck) windows.push({ kind: 'deck', outlinePath: deck.outlinePath, title: talkTitle(deck.outlinePath) })
    else windows.push({ kind: 'other', url: win.webContents.getURL(), title: win.getTitle() })
  }
  return windowsOnExample(windows, inExample, tmpdir(), (url) => {
    try { return url.startsWith('file:') ? fileURLToPath(url) : null } catch { return null }
  })
}
const notFromAppWindow = { ok: false as const, message: 'This window cannot remove the example vault.' }
ipcMain.handle('example:state', () => ({ removed: exampleRemoval.wasRemoved() }))
ipcMain.handle('example:removal-preview', (event) => (isAppWindow(event.sender.id) ? exampleRemoval.preview(event.sender.id) : notFromAppWindow))
ipcMain.handle('example:remove', async (event, token: unknown) => {
  if (!isAppWindow(event.sender.id)) return notFromAppWindow
  const result = await exampleRemoval.remove(token, event.sender.id)
  if (result.ok) {
    await afterExampleVaultChange()
    broadcastToWindows('example:changed', { removed: exampleRemoval.wasRemoved(), moved: true })
  }
  return result
})
ipcMain.handle('example:restore', async (event) => {
  if (!isAppWindow(event.sender.id)) return notFromAppWindow
  const result = await exampleRemoval.restore()
  if (result.ok) {
    await afterExampleVaultChange()
    broadcastToWindows('example:changed', { removed: exampleRemoval.wasRemoved(), moved: false })
  }
  return result
})

vaultRegistry.onChange(() => {
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed()) win.webContents.send('vault:vaults-changed') } catch { /* window closing */ }
  }
})

// ── Presentation backup ──────────────────────────────────────────────────────
// Write every Talk's full self-contained presenter HTML (presenter view + speaker notes — the same
// artifact `Present` uses, NOT the presenter-stripped share export) to a user-chosen folder on a
// timer. The folder lives inside OneDrive/Dropbox, whose own client does the cloud sync — so this
// needs no logins or APIs. Files are named `<slug>-backup.html` so they can't be mistaken for
// originals, and only changed Talks are re-written (so the sync client isn't churned).
type BackupSkip = { slug: string; reason: string }
type BackupRun = {
  at: number
  ok: boolean
  exported: number
  skipped: number
  failed: number
  // Added by Ticket 11: which talks did NOT get a copy, and why. The counts alone could not say
  // whether a run that reported "3 saved" had quietly refused a fourth.
  skippedTalks: BackupSkip[]
  folder?: string
  error?: string
}
let lastBackup: BackupRun | null = null
let backupSweep: ReturnType<typeof createBackupSweep> | null = null
let enrolmentAskOpen = false
const backupDebounce = new Map<string, ReturnType<typeof setTimeout>>()

function backupStateFile(): string { return join(app.getPath('userData'), 'backup-state.json') }
function loadBackupScope(): BackupScopeState {
  try { return loadScope(JSON.parse(readFileSync(backupStateFile(), 'utf8'))) } catch { return loadScope(null) }
}
function saveBackupScope(state: BackupScopeState): void {
  try { writeFileSync(backupStateFile(), JSON.stringify(state), 'utf8') } catch { /* ignore */ }
}
function backupSlugFor(outlinePath: string): string {
  return basename(outlinePath).replace('-outline.md', '')
}
// The size the backup export would have to inline. Measured from the LOCAL assets folder, which is
// where the 208MB deck kept its thirteen videos.
function talkAssetsBytes(outlinePath: string): number {
  try {
    const assetsDir = join(dirname(outlinePath), 'assets')
    // lstat, never stat: a link (the folder itself, or a file in it) is not followed, so the total
    // never includes the size of a file somewhere else on this Mac (ADR-0036).
    if (!lstatSync(assetsDir).isDirectory()) return 0
    let total = 0
    for (const f of readdirSync(assetsDir)) {
      try { const info = lstatSync(join(assetsDir, f)); if (info.isFile()) total += info.size } catch { /* skip */ }
    }
    return total
  } catch { return 0 }
}
// Build a Talk's full self-contained HTML from its on-disk outline (same pipeline as present/build,
// but under the backup media budget — see BACKUP_EXPORT_MEDIA_OPTIONS).
async function buildTalkFullHtml(outlinePath: string, mediaOptions: Record<string, unknown>): Promise<string> {
  const content = await readFileAsync(outlinePath, 'utf8')
  const prepared = await prepareTalk(outlinePath, content, timerSettings(), mediaOptions, 'variant')
  if (!prepared) throw new Error('No compiler')
  return String(prepared.model.fullHtml ?? '')
}

// Export exactly the talks handed in — never a vault scan (ADR-0024). The caller has already
// decided who is enrolled; this only compiles, writes and records. The whole run holds an update's restart as an
// export in flight (ADR-0044: "exporting"), from its first talk to its last.
function runBackupFor(talks: Array<{ slug: string; outlinePath: string }>): Promise<BackupRun> {
  return restartHolds.during('exporting', runBackupExports)(talks)
}
async function runBackupExports(talks: Array<{ slug: string; outlinePath: string }>): Promise<BackupRun> {
  const folder = getConfig('backupFolder', undefined)
  const compilerDir = getCompilerPath()
  const empty = { at: Date.now(), ok: false, exported: 0, skipped: 0, failed: 0, skippedTalks: [] as BackupSkip[] }
  if (!folder) return (lastBackup = { ...empty, error: 'No backup folder set' })
  const overlap = backupFolderOverlap(folder)
  if (overlap) return (lastBackup = { ...empty, error: overlap })
  if (!compilerDir) return (lastBackup = { ...empty, error: 'No compiler' })
  if (!talks.length) return (lastBackup = { ...empty, ok: true, folder })
  const { BACKUP_EXPORT_MEDIA_OPTIONS } = await import(
    pathToFileURL(join(compilerDir, 'lib/08-source-adapters.mjs')).href
  )
  const state = loadBackupScope()
  backupSweep = createBackupSweep({
    assetBytesOf: talkAssetsBytes,
    buildHtml: (outlinePath: string) =>
      buildTalkFullHtml(outlinePath, BACKUP_EXPORT_MEDIA_OPTIONS),
    writeFile: (dest: string, html: string) => writeFileSync(dest, html, 'utf8'),
    destFor: (folderPath: string, slug: string) => join(folderPath, slug + '-backup.html'),
    ensureDir: (folderPath: string) => { if (!existsSync(folderPath)) mkdirSync(folderPath, { recursive: true }) },
    onExported: (slug: string) => { recordBackup(state, slug, Date.now()) },
    log: (line: string) => console.error(line)
  })
  lastBackup = await backupSweep.run({ folder, talks })
  saveBackupScope(state)
  try { BrowserWindow.getAllWindows()[0]?.webContents.send('backup:status', lastBackup) } catch { /* ignore */ }
  return lastBackup
}

// A save made IN THE APP — the only event that can enrol a talk (ADR-0024 §1). An outline whose
// mtime moved because of a migration, an importer, an agent or OneDrive never reaches here.
function noteAppEdit(outlinePath: string): void {
  if (!getConfig('backupEnabled', false)) return
  const slug = backupSlugFor(outlinePath)
  const state = loadBackupScope()
  recordAppEdit(state, { slug, title: slug, outlinePath, atMs: Date.now() })
  expireStale(state, Date.now())
  const decision = enrolmentDecision(appEditedTalks(state), enrolledSlugs(state))
  if (decision.kind === 'auto') {
    for (const s of decision.enrol) setEnrolled(state, s, true, Date.now())
    saveBackupScope(state)
  } else {
    saveBackupScope(state)
    void askEnrolment(decision)
  }
  if (loadBackupScope().talks[slug]?.enrolled) scheduleBackup(slug, outlinePath)
}

// Opening a talk keeps an enrolled talk alive against the 14-day expiry without enrolling it.
function noteAppOpen(outlinePath: string): void {
  if (!getConfig('backupEnabled', false)) return
  const state = loadBackupScope()
  recordAppOpen(state, { slug: backupSlugFor(outlinePath), title: backupSlugFor(outlinePath), outlinePath, atMs: Date.now() })
  saveBackupScope(state)
}

// Backup on save, debounced: he saves constantly, and a backup is a full compile.
function scheduleBackup(slug: string, outlinePath: string): void {
  const pending = backupDebounce.get(slug)
  if (pending) clearTimeout(pending)
  backupDebounce.set(slug, setTimeout(() => {
    backupDebounce.delete(slug)
    runBackupFor([{ slug, outlinePath }]).catch(() => {})
  }, SAVE_DEBOUNCE_MS))
}

// The third-talk question. Native message box — the same surface the app already uses for the
// outline-migration choice. It carries the candidate list and pre-selects the two most recently
// app-edited; per-talk ticking lives in Settings, which is where the set is managed.
async function askEnrolment(decision: { candidates: Array<{ slug: string; title: string; lastAppEditAt: number }>; defaults: string[] }): Promise<void> {
  if (enrolmentAskOpen) return
  enrolmentAskOpen = true
  try {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const lines = decision.candidates.map((c) => {
      const mark = decision.defaults.includes(c.slug) ? '✓' : '·'
      return `${mark} ${c.title} — last edited ${new Date(c.lastAppEditAt).toLocaleString()}`
    })
    const opts: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: ['Back up these', 'Not now'],
      defaultId: 0,
      cancelId: 1,
      message: 'Back up the talks you are working on?',
      detail: `TalkWeaver keeps presentable copies of the ${AUTO_ENROL_LIMIT} talks you are working on.\n\n${lines.join('\n')}\n\nThe ticked talks will be backed up. Change the set any time in Settings.`
    }
    const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    if (response !== 0) return
    const state = loadBackupScope()
    applyEnrolmentChoice(state, decision.defaults, Date.now())
    saveBackupScope(state)
    const due = talksNeedingLaunchBackup(state)
    if (due.length) await runBackupFor(due)
  } catch { /* a failed prompt must never break the save that triggered it */ }
  finally { enrolmentAskOpen = false }
}

// One pass at launch over the ENROLLED talks whose in-app edit is newer than their last backup —
// so a crash or a quit before the debounce elapsed still lands a copy. No vault scan, no timer.
async function runLaunchBackup(): Promise<BackupRun | null> {
  if (!getConfig('backupEnabled', false) || !getConfig('backupFolder', undefined)) return null
  const state = loadBackupScope()
  const dropped = expireStale(state, Date.now())
  if (dropped.length) saveBackupScope(state)
  const due = talksNeedingLaunchBackup(state)
  if (!due.length) return null
  return runBackupFor(due)
}

function backupSettings(): {
  enabled: boolean
  folder: string | null
  intervalMin: number
  lastRun: BackupRun | null
  talks: Array<{ slug: string; title: string; enrolled: boolean; lastAppEditAt: number; lastBackupAt: number }>
} {
  const state = loadBackupScope()
  return {
    enabled: getConfig('backupEnabled', false) ?? false,
    folder: getConfig('backupFolder', undefined) ?? null,
    intervalMin: getConfig('backupIntervalMin', 15) ?? 15,
    lastRun: lastBackup,
    talks: Object.entries(state.talks)
      .filter(([, r]) => r.enrolled || r.appEditedAt > 0)
      .sort((a, b) => b[1].appEditedAt - a[1].appEditedAt)
      .map(([slug, r]) => ({
        slug, title: r.title, enrolled: r.enrolled, lastAppEditAt: r.appEditedAt, lastBackupAt: r.lastBackupAt
      }))
  }
}

// ── Action bar (ADR-0025): one app-wide visibility setting + the stored button list ────────
// The renderer parses `items` tolerantly (missing/malformed → default), so the main process hands
// back the raw stored value untouched. A change is broadcast to EVERY window, so a toggle in one
// window's Settings redraws the bar in the others without a restart.
function actionBarState(): { visible: boolean; items: unknown } {
  const config = readConfig()
  return { visible: actionBarVisibleFrom(config.actionBarVisible), items: config.actionBarItems ?? null }
}
function broadcastActionBar(): void {
  const state = actionBarState()
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed()) win.webContents.send('action-bar:changed', state) } catch { /* window closing */ }
  }
}

// ── Editor view (plain editing view): Plain or Markdown, one app-wide setting, broadcast to every window ──
function workspaceViewPreferences(): { openIn: WorkspaceView; slidesPanel: SlidesPanelView; slideTab: SlideTabView } {
  const view = getConfig('openInView', 'slide') ?? 'slide'
  return {
    openIn: WORKSPACE_VIEWS.includes(view) ? view : 'slide',
    slideTab: sharedSettings?.store.view().settings['writing.slideTabView'] === 'list' ? 'list' : 'pages',
    slidesPanel: getConfig('slidesPanelView', 'previews') === 'outline' ? 'outline' : 'previews'
  }
}

// ── Plain view look (plain editing view, spec T13): font and text size, app-wide, broadcast to every window ──
function plainLook(): PlainLook {
  return plainLookFrom(readConfig() as Record<string, unknown>)
}

// ── Place chip (onboarding ticket 02): one app-wide visibility setting, broadcast like the bar ──
function placeChipVisible(): boolean {
  return placeChipVisibleFrom(readConfig().placeChipVisible)
}

// ── The Guide (onboarding ticket 07): the sidebar button's switch and the Guide's progress ──
function broadcastToWindows(channel: string, state: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed()) win.webContents.send(channel, state) } catch { /* window closing */ }
  }
}
function guideButtonVisible(): boolean {
  return guideButtonVisibleFrom(readConfig().guideButtonVisible)
}
function setGuideButtonVisible(visible: boolean): boolean {
  writeConfig({ guideButtonVisible: visible === true })
  const state = { visible: guideButtonVisible() }
  broadcastToWindows('guide-button:changed', state)
  // The presenter's chip and column follow the switch (ticket 10): no chip and no column while off.
  pushPresentChapter()
  return state.visible
}
ipcMain.handle('guide:get-progress', () => guideProgressFrom(readConfig().guideProgress))
// A talk of the example vault was opened in some window: kept once, told to every window.
ipcMain.handle('guide:note-example-talk-opened', () => {
  const current = guideProgressFrom(readConfig().guideProgress)
  if (current.exampleTalkOpened) return current
  writeConfig({ guideProgress: { ...readConfig().guideProgress, exampleTalkOpened: true } })
  const next = guideProgressFrom(readConfig().guideProgress)
  broadcastToWindows('guide:progress-changed', next)
  return next
})

// ── Chapter progress (onboarding ticket 08): the one place every window reports a command run to ──
// Main is the one writer. The window says which talk it was in (`outlinePath`) and main decides
// whether that is the example vault: commands that delete tick only there (lock decision 12).
const guideLearn = new GuideLearnStore({
  read: () => readConfig()[GUIDE_LEARN_KEY],
  write: (record: GuideLearn) => writeConfig({ [GUIDE_LEARN_KEY]: record })
})
// The whole record goes to app windows only; a presenter is sent its Present chapter (ticket 10).
guideLearn.onChange = (record) => {
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed() && isAppWindow(win.webContents.id)) win.webContents.send('guide:learn-changed', record) } catch { /* window closing */ }
  }
  pushPresentChapter()
}
ipcMain.handle('guide:get-learn', (event) => (isAppWindow(event.sender.id) ? guideLearn.read() : null))
ipcMain.handle('guide:command-ran', (event, id: unknown, outlinePath?: unknown): { id: string | null; ticked: boolean } => {
  try {
    // An app window (editor, Tools) may report any command. A deck window main opened (the
    // presenter, a plain presentation window) reaches here through its bridge preload and may report
    // only a well-formed presenter id (src/main/guide-present.ts); its outline path is not asked for.
    const appWindow = isAppWindow(event.sender.id)
    if (!acceptCommandRan({ appWindow, deckWindow: presentWindows.has(event.sender.id) }, id)) return { id: null, ticked: false }
    const hit = appWindow && typeof outlinePath === 'string' && outlinePath ? vaultRegistry.resolve(outlinePath) : null
    return guideLearn.commandRan(id, { inExample: hit?.vault.example === true })
  } catch {
    return { id: null, ticked: false }
  }
})
ipcMain.handle('guide:chapter-opened', (event, task: unknown) => isAppWindow(event.sender.id) && guideLearn.chapterOpened(task))
ipcMain.handle('guide:topic-read', (event, topic: unknown) => isAppWindow(event.sender.id) && guideLearn.topicRead(topic))

// ── The Present chapter in the presenter (onboarding ticket 10; src/main/guide-present.ts) ──
const presenterChordOf = (shortcutId: string): string => SHORTCUT_REGISTRY.find((row) => row.id === shortcutId)?.keys ?? ''
/** The presenter window main opened for this webContents id, or undefined. */
function presenterDeck(senderId: number): BrowserWindow | undefined {
  if (presentWindows.get(senderId)?.mode !== 'presenter') return undefined
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.id === senderId)
  return win
}
function presentChapterFor(senderId: number): PresentGuideView | null {
  if (!guideButtonVisible()) return null
  const chapter = chapterFor(guideLearn.chapters(), 'Present')
  if (!chapter) return null
  // "(open now)" when this presenter shows the chapter's practice talk: Lightning round in the example vault.
  const outlinePath = presentWindows.get(senderId)?.outlinePath
  const hit = outlinePath ? vaultRegistry.resolve(outlinePath) : null
  const openNow = hit?.vault.example === true && hit.rel.split('/')[0] === 'lightning-round'
  return presentGuideView(chapter, guideLearn.read(), presenterChordOf, openNow)
}
const presenterGuide = new PresenterGuideHost({
  isPresenter: (senderId) => presenterDeck(senderId) !== undefined,
  view: presentChapterFor,
  showChapterList: (senderId) => {
    // The editor window that has this deck's talk active, or the last-focused one (as ⌘E does).
    const win = targetEditorFor(presentWindows.get(senderId)?.outlinePath ?? null)
    if (!win || win.isDestroyed()) return false
    if (win.isMinimized()) win.restore()
    if (!E2E) win.show()
    win.focus()
    win.webContents.send(SHOW_CHAPTER_LIST_CHANNEL)
    return true
  },
  hideButton: () => { setGuideButtonVisible(false) }
})
registerPresenterGuideIpc(ipcMain, presenterGuide)
function pushPresentChapter(): void {
  for (const [wcId, info] of presentWindows) {
    if (info.mode !== 'presenter') continue
    const win = presenterDeck(wcId)
    if (!win) continue
    try { win.webContents.send('guide:present-chapter-changed', presenterGuide.chapter(wcId)) } catch { /* window closing */ }
  }
}

// ── What it connects to (onboarding ticket 11) ──
// Read-only probes run when the Features segment is opened and on its refresh button, never at launch
// (src/main/guide-connections.ts). Two asks at once share one read. TW_E2E_MACHINE (an unpackaged E2E
// run only) stands in for the machine: a JSON ConnectionSources.
let connectionsInFlight: Promise<ConnectionRow[]> | null = null
function readConnections(): Promise<ConnectionRow[]> {
  const stub = process.env.TW_E2E_MACHINE
  if (E2E && !app.isPackaged && stub) {
    try { return Promise.resolve(connectionRows({ ...NO_SOURCES, ...(JSON.parse(stub) as Partial<ConnectionSources>) })) } catch { /* fall through to the real probes */ }
  }
  connectionsInFlight ??= probeConnections({
    platform: process.platform,
    home: homedir(),
    pathEnv: process.env.PATH,
    timeoutMs: 1500,
    stat: async (path) => {
      try {
        const s = await statAsync(path)
        let executable = false
        try { await accessAsync(path, fsConstants.X_OK); executable = true } catch { /* not runnable */ }
        return { isFile: s.isFile(), isDirectory: s.isDirectory(), executable }
      } catch { return null }
    },
    config: readConfig(),
    // The statuses Settings shows, as they stand (none asks the network): the Guide words the same objects.
    cloudflare: () => cloudflareConnection().status(),
    goingLive: () => liveService().row(),
    recording: () => recordingStorage().status(),
    transcription: () => transcriptionSetup().status(),
    builtinTranscription: !!nativeSpeechHelper(),
    vaults: () => vaultViews().filter((v) => v.open && !v.unavailable && !v.example).map((v) => ({ name: v.name, service: v.service }))
  }).finally(() => { connectionsInFlight = null })
  return connectionsInFlight
}
ipcMain.handle('guide:connections', (event): Promise<ConnectionRow[]> => {
  if (!isAppWindow(event.sender.id)) return Promise.resolve([])
  return readConnections().catch(() => [])
})
ipcMain.handle('guide:open-link', async (event, id: unknown): Promise<boolean> => {
  if (!isAppWindow(event.sender.id) || !isGuideLinkId(id)) return false
  if (E2E) { console.log('[guide] link (E2E):', GUIDE_LINKS[id]); return true }
  const link = handOutLink(GUIDE_LINKS[id])
  if (!link || link.kind !== 'web') return false
  try { await shell.openExternal(link.href); return true } catch { return false }
})

// Presenter clock amber/dark-amber thresholds (Task 3): the Settings → Timer global default. A
// deck's frontmatter `warn-at:`/`urgent-at:` overrides this per-talk (resolved in the compiler).
function timerSettings(): { warnAtMinutes: number; urgentAtMinutes: number } {
  return {
    warnAtMinutes: getConfig('timerWarnAtMinutes', 5) ?? 5,
    urgentAtMinutes: getConfig('timerUrgentAtMinutes', 1) ?? 1
  }
}

// ── Presenter identity and deck defaults (Ticket 9b) ─────────────────────────
// The SAME config.json the rest of Settings uses. The renderer renders the section from the
// metadata registry; this end only stores and sanitises.
function metadataDefaults(): MetadataDefaults {
  return normaliseMetadataDefaults(METADATA_REGISTRY, getConfig('metadataDefaults', {}) ?? {})
}

// Manual "Back up now" — force-exports every Talk regardless of change signature.
handleFromSettingsWindow('backup:run-now', () => null, async () => {
  const state = loadBackupScope()
  const talks = enrolledSlugs(state).map((slug) => ({ slug, outlinePath: state.talks[slug].outlinePath }))
  return runBackupFor(talks.filter((t) => t.outlinePath))
})

// Settings: tick/untick a talk. Unticking is how a talk leaves the set before the 14 days are up.
handleFromSettingsWindow('backup:set-enrolled', () => backupSettings(), (_event, slug: string, enrolled: boolean) => {
  const state = loadBackupScope()
  setEnrolled(state, slug, enrolled, Date.now())
  saveBackupScope(state)
  return backupSettings()
})

// ── Talk discovery ─────────────────────────────────────────────────────────

interface TalkInfo {
  name: string
  path: string
  outlinePath: string
  title: string
  slug: string
}

// findTalks is a full synchronous vault walk (statSync per entry). It used to run per search
// keystroke, per sidebar meta refresh, and — via talkBySlug in the twpresent:// protocol
// handler — per Studio replay asset request. Cache the walk briefly; every vault-mutating IPC
// (create/clone/move/rename/delete, set-root) calls invalidateTalkCache() so the sidebar never
// sees a stale list after its own operation.
// Per vault (several-vaults ticket 02): vault root → that vault's walk.
const talkCache = new Map<string, { at: number; talks: TalkInfo[] }>()
// With no top-level productName, app data resolves to ~/Library/Application Support/talk-weaver/.
// One persisted snapshot per vault: vault-index/<vault id>.json. The single-vault
// vault-index.json of older builds seeds the vault it names and is left for them.
// Conflict copies (several-vaults ticket 09; conflict-copies.mjs): the vault walk hands each talk
// folder with a sync-conflict candidate (or Git markers) to the scanner. A byte-identical copy goes to
// the OS Trash (never unlink) with an Activity line in app data; a differing one is only counted.
// A closed or unavailable vault is never touched (invariant 5): canTouch asks at scan time, and the
// trash re-checks that the vault's folder is there (writableRootFor) right before the move.
const talkActivity = createTalkActivity({ dir: join(app.getPath('userData'), 'talk-activity') })
talkActivity.onAppend((vaultId, slug) => {
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed()) win.webContents.send('talk:activity-changed', { vaultId, slug }) } catch { /* window closing */ }
  }
})
/** The OS Trash. Test mode only (TW_E2E=1 with TW_E2E_TRASH_DIR): the file is moved into that folder
 *  instead, so the gate e2e can see what went to the Trash (the real Trash is not inspectable). */
async function trashConflictCopy(path: string): Promise<void> {
  const root = writableRootFor(path)
  if (!root || !pathStaysInside(root, path)) throw new Error('the vault is not available')
  const testTrash = E2E ? process.env.TW_E2E_TRASH_DIR : undefined
  if (testTrash) {
    mkdirSync(testTrash, { recursive: true })
    renameSync(path, join(testTrash, `${Date.now()}-${basename(path)}`))
    return
  }
  await shell.trashItem(path)
}
// This Mac's names as OneDrive writes them into a copy's name (review S3 rule (a)): the host name and,
// on macOS, the Computer Name ("Dominik’s MacBook Air" → "Dominiks-MacBook-Air").
function thisMacNames(): string[] {
  const names = [hostname()]
  if (process.platform === 'darwin') {
    try { names.push(execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim()) } catch { /* not available */ }
  }
  return names.filter(Boolean)
}
const vaultMachines = createVaultMachines({ file: join(app.getPath('userData'), 'vault-machines.json'), thisMac: thisMacNames })
const conflictScanner = createConflictScanner({
  trashItem: trashConflictCopy,
  // The last byte check and the move run under the outline's write lock (review T1).
  withLock: (outlinePath, work) => withTalkFileLock(outlinePath, () => work()),
  knownMachines: (vaultId: string) => vaultMachines.known(vaultId),
  rememberMachines: (vaultId: string, names: string[]) => vaultMachines.remember(vaultId, names),
  staysInside: (root: string, candidate: string) => pathStaysInside(root, candidate),
  activity: talkActivity,
  canTouch: (vaultId: string) => vaultAvailable(vaultRegistry.get(vaultId)),
  log: (message: string) => console.log(message)
})
const vaultIndex = createVaultListHandler({
  dir: join(app.getPath('userData'), 'vault-index'),
  legacyCachePath: join(app.getPath('userData'), 'vault-index.json'),
  log: (message: string) => console.log(message),
  scanConflicts: async ({ vault, folder, outlineName, slug, names }) => {
    const found = await conflictScanner.scanFolder({ vaultId: vault.id, folder, outlineName, slug, names })
    return found ? found.conflicts : null
  }
})
// The open talk's folder changed (the external-change guard's watcher, or the talk was just opened):
// scan that one folder, debounced, and tell every window the talk's new count.
const conflictScanTimers = new Map<string, ReturnType<typeof setTimeout>>()
function scheduleConflictScan(outlineRealPath: string): void {
  const folder = dirname(outlineRealPath)
  const prior = conflictScanTimers.get(folder)
  if (prior) clearTimeout(prior)
  conflictScanTimers.set(folder, setTimeout(() => {
    conflictScanTimers.delete(folder)
    void scanOpenTalkFolder(folder).catch((error) => console.error('[conflict-copies]', error))
  }, 250))
}
async function scanOpenTalkFolder(realFolder: string): Promise<void> {
  // The guard hands a real path; a vault registered through a symlink is found by its real root
  // (review S1), and the scan then works on the vault's own spelling of the folder, as the walk does.
  const hit = vaultRegistry.resolve(realFolder) ?? resolveByRealRoot(vaultRegistry.list().filter((v) => v.open), realFolder, (p) => realpathSync(p))
  if (!hit || !vaultAvailable(hit.vault)) return // closed, unavailable or no vault: never scanned
  const folder = hit.rel ? join(hit.vault.root, hit.rel) : hit.vault.root
  let names: string[]
  try {
    names = (await readdirAsync(folder, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name) // files only, as the walk
  } catch { return }
  const outlineName = pickOutlineName(names, basename(folder))
  if (!outlineName) return
  const slug = outlineName.replace(/-outline\.md$/, '')
  const found = await conflictScanner.scanFolder({ vaultId: hit.vault.id, folder, outlineName, slug, names })
  if (!found) return
  const outlinePath = join(folder, outlineName)
  const talk = vaultIndex.setConflicts(hit.vault.id, outlinePath, found.conflicts)
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed()) win.webContents.send('vault:talk-conflicts', { vaultId: hit.vault.id, outlinePath: talk?.outlinePath ?? outlinePath, conflicts: found.conflicts })
    } catch { /* window closing */ }
  }
}
// Compare and merge a conflict copy (several-vaults ticket 10; conflict-compare.ts header). The one
// write goes through the normal save path (writeTalkOutline, origin 'conflict-merge'), then a ledger
// save; the version not kept goes to the OS Trash (trashConflictCopy: test trash under TW_E2E).
const conflictCompare = createConflictCompare({
  outlineLib: async () => {
    const dir = getCompilerPath()
    const [edit, ledger, propagation] = await Promise.all([
      import(pathToFileURL(join(dir, 'lib/12-outline-edit.mjs')).href),
      import(pathToFileURL(join(dir, 'lib/13-slide-ledger.mjs')).href),
      import(pathToFileURL(join(dir, 'lib/14-slide-propagation.mjs')).href)
    ])
    return { listSlideBlocks: edit.listSlideBlocks, mintId: ledger.mintId, lineDiff: propagation.lineDiff }
  },
  readTalk: (outlinePath) => readTalkOutline(outlinePath),
  writeTalk: (outlinePath, next, opts) => writeTalkOutline(outlinePath, next, 'conflict-merge', opts),
  withLock: (outlinePath, work) => withTalkFileLock(outlinePath, () => work()),
  trashItem: trashConflictCopy,
  writableRoot: (outlinePath) => writableRootFor(outlinePath),
  staysInside: (root, candidate) => pathStaysInside(root, candidate),
  vaultIdOf: (outlinePath) => vaultIdOf(outlinePath),
  knownMachines: (vaultId) => vaultMachines.known(vaultId),
  activity: talkActivity,
  ledgerSave: async (outlinePath, text, lineage) => {
    await ledgerRecord(outlinePath, text, lineage)
    frontmatterCache.delete(outlinePath)
    invalidateTalkCache(outlinePath)
  },
  rescan: async (folder) => { await scanOpenTalkFolder(realpathSync(folder)) },
  log: (message) => console.log(message)
})
ipcMain.handle('conflict:load', (_event, outlinePath: unknown) => conflictCompare.load(typeof outlinePath === 'string' ? outlinePath : ''))
ipcMain.handle('conflict:check', (_event, token: unknown) => conflictCompare.check(String(token ?? '')))
ipcMain.handle('conflict:merge', (_event, token: unknown, pick: unknown) => {
  const p = (pick ?? {}) as { keep?: unknown; pull?: unknown }
  const keep = p.keep === 'theirs' ? 'theirs' : p.keep === 'mine' ? 'mine' : null
  if (!keep) return { ok: false as const, error: 'Choose the version to keep.' }
  const pull = Array.isArray(p.pull) ? p.pull.filter((n): n is number => typeof n === 'number') : []
  return outlineHistory.track(() => conflictCompare.merge(String(token ?? ''), { keep, pull }))
})
ipcMain.handle('conflict:cancel', (_event, token: unknown) => { conflictCompare.cancel(String(token ?? '')); return true })
/** Persisted talks of the vault whose root is root; [] for a folder that is no vault. */
function listIndexedTalks(root: string): Promise<TalkInfo[]> {
  const vault = vaultOfRoot(root)
  return vault ? vaultIndex.cached(vault) : Promise.resolve([])
}
// Talk search (ADR-0029 §1, talk-search.ts): the one search for talks. It searches the Talks
// browser's own list (the persisted vault index) and reads slide text from the slide-search cache
// below; talks not read yet start the warm pass. The closures run at call time only, so the later
// `searchCache` / `warmSearchIndex` bindings are initialised by then.
const talkSearch = createTalkSearch({
  vaultRoot: () => currentVaultRoot() ?? null,
  talks: async () => {
    const vault = primaryVault()
    if (!vault) return []
    const listed = await vaultIndex.cached(vault)
    return listed.length > 0 ? listed : findTalks(vault.root)
  },
  slideRows: (outlinePath) => searchCache.get(outlinePath)?.rows ?? (slideTextUnreadable.has(outlinePath) ? [] : null),
  onSlideTextMissing: () => { void warmSearchIndex() }
})
// A search over one named vault (the Talks panel searches each open vault's section); the first open
// vault uses talkSearch above. Made on first use for a vault the registry knows; the entry goes when
// its vault is closed or removed (see the registry listener below).
const vaultTalkSearches = new Map<string, ReturnType<typeof createTalkSearch>>()
vaultRegistry.onChange((vaults) => {
  for (const id of [...vaultTalkSearches.keys()]) {
    if (!vaults.some((v) => v.id === id && v.open)) vaultTalkSearches.delete(id)
  }
})
function talkSearchFor(vaultId: unknown) {
  const primary = primaryVault()
  if (typeof vaultId !== 'string' || !vaultId) return primary ? talkSearch : null
  if (vaultId === primary?.id) return talkSearch
  if (!vaultRegistry.get(vaultId)) return null // an id the registry does not know gets no search (and no entry)
  if (vaultAvailability.isUnavailable(vaultId)) return null // an unavailable vault is not searched (invariant 5)
  let search = vaultTalkSearches.get(vaultId)
  if (!search) {
    const vaultOpen = (): Vault | null => {
      const v = vaultRegistry.get(vaultId)
      return vaultAvailable(v) ? v : null
    }
    search = createTalkSearch({
      vaultRoot: () => vaultOpen()?.root ?? null,
      talks: async () => {
        const vault = vaultOpen()
        if (!vault) return []
        const listed = await vaultIndex.cached(vault)
        return listed.length > 0 ? listed : findTalks(vault.root)
      },
      slideRows: (outlinePath) => searchCache.get(outlinePath)?.rows ?? (slideTextUnreadable.has(outlinePath) ? [] : null),
      onSlideTextMissing: () => { void warmSearchIndex() }
    })
    vaultTalkSearches.set(vaultId, search)
  }
  return search
}
const TALK_CACHE_TTL_MS = 5_000
/** Drop the talk list caches of the vault holding scopePath (a vault root or any path in it); of
 *  every vault when scopePath is omitted or in no vault. Other vaults' caches stay as they are. */
function invalidateTalkCache(scopePath?: string | null): void {
  const vault = typeof scopePath === 'string' && scopePath ? vaultRegistry.resolve(scopePath)?.vault ?? null : null
  if (vault) {
    talkCache.delete(vault.root)
    vaultIndex.invalidate(vault.id)
  } else {
    talkCache.clear()
    vaultIndex.invalidate()
  }
  // Talk search, the metadata scans and the layout doctor read the first open vault only.
  talkSearch.invalidate()
  for (const search of vaultTalkSearches.values()) search.invalidate()
  // The metadata doctor/vocabulary scans walk the same outlines — a vault mutation staleness
  // window there would show phantom unregistered keys. Declared below (ADR-0036 section);
  // only ever called at runtime, so the later `let` cache binding is initialised by then.
  invalidateMetadataCaches()
  invalidateLayoutDoctorCache()
}

/** Slide text of the vault holding scopePath goes, with its talk list caches (a vault mutation).
 *  Other vaults' slide text is kept. With no vault for scopePath, everything goes. */
function invalidateVaultCaches(scopePath: string | null | undefined): void {
  const vaultId = vaultIdOf(scopePath)
  if (vaultId) {
    const vaults = vaultRegistry.list()
    for (const key of pathsInVault(searchCache.keys(), vaults, vaultId)) searchCache.delete(key)
  } else {
    searchCache.clear()
  }
  invalidateTalkCache(scopePath)
}

function findTalks(root: string): TalkInfo[] {
  const held = talkCache.get(root)
  if (held && Date.now() - held.at < TALK_CACHE_TTL_MS) return held.talks
  const talks = scanTalks(root)
  talkCache.set(root, { at: Date.now(), talks })
  return talks
}

// Sidebar-facing frontmatter fields, parsed from an outline's HEAD (first ~2KB) and cached by
// mtime — so the 5s-cached vault walk pays one small read per outline only when it changed.
// Shared by scanTalks (real titles at the root) and vault:talk-meta (subtitle/event).
type OutlineFrontmatter = { title: string | null; subtitle: string | null; event: string | null }
const frontmatterCache = new Map<string, { mtimeMs: number; fm: OutlineFrontmatter }>()
function outlineFrontmatter(outlinePath: string, mtimeMs: number): OutlineFrontmatter {
  const cached = frontmatterCache.get(outlinePath)
  if (cached && cached.mtimeMs === mtimeMs) return cached.fm
  const fm: OutlineFrontmatter = { title: null, subtitle: null, event: null }
  try {
    const fd = openSync(outlinePath, 'r')
    const buf = Buffer.alloc(2048)
    const n = readSync(fd, buf, 0, 2048, 0)
    closeSync(fd)
    const head = buf.subarray(0, n).toString('utf8')
    if (head.startsWith('---')) {
      const end = head.indexOf('\n---', 3)
      const block = end === -1 ? head.slice(3) : head.slice(3, end)
      for (const key of ['title', 'subtitle', 'event'] as const) {
        const m = block.match(new RegExp(`^${key}:[ \\t]*(.+)$`, 'm'))
        if (m) {
          const v = readYamlScalarText(m[1]).trim()
          if (v) fm[key] = v
        }
      }
    }
  } catch {
    // An unreadable head falls back to the slug-derived title — never fail the scan.
  }
  frontmatterCache.set(outlinePath, { mtimeMs, fm })
  return fm
}

// The synchronous walk behind findTalks (slide text warm pass, slide search, thumbnails). Its
// depth limit and skip rule are the persisted vault index's (talk-scan.mjs): a talk the Talks
// browser lists must also get slide text (talk search ticket 01; the York talks sit 4 levels down).
function scanTalks(root: string): TalkInfo[] {
  if (!existsSync(root)) return []
  const talks: TalkInfo[] = []
  for (const { dir, outlineName } of scanTalkFoldersSync(root)) {
    const outlinePath = join(dir, outlineName)
    const slug = outlineName.replace('-outline.md', '')
    // The REAL title lives in the outline's frontmatter; the slug-derived title-case form is
    // only the fallback (it capitalises every word and loses punctuation — live finding, 0.14.0).
    const fallback = slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    let title = fallback
    try {
      title = outlineFrontmatter(outlinePath, statSync(outlinePath).mtimeMs).title ?? fallback
    } catch {
      // stat raced a rename/delete — the fallback title still lists the talk.
    }
    talks.push({ name: slug, path: dir, outlinePath, title, slug })
  }
  return talks.sort((a, b) => a.title.localeCompare(b.title))
}


const galleryAdmission = createGalleryAdmission()
const gallerySenders = new WeakSet<Electron.WebContents>()
function watchGallerySender(sender: Electron.WebContents) {
  if (gallerySenders.has(sender)) return
  gallerySenders.add(sender)
  const id = sender.id
  sender.once('destroyed', () => {
    galleryAdmission.cancel(id); revokeGalleryReads()
    galleryReservations.delete(id)
    galleryClaimEpochs.delete(id); establishedGalleryClaims.delete(id)
  })
}
const galleryReadMarkers = new Map<string,()=>boolean>()
function revokeGalleryReads() {for(const [marker,current] of galleryReadMarkers)if(!current())rmSync(marker,{force:true})}
let galleryEpoch = 0
vaultRegistry.onChange(() => { galleryEpoch++; galleryAdmission.invalidate(); renewEstablishedGalleryClaims(); revokeGalleryReads() })
const galleryStorage = createGalleryStorage({
  acquire: root => {
    const canonical = realpathSync(root)
    const fd = openSync(canonical, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | 0x20000000)
    try {
      const value = fstatSync(fd,{bigint:true})
      return {root:canonical,expectedIdentity:`${value.dev}:${value.ino}`,executable:app.isPackaged ? join(process.resourcesPath,'vault-gallery') : join(app.getAppPath(),'native/vault-gallery')}
    } finally { closeSync(fd) }
  },
  vault: id => vaultRegistry.get(id) ?? undefined,
  unavailable: id => vaultAvailability.isUnavailable(id),
  epoch: () => galleryEpoch,
  spawn: () => {
    const child = forkUtilityChild(join(__dirname, 'vault-gallery-inventory-worker.js'), 'TalkWeaver storage inspection')
    return {
      postMessage: value => child.postMessage(value),
      on: (event, listener) => (child as unknown as InventoryChild).on(event, listener),
      kill: () => {
        try { child.postMessage({ cancel: true }); return true }
        catch { return child.kill() }
      }
    }
  }
})
vaultRegistry.onChange(()=>galleryStorage.invalidate())
registerGalleryStorageIPC(ipcMain,galleryStorage)
const galleryCatalogue = createGalleryCatalogue({
  epoch: () => galleryEpoch,
  vaults: () => vaultRegistry.list(),
  unavailable: (id) => vaultAvailability.isUnavailable(id),
  cached: (vault) => vaultIndex.cachedState(vault)
})

async function resolveGalleryTalk(id: unknown, path: unknown, expectedEpoch?:unknown): Promise<(TalkInfo & {vaultId:string})|null> {
  if (expectedEpoch !== undefined && expectedEpoch !== galleryEpoch) return null

  if (typeof id !== 'string' || typeof path !== 'string') return null
  const vault = vaultRegistry.get(id)
  if (!vault || !vault.open || vaultAvailability.isUnavailable(id)) return null
  const root = vault.root
  const epoch = galleryEpoch
  const catalogue = await galleryCatalogue(0)
  if (!catalogue.vaults.find(v => v.id === id)?.talks.some(t => t.relativeOutline === path)) return null
  const talk = (await vaultIndex.cached(vault)).find(t => t.outlinePath === join(root, path))
  const current = vaultRegistry.get(id)
  if (epoch !== galleryEpoch || !current?.open || current.root !== root || vaultAvailability.isUnavailable(id)) return null
  return talk ? { ...talk, vaultId: id } : null
}

const claimGalleryTalk = createGalleryClaim({epoch:()=>galleryEpoch,resolve:resolveGalleryTalk,claim:(senderId, path) => {
  const sender = editorWindows.get(senderId)
  if (!sender || sender.win.isDestroyed()) return {ok:false, reason:'closed'}
  if (galleryReservations.has(senderId)) return {ok:false, reason:'pending-settlement'}
  const previous = editorWindows.get(senderId)?.outlinePath
  const result = claimTalkForWindow(senderId, path, { pendingGallery: true })
  if (result.ok) {
    galleryReservations.set(senderId, previous ?? null)
    galleryClaimEpochs.set(senderId, galleryEpoch)
  }
  return result
}})

// This demand route never calls listTalks, refresh or conflict processing.
// Search rows certify outline freshness only. Gallery artwork is certified by its own
// demand render under the current source/media revision, never by an old search row.
const galleryArtwork = new Map<string, {file:string; slideCount:number}>()
const galleryFacts = createGalleryFacts({
  resolve: async (id, path) => {
    const vault = vaultRegistry.get(id)
    if (!vault?.open || vaultAvailability.isUnavailable(id)) return null
    const epoch = galleryEpoch, root = vault.root
    const known = await galleryCatalogue(0)
    const item = known.vaults.find(v => v.id === id)?.talks.find(t => t.relativeOutline === path)
    if (!item) return null
    const outlinePath = join(root, path)
    if (outlineRefused(outlinePath)) return null
    return { vaultId:id, relativeOutline:path, root, outlinePath, slug:item.slug, epoch, rootIdentity:statSync(root) }
  },
  current: t => {
    const v = vaultRegistry.get(t.vaultId)
    return (t.live?.() ?? true) && t.epoch === galleryEpoch && Boolean(v?.open && v.root === t.root && !vaultAvailability.isUnavailable(t.vaultId))
  },
  read: async t => {
    const {text, stat} = await readGallerySource(t.root, t.outlinePath, () => {
      const v = vaultRegistry.get(t.vaultId)
      return (t.live?.() ?? true) && t.epoch === galleryEpoch && Boolean(v?.open && v.root === t.root && !vaultAvailability.isUnavailable(t.vaultId))
    }, t.rootIdentity, app.isPackaged ? join(process.resourcesPath,'vault-gallery') : join(app.getAppPath(),'native/vault-gallery'))
    const digest = createHash('sha256').update(text).update(thumbCacheRoot())
      .update(JSON.stringify([stat.dev,stat.ino,stat.mtimeMs,stat.ctimeMs,stat.size]))
      .update(JSON.stringify([t.vaultId, t.root, t.outlinePath, t.epoch]))
    const entry = searchCache.get(t.outlinePath)
    const fresh = entry && isSearchIndexEntryFresh(entry, stat.mtimeMs, thumbCacheRoot())
    const cover = fresh ? entry.rows[galleryCoverIndex(entry.rows)] ?? null : null
    const file = galleryCoverFile(talkThumbCacheDir(t.outlinePath,t.slug), cover)
    const media = mediaFingerprint(t.outlinePath, resolvePooledRefs(text, t.outlinePath))
    const baseRevision = digest.update(media).update(JSON.stringify([cover?.thumbnail_hash ?? null, file])).digest('hex')
    const certified = galleryArtwork.get(baseRevision)
    const artwork = certified && existsSync(certified.file) ? certified : null
    const revision = baseRevision + (certified && !artwork ? ':missing' : '')
    return {text,revision,slideCount:artwork?.slideCount ?? (fresh ? entry.rows.length : null),coverUrl:artwork ? thumbUrl(t.slug,basename(artwork.file,'.png'),t.vaultId) : null,editedMs:stat.mtimeMs}
  },
  render: async (t, source) => {
    const markerDir=join(app.getPath('userData'),'gallery-assets')
    mkdirSync(markerDir,{recursive:true})
    const marker=join(mkdtempSync(join(markerDir,'request-')),'active')
    writeFileSync(marker,'active')
    const active=()=> {
      try {const now=statSync(t.root);return (t.live?.() ?? true) && t.epoch===galleryEpoch && Boolean(vaultRegistry.get(t.vaultId)?.open) && !vaultAvailability.isUnavailable(t.vaultId) && now.dev===t.rootIdentity?.dev && now.ino===t.rootIdentity?.ino} catch{return false}
    }
    galleryReadMarkers.set(marker,active)
    const revoke=setInterval(()=>{if(!active())rmSync(marker,{force:true})},20)
    let prepared:PreparedTalk|null
    try { prepared = await prepareTalk(t.outlinePath, source.text, undefined, {...(await browserThumbnailMediaOptions()),galleryReadAuthority:{root:t.root,identity:t.rootIdentity,executable:app.isPackaged ? join(process.resourcesPath,'vault-gallery') : join(app.getAppPath(),'native/vault-gallery'),cache:markerDir,marker}}, 'variant')
    } finally {clearInterval(revoke);galleryReadMarkers.delete(marker);rmSync(dirname(marker),{recursive:true,force:true})}
    if (!active())return null
    if (!prepared || !prepared.rows || !vaultRegistry.get(t.vaultId)?.open || t.epoch !== galleryEpoch) return null
    const fullHtml = prepared.model.fullHtml
    if (typeof fullHtml !== 'string') return null
    const coverIndex = galleryCoverIndex(prepared.rows)
    if (coverIndex < 0) return { slideCount: prepared.rows.length, coverUrl: null }
    const slides = thumbnailSlides(prepared.rows, thumbnailDocumentId(fullHtml, prepared.previewKey)).filter(slide => slide.index === coverIndex)
    const { rendered } = await renderThumbnailsIdle({fullHtml,deckKey:prepared.previewKey,slides,cacheDir:talkThumbCacheDir(t.outlinePath,t.slug),requestKey:`gallery:${t.vaultId}:${t.relativeOutline}`})
    const file = slides[0] && rendered[slides[0].key]
    if (file) {
      if (galleryArtwork.size >= 256) galleryArtwork.delete(galleryArtwork.keys().next().value!)
      galleryArtwork.set(source.revision.replace(/:missing$/, ''), {file, slideCount:prepared.rows.length})
    }
    return {slideCount:prepared.rows.length,coverUrl:file ? thumbUrl(t.slug,basename(file,'.png'),t.vaultId) : null}
  }
})
const galleryHandoutSites=gallerySiteScope(acquireGallerySite)

// Warning types an author must act on (mirrors the renderer's SURFACED_WARNINGS filter —
// hints like icon-suggested would make every talk look broken).
const SURFACED_WARNING_TYPES = new Set(['iconlist-no-icons'])
function surfacedWarningCount(rows: ProjectionRowMain[]): number {
  let n = 0
  for (const r of rows) {
    const ws = Array.isArray(r.warnings) ? (r.warnings as unknown[]) : []
    if (ws.some((w) => SURFACED_WARNING_TYPES.has(String(w).split(':')[0]))) n += 1
  }
  return n
}


// ── Compiler ───────────────────────────────────────────────────────────────

// The compiler ships INSIDE the app (compiler/scripts) — rendering never depends on an external
// repo. Dev loads it from the project root; a packaged build loads the copy electron-builder placed
// in Resources/ (see build.extraResources). asar is off, so dynamic import() of these on-disk ESM
// modules works in both. The mirrored layout (compiler/scripts + sibling compiler/{reference,assets})
// keeps the compiler's scriptDir-relative asset reads and every join(compilerDir, '..', ...) valid.
function getCompilerPath(): string {
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'compiler', 'scripts')
    : join(app.getAppPath(), 'compiler', 'scripts')
  if (!existsSync(join(dir, 'lib/08-source-adapters.mjs'))) {
    console.error(
      '[talk-weaver] Bundled compiler missing at ' +
        dir +
        ' — build is broken (compiler/ not vendored, or extraResources not configured).'
    )
  }
  return dir
}

// ── Slide Ledger (ADR-0032) ─────────────────────────────────────────────────
// Every ledger call is wrapped: a ledger failure must NEVER make a save return false
// or block present/export/publish.
const outlineHistory = createOutlineHistory(join(__dirname, 'outline-history-worker.js'))
async function ledgerLib(): Promise<any | null> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  return import(pathToFileURL(join(compilerDir, 'lib/13-slide-ledger.mjs')).href)
}

// Cross-vault inserts (ticket 06) promise an origin for a slide id's first record in the target
// vault; the save that first ledgers the id writes it, then the promise is dropped. Keyed by root.
const pendingOrigins = new Map<string, Map<string, SlideOrigin>>()
// The owner's private provenance (userData/provenance.json, keyed <targetVaultId>/<slideId>).
let provenanceStoreInstance: ReturnType<typeof createProvenanceStore> | null = null
const provenanceFile = () => join(app.getPath('userData'), 'provenance.json')
function provenanceStore(): ReturnType<typeof createProvenanceStore> {
  return (provenanceStoreInstance ??= createProvenanceStore(provenanceFile()))
}

async function ledgerRecord(outlinePath: string, content: string, lineageHints: Map<string, string> | null = null): Promise<string[]> {
  try {
    const vaultRoot = vaultRootFor(outlinePath)
    if (!vaultRoot) return []
    const pending = pendingOrigins.get(vaultRoot)
    const originHints = pending ? new Map(pending) : null
    // An id's first record takes the origin an insert promised, or — after a refused save or a
    // restart — the one rebuilt from this Mac's private record (ticket 06).
    const vaultId = vaultIdOf(outlinePath)
    const result = await outlineHistory.record({
      compilerDir: getCompilerPath(), vaultRoot, outlinePath, content, now: Date.now(), originHints, lineageHints,
      provenance: vaultId ? { vaultId, file: provenanceFile() } : undefined,
    })
    if (pending) {
      for (const id of [...result.versioned, ...result.coalesced, ...result.unchanged]) {
        if (pending.get(id) === originHints?.get(id)) pending.delete(id)
      }
      if (pending.size === 0 && pendingOrigins.get(vaultRoot) === pending) pendingOrigins.delete(vaultRoot)
    }
    return result.collisions
  } catch (error) {
    appendMainError('outline history save', error)
    return []
  }
}

async function ledgerSeal(outlinePath: string, content: string, reason: string): Promise<void> {
  try {
    const vaultRoot = vaultRootFor(outlinePath)
    if (vaultRoot) await outlineHistory.seal({
      compilerDir: getCompilerPath(), vaultRoot, outlinePath, content, reason, now: Date.now(),
    })
  } catch { /* sealing must never break present/export/publish */ }
}

// Thumbnail cache dir name that AUTO-BUSTS when the compiler/renderer/template changes. render_hash
// keys thumbnails by the slide MODEL, so a pure renderer or CSS edit (which leaves the model
// unchanged) would otherwise serve a stale image. Hashing the key compiler files into the dir name
// forces fresh thumbnails on any such change. Computed once per session.
let thumbCacheTag: string | null = null
function thumbCacheRoot(): string {
  if (thumbCacheTag) return thumbCacheTag
  const dir = getCompilerPath()
  let tag = 'base'
  if (dir) {
    try {
      // Hash EVERY compiler lib file (not a cherry-picked subset) + the template, so ANY rendering
      // change — lexer, triggers, adapters, renderers, assembly, projections — busts the cache. A
      // hand-picked list once omitted 03-markdown-lexer.mjs, so a lexer fix left stale thumbnails.
      const libDir = join(dir, 'lib')
      const files = readdirSync(libDir)
        .filter((f) => f.endsWith('.mjs'))
        .sort()
        .map((f) => join(libDir, f))
      const h = createHash('sha256')
      for (const f of files) if (existsSync(f)) h.update(readFileSync(f))
      h.update(readPresenterTemplate(join(dir, '..')))
      tag = h.digest('hex').slice(0, 8)
    } catch {
      tag = 'base'
    }
  }
  // v11: capture the full 16:9 canvas and label online videos in offline thumbnails.
  thumbCacheTag = 'thumb-cache-v11-' + tag
  return thumbCacheTag
}

// Per-vault thumbnail folders (thumb-cache-dirs.ts): a talk's pictures live under its vault's id,
// so two vaults with the same talk slug never share a folder. The per-slug folders an older build
// left in the live namespace move under the first open vault once per session, before any lookup.
function thumbNamespaceDir(): string {
  return join(app.getPath('userData'), thumbCacheRoot())
}
let legacyThumbsAdopted = false
function adoptLegacyThumbsOnce(): void {
  if (legacyThumbsAdopted) return
  const primary = vaultRegistry.primary()
  if (!primary) return
  legacyThumbsAdopted = true
  const moved = adoptLegacyThumbDirs(thumbNamespaceDir(), primary.id)
  if (moved) console.log(`[thumbnails] moved ${moved} talk cache folder(s) under vault ${primary.id}`)
}
// Older builds (0.35 beta) sweep a namespace whose folder and immediate children look idle for 7
// days; renders now land under @vaults/<id>/<slug>, so the namespace folder's own mtime is bumped
// when a talk's cache folder is first handed out, and again at most hourly.
const NAMESPACE_TOUCH_EVERY_MS = 60 * 60 * 1000
let namespaceTouchedAt = 0
/** The cache folder for a talk's thumbnails: its vault's folder, or the namespace level for a talk
 *  in no vault. */
function touchNamespaceHourly(): void {
  if (Date.now() - namespaceTouchedAt >= NAMESPACE_TOUCH_EVERY_MS) {
    namespaceTouchedAt = Date.now()
    touchNamespace(thumbNamespaceDir())
  }
}
function talkThumbCacheDir(outlinePath: string, slug: string): string {
  adoptLegacyThumbsOnce()
  touchNamespaceHourly()
  return talkThumbDir(thumbNamespaceDir(), vaultIdOf(outlinePath), slug)
}

// A changed compiler starts a new cache namespace. Do not migrate prior namespaces here:
// this runs on the main thread during deck opening, and long-lived profiles can contain
// hundreds of thousands of historical PNGs. Render only requested slides in the current
// namespace; same-version thumbnails are still reused. Keep old caches untouched.

// Blank Layout templates (ADR-0021): the single source lives beside the Reference Deck fixtures
// in html-presentations (reference/layout-templates.mjs). The picker imports these so ⌘-Enter
// inserts a scaffold and Space previews it. Cached after first load.
let layoutTemplatesCache: { templates: Record<string, string>; aliases: Record<string, string> } | null = null
ipcMain.handle('layout:templates', async () => {
  if (layoutTemplatesCache) return layoutTemplatesCache
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  try {
    const url = pathToFileURL(join(compilerDir, '..', 'reference', 'layout-templates.mjs')).href
    const mod = await import(url)
    layoutTemplatesCache = {
      templates: (mod.LAYOUT_TEMPLATES ?? {}) as Record<string, string>,
      aliases: (mod.ALIASES ?? {}) as Record<string, string>
    }
    return layoutTemplatesCache
  } catch (e) {
    console.warn('[talk-weaver] layout:templates failed', e)
    return null
  }
})

// Layout preview thumbnails (Feature #3): render ONE real compiled slide per layout from the
// engine's canonical Reference fixtures, so the "/" picker shows a true render instead of a
// hand-drawn placeholder — and the preview can never drift from the compiler. The engine owns the
// fixtures (reference/fixtures.mjs), the outline assembly (reference/reference-outline.mjs) and the
// picker-name → fixture-id map (reference/layout-fixture-map.mjs); we compile that ONE outline via
// the live pipeline (exactly like talk:compile) and render each fixture's slide through the same
// offscreen renderThumbnails path as talk:thumbnails. Cached on disk under a version derived from
// the fixtures so a fixture change invalidates stale PNGs, and in-process so the picker pays the
// render cost at most once per session. Returns { layoutName: twthumb://… } or null on error.
// The picker's layout names (mirrors renderer data/layouts.ts; the engine's layoutFixtureMap
// resolves each to its Reference fixture id, omitting any that has no fixture). Kept here so the
// main process need not import the renderer bundle.
const LAYOUT_PREVIEW_NAMES = [
  'statement', 'list', 'iconlist', 'numbered', 'quote', 'contrast-cards', 'annotated', 'sidebar',
  'media', 'contrast', 'copy-visual', 'cards', 'title', 'section', 'subsection', 'closing',
  'timeline', 'timelinevertical', 'timelinehorizontal', 'timelinespine', 'timeline-pills', 'grid',
  'system-map', 'smartart', 'flow', 'image-claim', 'cta-screenshots', 'trace', 'trace-dialogue',
  'chat', 'chat-lanes', 'terminal', 'terminal-agent',
  'code', 'table', 'qr', 'action', 'embed', 'auto-embed', 'logolist', 'image-quote', 'image-grid',
  'barchart', 'piechart', 'linechart', 'sigmoid', 'timetable', 'table-outline', 'columns', 'pyramid',
  'orgchart', 'mindmap', 'conceptmap', 'stats', 'process', 'steps', 'iconrow', 'cycle', 'equation',
  'reveal', 'group', 'focus', 'trigger-line', 'countdown'
]
let layoutPreviewThumbsCache: Record<string, string> | null = null
ipcMain.handle('layout:preview-thumbnails', async () => {
  if (layoutPreviewThumbsCache) return layoutPreviewThumbsCache
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  try {
    const refDir = join(compilerDir, '..', 'reference')
    const { fixtures } = await import(pathToFileURL(join(refDir, 'fixtures.mjs')).href)
    const { buildReferenceOutline } = await import(pathToFileURL(join(refDir, 'reference-outline.mjs')).href)
    const { layoutFixtureMap } = await import(pathToFileURL(join(refDir, 'layout-fixture-map.mjs')).href)

    const slug = 'reference-deck'
    const outline = buildReferenceOutline() as string
    // Write the outline to a real temp dir with the fixtures' assets copied alongside as assets/,
    // so the image/media fixtures' relative refs (assets/two-box.svg) inline exactly as in the
    // Reference Deck build — the renders are then true, not blank. prepareSource resolves relative
    // assets against dirname(sourcePath).
    const refWork = join(tmpdir(), `tw-layout-preview-${randomBytes(6).toString('hex')}`)
    mkdirSync(join(refWork, 'assets'), { recursive: true })
    const fixturesAssets = join(refDir, 'fixtures-assets')
    if (existsSync(fixturesAssets)) {
      cpSync(fixturesAssets, join(refWork, 'assets'), { recursive: true })
    }
    const outlinePath = join(refWork, `${slug}-outline.md`)
    writeFileSync(outlinePath, outline, 'utf8')
    // The reference deck reads media from the app's fixtures copied to this temp folder.
    const prepared = await prepareTalk(outlinePath, outline, undefined, undefined, 'variant', undefined, { allowedAssetRoots: [refWork] })
    if (!prepared) return null
    const rows = (prepared.rows ?? []) as Array<{
      slide_id?: string
      render_hash?: string
      content_hash?: string
      layout?: string
      triggers?: Record<string, string>
    }>

    // Render every slide (in deck order) keyed by render_hash, reusing the offscreen path. The
    // cache slug folds in a fixtures-derived version so editing a fixture re-renders, never serves
    // a stale picture; old version folders are simply left unused (harmless, tiny PNGs).
    const buildMap = (layoutFixtureMap as (names: string[]) => Record<string, string>)(LAYOUT_PREVIEW_NAMES)
    const version = createHash('sha256')
      .update(
        JSON.stringify(
          (fixtures as Array<{ id: string; markdown: string }>).map((f) => [f.id, f.markdown])
        )
      )
      .digest('hex')
      .slice(0, 12)
    const cacheSlug = `__layout-preview__-${version}`
    const slides = rows
      .map((r) => ({ key: r.render_hash || r.content_hash || r.slide_id || '', layout: r.triggers?.layout ?? r.layout }))
      .filter((s) => s.key)
    const cacheDir = join(app.getPath('userData'), thumbCacheRoot(), cacheSlug)
    await renderThumbnails({ fullHtml: prepared.model.fullHtml as string, slides, cacheDir })

    // fixture id → its slide's render_hash (the cache key). Structural section/subsection dividers
    // render to `<id>-title`, so accept that fallback exactly like the Reference Deck builder.
    const keyByFixtureId: Record<string, string> = {}
    for (const r of rows) {
      const id = r.slide_id || ''
      const key = r.render_hash || r.content_hash || ''
      if (id && key) keyByFixtureId[id] = key
    }
    const out: Record<string, string> = {}
    for (const [layoutName, fixtureId] of Object.entries(buildMap)) {
      const key = keyByFixtureId[fixtureId] || keyByFixtureId[`${fixtureId}-title`]
      if (key) out[layoutName] = thumbUrl(cacheSlug, key, null)
    }
    layoutPreviewThumbsCache = out
    return out
  } catch (e) {
    console.error('[layout:preview-thumbnails]', e)
    return null
  }
})

// Icon vocabulary (ADR-0021 icon picker): the engine's 05-icons.mjs owns the Lucide + SVGL
// brand sets and the Tabler gap-fill tier, and renders glyphs deterministically. Cache the
// imported module so per-keystroke search and per-result svg() don't re-import it. Invalidated
// when getCompilerPath() changes.
type IconsModule = {
  legacyIconNames: () => string[]
  searchIcons: (q: string, n?: number) => Array<{ key: string; source: string }>
  iconSvg: (key: string) => string
  normalizeIconOverrideKey: (key: string) => string | null
  svglBrandMatch: (text: string, options?: { brandContext: boolean }) => string | null
}
let iconsModuleCache: { dir: string; mod: IconsModule } | null = null
async function loadIconsModule(): Promise<IconsModule | null> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  if (iconsModuleCache && iconsModuleCache.dir === compilerDir) return iconsModuleCache.mod
  const url = pathToFileURL(join(compilerDir, 'lib/05-icons.mjs')).href
  const mod = (await import(url)) as IconsModule
  iconsModuleCache = { dir: compilerDir, mod }
  return mod
}

ipcMain.handle('icons:legacy-names', async () => {
  const mod = await loadIconsModule()
  return mod?.legacyIconNames() ?? null
})

ipcMain.handle('icons:search', async (_event, query: string) => {
  try {
    const mod = await loadIconsModule()
    if (!mod) return []
    const hits = mod.searchIcons(query ?? '', 40) ?? []
    // Narrow source to the picker's union; the engine emits 'lucide' | 'svgl' | 'tabler' here —
    // the picker deliberately searches the WHOLE Tabler collection (an explicit user action),
    // even though the compiler's auto-match gate only ever reaches its mood-* family.
    return hits.map((h) => ({ key: h.key, source: h.source as 'lucide' | 'svgl' | 'tabler' }))
  } catch (e) {
    console.error('[icons:search]', e)
    return []
  }
})

ipcMain.handle('icons:brand-points', async (_event, points: unknown) => {
  if (!Array.isArray(points) || points.length > 150 || points.some(point => typeof point !== 'string' || point.length > 1024)) return false
  const mod = await loadIconsModule()
  return !!mod && points.some(point => {
    const authored = point.match(/\{\s*icon\s*=\s*(svgl:[a-z0-9_-]+)\s*\}/i)?.[1]
    return (authored && Boolean(mod.iconSvg(authored))) || Boolean(mod.svglBrandMatch(point, { brandContext: true }))
  })
})

ipcMain.handle('icons:svg', async (_event, key: string) => {
  try {
    const mod = await loadIconsModule()
    if (!mod) return null
    const svg = mod.iconSvg(key ?? '') || mod.iconSvg(mod.normalizeIconOverrideKey(key) ?? '')
    return svg || null
  } catch (e) {
    console.error('[icons:svg]', e)
    return null
  }
})

// The names of the vendored Lucide set, as keys (`lucide:name`), in the set's own order: what the
// Plain view's Command-I picker lists before a search is typed, and the set its verb accepts
// names from. Read from the file the compiler's 05-icons.mjs reads; the search stays icons:search.
let lucideNamesCache: { dir: string; names: string[] } | null = null
ipcMain.handle('icons:names', async () => {
  try {
    const compilerDir = getCompilerPath()
    if (lucideNamesCache && lucideNamesCache.dir === compilerDir) return lucideNamesCache.names
    const set = JSON.parse(await readFileAsync(join(compilerDir, '..', 'assets/icons/lucide.json'), 'utf8')) as Record<string, unknown>
    const names = Object.keys(set).filter((name) => /^[a-z0-9][a-z0-9-]*$/.test(name)).map((name) => `lucide:${name}`)
    lucideNamesCache = { dir: compilerDir, names }
    return names
  } catch (e) {
    console.error('[icons:names]', e)
    return []
  }
})

// Coalesce the compile, navigation preview and thumbnail requests for a revision.
interface PreparedTalk {
  slug: string
  model: { fullHtml?: unknown; [k: string]: unknown }
  rows: Array<{ [k: string]: unknown }> | null
  previewKey?: string
  editorDeck?: EncodedEditorDeck
  editor?: boolean
}
const preparedTalkCache = createPreparedTalkCache<PreparedTalk>({
  maxEntries: 1,
  maxBytes: 48 * 1024 * 1024,
  retainOversized: false,
  // Compile, preview and Grid hand off the same revision within one editor update.
  idleMs: 3_000,
  sizeOf: (entry) => !entry.editor ? Infinity : entry.editorDeck?.gzip.byteLength ??
    (typeof entry.model.fullHtml === 'string' ? entry.model.fullHtml.length * 2 : 0)
})

// Live, variant and share preparations are serialised by preparePass. Separate publishing workers
// use its counted withPrewarmYield scope without waiting in either queue. Every non-prewarm gate
// request and direct scope releases the prewarm's held talk synchronously. Queued work and direct
// scopes block prewarm starts, including a prewarm job queued before a direct compile began. This bounds prewarm overlap;
// it does not promise that other callers retain only one deck after their compile has settled.
// Residual: a scope does not queue. If it starts while a prewarm compile is already running in the worker, the scope's
// deck and the prewarm's incoming video-free deck are both in the main heap until wantedWhilePreparing drops the latter
// (thumbnail-prewarm.ts:365).
// A live compile: cached, on the gate's ordinary lane. A layout variant: uncached, on its background lane.
const routePreparation = createPreparationRoute(preparedTalkCache, preparePass)

// The live compile's own process (prepare-talk-off-thread.ts): a utility process with a heap of its own,
// started on the first compile, ended when idle. out/main/prepare-talk-worker.js is its own build entry
// (electron.vite.config.ts) and ships as a plain file (asar is off in package.json "build").
const prepareTalkOffThread = createPrepareTalkOffThread(join(__dirname, 'prepare-talk-worker.js'), forkCompileChild)
// Visible authoring work has its own short-lived utility process. An already running deck or
// design-tile preparation can take seconds and cannot yield partway through its compile.
const prepareAuthoringSlide = createPrepareTalkOffThread(join(__dirname, 'prepare-talk-worker.js'), forkCompileChild)
// This process handles one Doctor compile at a time. A stale scan can stop it without
// interrupting the live editor or the authoring previews.
const prepareDoctor = createPrepareTalkOffThread(join(__dirname, 'prepare-talk-worker.js'), forkCompileChild)
async function fingerprintDoctorCompile(outlinePath: string, text: string, signal?: AbortSignal): Promise<string | null> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  const reply = await buildInGate(preparePass, signal, () => prepareDoctor({
    compilerDir, outlinePath, text: resolvePooledRefs(text, outlinePath),
    slug: basename(outlinePath).replace('-outline.md', ''),
    options: { allowedAssetRoots: assetRootsFor(outlinePath) },
    doctorFingerprint: true
  }, signal))
  return reply.fingerprint ?? null
}

async function prepareTalk(
  outlinePath: string,
  content: string,
  defaults?: Record<string, unknown>,
  options?: Record<string, unknown>,
  /** 'variant' for a compile that is not the live deck (a layout variant): uncached, so it neither
   *  displaces the live deck's retained model nor stays retained itself, and on the preparation gate's
   *  background lane, so the live deck's compile never waits behind it (createPreparationRoute).
   *  'prewarm' is the same uncached priority, but must not trigger its own release hook. */
  lane: PreparationLane = 'live',
  /** The editor's live-preview compile only (talk:compile): owner window + talk path. A newer request
   *  with the same key drops this one if it is still queued (single-flight.ts). Nothing else passes it. */
  supersedeKey?: string,
  settings?: { preview?: false; editor?: boolean; allowedAssetRoots?: string[] }
): Promise<PreparedTalk | null> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  await statAsync(outlinePath) // still refuse a missing outline before serving a cached compile
  const slug = basename(outlinePath).replace('-outline.md', '')
  const resolved = resolvePooledRefs(content, outlinePath)
  const editor = settings?.editor === true || lane === 'prewarm'
  // The allowed media folders are part of what was compiled, so they are part of the cache group.
  const compileOptions = { ...(options ?? {}), allowedAssetRoots: settings?.allowedAssetRoots ?? assetRootsFor(outlinePath) }
  const group = preparedTalkGroup(outlinePath, defaults, compileOptions) + (editor ? '\0editor' : '')
  const key = group + '\0' + createHash('sha256').update(resolved).digest('hex')
  const load = async (gated: <R>(task: () => Promise<R>) => Promise<R>): Promise<PreparedTalk> => {
    if (process.env.TW_REC_TEST === '1') {
      const testGlobal = globalThis as typeof globalThis & { __twPrepareCount?: number }
      testGlobal.__twPrepareCount = (testGlobal.__twPrepareCount ?? 0) + 1
    }
    return gated(async () => {
      const { model, rows, previewKey, editorDeck } = await prepareTalkOffThread({
        compilerDir, outlinePath, text: resolved, slug, defaults, options: compileOptions, editor
      })
      return { slug, model, rows, previewKey, editorDeck, editor }
    })
  }
  return routePreparation(lane, key, group, load, supersedeKey)
}

// The background thumbnail lane decides things on its own — defer, skip, evict — and the packaged
// app has no console to say so in. Everything it does goes to {userData}/tw-thumbnails.log as well
// as stdout, so the next blank-card report can be read instead of inferred (2026-09-15).
let thumbnailLogFile: ((message: string) => void) | null = null
function logThumbnails(message: string): void {
  try { console.log(`[thumbnails] ${message}`) } catch { /* EPIPE-guarded above */ }
  try {
    if (!thumbnailLogFile) {
      thumbnailLogFile = createAppendLog(join(app.getPath('userData'), 'tw-thumbnails.log'))
    }
    thumbnailLogFile(`[thumbnails] ${message}`)
  } catch { /* logging must never take the app down */ }
}

/** The compiler's video-free thumbnail media contract, loaded from the live compiler directory. */
async function browserThumbnailMediaOptions(): Promise<Record<string, unknown> | undefined> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return undefined
  try {
    const { THUMBNAIL_MEDIA_OPTIONS } = await import(
      pathToFileURL(join(compilerDir, 'lib/08-source-adapters.mjs')).href
    )
    return THUMBNAIL_MEDIA_OPTIONS as Record<string, unknown> | undefined
  } catch (e) {
    console.error('[thumbnails] could not load the thumbnail media contract', e)
    return undefined
  }
}

async function pathwaySnapshot(outlinePath: string, content: string) {
  const vaultRoot = vaultRootFor(outlinePath)
  if (!vaultRoot) throw new Error('Choose a Vault before managing pathways.')
  const prepared = await prepareTalk(outlinePath, content)
  if (!prepared?.rows) throw new Error('The outline could not be compiled.')
  const manifest = readPathwayManifest(vaultRoot, prepared.slug)
  const slides = prepared.rows as PathwaySlideRow[]
  return { slides, pathways: resolvePathways(manifest.pathways, slides), manifest }
}

/** A Pathways reply for a failure: its words, and the manifest to reveal when it holds a Git conflict. */
function pathwayFailure(error: unknown): { error: string; conflictFile?: string } {
  return { error: error instanceof Error ? error.message : String(error), ...(isGitConflictError(error) ? { conflictFile: error.file } : {}) }
}

ipcMain.handle('pathways:read', async (_event, outlinePath: string, content: string) => {
  try {
    const { slides, pathways } = await pathwaySnapshot(outlinePath, content)
    return { slides, pathways }
  } catch (error) {
    return pathwayFailure(error)
  }
})

// Shared by every window: the whole compile/read/write runs once at a time per manifest.
const pathwayMutationQueue = new Map<string, Promise<unknown>>()

async function mutatePathways(
  outlinePath: string,
  content: string,
  mutation: (text: string) => string
) {
  const root = vaultRootFor(outlinePath)
  if (!root) throw new Error('Choose a Vault before managing pathways.')
  const path = resolvePath(pathwayManifestPath(root, basename(outlinePath).replace('-outline.md', '')))
  // Wait through a previous rejection without changing what that operation reports to its caller.
  const operation = trackWrite('pathways', (pathwayMutationQueue.get(path) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const before = await pathwaySnapshot(outlinePath, content)
    const text = mutation(before.manifest.text)
    writePathwayManifest(before.manifest.path, text)
    const vaultRoot = vaultRootFor(outlinePath) as string
    const talkSlug = basename(dirname(before.manifest.path))
    invalidatePathwaySummary(vaultRoot, talkSlug)
    notifyPathwaysChanged(outlinePath)
    notifyTalkMetaUpdated()
    const pathways = resolvePathways(readPathwayManifest(
      vaultRoot,
      talkSlug
    ).pathways, before.slides)
    return { slides: before.slides, pathways }
  }))
  pathwayMutationQueue.set(path, operation)
  try { return await operation }
  finally { if (pathwayMutationQueue.get(path) === operation) pathwayMutationQueue.delete(path) }
}

ipcMain.handle('pathways:create', async (_event, outlinePath: string, content: string, name: string, note?: string) => {
  try {
    const id = 'path-' + randomBytes(6).toString('hex')
    return await mutatePathways(outlinePath, content, (text) => createPathwayInManifest(text, {
      id,
      name: String(name || '').trim(),
      ...(String(note || '').trim() ? { note: String(note).trim() } : {}),
      slideIds: []
    }))
  } catch (error) {
    return pathwayFailure(error)
  }
})

ipcMain.handle('pathways:rename', async (_event, outlinePath: string, content: string, id: string, name: string) => {
  try {
    return await mutatePathways(outlinePath, content, (text) => renamePathwayInManifest(text, String(id), String(name)))
  } catch (error) {
    return pathwayFailure(error)
  }
})

ipcMain.handle('pathways:delete', async (_event, outlinePath: string, content: string, id: string) => {
  try {
    return await mutatePathways(outlinePath, content, (text) => deletePathwayInManifest(text, String(id)))
  } catch (error) {
    return pathwayFailure(error)
  }
})

ipcMain.handle('pathways:set-slide-ids', async (_event, outlinePath: string, content: string, id: string, slideIds: string[]) => {
  try {
    return await mutatePathways(outlinePath, content, (text) =>
      setPathwaySlideIdsInManifest(text, String(id), Array.isArray(slideIds) ? slideIds.map(String) : [])
    )
  } catch (error) {
    return pathwayFailure(error)
  }
})

type SlidePreviewRequest = `${SlidePreviewSurface}:${'deck' | 'slide'}`
const slidePreviewRequests = new Map<number, Map<SlidePreviewRequest, AbortController>>()

function abortSlidePreviews(owner: number): void {
  const previews = slidePreviewRequests.get(owner)
  slidePreviewRequests.delete(owner)
  for (const controller of previews?.values() ?? []) controller.abort()
}

async function previewDocument(outlinePath: string, content: string, fullHtml: string, signal: AbortSignal): Promise<{ id: string }> {
  const { key: id, html } = await prepareTalkOffThread.markPreview({ outlinePath, content, fullHtml }, embedPreviewArtwork, signal)
  signal.throwIfAborted()
  slidePreviewStore.set(id, html)
  return { id }
}

/** The thumbnails' document id: the first 16 hex digits of sha256(markSlidePreviewHtml(html)). A
 *  compile from prepareTalk carries that digest already (`previewKey`, from its worker thread), which
 *  saves the main process a whole-deck regex pass and hash. */
function thumbnailDocumentId(html: string, previewKey?: string): string {
  if (previewKey) return previewKey.slice(0, 16)
  return createHash('sha256').update(markSlidePreviewHtml(html)).digest('hex').slice(0, 16)
}



// ADR-0032 §6: design cards show the author's own slide. The focused compiler
// keeps the outline's palette and section context while building only that slide.
// Contextual trials keep the selected section of the compiled runtime in the worker.
const variantMedia = memoiseUntilFailure(browserThumbnailMediaOptions)
const renderVariantThumbnail = createVariantThumbnailRenderer({
  prepareTalk: async (outlinePath, content, target) => {
    const compilerDir = getCompilerPath()
    const media = await variantMedia()
    if (!compilerDir) return null
    const slug = basename(outlinePath).replace('-outline.md', '')
    const focused = await prepareAuthoringSlide({
      compilerDir, outlinePath, slug, text: resolvePooledRefs(content, outlinePath),
      options: { ...media, allowedAssetRoots: assetRootsFor(outlinePath) },
      authoringSlide: { slideId: target.slideId, headingLine: target.headingLine, thumbnail: true, contextual: true, illustration: target.illustration }
    }).catch(() => null)
    return focused?.rows?.length ? focused : null
  },
  render: (opts) => renderThumbnails({ ...opts, cacheDir: '', background: true, memoryOnly: true }),
  documentId: (html, previewKey) => thumbnailDocumentId(html, previewKey),
  fitEnvironmentFingerprint: outlinePath => fitEnvironmentFingerprint(assetRootsFor(outlinePath)),
  inputsFingerprint: (outlinePath, content) => {
    return mediaFingerprint(outlinePath, resolvePooledRefs(content, outlinePath))
  }
})
// Fonts can change outside the standard install folders while the app is away.
app.on('browser-window-focus', () => renderVariantThumbnail.forgetFitRefusals())
ipcMain.handle('layout:variant-thumbnail', createVariantThumbnailHandler(outlineRefused, renderVariantThumbnail))
ipcMain.on('layout:release-variant-batch', (event, batchId: unknown) => {
  const scope = variantThumbnailBatchScope(event.sender.id, batchId)
  if (scope) renderVariantThumbnail.releaseBatch(scope)
})
// Ticket 10: pictures of one compared version of a conflict (Mine or the other). Compiled like a layout
// variant: on the 'variant' lane (uncached, background), so the live deck's model is neither
// displaced nor made to wait, under the variant media contract. Keyed by slide id for the screen.
ipcMain.handle('conflict:pictures', async (_event, token: unknown, side: unknown) => {
  const version = conflictCompare.versionText(String(token ?? ''), side === 'theirs' ? 'theirs' : 'mine')
  if (!version || outlineRefused(version.outlinePath)) return {}
  try {
    const prepared = await prepareTalk(version.outlinePath, version.text, undefined, await variantMedia(), 'variant')
    if (!prepared) return {}
    const rows = (prepared.rows ?? []) as Array<{ slide_id?: string; render_hash?: string; content_hash?: string; thumbnail_hash?: string; layout?: string; triggers?: Record<string, string> }>
    const fullHtml = prepared.model.fullHtml as string
    const slides = thumbnailSlides(rows, thumbnailDocumentId(fullHtml, prepared.previewKey))
    const rendered = await renderThumbnails({ fullHtml, deckKey: prepared.previewKey, slides, cacheDir: talkThumbCacheDir(version.outlinePath, prepared.slug), requestKey: `conflict:${_event.sender.id}:${side === 'theirs' ? 'theirs' : 'mine'}` })
    const vaultId = vaultIdOf(version.outlinePath)
    const out: Record<string, string> = {}
    for (const row of rows) {
      const key = row.render_hash || row.content_hash || row.slide_id || ''
      if (row.slide_id && key && rendered[key]) out[row.slide_id] = thumbUrl(prepared.slug, basename(rendered[key], '.png'), vaultId)
    }
    return out
  } catch (e) {
    console.error('[conflict:pictures]', e)
    return {}
  }
})

// The editor's independent slides share the deck compiler and have their own preview document.
// Other surfaces and slides that need the deck runtime use the full deck and its hash navigation.
ipcMain.on('slide:cancel-focused-preview', (event, surface: unknown) => {
  if (surface === 'workspace' || surface === 'detail') {
    slidePreviewRequests.get(event.sender.id)?.get(`${surface}:slide`)?.abort()
  }
})
ipcMain.handle('slide:render-preview', async (_event, outlinePath: string, outlineContent: string, surface?: unknown, target?: unknown) => {
  const owner = _event.sender.id
  // Slide view and the inspector can both be visible. A newer request replaces
  // the previous one from its own surface.
  const scope = SLIDE_PREVIEW_SURFACES.find(candidate => candidate === surface) ?? 'detail'
  // The full navigation document can finish while this revision's selected slide renders.
  const requestKey: SlidePreviewRequest = `${scope}:${target == null ? 'deck' : 'slide'}`
  const requests = slidePreviewRequests.get(owner) ?? new Map()
  slidePreviewRequests.set(owner, requests)
  requests.get(requestKey)?.abort()
  const controller = new AbortController()
  requests.set(requestKey, controller)
  try {
    if (target != null) {
      if ((scope !== 'workspace' && scope !== 'detail') || typeof target !== 'object' || outlineRefused(outlinePath)) return null
      const { slideId, headingLine, fallbackToDeck } = target as { slideId?: unknown; headingLine?: unknown; fallbackToDeck?: unknown }
      const compilerDir = getCompilerPath()
      if (compilerDir && typeof slideId === 'string' && slideId) {
        const focused = await prepareAuthoringSlide({
          compilerDir, outlinePath, text: resolvePooledRefs(outlineContent, outlinePath),
          slug: basename(outlinePath).replace('-outline.md', ''),
          options: { allowedAssetRoots: assetRootsFor(outlinePath) },
          authoringSlide: { slideId, contextual: fallbackToDeck === true, ...(typeof headingLine === 'number' && Number.isSafeInteger(headingLine) && headingLine > 0 ? { headingLine } : {}) }
        }, controller.signal).catch(() => null)
        if (controller.signal.aborted) return null
        if (typeof focused?.model.slideId !== 'string') return null
        if (focused.editorDeck) {
          authoringPreviewStore.set(focused.editorDeck.key, focused.editorDeck)
          return slidePreviewUrl(focused.editorDeck.key, focused.model.slideId)
        }
        if (typeof focused.model.fullHtml === 'string') {
          if (focused.previewKey) {
            authoringPreviewStore.set(focused.previewKey, focused.model.fullHtml)
            return slidePreviewUrl(focused.previewKey, focused.model.slideId)
          }
          const marked = await prepareAuthoringSlide.markPreview({
            outlinePath, content: outlineContent, fullHtml: focused.model.fullHtml
          }, embedPreviewArtwork, controller.signal)
          controller.signal.throwIfAborted()
          authoringPreviewStore.set(marked.key, marked.html)
          return slidePreviewUrl(marked.key, focused.model.slideId)
        }
      }
      return null
    }
    const prepared = await prepareTalk(outlinePath, outlineContent, undefined, undefined, 'live', undefined, { editor: true })
    const fullHtml = prepared?.model.fullHtml
    if (controller.signal.aborted) return null
    if (prepared?.editorDeck) {
      const id = prepared.editorDeck.key.slice(0, 24)
      slidePreviewStore.set(id, prepared.editorDeck)
      return slidePreviewUrl(id)
    }
    if (typeof fullHtml !== 'string') return null
    return slidePreviewUrl((await previewDocument(outlinePath, outlineContent, fullHtml, controller.signal)).id)
  } catch (e) {
    if (!controller.signal.aborted) console.error('[slide:render-preview]', e)
    return null
  } finally {
    if (requests.get(requestKey) === controller) requests.delete(requestKey)
    if (!requests.size && slidePreviewRequests.get(owner) === requests) slidePreviewRequests.delete(owner)
  }
})

// ── Embed preflight ("Check embeds") ─────────────────────────────────────────
// Reports, per embed, whether it will actually DISPLAY when presenting — catching
// embedding-disabled YouTube videos (the "Video unavailable" case), private/deleted
// videos, and sites that refuse framing. See docs/superpowers/specs/2026-06-30-embed-preflight.
type EmbedStatusKind = 'youtube' | 'vimeo' | 'site'
type EmbedStatusState =
  | 'ok' | 'embedding-disabled' | 'not-found' | 'refuses-framing' | 'unreachable' | 'unknown'
interface EmbedStatus {
  slideId: string
  title: string
  url: string
  kind: EmbedStatusKind
  status: EmbedStatusState
  detail: string
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

// Every embed compiles to `<iframe data-src="URL" …>` inside its slide `<section data-id…>`.
// Local inlined pages carry their document in `data-embed-doc` (no data-src) and always work, so they are skipped here —
// this preflight is only about embeds that load over the network.
function extractDeckEmbeds(html: string): Array<{ slideId: string; title: string; url: string; isVideo: boolean }> {
  const out: Array<{ slideId: string; title: string; url: string; isVideo: boolean }> = []
  const sectionRe = /<section class="slide"([^>]*)>([\s\S]*?)<\/section>/g
  let m: RegExpExecArray | null
  while ((m = sectionRe.exec(html))) {
    const attrs = m[1]
    const slideId = (attrs.match(/data-id="([^"]*)"/) || [])[1] || ''
    const title = decodeHtmlEntities((attrs.match(/data-nav-title="([^"]*)"/) || [])[1] || slideId)
    const iframeRe = /<iframe\b([^>]*)>/g
    let f: RegExpExecArray | null
    while ((f = iframeRe.exec(m[2]))) {
      const src = (f[1].match(/data-src="([^"]*)"/) || [])[1]
      if (!src || !/^https?:/i.test(decodeHtmlEntities(src))) continue
      out.push({ slideId, title, url: decodeHtmlEntities(src), isVideo: /\bdata-embed-video\b/.test(f[1]) })
    }
  }
  return out
}

function classifyEmbed(url: string): EmbedStatusKind {
  if (/(?:^|\.)youtube(?:-nocookie)?\.com|youtu\.be/i.test(url)) return 'youtube'
  if (/(?:^|\.)vimeo\.com/i.test(url)) return 'vimeo'
  return 'site'
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function checkEmbedUrl(
  url: string,
  parseVideoEmbed: (s: string) => { id: string } | null
): Promise<{ status: EmbedStatusState; detail: string; kind: EmbedStatusKind }> {
  const kind = classifyEmbed(url)
  try {
    if (kind === 'youtube') {
      const v = parseVideoEmbed(url)
      const watch = v ? `https://www.youtube.com/watch?v=${v.id}` : url
      const res = await fetchWithTimeout(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`, {}, 6000)
      if (res.ok) return { kind, status: 'ok', detail: 'Embeddable' }
      if (res.status === 401) return { kind, status: 'embedding-disabled', detail: 'Embedding disabled or video is private' }
      // YouTube oEmbed answers 404 for a deleted video and 400 for an unknown/invalid id — both
      // mean the embed will show "Video unavailable".
      if (res.status === 404 || res.status === 400) return { kind, status: 'not-found', detail: 'Video not found, deleted, or unavailable' }
      return { kind, status: 'unknown', detail: `YouTube oEmbed returned HTTP ${res.status}` }
    }
    if (kind === 'vimeo') {
      const res = await fetchWithTimeout(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`, {}, 6000)
      if (res.ok) return { kind, status: 'ok', detail: 'Embeddable' }
      if (res.status === 403) return { kind, status: 'embedding-disabled', detail: 'Embedding restricted by the owner' }
      if (res.status === 404) return { kind, status: 'not-found', detail: 'Video not found' }
      return { kind, status: 'unknown', detail: `Vimeo oEmbed returned HTTP ${res.status}` }
    }
    // Arbitrary site: predict framing from X-Frame-Options and CSP frame-ancestors.
    const res = await fetchWithTimeout(url, { method: 'GET', redirect: 'follow' }, 6000)
    const xfo = (res.headers.get('x-frame-options') || '').toLowerCase()
    const csp = (res.headers.get('content-security-policy') || '').toLowerCase()
    const frameAncestors = (csp.match(/frame-ancestors([^;]*)/) || [])[1]?.trim() || ''
    // A frame-ancestors directive that does NOT include a wildcard will refuse our (file://-ish,
    // never-allowlisted) presentation origin. X-Frame-Options DENY/SAMEORIGIN refuses outright.
    const xfoRefuses = xfo.includes('deny') || xfo.includes('sameorigin')
    // A frame-ancestors directive with no wildcard (incl. 'none' or a specific host allowlist like
    // Canvas's) will not include our presentation origin, so framing is refused.
    const cspRefuses = frameAncestors !== '' && !frameAncestors.includes('*')
    if (xfoRefuses) return { kind, status: 'refuses-framing', detail: `X-Frame-Options: ${xfo}` }
    if (cspRefuses) return { kind, status: 'refuses-framing', detail: `CSP frame-ancestors ${frameAncestors}` }
    return { kind, status: 'ok', detail: 'Frames OK (no blocking header)' }
  } catch (e) {
    const aborted = (e as { name?: string })?.name === 'AbortError'
    return { kind, status: 'unreachable', detail: aborted ? 'Timed out' : 'Unreachable' }
  }
}



// ── Cross-talk search (cached index, ADR-0019) ───────────────────────────────
// Recompiling every talk per keystroke is wasteful. Cache compiled projection rows
// per outline keyed by mtimeMs; reuse unless the file changed since last compile.
// `compilerTag` = the compiler namespace (thumbCacheRoot()) the rows' render_hash values were
// built with; rows from another compiler address thumbnails no build will write (see
// search-index-freshness.ts). Absent on entries persisted before 2026-09-15 → stale.
type SearchCacheEntry = { mtimeMs: number; compilerTag?: string; rows: ProjectionRowMain[]; talkTitle: string; meta?: string; deckPictures?: DeckPictures }

// Lowercased frontmatter keywords (title/subtitle/event/author/license/…) for the search's metadata
// filter. A single haystack string — the filter is a substring match over it.
function parseTalkMeta(content: string): string {
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!fm) return ''
  const fields = new Set(['title', 'subtitle', 'event', 'author', 'license', 'license-note', 'cta', 'thanks', 'handout_url'])
  const out: string[] = []
  for (const line of fm[1].split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.+)$/)
    if (m && fields.has(m[1])) out.push(m[2].replace(/^["']|["']$/g, ''))
  }
  return out.join(' ').toLowerCase()
}
interface ProjectionRowMain {
  widget_titles?: string[]
  slide_id?: string
  nav_title?: string
  title?: string
  text_excerpt?: string
  section?: string
  source_markdown?: string
  content_hash?: string
  /** Curated slide tags (ADR-0037) — parsed from the Trigger line's `tags=` token by the
   *  compiler's projections; [] when untagged, absent only on pre-tags cached rows. */
  tags?: string[]
  [k: string]: unknown
}
// The search index, counting the times it dropped entries (`resets`: delete and clear). Part of the
// Slide Browser's freshness stamp (search-index-stamp.ts); an entry rebuilt for a changed outline is
// already told by the outline's mtime there.
class ResetCountingMap<K, V> extends Map<K, V> {
  resets = 0
  delete(key: K): boolean { const had = super.delete(key); if (had) this.resets += 1; return had }
  clear(): void { if (this.size > 0) this.resets += 1; super.clear() }
}
const searchCache = new ResetCountingMap<string, SearchCacheEntry & { slug: string }>()
// Outlines the warm pass could not compile (talk search treats them as read, with no slide text).
const slideTextUnreadable = new Set<string>()

// Persist the compiled index to disk so search is fast on a cold app start, not just
// within one session. Keyed by outlinePath; each entry carries the mtimeMs it was built
// at, so stale entries are recompiled lazily by ensureTalkRows.
function searchIndexFile(): string {
  return join(app.getPath('userData'), 'search-index.json')
}
async function loadSearchIndexFromDisk(): Promise<void> {
  // Read the vault list first: a migration it runs (and the change it emits) happens before the
  // entries load, never after, so it cannot clear them.
  const primaryRoot = currentVaultRoot() ?? null
  try {
    const raw = await readFileAsync(searchIndexFile(), 'utf8')
    searchIndexPersistence.loaded(raw)
    const obj = JSON.parse(raw) as Record<string, SearchCacheEntry & { slug: string }>
    for (const [k, v] of Object.entries(obj)) {
      if (v && Array.isArray(v.rows)) searchCache.set(k, v)
    }
    console.log('[search] loaded ' + searchCache.size + ' talks from disk index')
  } catch { /* no index yet */ }
  // The vault the loaded entries were warmed for; a later change of first open vault clears them.
  lastPrimaryRoot = primaryRoot
}
const searchIndexPersistence = createSearchIndexPersistence(searchIndexFile, () => searchCache, {
  onError: (error) => console.error('[search] persist failed', error)
})
quitSequence.add({ name: 'Save search index', stage: 'before-quit', timeoutMs: 750, run: searchIndexPersistence.flush })
let searchMetaTimer: ReturnType<typeof setTimeout> | undefined
function persistSearchIndexSoon(): void {
  searchIndexPersistence.schedule()
  // Talk counts should refresh promptly, independently of the index's disk write.
  clearTimeout(searchMetaTimer)
  searchMetaTimer = setTimeout(notifyTalkMetaUpdated, 500)
}

const prepareSearchRows = createSearchRowsPreparation<ProjectionRowMain>()

// Compile (or reuse cached) projection rows for one talk. Shared by the live handler and
// the background warmer so they never diverge.
async function ensureTalkRows(talk: TalkInfo, vaultRoot: string): Promise<ProjectionRowMain[] | null> {
  const stat = await statAsync(talk.outlinePath).catch(() => null)
  if (!stat) return null
  const entry = searchCache.get(talk.outlinePath)
  const compilerTag = thumbCacheRoot()
  // Fresh = same outline mtime AND same compiler (render_hash is a compiled-model hash; a new
  // compiler renames every changed slide's thumbnail) AND rows carry `tags`.
  if (entry && isSearchIndexEntryFresh(entry, stat.mtimeMs, compilerTag)) {
    // Backfill meta for entries loaded from an older on-disk index (cheap; frontmatter only).
    if (entry.meta === undefined || entry.deckPictures === undefined) {
      let content = ''
      try { content = await readFileAsync(talk.outlinePath, 'utf8') } catch { /* unreadable: empty */ }
      if (entry.meta === undefined) entry.meta = parseTalkMeta(content)
      if (entry.deckPictures === undefined) entry.deckPictures = deckPicturesOf(content)
    }
    return entry.rows
  }
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  // projectionsOnly: search rows are pure TEXT — never inline this talk's media (video/image Buffers).
  // The compile runs in the live compile's own process, waiting its turn on the gate's background
  // lane (behind live compiles and any direct compile scope), and only its rows come back
  // (search-rows-off-process.ts): no deck reaches the main process. Rows are returned only when the
  // outline, compiler and index did not move while they were made (one retry on the current source);
  // otherwise this throws StaleSearchRowsError and the talk has no rows until the next look.
  const outcome = await prepareSearchRows(`${vaultRoot}\0${talk.outlinePath}`, {
    stamp: async () => {
      const mtimeMs = await statAsync(talk.outlinePath).then(current => current.mtimeMs, () => null)
      return {
        vaultOpen: availableVaults().some((vault) => vault.root === vaultRoot),
        revision: `${mtimeMs}|${thumbCacheRoot()}|${searchCache.resets}`
      }
    },
    read: async () => {
      const { mtimeMs } = await statAsync(talk.outlinePath)
      const content = await readFileAsync(talk.outlinePath, 'utf8')
      return { mtimeMs, compilerTag: thumbCacheRoot(), content, resolved: resolveImageRefs(content, vaultRoot, talk.outlinePath) }
    },
    fingerprint: ({ resolved }) => createHash('sha256').update(resolved).digest('hex'),
    compile: (source) => preparePass.background(() => prepareTalkOffThread({
      compilerDir, outlinePath: talk.outlinePath, text: source.resolved, slug: talk.slug, rowsOnly: true,
      options: { projectionsOnly: true, allowedAssetRoots: assetRootsFor(talk.outlinePath) }
    }), { yieldToForeground: true }).then((answer) => answer.rows as ProjectionRowMain[] | null)
  })
  if (outcome.stale) throw new StaleSearchRowsError(talk.outlinePath)
  if (!outcome.rows) return null
  const { rows, source: { mtimeMs, compilerTag: builtWith, content } } = outcome
  if (searchCache.get(talk.outlinePath)?.rows === rows) return rows
  searchCache.set(talk.outlinePath, { mtimeMs, compilerTag: builtWith, rows, talkTitle: talk.title, slug: talk.slug, meta: parseTalkMeta(content), deckPictures: deckPicturesOf(content) })
  persistSearchIndexSoon()
  // New or changed pictures this rebuild brought in: read their text in the background.
  queueTalkImages(talk.outlinePath, vaultRoot, rows, content)
  return rows
}

// Build/refresh the whole index in the background. Runs at startup and after vault change
// so the first ⌘K is instant (warm cache ~10ms) instead of recompiling 13 talks (~5s).
let warming = false
async function warmSearchIndex(): Promise<void> {
  if (warming) return
  // An unavailable vault is not indexed (invariant 5): know which folders answer before scanning.
  await checkVaultAvailability().catch(() => false)
  if (warming) return
  const vaultRoot = currentVaultRoot()
  const compilerDir = getCompilerPath()
  if (!vaultRoot || !compilerDir) return
  warming = true
  try {
    // Every open vault's talks (the Talks panel shows slide counts and Recent across all of them).
    const roots = [vaultRoot, ...availableVaults().filter((v) => v.root !== vaultRoot).map((v) => v.root)]
    for (const root of roots) for (const talk of findTalks(root)) {
      // A talk the compiler cannot read counts as read (no slide text) for talk search, so its
      // "Reading slide text" line ends and searches stop restarting this pass for it.
      try {
        const rows = await ensureTalkRows(talk, root)
        if (rows) slideTextUnreadable.delete(talk.outlinePath)
        else slideTextUnreadable.add(talk.outlinePath)
      } catch (error) {
        // An outline that kept changing while its rows were made is not unreadable: the next look tries again.
        if (!(error instanceof StaleSearchRowsError)) slideTextUnreadable.add(talk.outlinePath)
      }
    }
    console.log('[search] index warmed: ' + searchCache.size + ' talks')
    thumbnailPrewarm.nudge() // new or changed talks: the prewarm looks again
  } catch (e) {
    console.error('[search] warm failed', e)
  } finally {
    warming = false
  }
}

// ── Thumbnail prewarm (thumbnail-prewarm.ts says why it is shaped as it is) ─────────────────────
// Renders, in the background, the pictures the Slide Browser will ask for: every talk of every open
// vault, open-in-an-editor first, then most recently edited. The talk list and its picture keys come
// from the search index (no compile); a talk is compiled only when a picture is missing, video-free and
// uncached (the explicit 'prewarm' lane, behind every live compile), and its model is
// dropped as soon as its pictures are written. Renders take the lowest place in the render queue.
const PREWARM_RENDER_KEY = 'prewarm'
function thumbnailDocumentOf(prepared: PreparedTalk): ThumbnailDocument | null {
  if (prepared.editorDeck) return { editorDeck: prepared.editorDeck }
  const { fullHtml } = prepared.model
  return typeof fullHtml === 'string' ? { fullHtml } : null
}

type PrewarmDeckHeld = { document: ThumbnailDocument | null; cacheDir: string }
const prewarmDecks = new WeakMap<object, PrewarmDeckHeld>()
const thumbnailPrewarm = createThumbnailPrewarm({
  listTalks: () => {
    const compilerTag = thumbCacheRoot()
    const open = new Set([...editorWindows.values()].map((entry) => entry.outlinePath).filter((p): p is string => Boolean(p)))
    const talks: PrewarmTalk[] = []
    for (const vault of availableVaults()) for (const talk of findTalks(vault.root)) {
      const entry = searchCache.get(talk.outlinePath)
      let mtimeMs = 0
      try { mtimeMs = statSync(talk.outlinePath).mtimeMs } catch { continue }
      // Only rows built from this outline by this compiler name the pictures the Browser asks for.
      if (!entry || !isSearchIndexEntryFresh(entry, mtimeMs, compilerTag)) continue
      const keys = entry.rows
        .map((row) => { const r = row as { render_hash?: string; content_hash?: string }; return r.render_hash || r.content_hash || '' })
        .filter(Boolean)
      if (keys.length) talks.push({ outlinePath: talk.outlinePath, slug: talk.slug, editedMs: mtimeMs, open: open.has(talk.outlinePath), keys })
    }
    return talks
  },
  missing: (talk, keys) => {
    const held = thumbKeysIn(talkThumbCacheDir(talk.outlinePath, talk.slug))
    return keys.filter((key) => !held.has(key))
  },
  prepare: async (talk) => {
    if (outlineRefused(talk.outlinePath)) return null
    const mediaOptions = await browserThumbnailMediaOptions()
    if (!mediaOptions) return null // never the standing defaults: inlining every video is the crash
    const content = await readFileAsync(talk.outlinePath, 'utf8')
    const prepared = await prepareTalk(talk.outlinePath, content, undefined, mediaOptions, 'prewarm')
    if (!prepared) return null
    const document = thumbnailDocumentOf(prepared)
    if (!document) return null
    const documentId = thumbnailDocumentId(document.fullHtml ?? '', prepared.previewKey)
    const slides = thumbnailSlides((prepared.rows ?? []) as Parameters<typeof thumbnailSlides>[0], documentId)
    const held: PrewarmDeckHeld = { document, cacheDir: talkThumbCacheDir(talk.outlinePath, prepared.slug) }
    const deck = { slides, release: () => { held.document = null } }
    prewarmDecks.set(deck, held)
    return deck
  },
  render: async (_talk, deck, slides, paceMs, shouldYield) => {
    const held = prewarmDecks.get(deck)
    if (!held?.document) return { interrupted: false }
    const { interrupted } = await renderThumbnailsIdle({
      ...held.document, slides, cacheDir: held.cacheDir, requestKey: PREWARM_RENDER_KEY, paceMs, shouldYield
    })
    return { interrupted }
  },
  talkAlive: (talk) => existsSync(talk.outlinePath) && availableVaults().some((vault) => {
    const rel = relativePath(vault.root, talk.outlinePath)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  }),
  recycleRenderer: () => recycleRenderWindow(),
  cancelRender: () => cancelThumbnailRender(PREWARM_RENDER_KEY),
  memory: () => {
    const usage = process.memoryUsage()
    const rendererPid = renderWindowProcessId()
    let appBytes = 0
    let rendererBytes: number | null = null
    try {
      for (const metric of app.getAppMetrics()) {
        const bytes = (metric.memory?.workingSetSize ?? 0) * 1024
        appBytes += bytes
        if (rendererPid != null && metric.pid === rendererPid) rendererBytes = bytes
      }
    } catch { appBytes = usage.rss }
    return { mainHeapBytes: usage.heapUsed, mainRssBytes: usage.rss, rendererBytes, appBytes, loadPerCpu: loadavg()[0] / Math.max(1, cpus().length) }
  },
  presenting: () => presentWindows.size > 0 || (liveSessions?.liveRuns().length ?? 0) > 0,
  // Let typing finish before prewarming another talk, including during live-preview debounce.
  foregroundBusy: () => !helperWindowsAllowed() || thumbnailForeground().busy || preparePass.foregroundBusy() || warming ||
    [...editorWindows.keys()].some(owner => pressLedger.pressedRecently(owner, 2000)),
  lastForegroundAt: () => thumbnailForeground().lastAt,
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise<void>((resolve) => {
    if (signal.aborted) { resolve(); return }
    const timer = setTimeout(done, ms)
    function done(): void { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    signal.addEventListener('abort', done, { once: true })
  }),
  log: (message) => logThumbnails(message),
  limits: {
    // Half the machine at most, and never past 8 GB, for the whole app before the prewarm waits.
    appPauseBytes: Math.min(8192 * 1024 * 1024, Math.floor(totalmem() * 0.5)),
    hardAppBytes: Math.min(10240 * 1024 * 1024, Math.floor(totalmem() * 0.6)),
    ...(E2E && process.env.TW_E2E_PREWARM_DELAY_MS ? { startDelayMs: Number(process.env.TW_E2E_PREWARM_DELAY_MS) } : {}),
    ...(E2E && process.env.TW_E2E_PREWARM_QUIET_MS ? { quietMs: Number(process.env.TW_E2E_PREWARM_QUIET_MS) } : {}),
    ...(E2E && process.env.TW_E2E_PREWARM_MAX_LOAD ? { loadPerCpuPause: Number(process.env.TW_E2E_PREWARM_MAX_LOAD) } : {})
  }
})
setPreparationReleaseHook(() => thumbnailPrewarm.releaseNow())
// Test runs leave the prewarm off (it would render behind every other e2e spec) unless asked for;
// a harness that asks reads its state from the main process.
const PREWARM_ENABLED = !E2E || process.env.TW_E2E_PREWARM === '1'
if (E2E && PREWARM_ENABLED) (globalThis as typeof globalThis & { __twPrewarm?: typeof thumbnailPrewarm }).__twPrewarm = thumbnailPrewarm

// Pre-generate per-slide thumbnails for changed/new talks (ADR-0019: cross-Talk search is "backed
// by pre-generated thumbnails"). A persisted outline-content ledger prevents the expensive
// background compiler pass from running for an unchanged talk whose cache directory still exists.
// Stagger changed talks so the live editor can prepare its current deck between passes.
let prerendering = false
async function prerenderAllThumbnails(): Promise<void> {
  if (prerendering) return
  const vaultRoot = currentVaultRoot()
  const compilerDir = getCompilerPath()
  if (!vaultRoot || !compilerDir) return
  prerendering = true
  try {
    const talks = findTalks(vaultRoot)
    const ledgerPath = join(app.getPath('userData'), 'prerender-ledger.json')
    const ledger = loadPrerenderLedger(ledgerPath)
    let done = 0
    let compiled = 0
    for (const talk of talks) {
      try {
        if (!existsSync(talk.outlinePath)) continue
        const content = readFileSync(talk.outlinePath, 'utf8')
        const contentHash = contentHashForPrerender(content)
        const cacheDir = talkThumbCacheDir(talk.outlinePath, talk.slug)
        if (!shouldPrerenderTalk(ledger, talk.outlinePath, contentHash, cacheDir)) continue
        if (compiled > 0) await new Promise<void>((resolve) => setTimeout(resolve, 250))
        await new Promise<void>((resolve) => setImmediate(resolve))
        compiled += 1
        const prepared = await withPrewarmYield(() => prepareTalk(talk.outlinePath, content, undefined, undefined, 'variant'))
        if (!prepared) continue
        const rows = (prepared.rows ?? []) as Array<{
          content_hash?: string
          render_hash?: string
          thumbnail_hash?: string
          slide_id?: string
          layout?: string
          triggers?: Record<string, string>
        }>
        // SAME key precedence as the live `talk:thumbnails` handler (render_hash first) —
        // the prerender used to key on content_hash only, so any slide with a layout/trigger
        // (render_hash ≠ content_hash) missed the warm cache and re-rendered on first open.
        const fullHtml = prepared.model.fullHtml as string
        const documentId = thumbnailDocumentId(fullHtml, prepared.previewKey)
        const slides = thumbnailSlides(rows, documentId)
        const rendered = slides.length
          ? await renderThumbnails({ fullHtml, slides, cacheDir })
          : (mkdirSync(cacheDir, { recursive: true }), {})
        if (!slides.every((slide) => rendered[slide.key])) continue
        recordSuccessfulPrerender(ledger, talk.outlinePath, contentHash, documentId)
        savePrerenderLedger(ledgerPath, ledger)
        done += 1
      } catch { /* skip a talk that fails to render */ }
    }
    console.log('[thumbnails] pre-generated for ' + done + ' changed talks; skipped ' + (talks.length - compiled) + ' unchanged talks')
  } catch (e) {
    console.error('[thumbnails] prerender failed', e)
  } finally {
    prerendering = false
  }
}

// ── OCR (image-text) search — native macOS Vision via the bundled `ocr` helper ───────────────────
// "Basic image text search" in TalkWeaver itself (ADR-0026 revised): OCR every vault image once,
// cache the text by file path+mtime, and fold it into the search haystack so a query word that only
// appears INSIDE a slide's image still finds the slide. SlideWell will later own a richer index;
// this is the good-enough-now version with no third-party deps (Vision is built into macOS).
function ocrCacheFile(): string { return join(app.getPath('userData'), 'ocr-cache.json') }
// Image-text index (ocr-index.ts): file path + mtime -> recognised text. On by default; Settings
// (`ocrEnabled: false`) stops the BACKGROUND pass only, the palette command always runs.
const ocrIndex: OcrIndex = createOcrIndex({
  loadCache: () => { try { return JSON.parse(readFileSync(ocrCacheFile(), 'utf8')) } catch { return null } },
  saveCache: (cache) => { try { writeFileSync(ocrCacheFile(), JSON.stringify(cache), 'utf8') } catch { /* ignore */ } },
  mtimeOf: (path) => { try { return statSync(path).mtimeMs } catch { return null } },
  runHelper: (paths) => new Promise((resolve) => {
    const bin = resolveOcrBin()
    if (!bin) { resolve({ stdout: '', ok: false }); return }
    execFile(bin, paths, { maxBuffer: 64 * 1024 * 1024, timeout: 120000 }, (err, out) => resolve({ stdout: String(out || ''), ok: !err }))
  }),
  helperAvailable: () => !!resolveOcrBin(),
  isEnabled: () => getConfig('ocrEnabled', true) !== false,
  log: (m) => console.log(m)
})
// Packaged: <Resources>/ocr; dev (electron .): repo native/ocr (out/main → ../../native/ocr).
function resolveOcrBin(): string | null {
  const candidates = [
    join(process.resourcesPath || '', 'ocr'),
    join(__dirname, '../../native/ocr'),
    join(__dirname, '../../../native/ocr')
  ]
  for (const c of candidates) { try { if (c && existsSync(c)) return c } catch { /* ignore */ } }
  return null
}
// The native media helper (ADR-0028): GIF→MP4 conversion + poster extraction. Same resolution as OCR.
function resolveMediaBin(): string | null {
  const candidates = [
    join(process.resourcesPath || '', 'media'),
    join(__dirname, '../../native/media'),
    join(__dirname, '../../../native/media')
  ]
  for (const c of candidates) { try { if (c && existsSync(c)) return c } catch { /* ignore */ } }
  return null
}
// Run the media helper and parse its single JSON result line. Never throws.
function runMediaBin(args: string[]): Promise<{ ok: boolean; [k: string]: unknown }> {
  const bin = resolveMediaBin()
  if (!bin) return Promise.resolve({ ok: false, error: 'media helper not found' })
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      const line = String(stdout || '').trim().split('\n').filter(Boolean).pop() || ''
      try { resolve(JSON.parse(line)) } catch { resolve({ ok: false, error: err ? String(err.message) : 'no output' }) }
    })
  })
}
// Stream a sha256 over a file (videos can be large) → 7-hex content id, never loading it whole.
function hashFileSoon(p: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const s = createReadStream(p)
    s.on('error', reject)
    s.on('data', (d) => h.update(d))
    s.on('end', () => resolve(h.digest('hex').slice(0, 7)))
  })
}
// Every picture file the image-text pass should read for one vault: the pool + each talk's assets/
// (contained, no links: image-search/vault-pictures.ts) AND every picture a slide there names.
function ocrCandidatesFor(vaultRoot: string): string[] {
  const talks = findTalks(vaultRoot)
  const out = new Set(gatherVaultImagesIn(vaultRoot, talks.map((talk) => talk.outlinePath), OCR_PICTURE_EXTS))
  for (const talk of talks) {
    const cached = searchCache.get(talk.outlinePath)
    if (!cached?.rows) continue
    for (const p of talkImagePaths(cached.rows, talk.outlinePath, vaultRoot)) out.add(p)
    // The deck logo (drawn on title / closing posters), from the cached frontmatter.
    if (cached.deckPictures?.logo.length) for (const p of resolveImagePaths(cached.deckPictures.logo, dirname(talk.outlinePath), vaultRoot)) out.add(p)
  }
  return [...out]
}
// Every open vault, the first (current) one first. Each picture carries the vault it was found in:
// the index re-checks, right before reading, that its real path is still inside that vault.
function ocrCandidates(): OcrPicture[] {
  const out = new Map<string, string>()
  const primary = currentVaultRoot()
  const roots = [...(primary ? [primary] : []), ...availableVaults().map((v) => v.root).filter((r) => r !== primary)]
  for (const root of roots) for (const p of ocrCandidatesFor(root)) if (!out.has(p)) out.set(p, root)
  return [...out].map(([path, root]) => ({ path, root }))
}
// Background pass: read every picture not already known (or changed). Idempotent + cached; one
// helper process at a time, never blocks search.
function ocrAllVaultImages(): void {
  if (!getConfig('ocrEnabled', true)) return
  try {
    const all = ocrCandidates()
    ocrIndex.queue(all)
  } catch (e) { console.error('[ocr] pass failed', e) }
}
// A talk's rows were just rebuilt (save, import, startup warm): queue its pictures that are new or
// changed. Debounced inside the index; returns at once.
function queueTalkImages(outlinePath: string, vaultRoot: string, rows: ProjectionRowMain[], outlineText: string): void {
  if (!getConfig('ocrEnabled', true)) return
  try { ocrIndex.queue(talkImagePaths(rows, outlinePath, vaultRoot, outlineText).map((path) => ({ path, root: vaultRoot }))) } catch { /* background only */ }
}
// The picture files one row names (extract + resolve), for the search's image haystack.
// The text read from the pictures a talk names, keyed by the picture's absolute path: handed to the compiler
// (`pictureText`, ticket 2b) so the presenter outline and the exported pages can search "in picture:". Pictures with
// no stored text are left out; with the setting off nothing is ever stored.
function pictureTextForCompile(outlinePath: string, outlineText: string): Record<string, string> {
  const vaultRoot = vaultRootFor(outlinePath)
  if (!vaultRoot) return {}
  const out: Record<string, string> = {}
  for (const path of slideImagePaths(outlineText, dirname(outlinePath), vaultRoot)) {
    const entry = ocrIndex.entry(path)
    if (entry && !entry.failed && !entry.skipped && entry.text) out[path] = entry.text
  }
  return out
}
const slideImageText: ImageTextSource = { generation: () => ocrIndex.generation(), textLower: (p) => ocrIndex.textLower(p) }
const slideSearch = createSlideSearch({ imageText: slideImageText })



// Talk search over IPC (ADR-0029 §1): the Talks browser today, the picker's "Find a talk" next.
// options.vaultIds (a list) searches those vaults, merged in that order; an empty list searches
// nothing. An unavailable, closed or unknown vault is not searched (invariant 5).
ipcMain.handle('talks:search', async (_event, query: unknown, options: unknown) => {
  const opts = options && typeof options === 'object' ? options as { vaultId?: unknown; vaultIds?: unknown; within?: unknown } : {}
  const empty = emptyTalkSearchResult(typeof query === 'string' ? query : '', typeof opts.within === 'string' ? opts.within : null)
  if (Array.isArray(opts.vaultIds)) {
    const searches = opts.vaultIds.map((id) => (typeof id === 'string' && id ? talkSearchFor(id) : null)).filter((x): x is NonNullable<typeof x> => !!x)
    if (!searches.length) return empty
    return mergeTalkSearchResults(await Promise.all(searches.map((search) => handleTalkSearchRequest(search, query, options))))
  }
  const search = talkSearchFor(opts.vaultId)
  return search ? handleTalkSearchRequest(search, query, options) : empty
})
// The fo: completion source (ADR-0029 §2): folders at every depth with their talk counts, from
// the same talk scan the search uses (vault:list-folders stops at depth 3).
ipcMain.handle('talks:folders', () => talkSearch.folders())

// Talks browser folders stay open or closed as left, across restarts (ADR-0029 §3).
const talkFolderState = createTalkFolderStateStore({
  vaultRoot: () => currentVaultRoot() ?? null,
  readValue: () => readConfig().talkListFolders,
  writeValue: (value) => writeConfig({ talkListFolders: value })
})
ipcMain.handle('talks:folder-state', () => {
  try { return talkFolderState.read() } catch { return {} }
})
ipcMain.handle('talks:set-folder-state', (_event, changes: unknown) => {
  try { return talkFolderState.write(changes) } catch { return {} }
})

// options.vaultIds limits the search to those open vaults (vault-scope.ts searchVaults); without it,
// the first open vault as before. Rows carry the vaultId of their talk.
// options.requestId + options.supersedeKey: a newer request with the same key from the same window
// replaces this one; the scan stops at the next yield and answers [] (the renderer drops it).
// The latest request id per window + key; a window's records go when its page navigates (a reload
// restarts the renderer's ids at 1) or closes.
const searchSupersede = createSupersedeTracker()
const searchSupersedeWatched = new WeakSet<Electron.WebContents>()
function watchSearchSender(wc: Electron.WebContents): void {
  if (searchSupersedeWatched.has(wc)) return
  searchSupersedeWatched.add(wc)
  const id = wc.id
  const forget = (): void => searchSupersede.forgetSender(id)
  wc.on('did-navigate', forget)
  wc.once('destroyed', forget)
}
function searchTalksOf(vaults: ReadonlyArray<{ id: string; root: string }>): Array<{ vaultId: string; vaultRoot: string; talk: TalkInfo }> {
  // A fresh walk, not the 5 s findTalks cache: the stamp must see a talk added or removed just now.
  return currentSearchTalks(vaults, scanTalks, (root, talks) => talkCache.set(root, { at: Date.now(), talks }))
}
function browserIndexStamp(talks: ReadonlyArray<{ vaultId: string; vaultRoot: string; talk: TalkInfo }>): string {
  return searchIndexStamp({
    talks,
    mtimeOf: (p) => { try { return statSync(p).mtimeMs } catch { return null } },
    compilerTag: thumbCacheRoot(),
    resets: searchCache.resets
  })
}
// The Slide Browser's freshness probe: the stamp a whole-index scan of these vaults would carry if
// it started now (search-index-stamp.ts). Stats the outlines; compiles and reads nothing. null when
// there is nothing to search.
ipcMain.handle('search:index-stamp', (_event, options?: unknown) => {
  const vaults = searchVaults(vaultRegistry.list().filter((v) => !vaultAvailability.isUnavailable(v.id)), options)
  if (!vaults.length || !getCompilerPath()) return null
  try { return browserIndexStamp(searchTalksOf(vaults)) } catch { return null }
})

ipcMain.handle('search:all-slides', async (event, query: string | SearchQuery, options?: unknown) => {
  const vaults = searchVaults(vaultRegistry.list().filter((v) => !vaultAvailability.isUnavailable(v.id)), options)
  if (!vaults.length) return options ? [] : null
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  const opts = (options && typeof options === 'object' ? options : {}) as { requestId?: unknown; supersedeKey?: unknown; includeMatch?: unknown; compact?: unknown }
  if (typeof opts.requestId === 'number' && typeof opts.supersedeKey === 'string' && opts.supersedeKey) watchSearchSender(event.sender)
  const superseded = searchSupersede.begin(event.sender.id, opts.supersedeKey, opts.requestId)
  try {
    // Scoped, all-words (or exact-phrase) match (slide-search.ts). The searchable fields are the slide
    // title, source body, picture text and widget details. Section and subsection names are UI
    // filters. Scope selects the searchable fields. An empty, unscoped query matches every slide.
    const q = normalizeSearchQuery(query)
    const compact = opts.compact === true
    const wholeIndex = compact && q.scope !== 'widget' && q.terms.length === 0 && q.text.trim() === ''
    // Only a held whole-index snapshot needs fresh discovery. Typing queries keeps the 5 s cache.
    const talks = wholeIndex ? searchTalksOf(vaults) : vaults.flatMap(({ id: vaultId, root: vaultRoot }) =>
      findTalks(vaultRoot).map((talk) => ({ vaultId, vaultRoot, talk })))
    // The Browser's reply is stamped BEFORE the scan reads anything: an outline changed while it
    // runs leaves the stamp behind main's, so the held rows read as stale (search-index-stamp.ts).
    let skippedTalk = false // a talk that failed to load is missing from the rows: the stamp says so
    const { stamp, result: hits } = await scanWithStartStamp(() => wholeIndex ? browserIndexStamp(talks) : '', () => slideSearch.scan({
      query: q,
      talks,
      includeMatch: opts.includeMatch === true && (q.terms.length > 0 || q.scope === 'widget'),
      shouldStop: superseded,
      load: async ({ vaultRoot, talk }) => {
        try {
          const rows = await ensureTalkRows(talk, vaultRoot)
          if (!rows) { skippedTalk = true; return null }
          const cached = searchCache.get(talk.outlinePath)
          const talkDir = dirname(talk.outlinePath)
          const deck = cached?.deckPictures ?? null
          return {
            key: talk.outlinePath,
            freshness: `${cached?.mtimeMs ?? 0}|${cached?.compilerTag ?? ''}`,
            rows,
            // The row's own pictures, plus the deck logo on the title / closing slides that draw it.
            imageRefsFor: (row: ProjectionRowMain) => rowImageRefs(row, deck),
            resolveImages: (refs: readonly unknown[]) => resolveImagePaths(refs as ImageRef[], talkDir, vaultRoot)
          }
        } catch { skippedTalk = true; return null /* skip failed talks */ }
      }
    }), () => skippedTalk)
    if (hits === null) return []
    // The Slide Browser asks for the compact reply: each talk once, rows pointing at it, without
    // the projection fields it never reads (slide-search-reply.ts). Other callers get full rows.
    if (compact) {
      return compactSlideSearchReply(hits, ({ talk: { vaultId, talk }, row, titleHit, matchEvidence }) => {
        const cached = searchCache.get(talk.outlinePath)
        return {
          row: matchEvidence ? { ...row, matchEvidence } : row as unknown as Record<string, unknown>,
          titleHit,
          talk: { talkSlug: talk.slug, talkTitle: talk.title, outlinePath: talk.outlinePath, vaultId, talkMtimeMs: cached?.mtimeMs ?? 0, talkMeta: cached?.meta ?? '' }
        }
      }, wholeIndex ? stamp : null)
    }
    return hits.map(({ talk: { vaultId, talk }, row, titleHit, matchEvidence }) => {
      const cached = searchCache.get(talk.outlinePath)
      return {
        ...row,
        vaultId,
        talkSlug: talk.slug,
        talkTitle: talk.title,
        outlinePath: talk.outlinePath,
        talkMtimeMs: cached?.mtimeMs ?? 0,
        talkMeta: cached?.meta ?? '',
        titleHit,
        ...(matchEvidence && { matchEvidence })
      }
    })
  } catch (e) {
    console.error('[search:all-slides]', e)
    return null
  }
})

// ── Outline read/write ─────────────────────────────────────────────────────

// ── Outline v2 migration offer (heading-is-slide, Task 9) ───────────────────
// Opening a talk whose outline is not stamped `outline_version: 2` offers a ONE-TIME
// (per talk, per app run) migration to the new grammar. Decline opens unmigrated —
// the compiler still renders best-effort and emits its `legacy-outline` warning.
// Accept runs the same migrateOutline the CLI uses, writes a `.bak` of the original
// BESIDE the outline FIRST, then the migrated text — and refuses outright if the
// migrated text is structurally empty (same predicate as the talk:write-outline
// data-loss backstop: a migration must never produce an empty file).
const migrationOffered = new Set<string>()

function outlineHasV2Stamp(text: string): boolean {
  const m = text.match(/^﻿?---[^\S\n]*\n([\s\S]*?)\n---/)
  if (!m) return false
  return /^\s*outline[_-]version\s*:\s*["']?2["']?\s*$/m.test(m[1])
}

// Harness/automation guard: every e2e harness launches Electron with --user-data-dir
// (never used by real dev or packaged runs), and the recording harness sets TW_REC_TEST.
// A modal dialog would hang those runs. TW_MIGRATE_PROMPT=0 is the explicit off-switch.
function migrationPromptSuppressed(): boolean {
  return (
    process.env.TW_E2E === '1' ||
    process.env.TW_REC_TEST === '1' ||
    process.env.TW_MIGRATE_PROMPT === '0' ||
    app.commandLine.hasSwitch('user-data-dir')
  )
}

async function maybeOfferOutlineMigration(outlinePath: string, text: string): Promise<string> {
  if (outlineHasV2Stamp(text)) return text
  if (migrationPromptSuppressed()) return text
  if (migrationOffered.has(outlinePath)) return text
  migrationOffered.add(outlinePath) // ask once per talk per app run, whatever the answer
  const compilerDir = getCompilerPath()
  if (!compilerDir) return text
  let migrateOutline: (t: string) => { text: string; changed: boolean; report: string[] }
  try {
    const mod = await import(pathToFileURL(join(compilerDir, 'migrate-outline.mjs')).href)
    migrateOutline = mod.migrateOutline
  } catch (e) {
    console.error('[outline-migrate] cannot load migrate-outline.mjs', e)
    return text
  }
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['Migrate', 'Not now'],
    defaultId: 0,
    cancelId: 1,
    message: 'Migrate this talk to the new outline format?',
    detail: 'A backup copy (.bak) will be kept beside the outline.'
  }
  const { response } = win
    ? await dialog.showMessageBox(win, opts)
    : await dialog.showMessageBox(opts)
  if (response !== 0) return text // declined: open unmigrated
  try {
    // TOCTOU guard: the modal can sit open for minutes while another window (multi-window
    // is supported) autosaves this same outline. Migrating the bytes read BEFORE the dialog
    // would clobber those edits — and the .bak would preserve only the stale pre-dialog
    // text. So on accept: re-read the file, re-check the stamp (someone may have migrated
    // it meanwhile), and migrate the FRESH bytes; the .bak gets the fresh pre-migration text.
    let fresh = text
    try { fresh = readFileSync(outlinePath, 'utf8') } catch { /* keep the original read */ }
    // Never trust an empty re-read over a non-empty original (the 2026-07-05 emptied-outline
    // incident class): a concurrent transient truncation here would make migrateOutline('')
    // emit a stamp-only outline and put EMPTY bytes in the .bak.
    if (isStructurallyEmptyOutline(fresh) && !isStructurallyEmptyOutline(text)) fresh = text
    if (outlineHasV2Stamp(fresh)) return fresh // already migrated elsewhere — nothing to do
    const result = migrateOutline(fresh)
    if (!result || typeof result.text !== 'string' || !result.changed) return fresh
    if (isStructurallyEmptyOutline(result.text)) {
      // Never let a migration empty a file — surface it, keep the original untouched.
      console.error(`[outline-migrate] REFUSED structurally-empty migration result for ${outlinePath}`)
      dialog.showErrorBox(
        'Migration refused',
        'The migration produced an empty outline, so nothing was written. The talk opens unmigrated.'
      )
      return fresh
    }
    writeFileSync(`${outlinePath}.bak`, fresh, 'utf8') // backup FIRST, then the migrated text
    // Open-time: the buffer does not exist yet, so this writes the file (talk-writer.ts, never routed).
    const migrated = await writeTalkOutline(outlinePath, result.text, 'migration')
    if (!migrated.ok) throw new Error(migrated.error)
    console.log(`[outline-migrate] migrated ${outlinePath} (${result.report.length} change(s); backup: ${outlinePath}.bak)`)
    return result.text
  } catch (e) {
    console.error('[outline-migrate] migration failed; opening unmigrated', e)
    dialog.showErrorBox(
      'Migration failed',
      'The outline could not be migrated and was left untouched. The talk opens unmigrated.'
    )
    return text
  }
}


// The renderer resolved the close sheet (Reload or Keep mine completed): close for real, and finish
// the quit that asked for it.
// The renderer received outline:close-requested (its sheet is up): the 5-second fallback is off.
ipcMain.handle('window:close-request-ack', (event) => {
  clearTimeout(closeHolds.get(event.sender.id))
  closeHolds.delete(event.sender.id)
  return true
})
// An update's restart closes every window through its own close route (ADR-0044 §6, restart-windows.ts). An editor
// counts as safely closed only when its renderer confirms the close after its save queue has settled AND main knows
// its work is saved: its last save succeeded, no failed save is kept for its talk, no changed-on-disk choice is
// pending. Anything else keeps the window open and calls the restart off.
// Rule A (ADR-0044 §6): every window's kind (window-kinds.ts). The Settings window is made by the settings host
// (@app-patterns/settings-electron), so it is known by identity; a window of no known kind is a blocker.
function windowKindNow(win: BrowserWindow): WindowKind | null {
  const kind = windowKindOf(win.webContents.id)
  if (kind) return kind
  const settingsWindow = sharedSettings?.host.settingsWindow() as BrowserWindow | null | undefined
  return settingsWindow && !settingsWindow.isDestroyed() && settingsWindow === win ? 'settings' : null
}
/** The blockers the open windows raise: Tools, Settings, Capture embed, a deck, any window of no known kind. */
function windowRestartBlockers(): RestartBlocker[] {
  const out: RestartBlocker[] = []
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    const blocker = windowBlockerOf(windowKindNow(win))
    if (blocker) out.push(blocker)
  }
  return out
}
// A restart and its native before-quit are the SAME attempt, with one helper hold.
type QuitAttempt = { release: () => void }
let quitAttempt: QuitAttempt | null = null
const editorQuitAttempts = new Map<number, QuitAttempt | null>()
function beginQuitAttempt(): void { quitAttempt ??= { release: holdRenderHelpers() } }
/** The single end point for a quit/restart that leaves the app running. No clock guesses whether
 *  saving is finished: the close routes report their outcome, including the renderer's 10 s ceiling. */
function cancelQuitAttempt(expected = quitAttempt): void {
  if (quitAttempt !== expected) return
  quitSequence.cancel()
  if (!expected) return
  quitAttempt = null
  quitting = false
  expected.release()
  thumbnailPrewarm.nudge()
  for (const [id, attempt] of editorQuitAttempts) {
    if (attempt !== expected) continue
    clearTimeout(closeHolds.get(id)); closeHolds.delete(id)
    restartWindows.kept(id)
    const win = editorWindows.get(id)?.win
    try { if (win && !win.isDestroyed()) win.webContents.send('outline:close-cancelled') } catch { /* renderer already gone */ }
  }
}
function holdRenderHelpers(): () => void {
  const release = holdHelperWindows()
  cancelAllThumbnailRenders()
  // Pause through the same gate, without waiting for a pending compile/capture. A cancelled Quit
  // can resume prewarm; will-quit (or the restart's stopBackground) stops it permanently.
  thumbnailPrewarm.releaseNow()
  return release
}
const restartWindows = createRestartWindows<BrowserWindow>({
  windows: () => BrowserWindow.getAllWindows(),
  id: (win) => win.webContents.id,
  classOf: (win) => windowClassOf(windowKindNow(win)),
  // The frozen editor is unfrozen with nothing lost; it may close or quit again the ordinary way.
  release: (win) => { if (!win.isDestroyed()) win.webContents.send('outline:close-cancelled') },
  stopBackground: async () => { void thumbnailPrewarm.stop() },
  hasEditor: () => [...editorWindows.values()].some((entry) => !entry.win.isDestroyed()),
  openEditor: () => { createWindow() },
  log: (message) => console.log(`[update] ${message}`),
})
/** The editor window's work, as main knows it: saved (see restartWindows above). */
function editorWorkSaved(id: number): boolean {
  if (lastSaveFailed.has(id) || outlineDiskGuard.pendingFor(String(id)) !== null) return false
  const outlinePath = editorWindows.get(id)?.outlinePath
  return !outlinePath || !lastUnsavedText.has(canonicalOutlinePath(outlinePath))
}
// The renderer's close sheet answered "Stay here": an update's restart that asked for this close is called off.
// Nothing else waits for it.
ipcMain.handle('window:close-kept', (event) => {
  clearTimeout(closeHolds.get(event.sender.id))
  closeHolds.delete(event.sender.id)
  restartWindows.kept(event.sender.id)
  cancelQuitAttempt()
  return true
})
// Rules B and D (ADR-0044 §6; editor-revisions.ts): the frozen editor confirms with its current revision. For an
// update's restart main accepts only the successful save of exactly that revision with nothing still being written
// (and, as before, no failed save kept and no changed-on-disk choice pending); for every other close, that revision
// written or tried. Otherwise 'resave': the editor saves once more and confirms again (the five-second fallback still
// runs meanwhile). true: the window closes; false: it stays open (the editor unfreezes).
ipcMain.handle('window:confirm-close', (event, opts?: { quit?: boolean; revision?: unknown; hasDraft?: boolean }) => {
  const id = event.sender.id
  const entry = editorWindows.get(id)
  const keep = (): false => { cancelQuitAttempt(); return false }
  if (!entry || entry.win.isDestroyed()) return keep()
  const attempt = editorQuitAttempts.get(id)
  if (attempt && attempt !== quitAttempt) return false // a late save cannot revive a cancelled Quit
  const forRestart = restartWindows.waiting(id)
  if (editorSketchDrafts.has(id) || (forRestart && opts?.hasDraft === true)) {
    clearTimeout(closeHolds.get(id))
    closeHolds.delete(id)
    if (forRestart) restartWindows.confirm(id, false)
    return keep()
  }
  const verdict = editorRevisions.verdict(id, opts?.revision, forRestart ? 'restart' : 'close')
  if (verdict === 'resave' && (!forRestart || editorWorkSaved(id))) return 'resave'
  clearTimeout(closeHolds.get(id))
  closeHolds.delete(id)
  if (restartWindows.confirm(id, verdict === 'saved' && editorWorkSaved(id)) === 'keep') return keep()
  closeConfirmed.add(event.sender.id)
  if (opts?.quit === true) app.quit()
  else entry.win.close()
  return true
})


type EditorSlideMergeWrite = NonNullable<ReturnType<typeof outlineSlideMerge.takeWrite>>
// Capture the editor at admission: its window may close while the writer is in flight.
function captureEditorSaveRecovery(sender: Electron.WebContents, outlinePath: string, text: string): (() => Promise<void>) | undefined {
  const editor = editorWindows.get(sender.id)
  if (!editor || editor.win.isDestroyed() || sender.isDestroyed() ||
      typeof outlinePath !== 'string' || !outlinePath || typeof text !== 'string' || !text.length) return
  return async () => {
    try {
      const real = canonicalOutlinePath(outlinePath)
      lastUnsavedText.set(real, text)
      await outlineRecovery.save(real, text)
    } catch (error) {
      console.error('[outline-recovery] save', error)
    }
  }
}

async function writeOutlineFromEditor(_event: Electron.IpcMainInvokeEvent, outlinePath: string, content: string, expectedDiskHash?: string, identity?: OutlineSaveIdentity, merge?: EditorSlideMergeWrite, layoutRepair?: CompetingLayoutSave, preserve = captureEditorSaveRecovery(_event.sender, outlinePath, content)) {
  let saved = false
  try {
    const result = await attemptEditorOutlineSave(_event, outlinePath, content, expectedDiskHash, identity, merge, layoutRepair)
    saved = !!result && result.ok
    return result
  } finally {
    if (!saved) await preserve?.()
  }
}

async function attemptEditorOutlineSave(_event: Electron.IpcMainInvokeEvent, outlinePath: string, content: string, expectedDiskHash?: string, identity?: OutlineSaveIdentity, merge?: EditorSlideMergeWrite, layoutRepair?: CompetingLayoutSave) {
  renewEstablishedGalleryClaims()
  const saveEpoch = galleryEpoch
  const saveOwner = editorWindows.get(_event.sender.id)
  const saveOwnerPath = saveOwner?.outlinePath
  const retiredAtStart = retiredMovePaths.get(_event.sender.id)?.has(outlinePath)
  const saveClaim = establishedGalleryClaims.get(_event.sender.id)
  const unavailable = { ok: false as const, refused: 'ownership-unavailable' as const }
  let authorizationRefusal: 'ownership' | 'ownership-unavailable' | undefined
  const authorize = () => {
    authorizationRefusal = 'ownership'
    if (retiredAtStart || retiredMovePaths.get(_event.sender.id)?.has(outlinePath)) throw new Error('Retired moved editor cannot save.')
    const pendingMove = movedEditorReceipts.get(_event.sender.id)
    if (pendingMove && (!pendingMove.settled || outlinePath !== pendingMove.to)) throw new Error('Moved talk must be recovered before saving.')
    renewEstablishedGalleryClaims()
    const established = establishedGalleryClaims.get(_event.sender.id)
    const current = editorWindows.get(_event.sender.id)
    if (established !== saveClaim || established?.revoked || _event.sender.isDestroyed() || current !== saveOwner || current?.outlinePath !== saveOwnerPath || galleryReservations.has(_event.sender.id) ||
        (!saveClaim && galleryClaimEpochs.has(_event.sender.id) && galleryClaimEpochs.get(_event.sender.id) !== galleryEpoch) ||
        (saveClaim && !current)) throw new Error('Talk ownership changed; nothing was saved')
    if (established?.unavailable || galleryEpoch !== saveEpoch) {
      authorizationRefusal = 'ownership-unavailable'
      throw new Error('Talk editing access is temporarily unavailable; nothing was saved')
    }
    if ((current?.outlinePath && outlineIdentity(current.outlinePath).key !== outlineIdentity(outlinePath).key) ||
        otherEditorHolding(outlinePath, current?.win)) throw new Error('Talk ownership changed; nothing was saved')
    authorizationRefusal = undefined
  }
  const claimEpoch = galleryClaimEpochs.get(_event.sender.id)
  const owner = editorWindows.get(_event.sender.id)
  if (saveClaim?.revoked || _event.sender.isDestroyed()) return {ok:false as const, refused:'ownership' as const}
  if (saveClaim?.unavailable) {
    void checkVaultAvailability().catch(() => false)
    return unavailable
  }
  if (claimEpoch !== undefined && claimEpoch !== galleryEpoch && saveClaim && !galleryReservations.has(_event.sender.id)) return unavailable
  if ((claimEpoch !== undefined && claimEpoch !== galleryEpoch) ||
      (owner?.outlinePath && outlineIdentity(owner.outlinePath).key !== outlineIdentity(outlinePath).key) ||
      otherEditorHolding(outlinePath, owner?.win)) return {ok:false as const, refused:'ownership' as const}
  // A loaded editor keeps its own file when the list of open vaults changes. The disk writer
  // rechecks that admission alongside the editor's existing ownership and disk-version checks.
  const vaultRoot = vaultRootFor(outlinePath)
  const vaultRefusal = outlineSaveRefusal(vaultRoot, outlinePath)
  const loadedRoot = vaultRefusal ? loadedEditorRoot(_event.sender.id, outlinePath) : undefined
  const saveRoot = loadedRoot ?? vaultRoot
  if (!saveRoot) {
    const vault = vaultRegistry.resolve(outlinePath)?.vault
    if (vault?.open && vaultAvailability.isUnavailable(vault.id)) {
      void checkVaultAvailability().catch(() => false)
      return unavailable
    }
  }
  const saveRefusal = loadedRoot ? outlineSaveRefusal(loadedRoot, outlinePath) : vaultRefusal
  if (saveRefusal) return saveRefusal
  const repairRefusal = (error: string) => ({ ok: false as const, refused: 'layout-repair' as const, error })
  const staleRepair = 'The talk’s file no longer matches the reviewed text. Save or reload the talk, then review the fix again.'
  let repairDisk: { key: string; mtime: number; hash: string } | undefined
  if (layoutRepair) {
    // Rebuild the bounded edit before writing. This checks the reviewed bytes outside the slide
    // and checks for any change the save would still make, including slide IDs.
    const plan = planCompetingLayoutRepair(layoutRepair.before, layoutRepair.headingLine, layoutRepair.kind, layoutRepair.token)
    if (!plan.ok) return repairRefusal(plan.error)
    if (plan.text !== content) return repairRefusal('The text to save differs from the reviewed fix. Review it again.')
    const acknowledged = outlineDiskGuard.acknowledged(String(_event.sender.id), outlinePath)
    if (acknowledged?.text !== layoutRepair.before) return repairRefusal(staleRepair)
    const disk = statSync(canonicalOutlinePath(outlinePath), { throwIfNoEntry: false })
    if (!disk?.isFile()) return repairRefusal(staleRepair)
    repairDisk = {
      key: `${disk.dev}:${disk.ino}`,
      mtime: disk.mtimeMs,
      hash: createHash('sha256').update(layoutRepair.before, 'utf8').digest('hex')
    }
  }
  // HARD BACKSTOP: refuse to write a structurally-empty payload OVER a file that still holds real
  // content. This is the last line of defence against the data-loss bug (a full 58-slide outline was
  // emptied to 0 bytes during Slide Focus testing, then auto-committed by reposync). Absent/empty
  // targets and any structurally-valid write pass straight through, so no legitimate save is blocked.
  if (isStructurallyEmptyOutline(content)) {
    let existing = ''
    try { existing = await readFileAsync(outlinePath, 'utf8') } catch { /* absent = nothing to protect */ }
    if (existing.trim() !== '') {
      const error = emptyOverNonemptyMessage(outlinePath, content, existing)
      console.warn(error)
      merge?.finish({ ok: false, error })
      return { ok: false as const, refused: 'empty-over-nonempty' as const }
    }
  }
  // Heading-is-slide model (Task 8): every heading gets an {id=…} before the ledger ever sees
  // it — a save is the ONLY point new headings (typed post-migration) get stamped. Stamping goes
  // through the engine's write-back channel (setSlideId/mergeTriggerAtLine in 12-outline-edit.mjs),
  // never a raw splice here, so idProtect semantics apply. Best-effort: a stamping failure must
  // never block a save — the unstamped content still writes, and ledgering simply skips those
  // heading(s) until a later save succeeds. Runs strictly AFTER the empty-over-nonempty backstop
  // above: a refused payload is never stamped, and stampMissingIds cannot manufacture content
  // (no headings in → no-op out), so the backstop's verdict is always on the caller's own bytes.
  //
  // The editor supplies the IDs of its actual historical heading owners. Authored saves without
  // positional IDs (e.g. after normalising a brace-only title) and older callers use the disk fallback.
  let toWrite = content
  let stampedContent: string | null = null
  try {
    const compilerDir = getCompilerPath()
    // The merge engine already validated these exact bytes and allocated any Keep both IDs.
    if (compilerDir && !merge) {
      const mod = await import(pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href)
      let preferred: Map<string, string> | null = null
      if (!identity || (!identity.replay && identity.ids.length === 0)) {
        try { preferred = mod.preferredIdsFromText(await readFileAsync(outlinePath, 'utf8')) } catch { /* new file: nothing to reuse */ }
      }
      const stamped = mod.stampMissingIds(content, undefined, { preferred, identity })
      if (stamped?.text && stamped.stamped?.length) {
        toWrite = stamped.text
        stampedContent = stamped.text
      }
    }
  } catch { /* stamping must never block a save */ }
  if (layoutRepair && toWrite !== content) return repairRefusal('Saving would add slide IDs. Save the talk, then review the fix again.')
  // The editor's own queued save: written by the guarded writer under the file's lock, never routed.
  const written = await writeTalkOutline(outlinePath, toWrite, 'editor', {
    authorize: () => {
      authorize()
      if (loadedRoot && loadedEditorRoot(_event.sender.id, outlinePath) !== loadedRoot) {
        throw new Error('The file loaded in this editor has changed; nothing was saved.')
      }
      merge?.authorize()
    },
    expectedDiskHash: expectedDiskHash ?? repairDisk?.hash, observedDisk: merge?.disk ?? repairDisk,
  })
  if (!written.ok && authorizationRefusal) return { ok: false as const, refused: authorizationRefusal }
  if (layoutRepair && !written.ok && written.staleDisk) {
    void outlineDiskGuard.check(outlinePath).catch(() => undefined)
    return repairRefusal(staleRepair)
  }
  merge?.finish(written)
  // The renderer rolls back a refused merge. Its original buffer already has an immutable archive.
  if (merge && !written.ok) {
    if (written.staleDisk) void outlineDiskGuard.check(outlinePath).catch(() => undefined)
    return false
  }
  if (!written.ok) {
    if (written.changedOnDisk) {
      return { ok: false as const, refused: 'changed-on-disk' as const, change: { ...written.changedOnDisk, outlinePath } }
    }
    const pending = outlineDiskGuard.pending(outlinePath)
    if (pending) return { ok: false as const, refused: 'changed-on-disk' as const, change: { ...pending, outlinePath, saveError: written.error } }
    return false
  }
  // Saved: an older recovery copy of this talk is no longer needed.
  const savedPath = canonicalOutlinePath(outlinePath)
  const journalSource = editorJournalSources.get(_event.sender.id)
  if (journalSource?.realPath === savedPath) {
    journalSource.baseDiskHash = journalSource.acknowledgedSaveHash = editorTextHash(written.text)
  }
  // Reserve both recovery operations before yielding to a later refused save.
  void editorJournal.acknowledge(savedPath, written.text, content)
    .catch(error => console.error('[editor-journal] acknowledge', error))
  lastUnsavedText.delete(savedPath)
  void outlineRecovery.clear(savedPath).catch(() => undefined)
  notifyPathwaysChanged(outlinePath)
  // Share for comments: a shared talk pushes this save in the background (switch 1). Returns at
  // once and never throws — a push failure lands on the share, never on the save.
  try { sharedTalks().noteSaved(outlinePath, toWrite) } catch { /* sharing must never break a save */ }
  // ADR-0024: this is the app-edit event that enrolment is keyed on — a real save, made here.
  try { noteAppEdit(outlinePath) } catch { /* backup bookkeeping must never break a save */ }
  // Open decks and the Capture embed window show the slide's saved views as saved now.
  try { refreshLivePageSavedViews(outlinePath) } catch { /* a deck refresh must never break a save */ }
  // Ledger records only on a REAL write (a refused write above returns before here). Records the
  // STAMPED content so newly-minted ids are ledgered in the same save that created them.
  const collisions = await ledgerRecord(outlinePath, toWrite)
  // `content` present only when stamping changed the bytes — the renderer adopts it into the
  // editor buffer (Editor.tsx) so the next save sends already-stamped text.
  return stampedContent === null
    ? { ok: true as const, collisions }
    : { ok: true as const, collisions, content: stampedContent }
}

// ── Metadata Registry surfaces (ADR-0036) ───────────────────────────────────
// The registry (src/shared/metadata-registry.ts) declares every key; here live the vault-wide
// services: the doctor (unregistered-key scan), the open-vocabulary aggregator, the per-outline
// ignore list, and the in-place frontmatter editor (the generalised retitleOutline).

// Full-frontmatter parse — top-level `key:` lines only (indented lines belong to the key above).
function frontmatterPairs(text: string): Array<{ key: string; value: string }> {
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!fm) return []
  const pairs: Array<{ key: string; value: string }> = []
  for (const line of fm[1].split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/)
    if (m) pairs.push({ key: m[1], value: m[2].trim().replace(/^["']|["']$/g, '').trim() })
  }
  return pairs
}

// Handlers that write the outline or files beside it (dist/, handouts, assets, present files,
// thumbnails) take the outline path from the renderer: before anything is written, any path that is
// not an `*-outline.md` whose real path is inside the current vault is refused. Each handler returns
// the refusal in its OWN reply shape — never a throw, which would reach the renderer as a rejected
// invoke (a second window still holding a talk from a previous vault would lose its typing silently).
function outlineRefused(outlinePath: unknown): string | null {
  return outlineRefusal(vaultRootFor(typeof outlinePath === 'string' ? outlinePath : null), outlinePath)
}

/** A claim alone grants nothing. Retain access to the file actually loaded into this editor. */
function loadedEditorRoot(senderId: number, outlinePath: unknown, checkingAvailability = false): string | undefined {
  const editor = editorWindows.get(senderId)
  const source = editorJournalSources.get(senderId)
  const claim = establishedGalleryClaims.get(senderId)
  if (!editor?.outlinePath || editor.win.isDestroyed() || !source || !source.loadedFile ||
      typeof outlinePath !== 'string' || outlinePath !== editor.outlinePath || source.outlinePath !== outlinePath ||
      claim?.revoked || (!checkingAvailability && claim?.unavailable) || retiredMovePaths.get(senderId)?.has(outlinePath) ||
      galleryReservations.has(senderId)) return undefined
  const current = outlineIdentity(outlinePath)
  if (current.realPath !== source.realPath || current.key !== source.loadedFile.key ||
      outlineRefusal(source.loadedFile.root, outlinePath)) return undefined
  try {
    const stat = statSync(current.realPath, { throwIfNoEntry: false })
    return stat?.isFile() && stat.birthtimeMs === source.loadedFile.birthtimeMs ? source.loadedFile.root : undefined
  } catch { return undefined }
}

function insideVault(outlinePath: string): boolean {
  if (typeof outlinePath !== 'string' || !outlinePath) return false
  const hit = vaultRegistry.resolve(resolvePath(outlinePath))
  return !!hit && hit.vault.open && hit.rel !== ''
}

// Per-outline "Keep (ignore)" list — keys the user chose to leave undeclared. Registering a key
// is a development act (it needs an explanation and a vocabulary), so the panel's counterpart
// action records the key here and the doctor stops flagging it. userData, not the vault: the
// list is a per-machine triage note, not talk content.
type MetadataIgnore = Array<{ outline: string; key: string }>
function metadataIgnorePath(): string {
  return join(app.getPath('userData'), 'metadata-ignore.json')
}
function readMetadataIgnore(): MetadataIgnore {
  try {
    const parsed = JSON.parse(readFileSync(metadataIgnorePath(), 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch { return [] }
}

// 5s-cached doctor scan (same TTL pattern as the talk cache; vault mutations invalidate both).
type DoctorReport = Array<{
  talk: string
  slug: string
  outlinePath: string
  unregistered: Array<{ key: string; value: string }>
}>
let metadataScanCache: { root: string; at: number; doctor: DoctorReport; vocabulary: Record<string, Array<{ value: string; count: number }>> } | null = null
function invalidateMetadataCaches(): void {
  metadataScanCache = null
}
function metadataScan(root: string): NonNullable<typeof metadataScanCache> {
  if (metadataScanCache && metadataScanCache.root === root && Date.now() - metadataScanCache.at < TALK_CACHE_TTL_MS) {
    return metadataScanCache
  }
  const registered = registeredKeyNames()
  const openKeys = openVocabularyFrontmatterKeys()
  const ignore = readMetadataIgnore()
  const doctor: DoctorReport = []
  const counts: Record<string, Map<string, number>> = {}
  for (const k of openKeys) counts[k] = new Map()
  for (const talk of findTalks(root)) {
    let text = ''
    try { text = readFileSync(talk.outlinePath, 'utf8') } catch { continue }
    const rel = relativePath(root, talk.outlinePath)
    const unregistered: Array<{ key: string; value: string }> = []
    for (const { key, value } of frontmatterPairs(text)) {
      if (openKeys.includes(key) && value) {
        counts[key].set(value, (counts[key].get(value) ?? 0) + 1)
      }
      if (!registered.has(key) && !ignore.some((i) => i.outline === rel && i.key === key)) {
        unregistered.push({ key, value })
      }
    }
    if (unregistered.length > 0) {
      doctor.push({ talk: talk.title, slug: talk.slug, outlinePath: talk.outlinePath, unregistered })
    }
  }
  const vocabulary: Record<string, Array<{ value: string; count: number }>> = {}
  for (const [k, m] of Object.entries(counts)) {
    vocabulary[k] = [...m.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
  }
  metadataScanCache = { root, at: Date.now(), doctor, vocabulary }
  return metadataScanCache
}

type LayoutDoctorTalk = { talk: string; slug: string; outlinePath: string; findings: LayoutDoctorFinding[] }
let layoutScanCache: { root: string; at: number; report: LayoutDoctorTalk[] } | null = null
function invalidateLayoutDoctorCache(): void { layoutScanCache = null }
function layoutScan(root: string): LayoutDoctorTalk[] {
  if (layoutScanCache && layoutScanCache.root === root && Date.now() - layoutScanCache.at < TALK_CACHE_TTL_MS) {
    return layoutScanCache.report
  }
  const report: LayoutDoctorTalk[] = []
  for (const talk of findTalks(root)) {
    let text = ''
    try { text = readFileSync(talk.outlinePath, 'utf8') } catch { continue }
    const findings = withCompetingLayoutFindings(
      scanOutlineTriggers(text, LAYOUT_DOCTOR_VOCABULARY, { strandedTitleIcons: true }),
      competingLayoutFindings(text)
    )
    if (findings.length > 0) report.push({ talk: talk.title, slug: talk.slug, outlinePath: talk.outlinePath, findings })
  }
  layoutScanCache = { root, at: Date.now(), report }
  return report
}

// Only the open talk uses verification compiles. The vault report reads source.
ipcMain.handle('layout:doctor', () => {
  const root = currentVaultRoot()
  return root ? layoutScan(root) : []
})

// Doctor: every outline's unregistered frontmatter keys (respecting the ignore list). The panel
// filters to one talk; a future vault-health surface can show the whole report. NO auto-fixing
// here — main only reports; removal goes through metadata:edit-frontmatter on explicit request.
ipcMain.handle('metadata:doctor', () => {
  const root = currentVaultRoot()
  return root ? metadataScan(root).doctor : []
})

// Open-vocabulary values observed across the vault: { event: [{ value, count }, …], … }.
ipcMain.handle('metadata:vocabulary', () => {
  const root = currentVaultRoot()
  return root ? metadataScan(root).vocabulary : {}
})

// "Keep (ignore)": record an unregistered key for this outline so the doctor stops flagging it.
ipcMain.handle('metadata:ignore-key', (_event, outlinePath: string, key: string) => {
  const root = vaultRootFor(outlinePath)
  if (!root || !insideVault(outlinePath) || typeof key !== 'string' || !/^[A-Za-z0-9_-]+$/.test(key)) {
    return { ok: false as const }
  }
  const rel = relativePath(resolvePath(root), resolvePath(outlinePath))
  const list = readMetadataIgnore()
  if (!list.some((i) => i.outline === rel && i.key === key)) {
    list.push({ outline: rel, key })
    try {
      writeFileSync(metadataIgnorePath(), JSON.stringify(list, null, 2), 'utf8')
    } catch (e) {
      console.error('[metadata:ignore-key]', e)
      return { ok: false as const }
    }
  }
  invalidateMetadataCaches()
  invalidateLayoutDoctorCache()
  return { ok: true as const }
})

// In-place frontmatter edit — the Metadata panel's single write path. Reads the CURRENT file
// (the renderer flushes its autosave first for the active talk), applies the edits, and returns
// the full new text so the caller can adopt it into the editor buffer (the publish-handout
// adoption pattern — otherwise the next autosave would overwrite this write).
ipcMain.handle(
  'metadata:edit-frontmatter',
  async (_event, outlinePath: string, edits: Array<{ key: string; value: string | null; aliases?: string[] }>) => {
    if (!insideVault(outlinePath) || !Array.isArray(edits) || edits.length === 0) {
      return { ok: false as const, error: 'bad-request' }
    }
    for (const e of edits) {
      if (typeof e?.key !== 'string' || !/^[A-Za-z0-9_-]+$/.test(e.key)) return { ok: false as const, error: 'bad-key' }
      if (e.value !== null && typeof e.value !== 'string') return { ok: false as const, error: 'bad-value' }
    }
    try { readFileSync(outlinePath, 'utf8') } catch { return { ok: false as const, error: 'unreadable' } }
    // The talk's current text — the open editor's buffer when a window has it (talk-writer.ts).
    const written = await writeTalkOutline(outlinePath, (text) => editFrontmatterText(text, edits), 'frontmatter')
    if (!written.ok) {
      console.error('[metadata:edit-frontmatter]', written.error)
      return { ok: false as const, error: 'write-failed' }
    }
    if (!written.changed) return { ok: true as const, content: written.text, changed: false as const }
    const next = written.text
    frontmatterCache.delete(outlinePath) // sidebar meta must not serve the pre-edit head
    invalidateTalkCache(outlinePath)
    invalidateMetadataCaches()
    invalidateLayoutDoctorCache()
    return { ok: true as const, content: next, changed: true as const }
  }
)

// ── Slide tags IPC (ADR-0037) ────────────────────────────────────────────────
// Tags live on each slide's Trigger line (`tags=a,b`, per-occurrence, lowercase-kebab). The
// ADR-0010 §5: this already uses the shared-safe engine editor rather than renderer string logic.
// The write is applySlideTags — token-precise, merge-only, id-guard-safe (own-group
// rendering, other tokens verbatim). House rules follow ledger:adopt: every target outline must
// resolve inside the vault or the whole call is rejected; per-outline failures are isolated;
// the caller (renderer) flushes its autosave FIRST for the active talk and re-reads/adopts the
// rewritten text afterwards (the publish-handout adoption pattern).

type TagTarget = { outline: string; id?: string | null; heading?: string; occurrence?: number }

ipcMain.handle(
  'tags:apply',
  (_event, targets: TagTarget[], add: string[], remove: string[]) => outlineHistory.track(async () => {
    if (!Array.isArray(targets) || targets.length === 0) return null
    if (!Array.isArray(add) || !Array.isArray(remove)) return null
    if (add.some((t) => typeof t !== 'string') || remove.some((t) => typeof t !== 'string')) return null
    const vaultRoot = writableVaultRoot()
    const compilerDir = getCompilerPath()
    if (!vaultRoot || !compilerDir) return null
    try {
      const mod = await import(pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href)
      const addNorm: string[] = add.map((t) => mod.normalizeTag(t)).filter(Boolean)
      const removeNorm: string[] = remove.map((t) => mod.normalizeTag(t)).filter(Boolean)
      if (addNorm.length === 0 && removeNorm.length === 0) {
        return { ok: false as const, reason: 'no-tags' }
      }
      // Path-traversal guard over the WHOLE batch before any write (ledger:adopt rule).
      const rootAbs = resolvePath(vaultRoot)
      const byOutline = new Map<string, TagTarget[]>()
      for (const t of targets) {
        if (!t || typeof t.outline !== 'string' || !t.outline) return null
        if (t.id != null && (typeof t.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(t.id))) return null
        if (t.id == null && typeof t.heading !== 'string') return null
        const abs = resolvePath(vaultRoot, t.outline)
        if (abs !== rootAbs && !abs.startsWith(rootAbs + pathSep)) return null
        const list = byOutline.get(abs)
        if (list) list.push(t)
        else byOutline.set(abs, [t])
      }
      const applied: Array<{ outline: string; tags: string[][] }> = []
      const failed: Array<{ outline: string; error: string }> = []
      for (const [abs, outlineTargets] of byOutline) {
        try {
          // Applied to the talk's current text — the open editor's buffer when a window has it
          // (talk-writer.ts). finalTags is from the run that produced the written text.
          let finalTags: string[][] = []
          const applyTags = (original: string): string => {
            let text = original
            finalTags = []
            for (const target of outlineTargets) {
              // Refs are recomputed against the CURRENT text each step: applySlideTags may scrub
              // a hand-authored heading tags token, which changes that heading's verbatim line.
              const refs: Array<{ heading: string; occurrence: number }> =
                target.id != null ? mod.blockRefsForId(text, target.id) : []
              if (refs.length === 0 && typeof target.heading === 'string' && target.heading) {
                refs.push({ heading: target.heading, occurrence: target.occurrence ?? 1 })
              }
              if (refs.length === 0) throw new Error(`slide not found (id=${target.id ?? '—'})`)
              const eol = mod.dominantEol(text)
              for (const ref of refs) {
                const result = mod.applySlideTags(text, ref, { add: addNorm, remove: removeNorm }, eol)
                text = result.text
                finalTags.push(result.tags)
              }
            }
            return text
          }
          const written = await writeTalkOutline(abs, applyTags, 'tags')
          if (!written.ok) throw new Error(written.error)
          if (written.changed) {
            // Same post-write housekeeping as talk:write-outline: ledger the save (best-effort)
            // and drop the search-cache entry so the Browser reflects the new tags on next query.
            try { await ledgerRecord(abs, written.text) } catch { /* ledgering must never fail the write */ }
            try { searchCache.delete(abs) } catch { /* cache only */ }
          }
          applied.push({ outline: abs, tags: finalTags })
        } catch (e) {
          failed.push({ outline: abs, error: e instanceof Error ? e.message : String(e) })
        }
      }
      // Re-warm the dropped entries in the background so tags:vocabulary stays live.
      void warmSearchIndex()
      return { ok: true as const, applied, failed }
    } catch (e) {
      console.error('[tags:apply]', e)
      return null
    }
  })
)

// Every tag observed across the vault with occurrence counts — the pickers' autocomplete.
// Reads the live search index (projection rows carry `tags`); entries mid-recompile simply
// contribute on the next call. warmSearchIndex keeps it current after writes/vault changes.
ipcMain.handle('tags:vocabulary', () => {
  const rows: Array<string[] | undefined> = []
  for (const entry of searchCache.values()) {
    for (const row of entry.rows) rows.push(row.tags)
  }
  void warmSearchIndex() // ripen any stale/pre-tags entries for the next call
  return vocabularyFromTagLists(rows)
})

// ── Slide Ledger IPC (ADR-0032) ─────────────────────────────────────────────

ipcMain.handle('ledger:where-used', async (_event, id: string) => {
  // Renderer-supplied id reaches a path join under the vault; reject anything
  // that is not a plain id token (e.g. "../../..") before it can escape.
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return []
  try {
    const vaultRoot = currentVaultRoot()
    const lib = await ledgerLib()
    return vaultRoot && lib ? await outlineHistory.read(() => lib.whereUsed(vaultRoot, id)) : []
  } catch { return [] }
})

ipcMain.handle('ledger:versions', async (_event, id: string) => {
  // Same path-traversal guard as ledger:where-used.
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return []
  try {
    const vaultRoot = currentVaultRoot()
    const lib = await ledgerLib()
    return vaultRoot && lib ? await outlineHistory.read(() => lib.listVersions(vaultRoot, id)) : []
  } catch { return [] }
})

ipcMain.handle('ledger:detach', (_event, outlinePath: string, content: string, ref: { heading: string; occurrence: number }) => outlineHistory.track(async () => {
  const refusal = outlineRefused(outlinePath) // writes beside the outline: refuse one outside the vault
  if (refusal) return null
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  try {
    const mod = await import(pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href)
    const vaultRoot = vaultRootFor(outlinePath)
    // Detached against the talk's current text — the open editor's buffer when a window has it
    // (talk-writer.ts). The lineage hint must be the FIRST ledger record of the new id: on the editor
    // route it is recorded before the editor's own save ledgers the text.
    const detached: { result: { text: string; newId: string; oldId: string } | null; hinted: boolean } = { result: null, hinted: false }
    const recordHint = async (text: string): Promise<void> => {
      const result = detached.result
      if (detached.hinted || !result || !vaultRoot) return
      detached.hinted = true
      await outlineHistory.record({
        compilerDir, vaultRoot, outlinePath, content: text, now: Date.now(),
        lineageHints: new Map([[result.newId, result.oldId]])
      })
    }
    const written = await writeTalkOutline(outlinePath, (current) => {
      detached.result = mod.detachSlideId(current, ref) ?? null
      if (!detached.result) throw new Error('slide not found')
      return detached.result.text
    }, 'ledger-detach', { beforeEditorApply: recordHint })
    if (!written.ok || !detached.result) return null
    await recordHint(written.text)
    return detached.result
  } catch { return null }
}))

// ── Slide propagation IPC (ADR-0032/ADR-0034) ───────────────────────────────
// Thin wrappers over the engine's 14-slide-propagation.mjs (status / diff / adopt).
// Same house rules as the other ledger handlers: id validated against the plain-token
// regex before any path work, and every failure returns null/empty — never a throw
// that could reach the renderer.
async function propagationLib(): Promise<any | null> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  return import(pathToFileURL(join(compilerDir, 'lib/14-slide-propagation.mjs')).href)
}

ipcMain.handle('ledger:status', async (_event, id: string, adoptMarkdown: string) => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return null
  try {
    const vaultRoot = currentVaultRoot()
    const lib = await propagationLib()
    if (!vaultRoot || !lib) return null
    return await outlineHistory.read(() => lib.slideStatus(vaultRoot, id, String(adoptMarkdown ?? '')))
  } catch { return null }
})

ipcMain.handle('ledger:diff', async (_event, a: string, b: string) => {
  try {
    const lib = await propagationLib()
    return lib ? lib.lineDiff(String(a ?? ''), String(b ?? '')) : []
  } catch { return [] }
})

// The engine's outline reads and writes (14-slide-propagation / 15-slide-merge `io`) go through the
// one writer (talk-writer.ts): an open talk is read from and written through its editor buffer.
function talkOutlineIO(origin: TalkWriteOrigin) {
  return {
    read: (abs: string) => readTalkOutline(abs),
    write: (abs: string, transform: (current: string) => string | Promise<string>, opts?: TalkWriteOptions) => writeTalkOutline(abs, transform, origin, opts),
  }
}

ipcMain.handle('ledger:adopt', (_event, id: string, versionMarkdown: string, targetOutlines: string[]) => outlineHistory.track(async () => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return null
  if (!Array.isArray(targetOutlines) || targetOutlines.some((t) => typeof t !== 'string')) return null
  try {
    const vaultRoot = writableVaultRoot()
    const lib = await propagationLib()
    if (!vaultRoot || !lib) return null
    // Path-traversal guard: targets are vault-relative outline paths (as whereUsed/slideStatus
    // return them); every one must resolve INSIDE the vault or the whole call is rejected —
    // adoption writes files, so no partial acceptance of a tampered batch.
    const rootAbs = resolvePath(vaultRoot)
    for (const t of targetOutlines) {
      const abs = resolvePath(vaultRoot, t)
      if (!abs.startsWith(rootAbs + pathSep)) return null
    }
    const compilerDir = getCompilerPath()
    const result = await lib.adoptVersion(vaultRoot, id, String(versionMarkdown ?? ''), targetOutlines, {
      io: talkOutlineIO('ledger-adopt'),
      prepare: (root: string, outlinePath: string, content: string, slideId: string, markdown: string, now: number) =>
        outlineHistory.prepareAdoption({ compilerDir, vaultRoot: root, outlinePath, content, id: slideId, versionMarkdown: markdown, now }),
      record: (root: string, outlinePath: string, content: string, options: { now: number }) =>
        outlineHistory.record({ compilerDir, vaultRoot: root, outlinePath, content, now: options.now }),
    })
    // Adoption rewrote those outlines on disk behind the search index's back — drop the
    // affected talks' cache entries (same invalidation vault:set-root relies on) so the
    // Browser reflects the adopted content on its next query.
    for (const r of result?.replaced ?? []) {
      try { searchCache.delete(join(vaultRoot, r.outline)) } catch { /* cache only */ }
    }
    return result
  } catch { return null }
}))

// ── Duplicate merge IPC (ADR-0032) ──────────────────────────────────────────
// Thin wrapper over the engine's 15-slide-merge.mjs. Same house rules as ledger:adopt: EVERY
// target outline must resolve inside the vault (whole call rejected → null on any escape, no
// partial acceptance of a tampered batch), and every failure returns null — never a throw into
// the renderer. Targets arrive with `outline` as an absolute path or a vault-relative path (the
// Browser rows carry outlinePath); we guard, then relativise, so the engine always sees a clean
// vault-relative outline (its join(vaultRoot, outline) assumes that).
async function mergeLib(): Promise<any | null> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  return import(pathToFileURL(join(compilerDir, 'lib/15-slide-merge.mjs')).href)
}

ipcMain.handle(
  'ledger:merge-duplicates',
  (_event, targets: Array<{ outline: string; heading: string; occurrence: number }>) => outlineHistory.track(async () => {
    if (!Array.isArray(targets) || targets.length === 0) return null
    if (targets.some((t) => !t || typeof t.outline !== 'string' || typeof t.heading !== 'string')) return null
    try {
      const vaultRoot = writableVaultRoot()
      const lib = await mergeLib()
      if (!vaultRoot || !lib) return null
      const rootAbs = resolvePath(vaultRoot)
      // Guard every target inside the vault, then normalise `outline` to vault-relative.
      const safeTargets: Array<{ outline: string; heading: string; occurrence: number }> = []
      for (const t of targets) {
        const abs = resolvePath(vaultRoot, t.outline)
        if (abs !== rootAbs && !abs.startsWith(rootAbs + pathSep)) return null
        safeTargets.push({
          outline: relativePath(vaultRoot, abs),
          heading: t.heading,
          occurrence: Number.isFinite(t.occurrence) ? t.occurrence : 1
        })
      }
      const compilerDir = getCompilerPath()
      const ledger = await ledgerLib()
      const result = await lib.mergeDuplicateSlides(vaultRoot, safeTargets, {
        now: Date.now(), io: talkOutlineIO('ledger-merge'),
        versions: (root: string, id: string) => outlineHistory.read(() => ledger.listVersions(root, id)),
        recordHistory: (root: string, outlinePath: string, content: string, options: { now: number; lineageHints: Map<string, string> | null }) =>
          outlineHistory.record({ compilerDir, vaultRoot: root, outlinePath, content, ...options }),
      })
      // Merge rewrote those outlines behind the search index's back — drop the affected talks'
      // cache entries (same invalidation ledger:adopt relies on) so the Browser reflects the shared
      // id on its next query. Applies to every touched outline, merged or failed-after-write.
      const touched = new Set<string>()
      for (const r of result?.merged ?? []) touched.add(r.outline)
      for (const r of result?.failed ?? []) touched.add(r.outline)
      for (const rel of touched) {
        try { searchCache.delete(join(vaultRoot, rel)) } catch { /* cache only */ }
      }
      return result
    } catch { return null }
  })
)

// Version thumbnails for one slide id: a real compiled render of EVERY recorded version,
// follows layout:preview-thumbnails: prepare the synthetic outline, then render its rows. All versions ride in ONE synthetic outline
// (newest first, listVersions order), so the whole id renders in a single hidden-window
// pass; navigateToSlide toggles .active by INDEX, so versions sharing the same {id=…}
// cannot mis-navigate. Content-addressed under cacheSlug '__ledger__' by
// sha1(version.file + version.markdown) — re-opening a version history is cache-free.
ipcMain.handle('ledger:version-thumbnails', async (_event, id: string) => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return null
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  try {
    const vaultRoot = currentVaultRoot()
    const lib = await ledgerLib()
    if (!vaultRoot || !lib) return null
    const versions = await outlineHistory.read(() => lib.listVersions(vaultRoot, id)) as Array<{ file: string; markdown: string }>
    if (!versions.length) return {}

    const keyFor = (v: { file: string; markdown: string }): string =>
      createHash('sha1').update(v.file + v.markdown).digest('hex').slice(0, 16)
    const cacheSlug = '__ledger__'
    const cacheDir = join(app.getPath('userData'), thumbCacheRoot(), cacheSlug)

    const outline =
      '---\ntitle: version preview\n---\n\n' + versions.map((v) => v.markdown).join('\n\n') + '\n'
    // Pool refs (img-/vid-) resolve against the vault so version renders show their images;
    // relative assets/ refs cannot resolve from a temp dir and render as-is (acceptable: the
    // version store keeps markdown only, exactly like the diff view).
    const resolved = resolveImageRefs(outline, vaultRoot)
    const work = join(tmpdir(), `tw-version-thumbs-${randomBytes(6).toString('hex')}`)
    mkdirSync(work, { recursive: true })
    const outlinePath = join(work, `${cacheSlug}-outline.md`)
    writeFileSync(outlinePath, resolved, 'utf8')
    // Staged versions can read pooled assets from their vault as well as the staging folder.
    const prepared = await prepareTalk(outlinePath, resolved, undefined, undefined, 'variant', undefined, {
      allowedAssetRoots: assetRootsFor(outlinePath, [vaultRoot])
    })
    if (!prepared) return null
    const rows = (prepared.rows ?? []) as Array<{
      source_line?: number | null
      render_hash?: string
      content_hash?: string
    }>

    // renderThumbnails addresses slides by deck INDEX, so pass every row in order; authored
    // rows (source_line set) map 1:1, in order, onto the versions that produced them —
    // synthesized cover/closing rows keep their own render_hash key and are simply unused.
    const authoredIndexes = rows
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.source_line != null)
      .map(({ i }) => i)
    const keyByRowIndex = new Map<number, string>()
    authoredIndexes.forEach((rowIndex, vi) => {
      if (vi < versions.length) keyByRowIndex.set(rowIndex, keyFor(versions[vi]))
    })
    const slides = rows.map((r, i) => ({
      key: keyByRowIndex.get(i) ?? r.render_hash ?? r.content_hash ?? `row-${i}`
    }))
    const rendered = await renderThumbnails({ fullHtml: prepared.model.fullHtml as string, slides, cacheDir })

    const out: Record<string, string> = {}
    versions.forEach((v, vi) => {
      if (vi >= authoredIndexes.length) return
      const key = keyFor(v)
      if (rendered[key]) out[v.file] = thumbUrl(cacheSlug, key, null)
    })
    try { rmSync(work, { recursive: true, force: true }) } catch { /* temp only */ }
    return out
  } catch (e) {
    console.error('[ledger:version-thumbnails]', e)
    return null
  }
})

// ── Present ────────────────────────────────────────────────────────────────

type PresentBuild = { slug: string; title: string; talkTitle: string; html: string; presentPath: string; preworkSlideIds?: string[]; slideOrder?: Array<{ id: string; title: string }>; startSlideId?: string; runExtras?: RunExtrasModel }

/**
 * Presenting a planned Run (work-files ticket 25): the Run's extra slides (from its Run record) go in, after
 * their chosen slides. The Run is looked up in the talk's own folder of the outline's vault (readRunForTalk):
 * an id that names no Run of this talk, or a Run without extra slides, presents the talk as it is. With a
 * pathway, its slides decide where an extra slide can go.
 */
function runCompileForPresent(outlinePath: string, runId: string | undefined, pathwayId: string | undefined): RunCompileOption | undefined {
  if (!runId) return undefined
  const vaultRoot = vaultRootFor(outlinePath)
  if (!vaultRoot) return undefined
  const slug = basename(outlinePath).replace('-outline.md', '')
  try {
    const extraSlides = readRunForTalk(vaultRoot, slug, runId)?.extraSlides
    if (!extraSlides?.length) return undefined
    const pathway = pathwayId ? readPathwayManifest(vaultRoot, slug).pathways.find((item) => item.id === pathwayId) : undefined
    return { id: runId, slideIds: pathway ? [...pathway.slideIds] : null, extraSlides }
  } catch { return undefined }
}

async function compileTalkForPresent(outlinePath: string, content: string, run?: RunCompileOption): Promise<Omit<PresentBuild, 'presentPath'>> {
  // Goes through the shared prepared-model memo: F5 right after an edit pause (same content the
  // strip just compiled with different defaults) still recompiles, but repeated F5s don't.
  // presenterClipRefs: the presenter window's deck alone keeps each video's authored reference (so
  // a recording can name the clip); every other compile has it stripped (compiler prepareSource).
  const prepared = await prepareTalk(outlinePath, content, timerSettings(), { presenterClipRefs: true, pictureText: pictureTextForCompile(outlinePath, content), ...(run ? { run } : {}) })
  if (!prepared) throw new Error('Compiler not found')
  // Ticket 08: the talk's pre-work section (compiler model.prework) — its slides are answered
  // before the session and never presented.
  const prework = prepared.model.prework as { slideIds?: unknown } | undefined
  const preworkSlideIds = Array.isArray(prework?.slideIds) ? prework.slideIds.filter((id): id is string => typeof id === 'string') : []
  const talkTitle = authoredTalkTitle(Array.isArray(prepared.model.slides) ? prepared.model.slides as Array<{ id?: unknown; title?: unknown }> : undefined, content)
  return {
    slug: prepared.slug,
    title: String((prepared.model.title as string) ?? prepared.slug),
    talkTitle,
    html: withTalkTitle(String(prepared.model.fullHtml ?? ''), talkTitle),
    preworkSlideIds,
    ...(run ? { runExtras: placedRunExtras(prepared.model) } : {}),
    slideOrder: (Array.isArray(prepared.model.slides) ? prepared.model.slides as Array<{ id?: unknown; title?: unknown }> : [])
      .map((slide) => ({ id: String(slide.id ?? ''), title: String(slide.title ?? '') }))
  }
}

// Generated output, written off the event loop by temporary file + rename (generated-file-write.ts):
// a presenter window or a reader never loads a half-written deck, and the path is returned only once
// the file is complete.
async function writeTalkPresentHtml(outlinePath: string, slug: string, html: string, allowTmpFallback: boolean, pathwayId?: string, runId?: string): Promise<string> {
  const talkDir = dirname(outlinePath)
  const pathwaySuffix = (pathwayId ? '-pathway-' + pathwayId.replace(/[^a-zA-Z0-9_-]/g, '-') : '')
    + (runId ? '-run-' + runId.replace(/[^a-zA-Z0-9_-]/g, '-') : '')
  let presentPath = join(talkDir, slug + pathwaySuffix + '-present.html')
  try {
    await writeGeneratedFile(presentPath, html)
  } catch (writeErr) {
    if (!allowTmpFallback) throw writeErr
    console.warn('[present] talk dir not writable, using tmpdir (iframes may 404):', writeErr)
    presentPath = join(tmpdir(), slug + pathwaySuffix + '-present.html')
    await writeGeneratedFile(presentPath, html)
  }
  return presentPath
}

async function buildTalkPresentFile(outlinePath: string, content: string, allowTmpFallback: boolean, pathwayId?: string, startSlideId?: string, runId?: string): Promise<PresentBuild> {
  const run = runCompileForPresent(outlinePath, runId, pathwayId)
  let compiled = await compileTalkForPresent(outlinePath, content, run)
  // Fix round S4: present-from-here on a pre-work step starts at the first talk slide after the
  // section, and the presenter's status line says so.
  const start = presentStartOutsidePrework(compiled.slideOrder ?? [], compiled.preworkSlideIds ?? [], startSlideId)
  if (start.notice) compiled = { ...compiled, html: injectPresenterNotice(compiled.html, start.notice) }
  if (pathwayId) {
    const vaultRoot = vaultRootFor(outlinePath)
    if (!vaultRoot) throw new Error('Choose a Vault before presenting a pathway.')
    const prepared = await prepareTalk(outlinePath, content, timerSettings(), run ? { run } : undefined)
    const manifest = readPathwayManifest(vaultRoot, compiled.slug)
    const resolved = resolvePathways(manifest.pathways, (prepared?.rows ?? []) as PathwaySlideRow[])
      .find((pathway) => pathway.id === pathwayId)
    if (!resolved) throw new Error('That pathway no longer exists.')
    const preworkIds = new Set(compiled.preworkSlideIds ?? [])
    // A Run's extra slides (ticket 25) join the pathway's slides, each after its chosen slide or at the end.
    const ids = withRunExtraIds(resolved.present.map((row) => row.slide_id).filter((id) => !preworkIds.has(id)), compiled.runExtras)
    compiled = { ...compiled, html: injectPathwayRuntime(compiled.html, ids, pathwayId) }
  } else if (compiled.preworkSlideIds?.length) {
    // Ticket 08: presenting skips the pre-work steps (the talk's own slide sequence never has them).
    compiled = { ...compiled, html: withoutPresenterSlides(compiled.html, compiled.preworkSlideIds) }
  }
  const presentPath = await writeTalkPresentHtml(outlinePath, compiled.slug, compiled.html, allowTmpFallback, pathwayId, run?.id)
  return { ...compiled, presentPath, startSlideId: start.slideId }
}

function talkBySlug(slug: string): TalkInfo | null {
  const vaultRoot = currentVaultRoot()
  if (!vaultRoot) return null
  return findTalks(vaultRoot).find((talk) => talk.slug === slug) ?? null
}

// A live web page on a slide (live-page-host.ts): one host per deck window TalkWeaver opens (loaded
// with ?livepage=1), the presenter's paired with its audience window's for following.
const livePageHosts = new Map<number, LivePageHost>()
const livePageAllowance = testLoopbackAllowance({ isPackaged: app.isPackaged, e2e: E2E, value: testNetworkOverride('TW_E2E_LIVE_PAGE_ALLOW') })
// The capture gallery (live-page-capture.ts): a deck window's saved views go to the talk main opened
// that window for (recorded here at attach time, never taken from the deck or the page), written by a
// process of their own started in the talk folder (live-page-capture-worker.ts).
// A Capture embed window (live-page-capture-window.ts) is also bound to the one slide and page it was
// opened for: the saver refuses any other.
const livePageTalks = new Map<number, { outlinePath: string; bound?: { slideId: string; pageUrl: string } }>()
const saveLivePageCapture = createLivePageCaptureSaver({
  talkOf: (deckId) => {
    const talk = livePageTalks.get(deckId)
    const root = talk ? writableTalkRoot(talk.outlinePath) : undefined
    return talk && root ? { root, outlinePath: talk.outlinePath, ...(talk.bound ? { bound: talk.bound } : {}) } : null
  },
  run: createLivePageCaptureRunner(join(__dirname, 'live-page-capture-worker.js'), forkLivePageCaptureChild),
  saved: (outlinePath) => preparedTalkCache.evictOutline(outlinePath),
  // The saved view's {capture} line (live-page-capture-markup.mjs) goes under the slide's page through
  // the one talk writer, as a transformation of the talk's CURRENT text: an open editor's buffer takes
  // it as one change (unsaved typing kept, one Undo step), a closed talk's file is written in place
  // under its lock. A slide whose id the compiler derives is found only in the text compiled
  // (live-page-capture.ts placeSavedView); a slide or page no longer in the talk leaves it untouched.
  place: (outlinePath, view) => placeSavedView({
    read: (p) => readTalkOutline(p),
    compiledSlides: async (p, text) => (await outlineTools()).compiledSlides(p, text),
    write: async (p, next) => {
      const result = await writeTalkOutline(p, next, 'live-page-capture')
      return result.ok ? { ok: true, changed: result.changed } : { ok: false, error: result.error }
    }
  }, outlinePath, view).finally(() => refreshLivePageSavedViews(outlinePath))
})
// Every open deck and Capture embed window of the talk is told its slide's saved views as the talk's
// text has them now (live-page-saved-views.ts): after an editor save, a placed view, a removed one.
function refreshLivePageSavedViews(outlinePath: string): void {
  if (!livePageTalks.size) return
  let canonical = ''
  try { canonical = canonicalOutlinePath(outlinePath) } catch { return }
  for (const [id, talk] of livePageTalks) {
    let same = false
    try { same = canonicalOutlinePath(talk.outlinePath) === canonical } catch { same = false }
    if (same) void livePageHosts.get(id)?.refreshSavedViews().catch(() => { /* the deck reloaded */ })
  }
}
const livePageSavedViewsOf = (outlinePath: string) => (slideId: string, pageUrl: string) => slideSavedViews({
  read: (p) => readTalkOutline(p),
  compiledSlides: async (p, text) => (await outlineTools()).compiledSlides(p, text),
  pictures: (p, items) => readCaptureEmbedViews(p, items)
}, outlinePath, slideId, pageUrl)
function attachLivePageHost(win: BrowserWindow, role: LivePageRole, outlinePath: string, bound?: { slideId: string; pageUrl: string }): LivePageHost | null {
  if (win.isDestroyed()) return null
  const id = win.webContents.id
  const existing = livePageHosts.get(id)
  if (existing) return existing
  const host = createLivePageHost(win as unknown as DeckWindow, role, {
    createView: (webPreferences) => new WebContentsView({ webPreferences }) as unknown as LiveView,
    sessionFor: (partition) => session.fromPartition(partition) as unknown as LivePageSession,
    allowance: livePageAllowance,
    devTools: !app.isPackaged,
    userAgent: app.userAgentFallback,
    newId: () => randomUUID(),
    capture: { encode: encodeCapture, save: (request) => saveLivePageCapture(id, request), views: livePageSavedViewsOf(outlinePath) }
  })
  livePageHosts.set(id, host)
  livePageTalks.set(id, { outlinePath, ...(bound ? { bound } : {}) })
  win.once('closed', () => { livePageHosts.delete(id); livePageTalks.delete(id) })
  return host
}
quitSequence.add({ name: 'Stop transcription', stage: 'before-quit', timeoutMs: 0, run: stopActiveTranscription })
quitSequence.add({ name: 'Dispose live page hosts', stage: 'before-quit', timeoutMs: 0, run: disposeAllLivePageHosts })

// Capture embed… (live-page-capture-window.ts): one window at a time, for one slide's web page, opened
// by an editor window for the talk it has open. It closes when that editor closes or asks (another
// talk, another request). Its page has no preload: the live page and the capture are the host's.
let captureEmbed: { win: BrowserWindow; opener: number } | null = null
function closeCaptureEmbed(): void {
  const open = captureEmbed
  captureEmbed = null
  if (open && !open.win.isDestroyed()) open.win.close()
}
ipcMain.handle('live-page:open-capture', async (event, raw: unknown) => {
  const opener = BrowserWindow.fromWebContents(event.sender)
  const checked = checkCaptureEmbedRequest(raw, { writableTalkRoot: (p) => writableTalkRoot(p), allowance: livePageAllowance })
  if (!checked.ok) return checked
  const { request } = checked
  // Only an editor window, for the talk it has open (never a deck, the page, or another talk).
  const editor = opener ? editorWindowForOutline(request.outlinePath) : null
  if (!opener || !editor || editor.win !== opener) return { ok: false, message: CAPTURE_EMBED_TEXT.noEditor }
  closeCaptureEmbed()
  const alts = (raw as { alts?: unknown }).alts
  const views = readCaptureEmbedViews(request.outlinePath, request.images.map((image, i) => ({ image, alt: Array.isArray(alts) && typeof alts[i] === 'string' ? alts[i] : '' })))
  const win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 760, minHeight: 520,
    title: 'Capture embed',
    ...(E2E ? { show: false } : {}),
    backgroundColor: '#f7f3ea',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false }
  })
  captureEmbed = { win, opener: opener.webContents.id }
  registerWindowKind(win, 'capture-embed')
  // The page is the app's own and never goes anywhere else.
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  attachLivePageHost(win, 'presenter', request.outlinePath, { slideId: request.slideId, pageUrl: request.pageUrl })
  let host = ''
  try { host = new URL(request.pageUrl).host } catch { /* checked */ }
  win.webContents.once('did-finish-load', () => {
    if (win.isDestroyed()) return
    win.webContents.executeJavaScript(captureEmbedInitScript({ slideId: request.slideId, pageUrl: request.pageUrl, title: request.title, host, views }), false).catch(() => {})
  })
  const onOpenerClosed = (): void => { if (captureEmbed?.win === win) closeCaptureEmbed() }
  opener.once('closed', onOpenerClosed)
  win.once('closed', () => { if (captureEmbed?.win === win) captureEmbed = null; if (!opener.isDestroyed()) opener.removeListener('closed', onOpenerClosed) })
  await win.loadURL(captureEmbedPageUrl(process.env['ELECTRON_RENDERER_URL'], __dirname))
  return { ok: true }
})
// The editor switched talk or slide set: its Capture embed window closes (no other window can ask).
ipcMain.handle('live-page:close-capture', (event) => {
  if (captureEmbed && captureEmbed.opener === event.sender.id) closeCaptureEmbed()
  return true
})

/** A presented talk's planned Run, from the talk's own vault; null when it is not there or cannot be read. */
function plannedRunOf(outlinePath: string, runId: string): ReturnType<typeof readRunForTalk> | null {
  const vaultRoot = vaultRootFor(outlinePath)
  if (!vaultRoot) return null
  try { return readRunForTalk(vaultRoot, basename(outlinePath).replace('-outline.md', ''), runId) } catch { return null }
}
/** Canonical link, or retained success only while this outline still cannot store a frontmatter link. */
function outlineUrlOnDisk(outlinePath: string): string | null {
  try {
    const current = readFileSync(outlinePath, 'utf8')
    const url = readHandoutUrl(current)
    if (url) return url
    const retained = presenterPublications.talkUrl(outlinePath)
    return retained && stampHandoutUrl(current, retained) === current ? retained : null
  } catch { return null }
}


// The presenter's More → Refresh with latest edits (presenter redesign ticket 05): the same
// refresh-in-place ⌘R runs, for the deck window that asked.
ipcMain.handle('present:refresh-deck', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (win && !win.isDestroyed()) await refreshDeckFromEditor(win)
})

// ⌘E in a live deck window (presenter / presentation window): bring the editor window to the front
// and jump it to this slide. The bridge sends the deck's current slide — its ledger id AND compiled
// index — and the renderer resolves whichever it can. The deck window is left open (recording, if
// any, keeps running); the user closes it themselves. No-op if the editor window is gone.
ipcMain.handle('present:edit-slide', (event, payload: { slideId?: string; index?: number }) => {
  // Target the editor window that has this deck's talk active (or the last-focused one as fallback).
  const deckInfo = presentWindows.get(event.sender.id)
  const win = targetEditorFor(deckInfo?.outlinePath ?? null)
  if (!win || win.isDestroyed()) return { ok: false }
  if (win.isMinimized()) win.restore()
  if (!E2E) win.show()
  win.focus()
  win.webContents.send('present:edit-slide', payload)
  return { ok: true }
})

// New editor window (⌘N) — for working on two presentations at once. A given talk can only be active
// in one window (window:claim-talk enforces it), so two windows always hold two different talks.
ipcMain.handle('window:new', () => { createWindow(); return { ok: true } })

// Right-click "Open in new window" (and the palette command): the same route as ⌘N then opening the
// file, in one step. A talk already open in any window (including the asking one) is focused instead
// (one writer per talk file); otherwise a new window starts and takes `target` from main once it has
// loaded its talk list (window:take-open-request — pull, so nothing is lost to a load race).
const openRequests = createOpenRequests((p) => outlineIdentity(p).key, (wcId) => { const w = editorWindows.get(wcId)?.win; return !!w && liveWindow(w) })
ipcMain.handle('window:open-in-new-window', (_event, raw: unknown) => {
  const target = parseOpenInNewWindowTarget(raw)
  if (!target) return { ok: false, reason: 'bad-target' }
  const refusal = refuseOpenTarget(target, { outlineRefused: (p) => outlineRefused(p), hasVault: (id) => !!vaultRegistry.get(id) })
  if (refusal) return { ok: false, reason: refusal }
  if (target.kind === 'talk' && mutationBlocks(target.outlinePath)) return {ok:false,reason:'mutation-pending'}
  if (target.kind === 'folder') {
    const root = rootOfVault(target.vaultId)
    if (root && mutationBlocks(join(root,target.topic))) return {ok:false,reason:'mutation-pending'}
  }
  if (target.kind === 'talk') {
    // Open in any window, or in a window still starting for it (it has not claimed the talk yet).
    const startingId = openRequests.startingFor(target.outlinePath)
    const holder = editorEntryForOutline(editorWindows.values(), target.outlinePath, liveWindow)?.win
      ?? (startingId !== null ? editorWindows.get(startingId)?.win ?? null : null)
    const decision = decideOpenInNewWindow(holder)
    if (decision.action === 'focus') {
      const wc = decision.window.webContents
      const ownedPath = editorWindows.get(wc.id)?.outlinePath
      if (target.slide && ownedPath) wc.send('window:open-slide', { outlinePath: ownedPath, slide: target.slide })
      bringToFront(decision.window)
      return { ok: true, focused: true }
    }
  }
  const win = createWindow()
  const wcId = win.webContents.id
  openRequests.start(wcId, target)
  win.on('closed', () => { openRequests.closed(wcId) })
  return { ok: true, focused: false }
})
ipcMain.handle('window:take-open-request', (event) => openRequests.take(event.sender.id))

// Same-talk guard (block-and-focus). The renderer calls this before switching a window to `outlinePath`.
// If ANOTHER editor window already has that talk active, focus it and refuse (the renderer keeps its
// current talk); otherwise record it as this window's active talk. null releases (window has no talk).
function claimTalkForWindow(senderId:number, outlinePath:string|null, { pendingGallery = false } = {}) {
  if ((movedEditorReceipts.has(senderId) && !movedEditorReceipts.get(senderId)!.settled) || [...managementMutations.values()].some(m => m.owner === senderId) || (outlinePath && mutationBlocks(outlinePath))) return {ok:false, reason:'mutation-pending'}
  const entry = editorWindows.get(senderId)
  openRequests.claimed(senderId) // any claim attempt ends this window's "starting" state
  // Opening a talk does not enrol it, but it does keep an enrolled talk alive (ADR-0024 §2).
  if (outlinePath) { try { noteAppOpen(outlinePath) } catch { /* never block opening a talk */ } }
  // Compared by file identity (device + inode), so a talk reached through a symlinked outline or
  // folder, or through a second hard link, is still one talk: two windows on one file would hold two
  // buffers and two save queues (ticket 07, third review; one-writer spec D3).
  if (outlinePath) {
    const holder = otherEditorHolding(outlinePath, entry?.win)
    if (holder) {
      bringToFront(holder)
      return { ok: false, reason: 'open-elsewhere' }
    }
  }
  if (entry) {
    // The outgoing talk is no longer watched for outside changes (its baseline is kept for a grace
    // period, so its last flush save is still checked); the editor's load of the new talk tracks it.
    if (entry.outlinePath !== outlinePath) {
      abortSlidePreviews(senderId)
      cancelEditorThumbnails(String(senderId))
      const source = editorJournalSources.get(senderId)
      if (source) source.loadedFile = undefined
    }
    if (entry.outlinePath && entry.outlinePath !== outlinePath) outlineDiskGuard.release(String(senderId))
    editorWindows.set(senderId, {...entry, outlinePath})
    if (!pendingGallery && !galleryReservations.has(senderId)) openTalks.set(senderId, outlinePath)
    if (outlinePath) retiredMovePaths.get(senderId)?.delete(outlinePath)
  }
  return { ok: true }
}
ipcMain.handle('window:recover-moved-talk', (event, from:string) => {
  const receipt = validMoveReceipt(event.sender.id, from)
  if (!movedEditorReceipts.has(event.sender.id) || movedEditorReceipts.get(event.sender.id)!.from !== from) return {kind:'no-receipt'}
  const talk = receipt && talkInfoFor(dirname(receipt.to))
  return talk ? {kind:'recoverable', talk} : {kind:'revoked', retired:movedEditorReceipts.get(event.sender.id)!.retired === true, reason:'The original vault or moved file is no longer available with its original identity.'}
})
ipcMain.handle('window:adopt-moved-talk', (event, from: string, to: string) => {
  const receipt = validMoveReceipt(event.sender.id, from, to)
  if (!receipt) return {ok:false}
  receipt.settled = true
  receipt.adoptionRevision = (receipt.adoptionRevision ?? 0) + 1
  return {ok:true, ...(receipt.movedText !== undefined && readFileSync(to, 'utf8') === receipt.movedText ? {destinationText:receipt.movedText} : {})}
})
ipcMain.handle('window:preserve-moved-talk', async (event, from:string, text:string) => {
  const receipt = movedEditorReceipts.get(event.sender.id)
  const entry = editorWindows.get(event.sender.id)
  if (!receipt || receipt.from !== from || !entry || entry.win.isDestroyed() || (!receipt.retired && entry.outlinePath !== receipt.to) || typeof text !== 'string') return {ok:false}
  await outlineRecovery.save(receipt.to, text)
  return {ok:movedEditorReceipts.get(event.sender.id) === receipt && !entry.win.isDestroyed()}
})
// The workspace first stops its old save queue, then preserves the live buffer here.
ipcMain.handle('window:retire-moved-talk', async (event, from:string, text:string) => {
  const receipt = movedEditorReceipts.get(event.sender.id)
  const entry = editorWindows.get(event.sender.id)
  if (!receipt || receipt.from !== from || !entry || entry.win.isDestroyed() || (!receipt.retired && entry.outlinePath !== receipt.to) || typeof text !== 'string') return {ok:false}
  const ownerPath = entry.outlinePath
  const adoptionRevision = receipt.adoptionRevision
  await outlineRecovery.save(receipt.to, text)
  if (movedEditorReceipts.get(event.sender.id) !== receipt || editorWindows.get(event.sender.id) !== entry || entry.win.isDestroyed() || entry.outlinePath !== ownerPath || receipt.adoptionRevision !== adoptionRevision) return {ok:false}
  const paths = retiredMovePaths.get(event.sender.id) ?? new Set<string>()
  paths.add(receipt.from); paths.add(receipt.to)
  retiredMovePaths.set(event.sender.id, paths)
  entry.outlinePath = null
  openTalks.set(event.sender.id, null)
  receipt.retired = true
  receipt.settled = true
  return {ok:true}
})
ipcMain.handle('window:claim-talk', (event, outlinePath:string|null) => {
  if (galleryReservations.has(event.sender.id)) return {ok:false, reason:'pending-settlement'}
  const result = claimTalkForWindow(event.sender.id,outlinePath)
  if (result.ok) { movedEditorReceipts.delete(event.sender.id); galleryReservations.delete(event.sender.id); galleryClaimEpochs.delete(event.sender.id); establishedGalleryClaims.delete(event.sender.id) }
  return result
})

// Refresh-in-place (⌘R): the editor hands back the talk's current content; recompile it and reload
// the deck window at the slide it was on. Reuses the present-from-here hash so the reload lands in
// place. The preload persists across loadFile, so the ⌘E/⌘R bridges re-mount automatically.
ipcMain.handle('present:rebuild', async (_event, deckWcId: number, outlinePath: string, content: string, slideId?: string) => {
  const refusal = outlineRefused(outlinePath) // writes beside the outline: refuse one outside the vault
  if (refusal) return { ok: false, error: refusal }
  const block = unresolvedTriggerBlock(content)
  if (block) return { ok: false, error: block.message }
  try {
    const deck = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.id === deckWcId)
    if (!deck) return { ok: false }
    const info = presentWindows.get(deckWcId)
    const { presentPath, title, talkTitle } = await buildTalkPresentFile(outlinePath, content, true, info?.pathwayId, undefined, info?.runId)
    const mode = info?.mode
    // Cache-bust (_r) so this is a REAL navigation, not a same-URL no-op that skips the fresh file.
    const query: Record<string, string> = mode === 'presenter' ? { presenter: '1', session: randomUUID() } : mode === 'audience' ? { audience: '1' } : {}
    query.livepage = '1'
    if (info?.retake) query.retake = '1'
    query._r = String(++presentReloadNonce)
    const loadOpts: { query: Record<string, string>; hash?: string } = { query }
    if (slideId) loadOpts.hash = slideId
    if (mode === 'presenter') await prepareRecordingRefresh(deck.webContents)
    try { await deck.loadFile(presentPath, loadOpts) } catch (error) { cancelRecordingRefresh(deck.webContents); throw error }
    if (mode === 'presenter' && !deck.isDestroyed()) deck.setTitle(presentWindowTitle(mode, title, talkTitle))
    if (!deck.isDestroyed() && presenterAudienceWindows.has(deck)) {
      await openDeckAudience(deck)
      if (!E2E && !deck.isDestroyed()) deck.focus()
    }
    // Confirm once the fresh page has loaded (the bridge re-mounts + registers its hint listener by then).
    if (!deck.isDestroyed()) deck.webContents.send('present:hint', '✓ Refreshed with your latest edits')
    return { ok: true }
  } catch (e) {
    console.error('[present:rebuild]', e)
    return { ok: false, error: String(e) }
  }
})

ipcMain.handle('replay:build', async (_event, talkSlug: string): Promise<{ success: boolean; url?: string; error?: string }> => {
  try {
    const slug = String(talkSlug || '').trim()
    if (!slug) return { success: false, error: 'Missing Talk slug' }
    const talk = talkBySlug(slug)
    if (!talk) return { success: false, error: 'Talk not found' }
    const content = readFileSync(talk.outlinePath, 'utf8')
    const blocked = unresolvedOutboundFailure(content)
    if (blocked) return blocked
    const built = await buildTalkPresentFile(talk.outlinePath, content, false)
    return {
      success: true,
      url: `twpresent://${encodeURIComponent(built.slug)}/${encodeURIComponent(basename(built.presentPath))}?replay=1&audience=1`
    }
  } catch (e) {
    console.error('[replay:build]', e)
    return { success: false, error: String(e) }
  }
})

// Presentation recording IPC (recording:context + recording:save). Registered once; the
// deps are read lazily per call, so this is safe at module scope (app not yet ready).
registerRecordingIpc({
  takesEnabled: () => TAKES_ENABLED,
  // The Mac a new Run's recording is on (0.45): the name this computer is listed under for the live service.
  computerName: () => computerName(),
  configuredFfmpeg: () => expandHomePath(transcriptionSettings().ffmpeg.trim()),
  compilerDir: () => getCompilerPath(),
  userDataDir: () => app.getPath('userData'),
  vaultRoot: () => writableVaultRoot() ?? null, // writes: only a vault folder that is there (ticket 07)
  openVaultRoots: () => availableVaults().map((vault) => vault.root),
  hasUnavailableOpenVaults: () => vaultRegistry.list().some((vault) => vault.open && vaultAvailability.isUnavailable(vault.id)),
  retirePlaybackCopies: (sessionId) => removePlaybackCopies(app.getPath('userData'), sessionId),
  // A presenter window's recording, Run and stream marker go to the vault of the talk it presents (issue 256).
  presenterVault: (wcId) => {
    const info = presentWindows.get(wcId)
    return info ? presentedTalkVault(presentedVaultDeps, info.outlinePath) : undefined
  },
  writableVault: (root) => {
    const vault = availableVaults().find((v) => v.root === root)
    return vault ? writableRoot(vault.root, rootFs) ?? undefined : undefined
  },
  discardThresholdMs: () => Math.max(0, Number(getConfig('recordingDiscardMs', 20000)) || 20000),
  microphone: () => { const name = getConfig('recordingMicrophone', '') as unknown; return typeof name === 'string' ? name : '' },
  setMicrophone: (name) => writeConfig({ recordingMicrophone: name || undefined }),
  recordingDevices: () => getConfig('recordingDevices', null),
  setRecordingDevices: value => writeConfig({ recordingDevices: value, recordingCamera: (value as { camera?: string })?.camera, recordingMicrophone: (value as { microphone?: string })?.microphone }),
  captureChoice: () => getConfig('recordingCapture', 'voice') ?? 'voice',
  setCaptureChoice: value => writeConfig({ recordingCapture: value }),
  storage: () => recordingStorage(),
  testMode: () => process.env.TW_REC_TEST === '1',
  beforeCloseWindow: async (id, action) => {
    const record = attachLiveWindow(id)
    if (record && !['ended', 'expired'].includes(record.status)) {
      if (action !== 'end' && action !== 'keep') return { ok: false, error: 'Choose whether to end the live session or keep it live.' }
      if (action === 'end') await liveSessions!.end(id)
    }
    liveSessions?.detach(id)
    return { ok: true }
  },
  // A saved run changes the vault's presentation facts (last delivered); ping every window so
  // the panel and the status-bar dates refresh WITHOUT a reload (T29). Reuses the existing
  // 'talk meta changed' channel — pathways already ride it.
  onSessionSaved: (saved) => {
    void transcribeSavedRun(saved).catch(()=>console.warn('[transcription] Saved Run is intact; words could not be started. Retry from the Run.'))
    notifyTalkMetaUpdated()
    // Reactions ticket 06: the Run file may exist only now; a live session bound to it writes its
    // history at once instead of waiting for its 30 s retry.
    liveSessions?.runSaved(saved.talkSlug, saved.runId)
    // A delivery saved onto its Run: post-work that opens when the session ends opens now (ticket 19).
    if (saved.kind === 'delivery') openPostWorkFor(saved.talkSlug, saved.runId, saved.vaultRoot ?? null)
  },
})

// TalkWeaver History IPC (handout URLs + cached live checks). Registered once; deps are lazy.
// The Tools window's Work files view (work-files ticket 06): the `Work files/` folder, who names each file, which Runs carry it. Read only.
// `work-files:list` (vaultId?) → { folder, items } | null (null: no vault is open). Never throws into the renderer.
// With a vault id (the editor's strips, ticket 08): that open vault's files, null for an unknown, closed or
// unavailable vault — never another vault's. Without one: the current vault, as the Work files view lists it.
ipcMain.handle('work-files:list', async (_event, vaultId?: unknown) => {
  try {
    if (typeof vaultId === 'string' && vaultId !== '') {
      const root = rootOfVault(vaultId) ?? null
      return listWorkFilesFor(root, root ? await listIndexedTalks(root) : [])
    }
    // No vault named (the Tools window's Work files view): every open vault's files, each tagged with its vault.
    const vaults = availableVaults()
    const views = new Map(vaultViews().map((v) => [v.id, v.name]))
    const talks = new Map<string, Awaited<ReturnType<typeof listIndexedTalks>>>()
    for (const v of vaults) talks.set(v.root, await listIndexedTalks(v.root))
    // A New work file goes to the vault of the talk open in the last-focused editor window, else the current vault.
    const openTalk = mainWindow && !mainWindow.isDestroyed() ? editorWindows.get(mainWindow.webContents.id)?.outlinePath ?? null : null
    const openTalkVault = vaults.find((v) => v.id === vaultIdOf(openTalk))
    const newFileVaultId = openTalkVault?.id ?? (writableVaultRoot() ? vaultRegistry.primary()?.id : undefined) ?? vaults[0]?.id
    return listWorkFilesAcross(vaults.map((v) => ({ id: v.id, name: views.get(v.id) ?? v.id, root: v.root })), (root) => talks.get(root) ?? [], newFileVaultId)
  } catch (error) {
    console.error('[work-files] list failed', error)
    return null
  }
})
// Work-files ticket 07: make a new work file / add a step to one. Writes only into the vault's `Work files/` folder.
// `work-files:create` ({ title, presetId?, adds?, vaultId? }) and `work-files:add-step` ({ fileName, add, vaultId? }) → { ok, fileName, relPath } | { ok: false, error }.
// A request naming a vault writes into that open vault only (writableRootOfVault: no fallback to the first vault);
// without one it is the current vault, as before.
ipcMain.handle('work-files:create', (event, input) => {
  const i = input && typeof input === 'object' ? input : {}
  const root = workFileWriteRoot(i.vaultId, writableRootOfVault)
  if (!root) return { ok: false, error: i.vaultId ? 'That vault is not open.' : 'No vault is open.' }
  const release = reserveManagementMutation(event.sender.id, [join(root, 'Work files')])
  if (!release) return { ok: false, error: 'A folder operation is pending.' }
  try { return createWorkFile(root, i) } finally { release() }
})
ipcMain.handle('work-files:add-step', (event, input) => {
  const i = input && typeof input === 'object' ? input : {}
  const root = workFileWriteRoot(i.vaultId, writableRootOfVault)
  if (!root) return { ok: false, error: i.vaultId ? 'That vault is not open.' : 'No vault is open.' }
  const release = reserveManagementMutation(event.sender.id, [join(root, 'Work files')])
  if (!release) return { ok: false, error: 'A folder operation is pending.' }
  try { return addWorkFileStep(root, i.fileName, i.add) } finally { release() }
})
// 2026-10-19 prework-responses design: `work-files:set-step-local` ({ fileName, stepId, local, vaultId? }) writes or takes out
// the step's `{local}` (Local only / Sent to you). Every field is checked in setWorkFileStepLocal. The vault rule is add-step's:
// a named vault must be open (no fallback to the first vault); without one it is the current vault.
ipcMain.handle('work-files:set-step-local', (event, input) => {
  const i = input && typeof input === 'object' ? input : {}
  const root = workFileWriteRoot(i.vaultId, writableRootOfVault)
  if (!root) return { ok: false, error: i.vaultId ? 'That vault is not open.' : 'No vault is open.' }
  const release = reserveManagementMutation(event.sender.id, [join(root, 'Work files')])
  if (!release) return { ok: false, error: 'A folder operation is pending.' }
  try { return setWorkFileStepLocal(root, i.fileName, i.stepId, i.local) } finally { release() }
})
// Work-files ticket 28: the Layout Doctor's "Move to a work file" for a retired `{prework}` section.
// `work-files:move-prework` ({ outlinePath }) → { ok, fileName, relPath, id, stepIds } | { ok: false, error }. The work file is written into the
// talk's own vault; the outline goes through the one outline writer (talk-writer.ts), so an open editor applies it to its own
// buffer. Unstamped steps take the ids the compiler resolves for them (adaptMarkdownOutlineV2, the talk's own compile path).
// If either write fails the section stays (see main/prework-move.ts).
ipcMain.handle('work-files:move-prework', async (event, input) => {
  const outlinePath = input && typeof input === 'object' ? (input as { outlinePath?: unknown }).outlinePath : undefined
  // In an open vault (so the work file goes to the talk's own vault), and through the outline-writing guard: an
  // `*-outline.md` whose REAL path is inside that vault (a link to a file outside it is refused).
  if (typeof outlinePath !== 'string' || !insideVault(outlinePath) || outlineRefused(outlinePath)) return { ok: false, error: 'That talk is not in an open vault.' }
  const root = writableTalkRoot(outlinePath)
  if (!root) return { ok: false, error: 'The talk’s vault is not available, so nothing was changed.' }
  const release = reserveManagementMutation(event.sender.id, [dirname(outlinePath), join(root, 'Work files')])
  if (!release) return { ok: false, error: 'A folder operation is pending.' }
  try {
  let adapters: { adaptMarkdownOutlineV2: (markdown: string, fallbackTitle: string, defaults?: unknown) => { prework?: { steps?: Array<{ id: string; sourceLine: number | null }> } | null } }
  try {
    adapters = await import(pathToFileURL(join(getCompilerPath(), 'lib/08-source-adapters.mjs')).href)
  } catch {
    return { ok: false, error: 'The talk could not be read, so nothing was changed.' }
  }
  const slug = basename(outlinePath).replace('-outline.md', '')
  const moved = await movePreworkToWorkFile(root, outlinePath, writeTalkOutline, (text) => adapters.adaptMarkdownOutlineV2(text, slug, undefined)?.prework?.steps ?? null)
  if (moved.ok || moved.keptFile) {
    frontmatterCache.delete(outlinePath)
    invalidateTalkCache(outlinePath)
    invalidateMetadataCaches()
    invalidateLayoutDoctorCache()
    notifyTalkMetaUpdated()
  }
  if (!moved.ok) return { ok: false, error: moved.error }
  return { ok: true, fileName: moved.fileName, relPath: moved.relPath, id: moved.id, stepIds: moved.stepIds }
  } finally { release() }
})
registerHistoryIpc({
  userDataDir: () => app.getPath('userData'),
  computerName: () => computerName(),
  vaultRoot: () => writableVaultRoot() ?? null, // writes: only a vault folder that is there (ticket 07)
  // A planned Run lives in its talk's vault: a request naming a vault writes there, only while it is open and there.
  runVault: (vaultId) => runVaultFor(vaultId),
  sourceForPlan: async (senderId, input) => {
    const claim=input as {vaultId?:string;talkSlug?:string;sourceOutline?:unknown}
    const outline=editorWindows.get(senderId)?.outlinePath
    if(!outline || !claim?.talkSlug)return undefined
    const source=await verifiedRunSource(outline,claim.talkSlug)
    if(editorWindows.get(senderId)?.outlinePath!==outline)throw Error('run-source-changed')
    const root=writableRootFor(outline)
    if((claim.vaultId ? vaultRegistry.get(claim.vaultId)?.root : writableVaultRoot())!==root)return undefined
    if(claim.sourceOutline!==undefined && claim.sourceOutline!==source)throw Error('run-source-conflict')
    return source
  },
  hasTalk: (root, talkSlug) => talkInVault(root, talkSlug) !== null,
  openVaults: () => vaultRegistry.list().filter((v) => v.open).length,
  readVault: (vaultId) => rootOfVault(vaultId),
  listTalks: (root) => listIndexedTalks(root),
  testMode: () => process.env.TW_REC_TEST === '1',
  // Work-files ticket 13: a changed opening or closing time reaches the work already sent (a later
  // closing time reopens it). In the background: the plan is saved whether or not the service answers.
  // Then post-work owed now is opened (ticket 19 review round 2: a delivered Run's post-work changed from a
  // set time to when the session ends opens now), in the vault the Run was saved in.
  onPlannedRunUpdated: (talkSlug, runId, vaultRoot) => {
    void runPrework().syncWindows(talkSlug, runId, vaultRoot).then((results) => {
      for (const result of results) if (!result.ok) console.warn(`[prework] ${result.phase}-work times not sent: ${result.error}`)
      if (results.some((result) => result.ok && !result.unchanged)) notifyTalkMetaUpdated()
    }).catch(() => console.warn('[prework] work times not sent'))
      .finally(() => openPostWorkFor(talkSlug, runId, vaultRoot))
  }
})

let preciseModels: AlignmentModels | undefined
function alignmentModels(): AlignmentModels {
  const supported=process.platform!=='win32' && (process.platform!=='darwin' || Number(process.getSystemVersion().split('.')[0])>=14)
  return preciseModels ??= new AlignmentModels(supported?readAlignmentManifests(app.isPackaged ? join(process.resourcesPath,'alignment-models') : join(app.getAppPath(),'resources','alignment-models')):[],app.getPath('userData'),()=>{
    void alignmentModels().status().then(rows=>{const w=sharedSettings?.host.settingsWindow() as BrowserWindow|null|undefined;if(w && !w.isDestroyed())w.webContents.send('alignment:models-changed',rows)})
  },supported?undefined:process.platform==='win32'?'Precise word timing is not available on Windows yet.':'Precise word timing requires macOS 14 or newer.')
}
const wordAlignment = createAlignmentService({root:()=>writableVaultRoot()??null,isRootAvailable:root=>root===null || availableVaults().some(v=>v.open && v.root===root && !!writableRoot(v.root,rootFs)),userData:()=>app.getPath('userData'),ffmpeg:()=>{const f=resolveFfmpeg({configured:expandHomePath(transcriptionSettings().ffmpeg.trim()),shipped:shippedFfmpegCandidates({platform:process.platform,resourcesPath:process.resourcesPath??null,appPath:app.getAppPath(),packaged:app.isPackaged}),system:systemFfmpegCandidates(process.platform),exists:existsSync});return f.found?f.path:null},models:alignmentModels,worker:alignmentUtility,notify:state=>{const w=toolsWindow;if(w && !w.isDestroyed())w.webContents.send('alignment:state',state)}})
async function alignAfterTranscription(slug:string,sid:string,home?:string|null):Promise<void>{
  const capturedRoot=home===undefined?writableVaultRoot()??null:home,capturedData=app.getPath('userData')
  const target=transcriptPathForAlignment(capturedRoot,capturedData,slug,sid)
  if(!target.ok)return
  try{const t=JSON.parse(readFileSync(target.path,'utf8')),m=alignmentModels().manifest(t.locale??'');if(m && await alignmentModels().store.usable(modelPinForAlignment(m)) && (capturedRoot===null || availableVaults().some(v=>v.open && v.root===capturedRoot && !!writableRoot(v.root,rootFs))) && app.getPath('userData')===capturedData)wordAlignment.enqueue(slug,sid,capturedRoot)}catch{}
}
ipcMain.handle('alignment:run',(event,slug:unknown,sid:unknown,home:unknown)=>{if(event.sender!==toolsWindow?.webContents)return{ok:false,error:'Open the Run in Studio to align its words.'};if(home!==undefined && home!==null && typeof home!=='string')return{ok:false,error:'Invalid Run vault.'};return wordAlignment.run(slug,sid,home as string|null|undefined)})
ipcMain.handle('alignment:status',(event,slug:unknown,sid:unknown,home:unknown)=>{if(event.sender!==toolsWindow?.webContents || home!==undefined && home!==null && typeof home!=='string')return null;return wordAlignment.status(slug,sid,home as string|null|undefined)})
ipcMain.handle('alignment:get',(event,slug:unknown,sid:unknown,home:unknown)=>{if(event.sender!==toolsWindow?.webContents || home!==undefined && home!==null && typeof home!=='string')return null;return wordAlignment.read(slug,sid,home as string|null|undefined)})
ipcMain.handle('alignment:cancel',(event,slug:unknown,sid:unknown,home:unknown)=>{if(event.sender!==toolsWindow?.webContents)return{ok:false,error:'Open Studio to cancel alignment.'};if(typeof slug!=='string' || typeof sid!=='string' || home!==undefined && home!==null && typeof home!=='string')return{ok:false,error:'Invalid Run.'};return wordAlignment.cancel(slug,sid,home as string|null|undefined)?{ok:true}:{ok:false,error:'The Run’s vault is unavailable.'}})
quitSequence.add({ name: 'Stop word alignment', stage: 'before-quit', timeoutMs: 0, run: () => wordAlignment.quit() })
ipcMain.handle('alignment:models',()=>alignmentModels().status())
handleFromSettingsWindow('alignment:download',()=>({ok:false,error:'Use Settings to download a model.'}),async (_event,language:unknown)=>{
  try{await alignmentModels().change(language,'download');return{ok:true}}catch{return{ok:false,error:'The download failed or was cancelled. Retry when connected.'}}
})
handleFromSettingsWindow('alignment:install',()=>({ok:false,error:'Use Settings to install a model.'}),async (event,language:unknown)=>{
  if(typeof language!=='string' || alignmentModels().manifest(language)?.source!=='local')return{ok:false,error:'No local model entry for this language.'}
  const picked=await dialog.showOpenDialog({title:'Install precise word timing model',properties:['openFile'],filters:[{name:'ONNX model',extensions:['onnx']}]})
  if(picked.canceled || !picked.filePaths[0])return{ok:false,error:'Cancelled'}
  if(!fromSettingsWindow(event))return{ok:false,error:'Settings closed; file not installed.'}
  try{await alignmentModels().change(language,'install',picked.filePaths[0]);return{ok:true}}catch{return{ok:false,error:'The file does not match the verified model, or installation was cancelled.'}}
})
handleFromSettingsWindow('alignment:remove',()=>({ok:false,error:'Use Settings to remove a model.'}),async (_event,language:unknown)=>{
  try{await alignmentModels().change(language,'remove');return{ok:true}}catch{return{ok:false,error:'Cancel the model operation before removing it.'}}
})
handleFromSettingsWindow('alignment:cancel-download',()=>({ok:false,error:'Use Settings to cancel a download.'}),(_event,language:unknown)=>{alignmentModels().cancel(language);return{ok:true}})
quitSequence.add({ name: 'Cancel precise model downloads', stage: 'before-quit', timeoutMs: 0, run: () => preciseModels?.store.cancelAll() })

function transcriptVaultForHome(home:unknown):string|null|undefined {
  if(home===null)return null
  if(typeof home!=='string')return undefined
  const vault=availableVaults().find(v=>v.open && v.root===home)
  return vault?writableRoot(vault.root,rootFs)??undefined:undefined
}
// Transcription IPC (Parakeet bridge + transcript store). Registered once; deps are lazy.
registerTranscriptionIpc(ipcMain, {
  vaultForHome: transcriptVaultForHome,
  savedRunDeps: (senderId, runId) => {
    const home = savedRecordingHome(senderId, runId)
    return home ? savedTranscriptionDeps(home.root) : null
  },
  jobOwner: userTranscriptionJobOwner,
  userDataDir: () => app.getPath('userData'),
  vaultRoot: () => writableVaultRoot() ?? null, // writes: only a vault folder that is there (ticket 07)
  config: () => transcriptionSetup().quickStatus().paths,
    selection: transcriptionSettings,
  nativeHelper: transcriptionExecutable,
    alignAfterTranscription,
    nativeAvailable: (locale: string) => nativeLocaleAvailable(nativeSpeechHelper(),locale),
  readiness: () => transcriptionSetup().quickStatus(),
  testMode: () => process.env.TW_REC_TEST === '1'
})

/** Slice 1 calls only this after the audio Run is durably saved. */
async function transcribeSavedRun(saved: {talkSlug:string;runId:string;vaultRoot?:string|null}): Promise<void> {
  const root = saved.vaultRoot ?? null
  if (!recordedSegmentPaths(app.getPath('userData'),saved.runId,readRecordingSource(root,app.getPath('userData'),saved.talkSlug,saved.runId)).length) return
  await runSavedTranscription(savedTranscriptionDeps(root),saved.talkSlug,saved.runId, (note: string) => { for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send('transcript:progress',{sessionId:saved.runId,note}) })
}

function savedTranscriptionDeps(root: string | null) {
  return {
    jobOwner: userTranscriptionJobOwner,
    // The explicit native stand-in exercises the real pipeline, rather than TW_REC_TEST's instant transcript.
    testMode: () => process.env.TW_REC_TEST === '1' && !(E2E && !app.isPackaged && process.env.TW_E2E_SPEECH_HELPER),
    userDataDir: () => app.getPath('userData'), vaultRoot: () => {
      if (!root) return null
      const vault = availableVaults().find(v=>v.open && v.root===root)
      return vault ? writableRoot(vault.root,rootFs) ?? null : null
    },
    config: () => transcriptionSetup().quickStatus().paths,
    selection: transcriptionSettings,
    nativeHelper: transcriptionExecutable,
    alignAfterTranscription,
    nativeAvailable: (locale: string) => nativeLocaleAvailable(nativeSpeechHelper(),locale),
    readiness: () => transcriptionSetup().quickStatus()
  }

}

// The Run view's recording panel: play back a layered Run, trim its ends, export one video (slice 3a).
const recordingVideo = registerRecordingVideoIpc({
  ipcMain,
  takesEnabled: () => TAKES_ENABLED,
  computerName: () => computerName(),
  appVersion: () => app.getVersion(),
  toolsWindow: () => toolsWindow,
  userDataDir: () => app.getPath('userData'),
  vaultFor: (home) => home === undefined ? writableVaultRoot() ?? null : transcriptVaultForHome(home),
  readiness: () => transcriptionSetup().quickStatus(),
  // For the export only: a transcript file that exists but cannot be read is "unreadable", never "no words".
  readTranscript: async (vault, talkSlug, runId) => {
    const target = transcriptPathForAlignment(vault, app.getPath("userData"), talkSlug, runId)
    if (!target.ok) return { state: 'unreadable' as const }
    if (!existsSync(target.path)) return { state: 'none' as const }
    const transcript = await createRecordingTranscription({
    userDataDir: () => app.getPath('userData'), vaultRoot: () => vault,
    selection: transcriptionSettings, nativeHelper: transcriptionExecutable,
    alignAfterTranscription, nativeAvailable: (locale: string) => nativeLocaleAvailable(nativeSpeechHelper(), locale),
    config: () => transcriptionSetup().quickStatus().paths,
    readiness: () => transcriptionSetup().quickStatus()
    }).get(talkSlug, runId)
    return transcript ? { state: 'ok' as const, transcript: transcript as import('../shared/recording-editor').EditorTranscript & { segments?: Array<{ start: number; end: number; text: string }> } } : { state: 'unreadable' as const }
  },
  showSaveDialog: (win, options) => win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options),
  reveal: (path) => { if (!E2E) shell.showItemInFolder(path) },
  defaultFolder: () => app.getPath('videos')
})
// Quitting stops a running export and waits (at most four seconds) for ffmpeg to end and its temporary
// files to go; anything left is removed at the next start from the export's own record.
quitSequence.add({
  name: 'Stop video export', stage: 'before-quit', timeoutMs: 4000,
  when: () => recordingVideo.busy(),
  run: () => recordingVideo.shutdown(4000),
})

registerVideoPackageIpc({
  openVideo: async (path) => { if (E2E) return true; return (await shell.openPath(path)) === '' },
  revealVideo: (path) => { if (!E2E) shell.showItemInFolder(path) },
  vaultRoot: () => writableVaultRoot() ?? null,
  vaultForHome: (home) => { const vault = availableVaults().find(v=>v.open && v.root===home); return vault ? writableRoot(vault.root,rootFs) ?? null : null },
  toolsWindow: () => toolsWindow,
  userDataDir: () => app.getPath('userData'),
  listTalks: (root) => listIndexedTalks(root),
  prepare: (path, text, options) => prepareTalk(path, text, undefined, options),
  tokensCss: () => ['tokens.css', 'skin/base.css'].map(file => readFileSync(join(getCompilerPath()!, '..', 'assets', 'styles', file), 'utf8')).join('\n'),
  transcription: {
    userDataDir: () => app.getPath('userData'), vaultRoot: () => writableVaultRoot() ?? null,
    config: () => transcriptionSetup().quickStatus().paths,
    selection: transcriptionSettings,
    nativeHelper: transcriptionExecutable,
    alignAfterTranscription,
    nativeAvailable: (locale: string) => nativeLocaleAvailable(nativeSpeechHelper(),locale),
    readiness: () => transcriptionSetup().quickStatus(), testMode: () => process.env.TW_REC_TEST === '1'
  }
})

talkTextIpcController = registerTalkTextIpc({
  vaultRoot: () => writableVaultRoot() ?? null, // writes: only a vault folder that is there (ticket 07)
  listTalks: (root) => listIndexedTalks(root),
  compile: async (outlinePath, content) => (await prepareTalk(outlinePath, content))?.rows ?? null,
  readSidecar: (id) => readAssetSidecar(id),
  resources: () => app.isPackaged
    ? { resourcesPath: process.resourcesPath }
    : { devRoot: app.getAppPath() },
  // Turn-into-text IPC is authorised only for the actual Tools window.
  toolsWindow: () => toolsWindow
})

// ── Build ──────────────────────────────────────────────────────────────────



type RunHandoutArtifact = {
  path: string
  html: string
  /** The same handout built to load its slide media lazily (published <slug>.html); only when asked for. */
  lazyHtml?: string
  title: string
  slug: string
  slideIds: string[]
  missing: string[]
  venueSource: { slides: Array<{ html: string; notes: string }>; styles: string; license: null; liveTalkSlug: string }
}

/**
 * A Run's compiled deck: the talk's prepared model (the editor keeps it warm), with the Run's pathway
 * and cover applied, and which slides the Run shows. What Build Run handout and Publish handout for
 * this Run build their pages from (handout-pages.ts buildRunHandoutHtml).
 */
async function runHandoutSource(
  talk: TalkInfo, run: RunRecord, content: string,
): Promise<{ source: RunHandoutSource; slideIds: string[]; missing: string[] }> {
  const forRun = runForHandout(talk, run)
  const compileRun = runCompileOption(forRun)
  const prepared = await prepareTalk(talk.outlinePath, content, timerSettings(), compileRun ? { run: compileRun } : undefined)
  if (!prepared) throw new Error('Compiler not found')
  return runHandoutSourceFrom(prepared.model, (prepared.rows ?? null) as PathwaySlideRow[] | null, forRun, prepared.slug, talk.slug)
}

/** What of a Run its handout's deck depends on: its cover, and its pathway with the talk's pathways. */
function runForHandout(talk: TalkInfo, run: RunRecord): RunForHandout {
  return runForHandoutOf(run, () => {
    const vaultRoot = vaultRootFor(talk.outlinePath)
    if (!vaultRoot) throw new Error('Choose a Vault before building a Run handout.')
    return readPathwayManifest(vaultRoot, talk.slug).pathways
  })
}

/** Where a Run's handout is kept on this computer: the talk folder's dist/. */
function runHandoutDistPath(talk: TalkInfo, slug: string): string {
  return join(dirname(talk.outlinePath), 'dist', `${slug}-handout.html`)
}

async function buildRunHandoutArtifact(
  talk: TalkInfo,
  run: RunRecord,
  content: string,
  outputSlug?: string,
  workerBaseUrl?: string,
  options: { lazyAssets?: boolean } = {}
): Promise<RunHandoutArtifact> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) throw new Error('Compiler not found')
  const { source, slideIds, missing } = await runHandoutSource(talk, run, content)
  const slug = outputSlug ?? runHandoutSlug(talk.slug, run.eventTitle ?? 'run', run.plannedDate ?? run.startedAt.slice(0, 10), [])
  const { html, lazyHtml, slides, styles } = await buildRunHandoutHtml(compilerDir, source, { slug, workerBaseUrl: workerBaseUrl ?? '', lazyAssets: options.lazyAssets })
  const path = runHandoutDistPath(talk, slug)
  const distDir = dirname(path)
  if (!existsSync(distDir)) mkdirSync(distDir) // only inside a talk folder that is there (a vanished vault is never re-created)
  writeFileSync(path, html, 'utf8')
  return { path, html, lazyHtml, title: source.title, slug, slideIds, missing,
    venueSource: { slides, styles, license: null, liveTalkSlug: talk.slug } }
}


// ── Publish handout — in-app, config-driven Cloudflare Pages publishing (no external repo) ──────
// Build the share-no-notes handout in-process (same path as talk:export-handout) into the site as the
// publish sees it, then send only this talk's folder, merged into the live manifest (per-talk
// publishing, handout-publishing.ts), with the user's own credentials. Optionally (publishUseShortIds) assign a stable short id and regenerate _redirects so
// the link is <base>/<id>. The API token is read from the secrets store (secrets-store.ts); the user's
// account/project/domain come from config.json (Settings → Cloudflare). Nothing private is bundled.

function publishSiteDir(): string {
  return resolveSiteDir(app.getPath('userData'), getConfig('publishSiteDir', undefined))
}
function handoutRegistryPath(): string {
  return join(app.getPath('userData'), 'handout-registry.json')
}
function readHandoutRegistry(): Record<string, string> {
  try {
    const r = JSON.parse(readFileSync(handoutRegistryPath(), 'utf8'))
    return r && typeof r === 'object' ? (r as Record<string, string>) : {}
  } catch {
    return {}
  }
}
/** The registry as it is on disk; null when the file is missing or does not read as a registry (registry-origin.ts). */
function readHandoutRegistryStrict(): Record<string, string> | null {
  return readRegistryStrict(handoutRegistryPath())
}
/**
 * The short links this computer itself gave, recorded once and durably before it first follows a site's record (an explicit
 * "none" when it had none): registry-origin.ts. Throws RegistryOriginUnavailable when that record cannot be written or read.
 */
function handoutRegistryOrigin(): RegistryOrigin {
  return registryOrigin({ registry: handoutRegistryPath(), origin: join(app.getPath('userData'), 'handout-registry.origin.json') })
}
function writeHandoutRegistry(reg: Record<string, string>): void {
  writeFileSync(handoutRegistryPath(), JSON.stringify(reg, null, 2), 'utf8')
}
// wrangler ships inside the app and runs on the app's own Node (wrangler-launcher.ts); every
// wrangler command in this file goes through the functions below. `app.getAppPath()` is the
// folder holding the app's node_modules: Resources/app when packaged, the repository otherwise.
// Every command runs in a folder kept for wrangler alone (the launcher clears it of `.env` files
// before each run). It MUST be writable (a packaged app launched from Finder inherits CWD `/`, where
// wrangler cannot create its `./.wrangler/tmp` scratch) and it is never inside the site folder, so
// the scratch is never deployed with what is published.
function wranglerWorkDir(): string {
  return join(app.getPath('userData'), 'wrangler-runs')
}
function wranglerInstall(): WranglerInstall {
  return { execPath: process.execPath, appRoot: app.getAppPath(), platform: process.platform, workDir: wranglerWorkDir() }
}
// Handouts are no longer published with wrangler (per-talk publishing sends the change with Cloudflare's API:
// pages-direct-upload.ts); wrangler is still prepared here for the live service's own needs.
/** A message when the change about to be published would make the site run code, or its build folder overlaps another; else null. */
function pagesBundlingBlock(siteDir: string): string | null {
  return siteFolderOverlap(siteDir) ?? pagesBundlingHazard(siteDir, wranglerWorkDir(), existsSync)
}
// Separate folders (settings-folders.ts): checked again where they are used, as the import rule asks.
// The site folder is uploaded as it is, so it never overlaps the backup folder (talks with their
// notes) and never holds a vault.
function siteFolderOverlap(siteDir: string): string | null {
  const backup = (getConfig('backupFolder', undefined) ?? '').trim()
  const vaultsInside = vaultRegistry.list().filter((v) => folderInside(v.root, siteDir)).map((v) => ({ path: v.root, name: 'a vault' }))
  return separateFolderProblem(siteDir, 'Publishing', [...(backup ? [{ path: expandHomePath(backup), name: 'the backup folder' }] : []), ...vaultsInside])
}
function backupFolderOverlap(folder: string): string | null {
  return separateFolderProblem(expandHomePath(folder.trim()), 'Backing up', [{ path: publishSiteDir(), name: 'the published site folder' }])
}
/**
 * A failed `deploy` or `dev`: when what wrangler printed is esbuild refusing a malformed
 * tsconfig.json, jsconfig.json or package.json in a parent folder, the message that names the file;
 * otherwise `fallback`. Nothing outside the app is read for this (wrangler-failures.ts).
 */
function liveWorkerFailureText(output: string, fallback: string): string {
  const broken = brokenJsonFileInOutput(output, wranglerWorkDir())
  return broken ? blockingFileText(broken.path) : fallback
}
/** One line for a thrown error, where no separate Details field reaches the screen. */
function wranglerMissingText(missing: WranglerMissing): string {
  return `${missing.error}. Details: ${missing.details}`
}

// Slimming the PUBLISHED handout (each file under Cloudflare Pages' 25 MiB limit) is
// handout-slimming.ts: `sharp` on every platform, no program taken from the machine (spec D11).

// A publish's handout pages are built and written in a utility process of its own (handout-pages.ts,
// handout-pages-off-process.ts): a heap of its own, so a heavy talk can never end the app. One process
// for the one job, ended when it answers; a build that dies or takes over 10 minutes fails the publish.
// The parent scopes the whole job so its compiles are visible to the main process's prewarm. A build
// failure rejects as it did in this thread.
const buildHandoutPagesInOwnProcess = createHandoutPagesOffProcess(join(__dirname, 'handout-pages-worker.js'), forkHandoutPagesChild)
function buildHandoutPagesOffThread(job: HandoutPagesJob): Promise<HandoutPagesResult> {
  return withPrewarmYield(() => buildHandoutPagesInOwnProcess(job))
}

// Every change to the site goes through this one service (handout-publishing.ts): leave to publish
// from the connection, the live service's address or its absence, the pages, the one deployment
// (the live manifest with this change merged in, sent with Cloudflare's API: no publishing tool and
// no copy of the site needed here). The handlers below supply the pages; they read no token and send
// nothing themselves. The short-link registry and `publishing.shortLinks` on this computer are caches
// of the site's own record (site-record.ts), and what a site with no record yet starts from.
ipcMain.handle('publish:import-site-recovery', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return { ok: false, error: 'Open an editor window to import a recovery record.' }
  const picked = await dialog.showOpenDialog(win, { title: 'Import site recovery record', properties: ['openFile'], filters: [{ name: 'TalkWeaver site recovery', extensions: ['json'] }] })
  if (picked.canceled || picked.filePaths.length !== 1) return { ok: false }
  try {
    const path = picked.filePaths[0]
    const proofStat = await statAsync(path)
    if (!proofStat.isFile() || proofStat.size > 1024 * 1024) return { ok: false, error: 'The site recovery record is too large or is not a file.' }
    const proof = parseSiteRecoveryProof(await readFileAsync(path, { encoding: 'utf8', signal: AbortSignal.timeout(15_000) }))
    if (!proof) return { ok: false, error: 'This is not a valid TalkWeaver site recovery record.' }
    const granted = await cloudflareConnection().authorisePublish()
    if (!granted.ok) return { ok: false, error: granted.error }
    const inventory = await readPublishingInventory(granted.authorisation, standInApiBase(cloudflareTestContext()))
    if (!inventory || !siteRecoveryRecord(proof, inventory)) return { ok: false, error: 'This recovery record does not match the current site, deployment or control files. Nothing changed.' }
    const preview = await dialog.showMessageBox(win, { type: 'info', title: 'Add the shared site record',
      message: `Keep the existing site and add its shared publishing record?`,
      detail: `Account: ${granted.authorisation.accountId}\nSite: ${granted.authorisation.project}\nDeployment: ${inventory.revision}\nExisting file hashes kept: ${inventory.files?.length ?? 0}\nPages rebuilt or withdrawn: 0\nExisting short-link ids changed: 0\nRedirects and headers: preserved from the recovery record you selected.\n\nOnly import a record exported from a trusted copy of your publishing data. The next publish checks this deployment again.`,
      buttons: ['Cancel', 'Use this recovery record'], defaultId: 0, cancelId: 0 })
    if (preview.response !== 1 || !granted.authorisation.current()) return { ok: false }
    const migrated = await handoutPublishing().publish({ entry: 'site-adoption', siteRecovery: proof, prepare: async () => granted.authorisation.current()
      ? { ok: true, built: null } : { ok: false, error: 'The publishing connection changed. Review the site again.' } })
    return migrated.ok ? { ok: true } : { ok: false, error: migrated.error }

  } catch { return { ok: false, error: 'Site recovery could not be confirmed. Check the published site before trying again.' } }
})
ipcMain.handle('publish:get-library-files', async (_event, outlinePath: unknown) => {
  if (typeof outlinePath !== 'string' || outlineRefused(outlinePath)) return { ok: false, error: 'Open a talk in a registered library first.' }
  const root = vaultRootFor(outlinePath)
  if (!root) return { ok: false, error: 'This talk has no registered library. Reveal its source to get the missing files.' }
  return getLibraryFiles(root)
})
function publishingHistory() { return createPublishHistory(join(app.getPath('userData'), 'publishing-history.json')) }
ipcMain.handle('publish:history', () => {
  try { return { ok: true, attempts: publishingHistory().list() } }
  catch { return { ok: false, error: 'Publishing history could not be read. The existing file was kept.' } }
})
ipcMain.handle('publish:check-site', async (): Promise<PublishSiteCheck> => {
  const checkedAt = new Date().toISOString()
  try {
    const granted = await cloudflareConnection().authorisePublish()
    if (!granted.ok) return { state: 'unknown', checkedAt }
    const inventory = await readPublishingInventory(granted.authorisation, standInApiBase(cloudflareTestContext()))
    if (!inventory || !granted.authorisation.current()) return { state: 'unknown', checkedAt }
    const last = publishingHistory().list().find(row => row.site === inventory.site && (row.outcome === 'published' || row.outcome === 'unchanged'))
    const confirmed = last?.events.find(event => event.stage === 'confirmed')?.revision
    const hash = inventory.files?.find(([path]) => path === SITE_RECORD_PATH)?.[1]
    let publisher: { publishedBy?: string; publishedAt?: string; publisherVersion?: string } = {}
    if (hash) {
      const transport = { fetch, apiBase: cloudflareApiBase(cloudflareTestContext()), allowLoopbackForTests: standInApiBase(cloudflareTestContext()) !== null,
        publicBase: granted.authorisation.handoutBase?.(), contentType: () => 'application/json' }
      const bytes = await readLiveAsset(transport, wranglerBlake3 ??= loadWranglerBlake3(app.getAppPath()), siteAssetAddresses(transport, { id: inventory.revision, url: inventory.deploymentUrl }, SITE_RECORD_PATH), SITE_RECORD_PATH, hash)
      const parsed = bytes ? parseSiteRecord(bytes) : null
      if (parsed?.ok) publisher = { publishedBy: parsed.record.publishedBy, publishedAt: parsed.record.publishedAt, publisherVersion: parsed.record.publisherVersion }
    }
    if (!granted.authorisation.current()) return { state: 'unknown', checkedAt }
    return { state: confirmed ? confirmed === inventory.revision ? 'in-step' : 'changed' : 'unknown', checkedAt, revision: inventory.revision, ...publisher }
  } catch { return { state: 'unknown', checkedAt } }
})
let handoutPublishingService: HandoutPublishing | null = null
let wranglerBlake3: Blake3 | null = null
let wranglerContentType: ((path: string) => string) | null = null
function handoutPublishing(): HandoutPublishing {
  handoutPublishingService ??= createHandoutPublishing({
    siteDir: () => publishSiteDir(),
    inventory: authorisation => readPublishingInventory(authorisation, standInApiBase(cloudflareTestContext())),
    authorise: () => cloudflareConnection().authorisePublish(),
    live: async () => (publishRehearsal() ? { baseUrl: getConfig('liveWorkerBaseUrl', undefined) ?? '' } : ensureLiveWorker()),
    livePreview: () => {
      const { baseUrl, accountId } = recordedLiveService()
      return { baseUrl: baseUrl ?? '', accountId }
    },
    bundlingHazard: (siteDir) => pagesBundlingBlock(siteDir),
    pages: () => ({
      fetch, apiBase: cloudflareApiBase(cloudflareTestContext()), allowLoopbackForTests: standInApiBase(cloudflareTestContext()) !== null,
      // wrangler's own content types, from the copy of wrangler inside the app.
      contentType: (wranglerContentType ??= loadWranglerMime(app.getAppPath())),
    }),
    // The blake3 module wrangler itself loads, from the app's own node_modules (wrangler ships inside the app).
    blake3: () => (wranglerBlake3 ??= loadWranglerBlake3(app.getAppPath())),
    // Strict: a registry that is missing or cannot be read is null (never `{}`): a site's first record is never made from it.
    registry: { read: readHandoutRegistryStrict, write: writeHandoutRegistry, origin: handoutRegistryOrigin },
    shortLinks: { read: () => getConfig('publishUseShortIds', false) ?? false, write: (value) => writeConfig({ publishUseShortIds: value }) },
    headers: () => { try { return readFileSync(join(publishSiteDir(), '_headers'), 'utf8') } catch { return '' } },
    computerName: () => computerName(),
    appVersion: () => app.getVersion(),
    observe: event => {
      publishingHistory().record(event)
      if (event.stage === 'started' || event.stage === 'finished') broadcastToWindows('publish:history-changed', null)
    },
    ...(PUBLISH_ARGS ? {} : { log: (line: string) => console.log(line) }),
    rehearsal: () => publishRehearsal(),
    stagingRoot: () => join(app.getPath('userData'), 'publish-staging'),
  })
  return handoutPublishingService
}
/**
 * Tests only (never a packaged build): with TW_REC_TEST=1 a publish builds its pages and reads them
 * for addresses on this computer, and nothing is asked of Cloudflare or uploaded.
 */
function publishRehearsal(): { project: string } | null {
  if (app.isPackaged || process.env.TW_REC_TEST !== '1') return null
  return { project: getConfig('cfPagesProject', undefined) ?? 'talkweaver-test' }
}


let localLiveWorker: { process: ChildProcessByStdio<null, Readable, Readable>; baseUrl: string; adminSecret: string } | null = null

function liveWorkerDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'worker') : join(process.cwd(), 'worker')
}
// This computer's admin keys for the live service: slot `live-worker-credentials` of the secrets store
// (live-service-key.ts reads and writes it: one entry per Cloudflare account and Worker, each with
// the computer id made with it; a 0.38.2 blob is read as the `legacy` key of the account Settings
// records). config.json holds only the computer's name: no id, and never a key.
let computerKeyStore: ComputerKeyStore | null = null
function computerKeys(): ComputerKeyStore {
  if (computerKeyStore) return computerKeyStore
  computerKeyStore = createComputerKeyStore({
    // Null only when the slot's file is not there; a file that cannot be read or decrypted throws (SecretsError).
    read: () => secrets().read('live-worker-credentials'),
    // Atomic (secrets-store.ts); refused when the operating system's encryption is unavailable.
    write: (text) => secrets().write('live-worker-credentials', text),
    recorded: () => ({ accountId: getConfig('liveWorkerAccountId', undefined) ?? null, baseUrl: getConfig('liveWorkerBaseUrl', undefined) ?? null, workerName: LIVE_WORKER_NAME }),
    // An unreleased build kept the computer's id in config.json: the store takes that field out when it is made (R5).
    settings: { fields: () => Object.keys(readConfig()), remove: (field) => writeConfig({ [field]: undefined } as Partial<Config>) },
  })
  // A 0.38.2 blob is bound to the account Settings records NOW, before anything can change that record.
  // If this rewrite fails, the store gives no key at all (every read throws) until a rewrite is taken (R9).
  computerKeyStore.migrate()
  return computerKeyStore
}
/** The live service Settings records as set up from here: the only one a stored key is used on outside a set-up. */
function recordedLiveService(): { accountId: string | null; workerName: string; baseUrl: string | null } {
  return { accountId: getConfig('liveWorkerAccountId', undefined) ?? null, workerName: LIVE_WORKER_NAME, baseUrl: getConfig('liveWorkerBaseUrl', undefined)?.replace(/\/+$/, '') || null }
}
/** This computer's key for the recorded live service (its own first), or null. Throws KeyStoreUnreadable. */
function recordedLiveKey(): StoredKey | null {
  return computerKeys().keysFor(recordedLiveService())[0] ?? null
}
/** The name this computer is listed under: the one in Settings, or the host name without `.local`. */
function computerName(): string {
  return computerNameOrNull(getConfig('computerName', undefined)) ?? defaultComputerName(hostname())
}
/** `<account>\n<name>`: what `liveComputerRecordedFor` holds once this computer is on that account's list under that name. */
const computerRecordMark = (accountId: string): string => `${accountId}\n${computerName()}`

// The config `wrangler dev` is given (the local live service, tests and the unpackaged app only) is
// ALWAYS a generated copy in the wrangler-runs folder, never the shipped file: wrangler keeps its
// scratch (`.wrangler/tmp`) beside the config it is given, and the app's own folder must not be
// written to (it is sealed by its signature, and may not be writable at all).
function writeLiveWorkerConfig(baseConfig: string, fileName: string, shareHostname: string | null): string {
  const path = join(wranglerWorkDir(), fileName)
  // Atomic (temp file, fsync, rename): wrangler never reads a half-written config.
  createConfigFile<Record<string, unknown>>(path).replace(
    liveWorkerDeployConfig(readFileSync(baseConfig, 'utf8'), liveWorkerDir(), shareHostname),
  )
  return path
}

// The live service as it ships: compiled when the app was built, never on this computer (ticket 11).
function liveWorkerDistDir(): string {
  return app.isPackaged ? join(process.resourcesPath, WORKER_DIST_DIR) : join(process.cwd(), WORKER_DIST_DIR)
}
/** The shipped files, as bytes; null for one that cannot be read (readShippedFiles: never throws). */
function shippedLiveWorker(): ShippedFiles {
  const dir = liveWorkerDistDir()
  return readShippedFiles((name) => { try { return readFileSync(join(dir, name)) } catch { return null } })
}
// The share-link domain (ticket 07) is per person (each deploys the live service to their own
// account). A stored value that no longer passes isValidShareDomain (edited by hand, or saved before
// that rule existed) counts as none, as sharedTalkLink falls back to the Worker origin for the same reason.
// This is the address the person ASKED for (what Settings' field shows, and what the share-address
// action is asked to attach). No link is built from it: see attachedShareLinkBase (R13).
function liveShareHostname(): string | null {
  const linkBase = getConfig('sharedTalkLinkBase', undefined)
  const hostname = (() => { try { return linkBase ? new URL(linkBase).hostname : null } catch { return null } })()
  return hostname && isValidShareDomain(hostname) ? hostname : null
}
/** Every hostname this computer asked Cloudflare to attach and has not been shown detached (`liveWorkerShareDomains`; live-service-share-domain.ts keeps it). */
function listedShareDomains(): ShareDomainEntry[] {
  return shareDomainEntries(shareDomainRecords()).entries
}
/** config.json's fields for that list: the list itself, and the two fields kept before there was one. */
function shareDomainRecords(): ShareDomainRecords {
  return { liveWorkerShareDomains: getConfig('liveWorkerShareDomains', undefined), liveWorkerShareDomain: getConfig('liveWorkerShareDomain', undefined), liveWorkerShareDomainPrevious: getConfig('liveWorkerShareDomainPrevious', undefined) }
}
/**
 * THE link base of every share link and Run results link (R13): the address this computer's list
 * holds as attached and in use (`shareLinkBase`), or undefined (links then use the live service's
 * workers.dev address). Never the address typed in Settings, which may not be attached.
 */
function attachedShareLinkBase(): string | undefined {
  return shareLinkBase(shareDomainRecords())
}
/** Something for the share-address action to do: an address set, or a hostname this computer asked for that has not been shown detached. */
const shareAddressDue = (): boolean => liveShareHostname() !== null || listedShareDomains().length > 0
function shareDomainPorts(): ShareDomainPorts {
  return {
    authorise: () => cloudflareConnection().authoriseLiveDeploy(),
    fetch: (input, init) => fetch(input, init),
    apiBase: () => cloudflareApiBase(cloudflareTestContext()),
    workerName: LIVE_WORKER_NAME,
    // The list is written before an attach is sent, and an entry leaves it only once it is shown not attached (R11). The two earlier fields go with the first write.
    records: {
      read: () => shareDomainRecords(),
      write: (entries) => writeConfig({ liveWorkerShareDomains: entries, liveWorkerShareDomain: undefined, liveWorkerShareDomainPrevious: undefined }),
    },
  }
}
/**
 * THE share-address action (decision R2), run only because a person set or cleared the share-link
 * address (Settings' Save, the "Use share.<domain>" button, `setup cloudflare share-domain`), or as
 * the tail of a first set-up that made the Worker. It attaches the ONE address set, without
 * displacing anything; and removes the hostnames this computer's own list holds (those it asked
 * Cloudflare to attach before), only once the address set is attached (a new address that is
 * refused leaves the old one in place). One at a time. With no live service set up from this
 * computer for the account in use there is nothing to attach to: nothing is sent.
 */
let shareAddressRun: Promise<ShareDomainResult | null> = Promise.resolve(null)
function applyShareAddress(): Promise<ShareDomainResult | null> {
  const next = shareAddressRun.catch(() => null).then(async (): Promise<ShareDomainResult | null> => {
    const wanted = liveShareHostname()
    const at = cloudflareConnection().status().connection
    const account = at.state === 'connected' ? at.account?.id ?? null : null
    if (!account || !getConfig('liveWorkerBaseUrl', undefined) || getConfig('liveWorkerAccountId', undefined) !== account) return null
    return changeShareAddress(shareDomainPorts(), { wanted })
  })
  shareAddressRun = next
  return next
}

// A set-up or update as the Going live row runs it: the sequence (deployLiveWorker), and then the
// tail of a FIRST set-up (that run made the Worker): a share-link address already set on this
// computer is attached now, if nothing holds it (applyShareAddress). Its failure does not undo the
// set-up: the Share-link domain row says "Not attached yet", and Save tries again.
async function setUpLiveWorker(progress?: (phase: DeployPhase) => void): Promise<LiveDeployResult> {
  const result = await deployLiveWorker(progress)
  if (result.ok && result.created && liveShareHostname()) { try { await applyShareAddress() } catch { /* the row says so */ } }
  return result
}

// The sequence, and every point at which a set-up stops because the token, the account or the site
// changed under it, is live-service-deploy.ts; this supplies what only the app has. It reads neither
// the token nor the account for itself: both come with the authorisation (spec D1). A token found
// not to run the live service is refused there (nothing is redeployed until a sufficient token is
// entered; a service already deployed keeps working with its stored keys, ensureLiveWorker falls
// back to it). No program is started: the shipped bundle is uploaded with Cloudflare's API.
function deployLiveWorker(progress?: (phase: DeployPhase) => void): Promise<LiveDeployResult> {
  return deployLiveService({
    ...(progress ? { progress } : {}),
    shipped: () => shippedLiveWorker(),
    expectedBuild: LIVE_WORKER_VERSION,
    authorise: () => cloudflareConnection().authoriseLiveDeploy(),
    keys: computerKeys(),
    computerName: () => computerName(),
    fetch: (input, init) => fetch(input, init),
    liveFetch: (input, init) => fetch(input, init),
    apiBase: () => cloudflareApiBase(cloudflareTestContext()),
    // With the address, the account it was deployed for: a publish by another account does not publish this address.
    save: ({ baseUrl, accountId, recorded }) => writeConfig({
      liveWorkerBaseUrl: baseUrl, liveWorkerVersion: LIVE_WORKER_VERSION, liveWorkerAccountId: accountId,
      liveComputerRecordedFor: recorded ? computerRecordMark(accountId) : undefined,
    }),
  })
}

async function startLocalLiveWorker(requestedBaseUrl = 'http://127.0.0.1:8787'): Promise<{ baseUrl: string; adminSecret: string }> {
  if (localLiveWorker && !localLiveWorker.process.killed) {
    return { baseUrl: localLiveWorker.baseUrl, adminSecret: localLiveWorker.adminSecret }
  }
  const shippedConfig = join(liveWorkerDir(), 'wrangler.jsonc')
  if (!existsSync(shippedConfig)) throw new Error('Live Worker files are missing from this TalkWeaver installation.')
  // As for a deploy: a generated copy outside the app's folder, so wrangler's scratch is too.
  const config = writeLiveWorkerConfig(shippedConfig, 'live-worker-wrangler.local.jsonc', null)
  const adminSecret = randomBytes(24).toString('base64url')
  const signingSecret = randomBytes(24).toString('base64url')
  const requested = new URL(requestedBaseUrl)
  const port = requested.port || '8787'
  const wranglerState = join(app.getPath('userData'), 'live-worker-local-state')
  const resolved = prepareWranglerRun(wranglerInstall(), [
    'dev', '--config', config, '--ip', '127.0.0.1', '--port', port,
    '--var', `ADMIN_SECRET:${adminSecret}`, '--var', `SESSION_SIGNING_SECRET:${signingSecret}`,
    // A local Worker only: pre-work submissions without cf-connecting-ip share one source (ticket 09).
    '--var', 'PREWORK_LOCAL_SOURCE:1',
    '--persist-to', wranglerState, '--show-interactive-dev-session=false',
  ], { inherited: process.env, set: { WRANGLER_LOG_PATH: join(app.getPath('userData'), 'live-worker-wrangler.log') } })
  if (!resolved.ok) throw new Error(wranglerMissingText(resolved))
  const child = spawn(resolved.launch.command, resolved.launch.args, {
    cwd: resolved.launch.cwd,
    env: resolved.launch.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const baseUrl = await new Promise<string>((resolveStart, rejectStart) => {
    let output = ''
    const timer = setTimeout(() => { child.kill('SIGTERM'); rejectStart(new Error(liveWorkerFailureText(output, `Local live Worker did not start. ${output.slice(-600)}`))) }, 30_000)
    const inspect = (chunk: Buffer): void => {
      output = `${output}${String(chunk)}`.slice(-4000)
      const found = output.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/)?.[0]
      if (!found) return
      clearTimeout(timer)
      child.stdout.off('data', inspect)
      child.stderr.off('data', inspect)
      child.stdout.resume()
      child.stderr.resume()
      resolveStart(found.replace('localhost', '127.0.0.1'))
    }
    child.stdout.on('data', inspect)
    child.stderr.on('data', inspect)
    child.once('error', (error) => { clearTimeout(timer); rejectStart(error) })
    child.once('exit', (code) => { clearTimeout(timer); rejectStart(new Error(liveWorkerFailureText(output, `Local live Worker stopped during startup (${code}). ${output.slice(-600)}`))) })
  })
  localLiveWorker = { process: child, baseUrl, adminSecret }
  child.once('exit', () => { if (localLiveWorker?.process === child) localLiveWorker = null })
  return { baseUrl, adminSecret }
}

// Bump whenever worker/ changes so ensureLiveWorker RE-DEPLOYS instead of reusing a stale Worker.
// (Reuse-forever meant the Stage-1 Worker — with no poll handling — kept serving live sessions and
// silently dropped poll.open; a re-deploy is safe: same URL, same reused secrets.)
const LIVE_WORKER_VERSION = LIVE_WORKER_BUILD

/** Decision D8: a live service on this computer's own address, only in an unpackaged build started with TW_LIVE_LOCAL=1. */
function liveLocalAllowed(): boolean {
  return localLiveAllowed({ packaged: app.isPackaged, flag: process.env.TW_LIVE_LOCAL })
}

// The live service's admin secret for the address in Settings: the stored one, or (an unpackaged
// test run only, decision D1) the one handed over in TALKWEAVER_LIVE_ADMIN_SECRET.
function liveAdminSecret(): string | null {
  // Only the key stored FOR the recorded live service (its account, or with none recorded its address).
  const stored = (() => { try { return recordedLiveKey()?.key ?? null } catch { return null } })()
  if (stored) return stored
  const handed = app.isPackaged ? '' : process.env.TALKWEAVER_LIVE_ADMIN_SECRET?.trim()
  return handed || null
}
// The secret a use presents (Go live, a share). With one key held for the recorded live service:
// that one, nothing asked. With two (this computer's own and the 0.38.2 one): the one the live
// service accepts, so a 0.38.2 key that still works is used while this computer's own is not
// registered; "access was removed" is said only when it refuses both.
async function liveAdminSecretToPresent(): Promise<string | null> {
  let held: StoredKey[] = []
  const at = recordedLiveService()
  try { held = computerKeys().keysFor(at) } catch { return liveAdminSecret() }
  if (held.length < 2) return liveAdminSecret()
  return (await keyToPresent({ fetch: (input, init) => fetch(input, init) }, at, held))?.key ?? null
}
// The keys held for the recorded live service, for a request going to ITS address; none for any other
// address (a live service on this computer in a test run), and none when the slot cannot be read.
function liveKeysHeldFor(baseUrl: string): StoredKey[] {
  const at = recordedLiveService()
  if (!at.baseUrl || at.baseUrl !== baseUrl.replace(/\/+$/, '')) return []
  try { return computerKeys().keysFor(at) } catch { return [] }
}
function broadcast(channel: string, value: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed()) win.webContents.send(channel, value) } catch { /* window closing */ }
  }
}
// Going live and sharing (live-service.ts): whether there is a live service, what to do before
// using it, and its Settings row. This supplies what only the app has: the connection's state, the
// key held here, what Settings records as deployed, the set-up sequence, the lookup and the survey.
let liveServiceInstance: LiveService | null = null
function liveService(): LiveService {
  liveServiceInstance ??= createLiveService({
    facts: () => {
      const status = cloudflareConnection().status()
      const at = status.connection
      const connection = at.state === 'connected' && at.account ? 'connected' : at.state === 'checking' || at.state === 'unreachable' ? 'not-checked' : 'not-connected'
      const configured = getConfig('liveWorkerBaseUrl', undefined)?.replace(/\/+$/, '') || null
      return {
        connection,
        permission: status.liveService.state === 'no-permission' ? 'no-permission' : status.liveService.state === 'not-refused' ? 'not-refused' : 'unknown',
        accountId: at.state === 'connected' ? at.account?.id ?? null : null,
        // The key stored for the recorded live service; with none recorded, for the account in use. A slot
        // that cannot be read is said so, never "none". An unpackaged test run's handed-over secret stands for the first computer's.
        key: ((): KeyKind | 'unreadable' => {
          try {
            const held = configured ? recordedLiveKey() : computerKeys().keysFor({ accountId: at.state === 'connected' ? at.account?.id ?? null : null, workerName: LIVE_WORKER_NAME, baseUrl: null })[0] ?? null
            return held ? keyKind(held) : liveAdminSecret() !== null ? 'legacy' : 'none'
          } catch (error) {
            if (error instanceof KeyStoreUnreadable) return 'unreadable'
            throw error
          }
        })(),
        deployed: { baseUrl: configured, version: getConfig('liveWorkerVersion', undefined) ?? null, accountId: getConfig('liveWorkerAccountId', undefined) ?? null },
        appBuild: LIVE_WORKER_VERSION,
      }
    },
    adminSecret: () => liveAdminSecretToPresent(),
    deploy: (progress) => setUpLiveWorker(progress),
    lookUp: (accountId) => lookUpLiveService({
      shipped: () => shippedLiveWorker(),
      expectedBuild: LIVE_WORKER_VERSION,
      authorise: () => cloudflareConnection().authoriseLiveDeploy(),
      fetch: (input, init) => fetch(input, init),
      apiBase: () => cloudflareApiBase(cloudflareTestContext()),
      accountId,
    }),
    survey: () => surveyLiveService({
      shipped: () => shippedLiveWorker(),
      expectedBuild: LIVE_WORKER_VERSION,
      authorise: () => cloudflareConnection().authoriseLiveDeploy(),
      fetch: (input, init) => fetch(input, init),
      liveFetch: (input, init) => fetch(input, init),
      apiBase: () => cloudflareApiBase(cloudflareTestContext()),
      keys: computerKeys(),
      // On the list once, under its current name: a 0.38.2 computer is recorded (as `legacy`) the first time this build asks.
      record: {
        due: (accountId) => getConfig('liveWorkerAccountId', undefined) === accountId && getConfig('liveComputerRecordedFor', undefined) !== computerRecordMark(accountId),
        name: () => computerName(),
        done: (accountId) => writeConfig({ liveComputerRecordedFor: computerRecordMark(accountId) }),
      },
    }),
    // A Worker deleted in the dashboard: its address, build and account are dropped. The key stays.
    // Reached from cloudflare:check (any window) by design: the caller cannot choose a value, the address is only cleared when the Worker is verifiably gone (Sol review 4, S2, accepted).
    forget: () => writeConfig({ liveWorkerBaseUrl: undefined, liveWorkerVersion: undefined, liveWorkerAccountId: undefined, liveComputerRecordedFor: undefined }),
    onChange: (row: GoingLiveRow) => {
      broadcast('live-service:status', row)
      // `setup cloudflare live` prints its progress from the same rows the window is sent.
      for (const listener of liveRowListeners) { try { listener(row) } catch { /* a listener that has gone */ } }
    },
    tell: (message) => broadcast('live-service:notice', message),
  })
  return liveServiceInstance
}
const liveRowListeners = new Set<(row: GoingLiveRow) => void>()
// Settings → Cloudflare's Going live and sharing row. A row holds states, the live service's address,
// its build and fixed sentences: never a key.
ipcMain.handle('live-service:status', () => liveService().row())
// The set-up deploys the live service and saves its address and keys: Settings configuration, so
// only the Settings window's Cloudflare page (its Going live and sharing row) may ask (Sol review 4,
// S1). Editor, Tools, presenter windows and embedded frames are refused; they open Settings instead.
handleFromSettingsWindow(
  'live-service:set-up',
  () => ({ ok: false, error: 'Going live can be set up only in the Settings window.', details: null, row: liveService().row() }),
  () => liveService().setUp()
)

// Settings → Cloudflare's Share-link domain row: its one button, "Use share.<handout domain>"
// (Dominik, 10 Oct: "definitely want share.handouts.fyi"). The address is the one the row suggests,
// read here from the connection's own status, never taken from the window. Pressing it is the only
// way the suggestion is used: it saves it as the share-link address (`sharedTalkLinkBase`, as
// typing it in Settings does), checks the row again, and when the token was not refused the zone's
// Workers routes and the live service is set up, attaches that one address now (applyShareAddress:
// the live service's code is not touched). A live service not set up yet attaches it at the end of
// its first set-up. Refused routes: saved, nothing attached, and the row says which permission to add.
let shareUse: Promise<CloudflareReply> | null = null
async function useSuggestedShareDomain(): Promise<CloudflareReply> {
  const before = cloudflareConnection().status()
  const offered = before.shareLink
  const host = offered.state === 'none' && !offered.stale ? offered.suggested?.host ?? '' : ''
  if (before.connection.state !== 'connected' || !isValidShareDomain(host)) return { ok: false, error: SHARE_LINK_NOT_NOW, status: before }
  writeConfig({ sharedTalkLinkBase: `https://${host}` })
  liveServiceInstance?.refresh()
  const checked = await cloudflareConnection().settingsChanged()
  if (checked.status.shareLink.state !== 'not-attached' || checked.status.shareLink.host !== host || liveService().row().state !== 'ready') return { ok: true, status: checked.status }
  const attached = await applyShareAddress()
  const after = await cloudflareConnection().check('asked')
  return !attached || attached.ok ? { ok: true, status: after.status } : { ok: false, error: attached.error, status: after.status }
}
// Only from the Settings window's Cloudflare page, where the row is (0.42).
handleFromSettingsWindow(
  'cloudflare:use-share-domain',
  (): CloudflareReply => ({ ok: false, error: 'A share-link address can be set only from TalkWeaver’s Settings window.', status: cloudflareConnection().status() }),
  (): Promise<CloudflareReply> => {
    shareUse ??= useSuggestedShareDomain().finally(() => { shareUse = null })
    return shareUse
  }
)

// Throws a LiveServiceError (a fixed sentence, with Details, and what Go live offers) when there is
// no live service to use. Publishing never calls this directly: handout-publishing.ts does, and turns
// any throw into a handout published without live features (spec D7). Nothing is SET UP here (D9:
// set up on purpose); an update of a service deployed from here is done before it is used.
async function ensureLiveWorker(): Promise<{ baseUrl: string; adminSecret: string; accountId?: string | null }> {
  const configured = getConfig('liveWorkerBaseUrl', undefined)?.replace(/\/+$/, '')
  const local = liveLocalAllowed()
  if (configured) {
    // One rule for "is this address on this computer" (handout-publishing.ts `addressKind`): every spelling of it.
    const where = addressKind(configured)
    if (where === 'not-an-address' || !/^https?:\/\//i.test(configured)) throw new LiveServiceError('not-set-up', LIVE_NOT_SET_UP)
    if (where === 'this-computer') {
      // An address on this computer is a live service for tests only (D8): no phone can reach it.
      if (!local) throw new LiveServiceError('not-set-up', LIVE_NOT_SET_UP)
      // A local Worker someone else already runs (the e2e harness, a developer's wrangler dev) and
      // whose admin secret is handed over explicitly: use it rather than spawning a second one.
      const externalSecret = process.env.TALKWEAVER_LIVE_ADMIN_SECRET?.trim()
      if (externalSecret) return { baseUrl: configured, adminSecret: externalSecret }
      return startLocalLiveWorker(configured)
    }
    return liveService().endpoint()
  }
  if (local) return startLocalLiveWorker()
  // No address on this computer is ever started as a fallback (D8).
  return liveService().endpoint()
}
/**
 * The live service as a request that carries this computer's key needs it (a share, a Run's results
 * link, pre-work; live-admin-request.ts): the key to present, and the keys held for the recorded live
 * service, which are tried in turn only on a request to its recorded address, as Go live does.
 */
async function liveAdminEndpoint(): Promise<AdminEndpoint> {
  const endpoint = await ensureLiveWorker()
  return { baseUrl: endpoint.baseUrl, adminSecret: endpoint.adminSecret, held: { at: recordedLiveService(), keys: liveKeysHeldFor(endpoint.baseUrl) } }
}

// ── Pre-work for a planned Run (feedback-boards ticket 09) ─────────────────────────────────────
// Built lazily (app.getPath needs a ready app); the timer starts once the app is ready.
let runPreworkService: RunPreworkService | null = null
function runPrework(): RunPreworkService {
  runPreworkService ??= createRunPrework({
    registryPath: join(app.getPath('userData'), 'run-prework-registry.json'),
    ownerTokens: ownerTokens(),
    endpoint: () => liveAdminEndpoint(),
    vaultRoot: () => writableVaultRoot() ?? null, // writes: only a vault folder that is there (ticket 07)
    // The timer pulls a Run into the vault its last publish recorded, only while that vault is open and there.
    writableVault: (root) => availableVaults().some((vault) => vault.root === root) ? writableRoot(root, rootFs) : null,
    // Every pull fixes the id of the vault at its root and asks again before writing: a vault replaced at the
    // same folder (removed, another added there) is never written.
    vaultIdAt: (root) => availableVaults().find((vault) => vault.root === root)?.id ?? null,
    fetch,
  })
  return runPreworkService
}

// ── Post-work opens when the session ends (work-files ticket 19) ─────────────────────────────────
// Asked when a live session bound to a Run ends, when a Run is marked or saved as delivered, after a Run
// is published, at launch and every pull cycle. Behind the pre-work flag, as everything it opens.
let postWorkOpenerInstance: PostWorkOpener | null = null
function postWorkOpener(): PostWorkOpener {
  postWorkOpenerInstance ??= createPostWorkOpener({
    service: runPrework(),
    // Each Run in its own vault, only while that vault is open (ticket 19 review): never the writable vault in its place.
    vaults: () => availableVaults().map((vault) => vault.root),
    liveEnded: (talkSlug, runId, vaultRoot) => liveSessions?.endedRun(talkSlug, runId, vaultRoot) ?? false,
  })
  return postWorkOpenerInstance
}
/** Open one Run's post-work, in the vault it belongs to, if it is owed now; in the background, never throws. */
function openPostWorkFor(talkSlug: string, runId: string, vaultRoot: string | null): void {
  void postWorkOpener().open(talkSlug, runId, vaultRoot).then((result) => {
    if (!result.ok) console.warn(`[post-work] not opened: ${result.error}`)
    else if (result.opened) notifyTalkMetaUpdated()
  })
}

// ── Share for comments (ticket 03) ──────────────────────────────────────────────────────────────
// The shared-talk module (shared-talk.ts) owns the share registry, the Worker calls and the push
// queue; this is its wiring: the live Worker endpoint, the share build, the share_url stamp and the
// window broadcast. Built lazily — app.getPath needs a ready app.
let sharedTalkService: SharedTalks | null = null
function sharedTalkSlug(outlinePath: string): string {
  return basename(outlinePath).replace('-outline.md', '')
}
function sharedTalks(): SharedTalks {
  if (sharedTalkService) return sharedTalkService
  sharedTalkService = createSharedTalks({
    registryPath: join(app.getPath('userData'), 'shared-talk-registry.json'),
    ownerTokens: ownerTokens(),
    endpoint: () => liveAdminEndpoint(),
    linkBase: () => attachedShareLinkBase(),
    identityOf: (outlinePath) => outlineIdentity(outlinePath),
    slugOf: sharedTalkSlug,
    peekOutline: (outlinePath) => readFileSync(outlinePath, 'utf8'),
    readOutline: async (outlinePath) => {
      // The talk as it stands (publish's flush: the open editor's buffer, saved when it differs from
      // the file). A refused flush — an empty talk, or the file changed on disk under the external-
      // change guard — fails the push rather than pushing whatever the file holds.
      const flushed = await flushTalkForPublish(outlinePath)
      if (!flushed.ok) throw new Error(flushed.error)
      return flushed.text
    },
    // In the compiler's one-at-a-time gate until the compile settles (ticket 12): Stop does not wait
    // for it (the push races it against Stop's abort), and the compile stops at its next stage.
    build: ({ outlinePath, content, slug, proposals, signal }) => buildInGate(preparePass, signal, async () => {
      const blocked = unresolvedOutboundFailure(content)
      if (blocked) throw new Error(blocked.error)
      const compilerDir = getCompilerPath()
      if (!compilerDir) throw new Error('Compiler not found.')
      const vaultRoot = vaultRootFor(outlinePath)
      const payload = await buildSharedTalkPayload({
        compilerDir, outlinePath, content, slug, proposals, signal,
        compileContent: resolvePooledRefs(content, outlinePath),
        allowedAssetRoots: assetRootsFor(outlinePath),
        // The talk's vault's personal author first (ticket 04), then Settings.
        ownerName: ownerNameFrom(content, vaultPersonalAuthor(outlinePath) || String(metadataDefaults().author ?? '')),
      })
      // The Worker takes up to 32 MiB per push; slim media only when a deck comes near it.
      return payload.html.length > 24 * 1024 * 1024 ? { ...payload, html: await slimHandoutHtml(payload.html) } : payload
    }),
    // `decide` is the shared-talk module's share_url decision, taken when the write runs (ticket 12).
    stampShareUrl: async (outlinePath, decide) => {
      const written = await writeTalkOutline(outlinePath, (current) => decide(current), 'share-for-comments')
      if (!written.ok) throw new Error(written.error)
    },
    qrSvg: async (url) => {
      const compilerDir = getCompilerPath()
      if (!compilerDir) return ''
      const { makeQrSvg } = await import(pathToFileURL(join(compilerDir, 'lib/01-cli-utils.mjs')).href)
      return String(makeQrSvg(url) || '')
    },
    fetch: (input, init) => fetch(input, init),
    onChange: (key, state, previousKey) => {
      for (const win of BrowserWindow.getAllWindows()) {
        try { win.webContents.send('shared-talk:changed', previousKey ? { key, state, previousKey } : { key, state }) } catch { /* window closing */ }
      }
      // A share created, moved or stopped: its owner socket follows.
      sharedTalkFeedbackService?.sync()
    },
    log: (message) => console.warn(message),
  })
  return sharedTalkService
}

// ── Feedback rail (ticket 05) ────────────────────────────────────────────────────────────────────
// One owner socket per share, every item mirrored into <talk>/feedback/<share-id>.jsonl by one
// serialised writer (feedback-mirror.ts); the rail reads that file. Started at app ready.
let sharedTalkFeedbackService: SharedTalkFeedback | null = null
function sharedTalkFeedback(): SharedTalkFeedback {
  if (sharedTalkFeedbackService) return sharedTalkFeedbackService
  sharedTalkFeedbackService = createSharedTalkFeedback({
    shares: () => sharedTalks().owners(),
    mirror: createFeedbackMirror(),
    fetch: (input, init) => fetch(input, init),
    revisionSlides: (outlinePath, shareId, revision) => {
      const kept = readRevisionSnapshot(outlinePath, shareId, revision)
      return kept ? { slides: kept.slides, pushedAt: kept.pushedAt } : null
    },
    // The owner socket found the share stopped, retired or refusing the token: record it.
    onEnded: (shareId, reason) => sharedTalks().markEnded(shareId, reason),
    onChange: (shareId, summary) => {
      for (const win of BrowserWindow.getAllWindows()) {
        try { win.webContents.send('shared-talk:feedback-changed', { shareId, summary }) } catch { /* window closing */ }
      }
    },
    log: (message) => console.warn(message),
  })
  return sharedTalkFeedbackService
}
async function feedbackShareIdFor(outlinePath: unknown): Promise<string | null> {
  if (typeof outlinePath !== 'string' || !outlinePath) return null
  return (await sharedTalks().status(outlinePath))?.shareId ?? null
}
ipcMain.handle('shared-talk:feedback-summaries', () => {
  try { return sharedTalkFeedback().summaries() } catch { return [] }
})
ipcMain.handle('shared-talk:feedback-list', async (_event, outlinePath: unknown) => {
  try {
    const shareId = await feedbackShareIdFor(outlinePath)
    return shareId ? sharedTalkFeedback().list(shareId) : null
  } catch (error) {
    console.warn('[shared-talk] feedback list failed', error)
    return null
  }
})
ipcMain.handle('shared-talk:feedback-set-status', async (event, outlinePath: unknown, itemId: unknown, status: unknown, edit?: unknown) => {
  if (typeof itemId !== 'string' || !itemId || !RAIL_STATUSES.includes(status as FeedbackStatus)) return { success: false, error: 'Bad request.' }
  // Only the window that has the talk open (the external-change guard's owner for that file) may set
  // an item's status: an accept records a change that window's editor made.
  if (typeof outlinePath !== 'string' || !outlinePath || !outlineDiskGuard.owns(String(event.sender.id), outlinePath)) {
    return { success: false, error: 'This window does not have that talk open, so nothing was changed.' }
  }
  // An accept names the splice it made (Undo needs it); nothing else carries one.
  const accepted = status === 'accepted' ? parseAcceptRecord(edit) : null
  if (status === 'accepted' && edit != null && !accepted) return { success: false, error: 'Bad request.' }
  if (status !== 'accepted' && edit != null) return { success: false, error: 'Bad request.' }
  try {
    const shareId = await feedbackShareIdFor(outlinePath)
    if (!shareId) return { success: false, error: 'This talk is not shared.' }
    const list = await sharedTalkFeedback().setStatus(shareId, itemId, status as FeedbackStatus, accepted)
    return { success: true, list }
  } catch (error) { return sharedTalkError(error) }
})
function sharedTalkError(error: unknown): { success: false; error: string; setup?: LiveSetupPrompt } {
  // No live service to share with: the sheet offers what Go live offers (spec, "What each user action does").
  const prompt = error instanceof LiveServiceError ? error.prompt : null
  return { success: false, error: error instanceof Error ? error.message : String(error), ...(prompt ? { setup: prompt } : {}) }
}
ipcMain.handle('shared-talk:status', async (_event, outlinePath: unknown) => {
  if (typeof outlinePath !== 'string' || !outlinePath) return null
  try { return await sharedTalks().status(outlinePath) } catch { return null }
})
ipcMain.handle('shared-talk:inspect', async (_event, outlinePath: unknown) => {
  if (typeof outlinePath !== 'string' || !outlinePath) return { share: null, foreignShareUrl: null }
  try { return await sharedTalks().inspect(outlinePath) } catch { return { share: null, foreignShareUrl: null } }
})
ipcMain.handle('shared-talk:list', () => {
  try { return sharedTalks().list() } catch { return [] }
})
ipcMain.handle('shared-talk:share', async (_event, outlinePath: unknown, title: unknown) => {
  const refusal = outlineRefused(outlinePath) // writes beside the outline: refuse one outside the vault
  if (refusal) return { success: false, error: refusal }
  if (typeof outlinePath !== 'string' || !outlinePath) return { success: false, error: 'No talk is open.' }
  try {
    const blocked = unresolvedOutboundFailure(readFileSync(outlinePath, 'utf8'))
    if (blocked) return blocked
    const state = await sharedTalks().share(outlinePath, typeof title === 'string' ? title : undefined)
    // Stopped part-way (ticket 12): neither a link nor a failure.
    if (isSharedTalkStopped(state)) return { success: true, stopped: true, shareId: state.shareId }
    return { success: true, share: state }
  } catch (error) { return sharedTalkError(error) }
})
ipcMain.handle('shared-talk:set-options', async (_event, outlinePath: unknown, options: unknown) => {
  const refusal = outlineRefused(outlinePath) // writes beside the outline: refuse one outside the vault
  if (refusal) return { success: false, error: refusal }
  if (typeof outlinePath !== 'string' || !outlinePath || !options || typeof options !== 'object') return { success: false, error: 'Bad request.' }
  const { liveUpdates, proposals } = options as { liveUpdates?: unknown; proposals?: unknown }
  try {
    const state = await sharedTalks().setOptions(outlinePath, {
      ...(typeof liveUpdates === 'boolean' ? { liveUpdates } : {}),
      ...(typeof proposals === 'boolean' ? { proposals } : {}),
    })
    // Stopped while the change ran (ticket 12 round 2): no link, as for Share.
    if (isSharedTalkStopped(state)) return { success: true, stopped: true, shareId: state.shareId }
    return { success: true, share: state }
  } catch (error) { return sharedTalkError(error) }
})
ipcMain.handle('shared-talk:update', async (_event, outlinePath: unknown) => {
  const refusal = outlineRefused(outlinePath) // writes beside the outline: refuse one outside the vault
  if (refusal) return { success: false, error: refusal }
  if (typeof outlinePath !== 'string' || !outlinePath) return { success: false, error: 'No talk is open.' }
  try {
    const state = await sharedTalks().update(outlinePath)
    if (isSharedTalkStopped(state)) return { success: true, stopped: true, shareId: state.shareId }
    return { success: true, share: state }
  } catch (error) { return sharedTalkError(error) }
})
ipcMain.handle('shared-talk:stop', async (_event, outlinePath: unknown) => {
  if (typeof outlinePath !== 'string' || !outlinePath) return { success: false, error: 'No talk is open.' }
  try { return { success: true, ...(await sharedTalks().stop(outlinePath)) } } catch (error) { return sharedTalkError(error) }
})

async function liveHttpError(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.json() as { error?: { message?: string } }
    return body.error?.message || fallback
  } catch { return fallback }
}

// The live address a handout saved on this computer carries ("Export handout", "Save as a file
// instead", a Run's built handout). The address in Settings, unless it is on this computer and local
// live is not allowed (D8); with none, the local test service's address only where that is allowed.
// A packaged build therefore never writes `127.0.0.1` into a handout.
function localHandoutWorkerBaseUrl(): string {
  const configured = getConfig('liveWorkerBaseUrl', undefined)?.replace(/\/+$/, '')
  if (liveLocalAllowed()) return configured || 'http://127.0.0.1:8787'
  return liveAddressForPages(configured)
}

async function ensureLiveJoinUrl(context: LivePresenterContext): Promise<string> {
  if (!context.shortUrl) throw new Error('Publish or export this handout before going live.')
  const current = new URL(context.shortUrl)
  if (current.protocol === 'file:') return current.toString()
  // The folder this link leads to: the talk's, or for a Run's own link the Run's. Unknown: the link as it stands.
  const linkFolder = liveLinkFolder(context)
  if (!linkFolder) return current.toString()
  const project = getConfig('cfPagesProject', undefined)
  if (!project) return current.toString()
  const currentUrl = current.toString()
  const connection = cloudflareConnection()
  const usesSite = (siteBase: string, siteProject: string) =>
    currentUrl.startsWith(`${siteBase}/`) || currentUrl.startsWith(`${resolveBase({ project: siteProject })}/`)
  if (!usesSite(connection.handoutBase(), project)) return currentUrl
  const base = connection.handoutBase(currentUrl)
  if (!isPublicHandoutUrl(base) || !liveAddressForPages(base)) return currentUrl
  // Already a short link of the site: this computer's copy has the folder and its registry (a cache of the site's own record) has the id.
  const localFolder = siteFolder(publishSiteDir(), linkFolder)
  const known = readHandoutRegistry()[linkFolder]
  if (known && localFolder && existsSync(join(localFolder, 'index.html'))) return publishUrl({ base, slug: linkFolder, id: known, useShortIds: true })
  // Otherwise the short id is decided against the SITE's record, at this publish's turn (handout-publishing.ts: the registry here
  // has been made the record's by then), and only the redirect file and the record change. A site that already has it sends nothing.
  // An upload of the site like any other: the same leave, the same one deployment.
  const deployed = await handoutPublishing().publish({
    entry: 'live-short-link',
    prepare: async ({ dir: siteDir, project, handoutBase, link, redirects: checked, writeSiteFile }) => {
      // Resolve again with the grant, in case the site or address changed while the job was queued.
      if (handoutBase && !usesSite(handoutBase(), project)) return { ok: true, built: currentUrl }
      const joinBase = link(handoutBase?.(currentUrl) ?? base)
      // That folder in the site as this publish sees it, by the one function that makes a name a folder there. Not there: the link as it stands.
      const talkFolder = siteFolder(siteDir, linkFolder)
      if (!talkFolder || !existsSync(join(talkFolder, 'index.html'))) return { ok: true, built: currentUrl }
      const recoveredId = recoverIdFromUrl(currentUrl, joinBase) ?? recoverIdFromUrl(currentUrl, resolveBase({ project }))
      const picked = pickShortId({
        registry: readHandoutRegistry(),
        slug: linkFolder,
        // A short-looking folder name would redirect the handout to itself.
        recoveredId: recoveredId === linkFolder ? null : recoveredId,
        gen: () => generateShortId((n) => Uint8Array.from(randomBytes(n))),
      })
      // ENTRY FIRST: the join link and the whole redirect text are checked before anything is written.
      const joinUrl = link(publishUrl({ base: joinBase, slug: linkFolder, id: picked.id, useShortIds: true }))
      const redirects = checked(buildRedirects(picked.registry, publishedFolders(siteDir)))
      writeHandoutRegistry(picked.registry)
      writeSiteFile(join(siteDir, '_redirects'), redirects)
      return { ok: true, built: joinUrl }
    },
  })
  // The sentence is the message; what lies behind it stays behind Details.
  if (!deployed.ok) throw new LiveServiceError('failed', deployed.error.startsWith('PUBLISH_') ? ((deployed.details?.includes('cannot be compared safely') || deployed.details?.startsWith('Publishing stopped because the local file ')) ? deployed.details : preservationMessage(deployed.error as PreservationReason)) : deployed.error, deployed.details ?? null)
  return deployed.built
}

async function verifiedRunSource(outline:string, slug:string, retainedEditor?: () => string | undefined):Promise<string | undefined> {
  const root=retainedEditor ? retainedEditor() : writableRootFor(outline)
  if(!root)return undefined
  const vault=vaultRegistry.list().find(v=>v.root===root && v.open)
  if(!retainedEditor && (!vault || vaultAvailability.isUnavailable(vault.id)))return undefined
  const current=()=>retainedEditor ? retainedEditor() === root
    : !!vault && vaultRegistry.get(vault.id)?.root===root && !!vaultRegistry.get(vault.id)?.open && !vaultAvailability.isUnavailable(vault.id)
  const refused=()=>retainedEditor ? outlineRefusal(root,outline) : outlineRefused(outline)
  const identity=statSync(root)
  const executable=app.isPackaged ? join(process.resourcesPath,'vault-gallery') : join(app.getAppPath(),'native/vault-gallery')
  if (process.platform === 'darwin') {
    await readGallerySource(root,outline,current,identity,executable)
  } else {
    // Presenter provenance also runs on Windows. Use the existing contained outline reader;
    // descriptor-relative native acquisition remains the macOS Gallery path.
    if (!current() || refused() || !statSync(outline).isFile()) throw Error('run-source-unavailable')
    await readTalkOutline(outline)
    const after = statSync(root)
    if (!current() || refused() || !statSync(outline).isFile() || after.dev !== identity.dev || after.ino !== identity.ino) throw Error('run-source-unavailable')
  }
  if(basename(outline)!==`${slug}-outline.md`)throw Error('run-source-mismatch')
  return relative(root,outline)
}
async function qualifiedRunTalk(root:string, run:RunRecord, retainedEditor?: () => string | undefined):Promise<TalkInfo | null> {
  if(!run.sourceOutline)return null
  const outline=join(root,run.sourceOutline)
  if(await verifiedRunSource(outline,run.talkSlug,retainedEditor)!==run.sourceOutline)throw Error('run-source-unavailable')
  return findTalks(root).find(t=>t.outlinePath===outline && t.slug===run.talkSlug) ?? null
}
// Bind the requested file even for legacy Runs; source provenance adds independent checks.
// Rechecked synchronously at the existing writer and after asynchronous preparation.
function runPublicationAuthority(root: string, run: RunRecord, retainedEditor?: () => string | undefined): (() => void) & { replace: import('./runs').RunReplacementGuard } {
  const vault = vaultRegistry.list().find(v => v.root === root && v.open)
  if (!vault && !retainedEditor) throw Error('run-source-unavailable')
  const canonical = realpathSync(root)
  const rootIdentity = statSync(root)
  const outline = run.sourceOutline ? join(root, run.sourceOutline) : undefined
  const sourceIdentity = outline ? lstatSync(outline) : undefined
  const runPath = join(root, '_PRESENTATIONS', run.talkSlug, `${run.id}.json`)
  let runIdentity: { dev: number; ino: number } = lstatSync(runPath)
  const same = (a: {dev:number;ino:number}, b: {dev:number;ino:number}) => a.dev === b.dev && a.ino === b.ino
  const check = () => {
    const current = vault && vaultRegistry.get(vault.id)
    if (retainedEditor ? retainedEditor() !== root : (!current?.open || current.root !== root || vaultAvailability.isUnavailable(current.id) ||
        writableRootFor(outline ?? runPath) !== root)) throw Error('run-source-unavailable')
    if (realpathSync(root) !== canonical || !same(statSync(root), rootIdentity)) throw Error('run-root-changed')
    // Every descendant must still resolve to the admitted literal path (no linked ancestor).
    if (outline && sourceIdentity && (realpathSync(outline) !== join(canonical, run.sourceOutline!) || !same(lstatSync(outline), sourceIdentity) || !lstatSync(outline).isFile())) throw Error('run-source-changed')
    if (realpathSync(runPath) !== join(canonical, '_PRESENTATIONS', run.talkSlug, `${run.id}.json`) || !same(lstatSync(runPath), runIdentity) || !lstatSync(runPath).isFile()) throw Error('run-identity-changed')
  }
  check()
  return Object.assign(check, { replace: (path: string, next: RunRecord, successor: {dev:number;ino:number}, replace: () => void) => {
    if (path !== runPath || next.id !== run.id || next.talkSlug !== run.talkSlug || next.sourceOutline !== run.sourceOutline) throw Error('run-identity-mismatch')
    check()
    // No await: accept only the inode supplied by the writer that performs this rename.
    replace()
    runIdentity = { dev: successor.dev, ino: successor.ino }
    check()
  } })
}
ipcMain.handle('run:build-handout', async (_event, payload: { talkSlug: string; runId: string }) => {
  try {
    const vault = writableVaultRoot()
    if (!vault) return { success: false, error: 'no-vault' }
    const run = readRunForTalk(vault, String(payload.talkSlug), String(payload.runId))
    const authority = run ? runPublicationAuthority(vault, run) : undefined
    const talk = run?.sourceOutline ? await qualifiedRunTalk(vault,run) : talkBySlug(String(payload.talkSlug))
    if (!run || !talk) return { success: false, error: 'run-or-talk-not-found' }
    // An open talk's unsaved edits belong in the handout: flush the editor's buffer through the one
    // writer first and build from the text it returns (a closed talk's file is read as it is).
    const flushed = await flushTalkForPublish(talk.outlinePath)
    if (!flushed.ok) return { success: false, error: flushed.error }
    const content = flushed.text
    const blocked = unresolvedOutboundFailure(content)
    if (blocked) return blocked
    if(run.sourceOutline && !(await qualifiedRunTalk(vault,run)))return {success:false,error:'run-source-unavailable'}
    const current = readRunForTalk(vault, String(payload.talkSlug), String(payload.runId))
    if (!current || current.sourceOutline !== run.sourceOutline) throw Error('run-source-conflict')
    authority?.()
    const artifact = await buildRunHandoutArtifact(talk, current, content, undefined, localHandoutWorkerBaseUrl())
    return { success: true, path: artifact.path, slideIds: artifact.slideIds, missing: artifact.missing }
  } catch (cause) {
    return { success: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
})

ipcMain.handle('run:publish-handout', async (_event, payload: { talkSlug: string; runId: string; vaultId?: string; mediaChoice?: MediaPublishChoice }) => {
  try {
    const requestedSlug = String(payload.talkSlug), requestedId = String(payload.runId)
    const named = payload.vaultId !== undefined
    const senderId = _event?.sender?.id
    const editorOutline = senderId === undefined ? undefined : editorWindows.get(senderId)?.outlinePath
    const loadedRoot = senderId !== undefined && editorOutline && basename(editorOutline) === `${requestedSlug}-outline.md`
      ? loadedEditorRoot(senderId, editorOutline) : undefined
    const retainedRoot = loadedRoot && (!named || vaultRegistry.get(payload.vaultId!)?.root === loadedRoot) ? loadedRoot : undefined
    const retainedEditor = retainedRoot && senderId !== undefined && editorOutline
      ? () => loadedEditorRoot(senderId, editorOutline) : undefined
    const picked = retainedRoot ? { root: retainedRoot } : named ? runVaultFor(payload.vaultId) : { root: writableVaultRoot() }
    if ('error' in picked) return { success: false, error: picked.error }
    const vault = picked.root
    if (!vault) return { success: false, error: 'no-vault' }
    const asked = readRunForTalk(vault, requestedSlug, requestedId)
    if (retainedEditor && editorOutline && asked?.sourceOutline && join(vault, asked.sourceOutline) !== editorOutline) {
      return { success: false, error: 'run-source-unavailable' }
    }
    const authority = asked ? runPublicationAuthority(vault, asked, retainedEditor) : undefined
    const talk = asked?.sourceOutline ? await qualifiedRunTalk(vault, asked, retainedEditor)
      : retainedEditor && editorOutline ? talkInfoFor(dirname(editorOutline))
        : named ? talkInVault(vault, requestedSlug) : talkBySlug(requestedSlug)
    if (retainedEditor && talk?.outlinePath !== editorOutline) return { success: false, error: 'run-source-unavailable' }
    // Feedback-boards ticket 09 (ADR-0032 amendment point 3): a planned Run publishes its handout
    // before the day too, so the link participants get for pre-work is the one the talk will use.
    // A Run file that is there but cannot be read (a Git conflict from syncing) is named, never "not found".
    if (!asked) return { success: false, error: runFileProblem(vault, requestedSlug, requestedId)?.message ?? 'run-not-found' }
    if (!talk) return { success: false, error: 'run-not-found' }
    const reread = () => {
      // The Run as its file holds it now; one that became unreadable meanwhile stops the publish, named.
      const current = requireRunForTalk(vault, requestedSlug, requestedId)
      if (current.sourceOutline !== asked.sourceOutline) throw Error('run-source-conflict')
      authority?.()
      return current
    }
    const run = asked
    // The sequence is handout-publishing.ts (as talk:publish-handout). The publish takes its place in
    // the site's queue AT ONCE, before anything is awaited, so that an unpublish asked for after it
    // comes after it; what it needs it reads when its turn begins (`begin`), then supplies the Run's
    // pages: `live` is the only live address they may carry, '' when the live service is not ready.
    // Publish for this run (work-files ticket 16): with pre-work and post-work files attached, the Run's
    // folder holds three pages: the handout (linking to both), `pre-work/` and `post-work/`
    // (run-work-publish.ts). A file that is not ready refuses the publish, with the finding, in `begin`;
    // the pins and the pushes to the Worker happen in `prepare`, with leave to publish.
    let content = ''
    let workPhases: Phase[] = []
    let workWarning: string | undefined
    const mediaNotices: string[] = []
    const presenterTicket = presenterPublications.ticket()
    const outcome = await handoutPublishing().publish({
      entry: 'run',
      // Bind the same in-memory source snapshot consumed by prepare, excluding later pin/stamp writes.
      revision: () => { authority?.(); return JSON.stringify([content, run]) },
      removalRoots: (built: { url: string; folder: string; artifact: Pick<RunHandoutArtifact, 'path' | 'slideIds' | 'missing'>; preworkWarning?: string; phases: Phase[] }) => (['pre', 'post'] as const).filter(phase => !built.phases.includes(phase)).map(phase => '/' + built.folder + '/' + WORK_PAGE_FOLDER[phase]),
      begin: async (report) => {
        reread()
        // As run:build-handout: the open editor's buffer, flushed through the one writer, is what is published.
        if(asked.sourceOutline && !(await qualifiedRunTalk(vault,asked,retainedEditor)))return {fail:{error:'run-source-unavailable'}}
        const flushed = await flushTalkForPublish(talk.outlinePath)
        if (!flushed.ok) return { fail: { error: flushed.error } }
        content = flushed.text
        const blocked = unresolvedOutboundFailure(content)
        if (blocked) return { fail: { error: blocked.error, reply: blocked } }
        const compilerDir = getCompilerPath()
        if (!compilerDir) return { fail: { error: 'Compiler not found. Update TalkWeaver and try again.' } }
        if (hasGitConflictMarkers(content)) return { fail: { error: 'The talk has unresolved Git conflict markers. Resolve them before publishing.', reply: { success: false, error: 'The talk has competing edits from syncing', notReady: { kind: 'not-ready', title: 'The talk has competing edits from syncing', detail: 'Keep both versions and resolve the Git conflict before publishing.', fix: { action: 'show-source', label: 'Reveal talk source' } } } } }
        if (payload.mediaChoice !== 'with-placeholders') {
          const fileCheck = await buildHandoutPagesOffThread({ kind: 'preflight', compilerDir, outlinePath: talk.outlinePath, text: resolvePooledRefs(content, talk.outlinePath, retainedRoot), assetRoots: retainedRoot ? [retainedRoot] : assetRootsFor(talk.outlinePath), run: runCompileOption(runForHandout(talk, reread())) })
            .catch(() => ({ warnings: ['The media check could not finish.'], publicationFiles: undefined }))
          if (fileCheck.publicationFiles) {
            const { checked, findings } = fileCheck.publicationFiles
            report?.({ checked, missing: new Set(findings.map(finding => finding.file)).size })
          }
          const media = publicationMediaReview(fileCheck.publicationFiles, fileCheck.warnings, payload.mediaChoice)
          if (media.prompt) return { fail: { error: media.prompt.title, reply: { success: false, notReady: media.prompt } } }
          if (media.notices) mediaNotices.push(...media.notices)
        }
        const current = reread()
        if(current.sourceOutline!==asked.sourceOutline)throw Error('run-source-conflict')
        const plan = planRunWork(vault, current, (phase) => runPrework().status(talk.slug, current.id, phase, vault))
        if (!plan.ok) return { fail: { error: plan.error } }
        workPhases = plan.phases
        workWarning = plan.warning
        return null
      },
      prepare: async ({ dir: siteDir, project, handoutBase, live: liveWorkerBaseUrl, link, redirects, makeFolder, writeSiteFile, claimFile, trustedRegistry, ownShortLinksUnreadable }) => {
        reread()
        if(asked.sourceOutline && !(await qualifiedRunTalk(vault,asked,retainedEditor)))return {ok:false,error:'run-source-unavailable'}
        // The Run as it stands now, at this publish's turn: an earlier publish or unpublish may have changed its link.
        const run = reread()
        if(run.sourceOutline!==asked.sourceOutline)throw Error('run-source-conflict')
        // ENTRY FIRST: the address every link of this handout starts with, checked before anything is built or written.
        const base = link(handoutBase?.(run.handoutUrl) ?? resolveBase({ baseUrl: getConfig('publishBaseUrl', undefined) ?? (process.env.TW_REC_TEST === '1' ? 'https://mock-run-handouts.test' : undefined), project }))
        // The handouts the site holds: the real names of its own folders (handout-publishing.ts).
        const existing = publishedFolders(siteDir)
        // The Run's folder, decided from the Run's own facts (run-unpublish.ts runSiteFolder, D2): the folder
        // its last publish recorded, when its link names it too; for an older Run, the registry's folder when
        // its link is a registered short id, otherwise the folder its link names. Never a path made from the
        // link, never chosen by what this computer happens to hold. An
        // unpublished Run's folder (its pages "not available", ticket 17) is written back at the same
        // addresses. A recorded folder missing on this computer is written into by that same name, unless
        // another Run recorded it or a publish would not make that name (runPublishFolder, D4). A link that
        // does not name the recorded folder, or a short id given to two folders, refuses before anything is
        // pushed, built or written; an older Run whose folder is not here gets a new one, as a first publish does.
        // A Run from before its folder was recorded: the site's record alone never binds it to a folder this publish replaces.
        if (legacyRunUnproven(run, readHandoutRegistry(), trustedRegistry)) return { ok: false, error: ownShortLinksUnreadable ? REGISTRY_ORIGIN_UNAVAILABLE : RUN_FOLDER_UNPROVEN }
        const bound = runSiteFolder(run, existing, readHandoutRegistry())
        const otherFolders = listRuns(vault).filter((other) => !(other.talkSlug === run.talkSlug && other.id === run.id) && other.handoutUrl && other.handoutFolder).map((other) => other.handoutFolder as string)
        const target = runPublishFolder(siteDir, bound, otherFolders)
        if (target.kind === 'unclear') return { ok: false, error: RUN_FOLDER_UNCLEAR }
        const stableSlug = target.kind === 'same' ? target.name : undefined
        const slug = stableSlug ?? runHandoutSlug(talk.slug, run.eventTitle ?? 'run', run.plannedDate ?? run.startedAt.slice(0, 10), [...existing, ...otherFolders])
        // The Run's folder in the site, by the one function that makes a name a folder there: refused before anything is built or sent.
        const talkOutDir = writableSiteFolder(siteDir, slug)
        if (!talkOutDir) return { ok: false, error: SITE_FOLDER_REFUSED }
        const compilerDir = getCompilerPath()
        if (!compilerDir) return { ok: false, error: 'Compiler not found' }
        // Each attached phase: pinned (its copy is what every later publish uses), compiled and pushed to
        // its object on the Worker, before any page is built. A refusal here writes no page.
        let sentWork: SentWork[] = []
        const warnings: string[] = workWarning ? [workWarning] : []
        if (workPhases.length) {
          const sent = await sendRunWork({ vaultRoot: vault, talkSlug: talk.slug, runId: run.id, phases: workPhases, compilerDir, service: runPrework(), replaceRun: authority?.replace })
          if (!sent.ok) return { ok: false, error: sent.error }
          sentWork = sent.sent
          warnings.push(...sent.warnings)
        }
        let preworkWarning: string | undefined = warnings.length ? warnings.join(' ') : undefined
        // What of the Run its deck depends on (its pathway is read from the manifest now); the talk is compiled off this thread, below.
        reread()
        const runSource = runForHandout(talk, run)
        const handoutFile = `${slug}.html`
        const downloadFile = `${slug}-download.html`
        let redirectsText: string | null = null
        let registryToKeep: Record<string, string> | null = null

        const useShortIds = getConfig('publishUseShortIds', false) ?? false
        let id: string | undefined
        if (useShortIds) {
          const registry = readHandoutRegistry()
          const picked = pickShortId({
            registry,
            slug,
            recoveredId: recoverIdFromUrl(run.handoutUrl, base) ?? recoverIdFromUrl(run.handoutUrl, resolveBase({ project })),
            gen: () => generateShortId((n) => Uint8Array.from(randomBytes(n)))
          })
          id = picked.id
          registryToKeep = picked.registry
          redirectsText = redirects(buildRedirects(picked.registry, [...new Set([...existing, slug])]))
        }
        const url = link(publishUrl({ base, slug, id, useShortIds }))
        // Checked (ENTRY FIRST): from here on things are written.
        if (registryToKeep) writeHandoutRegistry(registryToKeep)
        // Built privately and moved into the site only when the upload launches (handout-publishing.ts), or written in place when already there.
        const outDir = makeFolder(talkOutDir)
        claimFile(join(siteDir, '404.html')) // the page builder writes the site's 404 page: owned by this publish when it is new
        const { makeQrSvg } = await import(pathToFileURL(join(compilerDir, 'lib/01-cli-utils.mjs')).href)
        const qr = (makeQrSvg(url) as string) || ''
        // As talk:publish-handout, built and written OFF this thread (handout-pages.ts): the Run's
        // handout (and its copy in the talk's dist/ folder), lazy <slug>.html, the home page (locked
        // design 2026-10-07 "Handout 4b": the day, start time and event in its navy band), the
        // self-contained <slug>-download.html, the venue screen and the 404 page.
        const path = runHandoutDistPath(talk, slug)
        reread()
        const pagesWritten = await buildHandoutPagesOffThread({
          kind: 'run', compilerDir, talkOutDir: outDir, siteDir, slug, live: liveWorkerBaseUrl, url, qr, downloadFile, handoutFile,
          outlinePath: talk.outlinePath, text: resolvePooledRefs(content, talk.outlinePath, retainedRoot), defaults: timerSettings() as Record<string, unknown>,
          assetRoots: retainedRoot ? [retainedRoot] : assetRootsFor(talk.outlinePath), talkSlug: talk.slug, run: runSource, distPath: path,
          // The home page links to the Run's work pages, beside it in its folder; the handout carries no form.
          homeDetails: handoutHomeDetails({ outline: content, run }),
          homePrework: handoutHomePrework(sentWork.find((work) => work.phase === 'pre')?.compiled.form, WORK_PAGE_FOLDER.pre + '/'),
          homePostwork: handoutHomePostwork(sentWork.find((work) => work.phase === 'post')?.compiled.form, WORK_PAGE_FOLDER.post + '/'),
          // Extras for this run (ticket 24): the intro note and links, as the Run reads now; escaped by the compiler.
          homeExtras: run.extras ?? null,
        })
        preworkWarning = [preworkWarning, ...mediaNotices, ...publicationBuildWarnings(pagesWritten.warnings)].filter(Boolean).join(' ')
        // The work pages, in the Run's own folder of the site (a phase the Run no longer has loses its page).
        await writeRunWorkPages({ compilerDir, folder: outDir, sent: sentWork, talkTitle: run.talkTitle || talk.slug, runLine: runLineFor(run), handoutUrl: url })
        if (redirectsText !== null) writeSiteFile(join(siteDir, '_redirects'), redirectsText)
        return { ok: true, built: { url, folder: slug, artifact: { path, slideIds: pagesWritten.slideIds ?? [], missing: pagesWritten.missing ?? [] }, preworkWarning, phases: sentWork.map((work) => work.phase) } }
      },
      // The Run's link, the folder it was written to (bound to the Run from now on), and when each phase
      // went out, are kept once the pages are up.
      handoutUrl: built => built.url,
      record: ({ url, folder, phases }) => {
        const current = reread()
        if(current.sourceOutline!==asked.sourceOutline)throw Error('run-source-conflict')
        const recorded = stampRunWork(setRunHandoutUrl(current, url, folder), phases, 'publishedAt', new Date().toISOString())
        authority?.() // No await between final authority validation and the existing synchronous writer.
        persistRun(vault, recorded)
      },
    })
    // A refusal of its first step (an unresolved trigger) is answered exactly as before.
    if (!outcome.ok && outcome.reply) return typeof outcome.reply === 'object' && 'notReady' in outcome.reply
      ? { ...outcome.reply, recoveryOutlinePath: talk.outlinePath } : outcome.reply as { success: false; error: string }
    if (!outcome.ok) {
      return {
        success: false, error: outcome.error.startsWith('PUBLISH_') ? ((outcome.details?.includes('cannot be compared safely') || outcome.details?.startsWith('Publishing stopped because the local file ')) ? outcome.details : preservationMessage(outcome.error as PreservationReason)) : outcome.error,
        ...(outcome.details ? { details: outcome.details } : {}), ...(outcome.notReady ? { notReady: outcome.notReady, recoveryOutlinePath: talk.outlinePath } : {}),
      }
    }
    const { url, folder, artifact, preworkWarning } = outcome.built
    presenterPublications.published(presenterTicket, { kind: 'run', outlinePath: talk.outlinePath, runId: asked.id, url, folder })
    // A Run published after its session (or published again): its post-work opens now if it is owed (ticket 19).
    if (!outcome.localRecordFailed) openPostWorkFor(asked.talkSlug, asked.id, vault)
    const warning = [
      outcome.localRecordFailed ? `The Run handout is live at ${url}. TalkWeaver could not save its link on this Mac.` : null,
      outcome.localWarning,
      preworkWarning,
    ].filter(Boolean).join(' ')
    return {
      success: true, url, path: artifact.path, slideIds: artifact.slideIds, missing: artifact.missing, ...(warning ? { warning } : {}),
      ...(senderId === undefined ? {} : { linkCopied: copyPublishedHandoutLink(url) }),
      // Published without live features (spec D7): the sentence, and what lies behind it for "Details".
      ...(outcome.notice ? { liveNotice: outcome.notice, ...(outcome.noticeDetails ? { liveDetails: outcome.noticeDetails } : {}) } : {}),
      // Handouts an earlier version left with a dead live address: how many, and their names for "Details".
      ...(outcome.earlierNotice ? { earlierNotice: outcome.earlierNotice, ...(outcome.earlierDetails ? { earlierDetails: outcome.earlierDetails } : {}) } : {}),
    }
  } catch (cause) {
    return { success: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
})

ipcMain.handle('run:unpublish-handout', async (_event, payload: { talkSlug: string; runId: string; vaultId?: string }) => {
  try {
    // The selected Run's own vault when the caller names it (the Sessions view does), refused when it is not
    // open; never the first writable vault in its place.
    const picked = payload.vaultId !== undefined ? runVaultFor(payload.vaultId) : { root: writableVaultRoot() }
    if ('error' in picked) return { success: false, error: picked.error }
    const vault = picked.root
    if (!vault) return { success: false, error: 'no-vault' }
    const asked = readRun(vault, String(payload.talkSlug), String(payload.runId))
    if (!asked) return { success: false, error: runFileProblem(vault, String(payload.talkSlug), String(payload.runId))?.message ?? 'run-not-found' }
    // EVERY unpublish takes its turn in the site's queue, and reads the Run when its turn begins: asked
    // for while a publish of the same Run is still going up, it finds the link (and the work phases) that
    // publish recorded, and the Run ends unpublished. What it does is run-unpublish.ts: for a Run whose
    // pre-work or post-work went out (work-files ticket 17), each phase is withdrawn on the Worker and
    // every page of the Run's folder becomes "This page is not available" at the same address; for a
    // Run with its handout only, the folder is taken out of the site, as Unpublish Run handout always
    // did. Answers stay on the Run. (handout-publishing.ts: pages change only with leave to publish,
    // and the Run is written only once the site without them is up.)
    const presenterTicket = presenterPublications.ticket()
    const outcome = await handoutPublishing().publish({
      entry: 'run-unpublish',
      ...runUnpublishJob({
        // The Run as its file holds it at each step, never the copy read when Unpublish was asked for: a
        // file that became unreadable meanwhile (a Git conflict from a sync) stops the job, named, and the
        // Run writer would refuse to replace it anyway.
        run: () => requireRunForTalk(vault, asked.talkSlug, asked.id),
        // The site is the live one, read at the job's turn: no copy of it is needed on this computer.
        siteExists: () => true,
        readRegistry: readHandoutRegistry,
        writeRegistry: writeHandoutRegistry,
        notAvailablePage: async () => {
          const compilerDir = getCompilerPath()
          if (!compilerDir) throw new Error('Compiler not found')
          return buildNotAvailablePage(compilerDir)
        },
        service: runPrework(),
        // The Run's own vault's objects (issue 256): never the same talk and Run id in another vault.
        vaultRoot: vault,
        persist: (run) => {
          // A queued no-op unpublish must not replace the file admitted by a later publish.
          const current = readRunForTalk(vault, asked.talkSlug, asked.id)
          if (JSON.stringify(current) !== JSON.stringify(run)) persistRun(vault, run)
        },
      }),
    })
    if (!outcome.ok) {
      return {
        success: false, error: outcome.error.startsWith('PUBLISH_') ? ((outcome.details?.includes('cannot be compared safely') || outcome.details?.startsWith('Publishing stopped because the local file ')) ? outcome.details : preservationMessage(outcome.error as PreservationReason)) : outcome.error,
        ...(outcome.details ? { details: outcome.details } : {}), ...(outcome.notReady ? { notReady: outcome.notReady } : {}),
      }
    }
    const talk = talkInVault(vault, asked.talkSlug)
    if (talk) presenterPublications.unpublishedRun(presenterTicket, { outlinePath: talk.outlinePath, runId: asked.id },
      outlineUrlOnDisk(talk.outlinePath))
    return { success: true }
  } catch (cause) {
    return { success: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
})

// Published pages (work-files ticket 22): what the list reads, and what the talk-handout unpublish checks
// a talk's folder against (every Run's and every other talk's link, in every open vault).
function publishedPagesDeps(): PublishedPagesDeps {
  return {
    // Every open vault: an unavailable one is not scanned but counted as unreadable (review round 3).
    vaults: () => openVaults(vaultRegistry.list(), (id) => vaultAvailability.isUnavailable(id)),
    // A fresh walk (scanTalks), not the cached list: the cache can come from the vault index, which leaves out an
    // outline it cannot read, and an unreadable outline must be counted (review round 2), never missed.
    talks: (root) => scanTalks(root).map((talk) => ({ slug: talk.slug, title: talk.title, outlinePath: talk.outlinePath })),
    readOutline: (outlinePath) => { try { return readFileSync(outlinePath, 'utf8') } catch { return null } },
    siteDir: () => publishSiteDir(),
    readRegistry: readHandoutRegistry,
    sentPhases: (run, root) => sentPhases(runPrework(), run, root),
  }
}

ipcMain.handle('published:unpublish-talk', async (_event, payload: { vaultId: string; outline: string }) => {
  try {
    // The talk's own vault, named by the caller, refused when it is not open; never the first writable vault.
    if (typeof payload?.vaultId !== 'string') return { success: false, error: TALK_NOT_FOUND }
    const picked = runVaultFor(payload.vaultId)
    if ('error' in picked) return { success: false, error: picked.error }
    const vault = picked.root
    if (!vault) return { success: false, error: TALK_NOT_FOUND }
    const vaultId = payload.vaultId
    // The talk is named by its OUTLINE, relative to the vault's folder (two outlines of one vault may share a
    // slug): inside the vault (the outline guard: this writes the outline), one of its talks, its slug its own.
    const located = talkByOutline(vault, payload?.outline, findTalks(vault), (outlinePath) => outlineRefusal(vault, outlinePath))
    if (!located.ok) return { success: false, error: located.error }
    const outlinePath = located.talk.outlinePath
    const slug = located.talk.slug
    const presenterTicket = presenterPublications.ticket()
    // EVERY unpublish takes its turn in the site's queue and reads the talk when its turn begins (a publish
    // of the same talk asked for before it has recorded its link by then). What it does is
    // talk-unpublish.ts: the talk's own folder, decided from its slug and link and checked against every
    // other page's, leaves the site; the site goes up without it; only then is `handout_url` taken out of
    // the talk through the one outline writer. Run handouts are other folders and are not touched.
    const outcome = await handoutPublishing().publish({
      entry: 'talk-unpublish',
      ...talkUnpublishJob({
        talk: async () => {
          // At the job's turn, against a fresh walk of the vault (not the cached list): the same outline, still
          // inside the vault, and still the only outline of its slug (one added while this waited is refused).
          const now = talkByOutline(vault, payload.outline, scanTalks(vault), (path) => outlineRefusal(vault, path))
          if (!now.ok) return now.error === TALK_NOT_FOUND ? null : { error: now.error }
          if (now.talk.outlinePath !== outlinePath) return null
          return { slug, handoutUrl: readHandoutUrl(await readTalkOutline(outlinePath)) }
        },
        // The site is the live one, read at the job's turn: no copy of it is needed on this computer.
        siteExists: () => true,
        readRegistry: readHandoutRegistry,
        writeRegistry: writeHandoutRegistry,
        // Every other page's claim, read at the job's turn from a fresh walk of each vault; talks that cannot be read refuse it.
        claims: () => siteClaims(publishedPagesDeps(), { vaultId, outlinePath }),
        clearLink: async () => {
          const written = await writeTalkOutline(outlinePath, (current) => editFrontmatterText(current, [{ key: 'handout_url', value: null }]), 'unpublish-handout')
          if (!written.ok) return { ok: false, error: written.error }
          // A spelling the editor does not take (`handout_url :`) would still be read as the link: said, not hidden.
          if (readHandoutUrl(written.text)) return { ok: false, error: 'its handout_url line is not one this app can change' }
          return { ok: true }
        },
      }),
    })
    if (!outcome.ok) {
      return {
        success: false, error: outcome.error.startsWith('PUBLISH_') ? ((outcome.details?.includes('cannot be compared safely') || outcome.details?.startsWith('Publishing stopped because the local file ')) ? outcome.details : preservationMessage(outcome.error as PreservationReason)) : outcome.error,
        ...(outcome.details ? { details: outcome.details } : {}), ...(outcome.notReady ? { notReady: outcome.notReady } : {}),
      }
    }
    if (outcome.built.way === 'removed') notifyTalkMetaUpdated()
    if (outcome.built.way === 'removed' && !outcome.built.linkCleared) return { success: false, error: talkLinkNotCleared(outcome.built.linkError ?? '') }
    presenterPublications.forgetTalk(presenterTicket, outlinePath)
    return { success: true }
  } catch (cause) {
    return { success: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
})



// Slides across vaults (ticket 06): a slide picked from ANOTHER open vault is copied into the open
// talk's vault — its media read from the source vault and written into the target's pool, a colliding
// id re-stamped, and provenance split: the target's ledger gets `origin` {vault_id, vault_name,
// slide_id} on the first save; the source talk's title and path stay in this Mac's app data. Same vault
// → { crossVault: false } and the renderer takes the ordinary materialize path.

async function crossVaultTools(): Promise<CrossVaultTools> {
  const compilerDir = getCompilerPath()
  const edit = await import(pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href)
  const ledger = await import(pathToFileURL(join(compilerDir, 'lib/13-slide-ledger.mjs')).href)
  return {
    listSlideBlocks: (text) => edit.listSlideBlocks(text),
    stampMissingIds: (text, rng, opts) => edit.stampMissingIds(text, rng, opts),
    idLineIndex: (lines, at, end) => ledger.idLineIndex(lines, at, end),
    mintId: (rng, taken) => ledger.mintId(rng, taken),
    idsInVault: (root) => ledger.idsInVault(root)
  }
}

/** A vault's own name (no service suffix), from its cached vault file or the name it had when last
 *  reachable, else its folder's name; never a fresh disk read of every vault. */
function vaultNameOf(id: string): string {
  const vault = vaultRegistry.get(id)
  if (!vault) return ''
  const cached = vaultFileCache.get(id) ?? (vaultAvailability.isUnavailable(id) ? null : vaultFiles.read(vault.root))
  if (cached && !vaultFileCache.has(id) && !vaultAvailability.isUnavailable(id)) vaultFileCache.set(id, cached)
  return (cached?.state === 'ok' ? fileText(cached.file, 'name') : '') || vaultAvailability.lastGood(id)?.name || basename(vault.root)
}


// Where a slide in this talk came from, when it came from another vault (Inspector, ticket 06). The
// owner's Mac has the private record (source talk title); anyone else sees the vault name and who
// inserted the slide (as the vault's ledger records it) — never a path.
ipcMain.handle('ledger:origin', async (_event, outlinePath: unknown, slideId: unknown) => {
  if (typeof outlinePath !== 'string' || typeof slideId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(slideId)) return null
  try {
    const hit = vaultRegistry.resolve(resolvePath(outlinePath))
    const lib = await ledgerLib()
    if (!hit || !hit.vault.open || !lib) return null
    const found = await outlineHistory.read(() => lib.slideOrigin(hit.vault.root, slideId)) as { origin: SlideOrigin; savedAt: number } | null
    if (!found) return null
    const views = vaultViews()
    const sourceView = views.find((v) => v.id === found.origin.vault_id) ?? null
    const mine = provenanceStore().get(hit.vault.id, slideId)
    const privateRecord = mine && mine.source_vault_id === found.origin.vault_id ? mine : null
    return {
      vaultId: found.origin.vault_id,
      vaultName: sourceView?.name ?? found.origin.vault_name,
      sourceSlideId: found.origin.slide_id,
      insertedAt: privateRecord?.inserted_at ?? (found.savedAt ? new Date(found.savedAt).toISOString() : null),
      talkTitle: privateRecord?.source_talk_title ?? null,
      badge: sourceView ? { initial: sourceView.initial, color: sourceView.color } : null,
      insertedBy: found.origin.inserted_by ?? null
    }
  } catch { return null }
})

// Vault-wide asset index (basename → absolute path), built lazily and cached. Used to heal relative
// image refs in PASTED slide markdown, which — unlike picker insert — carries no source path, so we
// locate `assets/<name>` by FILENAME anywhere in the vault.
let vaultAssetIndex: Map<string, string> | null = null
function buildVaultAssetIndex(vaultRoot: string): Map<string, string> {
  const idx = new Map<string, string>()
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return
    let entries: Dirent[]
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name !== 'dist' && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p, depth + 1)
      } else if (/\.(png|jpe?g|gif|webp|mp4|mov|m4v|webm)$/i.test(e.name) && !idx.has(e.name)) {
        idx.set(e.name, p)
      }
    }
  }
  walk(vaultRoot, 0)
  return idx
}


// App version, so any screen can show which build is running (dev-confusion guard).
ipcMain.handle('app:version', () => process.env.npm_package_version ?? app.getVersion())


interface ThumbnailRequest {
  outlinePath: string
  content: string
  lane: string
  progress?: (map: Record<string, string>) => void
  /** The media contract this lane compiles under; part of the prepared-cache identity. */
  mediaOptions?: Record<string, unknown>
}

const latestThumbnailRequest = createLatestThumbnailRequestHandler(
  ({ outlinePath, content, mediaOptions }: ThumbnailRequest) =>
    prepareTalk(outlinePath, content, undefined, mediaOptions, 'live', undefined, { editor: true }),
  async (input, prepared, owner, isCurrent): Promise<Record<string, string> | null> => {
    if (!prepared) return null
    const { slug } = prepared
    const rows = (prepared.rows ?? []) as Array<{
      content_hash?: string
      render_hash?: string
      thumbnail_hash?: string
      slide_id?: string
      layout?: string
      triggers?: Record<string, string>
    }>
    // Key on render_hash (layout + block model), NOT content_hash: a layout/trigger change keeps
    // the same content_hash, so keying on it served a STALE thumbnail after every layout edit.
    const document = thumbnailDocumentOf(prepared)
    if (!document) return null
    const documentId = thumbnailDocumentId(document.fullHtml ?? '', prepared.previewKey)
    const slides = thumbnailSlides(rows, documentId)
    const cacheDir = talkThumbCacheDir(input.outlinePath, slug)
    const vaultId = vaultIdOf(input.outlinePath)
    let rendered: Record<string, string> = {}
    try {
      // No shouldYield here: a newer request for this talk SUPERSEDES the render through the queue
      // (supersedeThumbnailRender below), which lets the capture under way finish and be cached; a
      // closed window or a switched talk still cancels it at once (cancelEditorThumbnails).
      rendered = await renderThumbnails({
        ...document, slides, cacheDir, requestKey: `editor:${owner}`,
        yieldToVariants: input.lane === '',
        prune: input.lane === '' ? 'deck' : undefined,
        reuseMatchingArtwork: input.lane === '',
        onProgress: input.progress ? (pictures) => {
          if (!isCurrent()) return
          const map: Record<string, string> = {}
          for (const key of Object.keys(pictures)) map[key] = thumbUrl(slug, basename(pictures[key], '.png'), vaultId)
          input.progress?.(map)
        } : undefined
      })
    } finally {
      // The background sweep has no follow-up request for this document.
      if (input.lane === BROWSER_THUMBNAIL_LANE) {
        preparedTalkCache.evict(preparedTalkGroup(input.outlinePath, undefined, { ...input.mediaOptions, allowedAssetRoots: assetRootsFor(input.outlinePath) }) + '\0editor')
        logThumbnails(
          `${slug}: rendered ${Object.keys(rendered).length} of ${slides.length} slides, ` +
          `prepared model evicted, heap at ${heapGuardDecision(process.memoryUsage().heapUsed).heapMb} MB`
        )
      }
    }
    // renderThumbnails returns key -> absolute png path; expose as twthumb:// URLs (naming the
    // talk's vault) the protocol handler resolves back to that vault's folder for the slug.
    const map: Record<string, string> = {}
    for (const key of Object.keys(rendered)) {
      map[key] = thumbUrl(slug, basename(rendered[key], '.png'), vaultId)
    }
    return map
  },
  {} as Record<string, string>
)

/** The request owner for one talk in one window's lane: requests for different talks or windows are
 *  independent; a newer request for the same talk, window and lane supersedes the older one. */
function thumbnailTalkOwner(senderId: number, lane: string, outlinePath: string): string {
  return `${senderId}${lane ? ':' + lane : ''}@${outlinePath}`
}

/** Stop every editor-lane thumbnail request of this window (all its talks) at once, and forget what
 *  it reported on screen. The Slide Browser's lane is left alone, as before. */
function cancelEditorThumbnails(windowId: string): void {
  cancelThumbnailRenders(`editor:${windowId}@`)
  latestThumbnailRequest.cancelPrefix(`${windowId}@`)
  clearThumbnailFocus(`editor:${windowId}@`)
}



// ── Asset sidecar metadata (ADR-0020) ────────────────────────────────────────
// Flat `key: value` YAML, tags as `[a, b]` or a block list. Hand-parsed, no yaml dep.
type AssetSidecar = { id: string; alt: string; caption: string; source: string; tags: string[] }
function parseSidecar(text: string, id: string): AssetSidecar & { created?: string } {
  const out: AssetSidecar & { created?: string } = { id, alt: '', caption: '', source: '', tags: [] }
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const m = line.match(/^([A-Za-z0-9_-]+):\s?(.*)$/)
    if (!m) continue
    const key = m[1]
    let val = m[2]
    const unquote = (s: string): string => s.replace(/^["']|["']$/g, '')
    if (key === 'tags') {
      const inline = val.trim()
      if (inline.startsWith('[')) {
        out.tags = inline
          .replace(/^\[|\]$/g, '')
          .split(',')
          .map((t) => unquote(t.trim()))
          .filter(Boolean)
      } else if (inline === '' || inline === '|') {
        // block list: subsequent `- item` lines
        const tags: string[] = []
        for (let j = i + 1; j < lines.length; j += 1) {
          const item = lines[j].match(/^\s*-\s+(.*)$/)
          if (!item) break
          tags.push(unquote(item[1].trim()))
        }
        out.tags = tags
      }
      continue
    }
    val = unquote(val.trim())
    if (key === 'alt') out.alt = val
    else if (key === 'caption') out.caption = val
    else if (key === 'source') out.source = val
    else if (key === 'id') out.id = val || id
    else if (key === 'created') out.created = val
  }
  return out
}
function serializeSidecar(prev: { id: string; created?: string }, meta: { alt: string; caption: string; source: string; tags: string[] }): string {
  const q = (s: string): string => '"' + String(s).replace(/"/g, '\\"') + '"'
  const lines = ['id: ' + prev.id]
  if (prev.created) lines.push('created: ' + prev.created)
  lines.push('alt: ' + q(meta.alt || ''))
  lines.push('caption: ' + q(meta.caption || ''))
  lines.push('source: ' + q(meta.source || ''))
  const tags = (meta.tags || []).filter(Boolean)
  lines.push('tags: [' + tags.map((t) => q(t)).join(', ') + ']')
  return lines.join('\n') + '\n'
}

function readSidecarIn(vaultRoot: string | undefined, id: string): AssetSidecar | null {
  const target = assetSidecarPath(vaultRoot, id)
  if (!target.ok) return null
  const path = target.path
  if (!existsSync(path)) return null
  try {
    const parsed = parseSidecar(readFileSync(path, 'utf8'), id)
    return { id: parsed.id, alt: parsed.alt, caption: parsed.caption, source: parsed.source, tags: parsed.tags }
  } catch (e) {
    console.error('[asset:read-sidecar]', e)
    return null
  }
}
function readAssetSidecar(id: string): AssetSidecar | null {
  return readSidecarIn(currentVaultRoot(), id)
}

ipcMain.handle('asset:read-sidecar', (_event, id: string): AssetSidecar | null => readAssetSidecar(id))

ipcMain.handle(
  'asset:write-sidecar',
  (_event, id: string, meta: { alt: string; caption: string; source: string; tags: string[] }): boolean => {
    const vaultRoot = writableVaultRoot()
    if (!vaultRoot) return false
    // The id comes from the renderer: only `<vault>/_assets/<id>.yml`, a single safe name.
    const target = assetSidecarPath(vaultRoot, id)
    if (!target.ok) { console.error('[asset:write-sidecar] refused', target.error); return false }
    try {
      const assetsDir = dirname(target.path)
      mkdirInVault(vaultRoot, assetsDir)
      const path = target.path
      let prev: { id: string; created?: string } = { id }
      if (existsSync(path)) {
        const existing = parseSidecar(readFileSync(path, 'utf8'), id)
        prev = { id: existing.id, created: existing.created }
      }
      writeFileSync(path, serializeSidecar(prev, meta), 'utf8')
      return true
    } catch (e) {
      console.error('[asset:write-sidecar]', e)
      return false
    }
  }
)

// ── Abstract read/write (ADR-0009) ───────────────────────────────────────────
ipcMain.handle('abstract:read', (_event, talkPath: string) =>
  readAbstract(vaultRootFor(talkPath), talkPath)
)

ipcMain.handle('abstract:write', (_event, talkPath: string, raw: string): boolean => {
  const vaultRoot = writableRootFor(talkPath)
  if (!vaultRoot) return false
  return writeAbstract(vaultRoot, talkPath, raw)
})

// ── Research folder (knowledge step two) ─────────────────────────────────────
// The sheet and the agent reach the same verb (agent-verbs.ts RESEARCH_CAPTURE_VERB): scout writes the
// file; main only checks the talk folder is inside the vault that holds it. Never throws: the sheet
// shows the error message.
let researchLogFile: ((message: string) => void) | null = null
const researchLog = (message: string): void => {
  try { researchLogFile ??= createAppendLog(join(app.getPath('userData'), 'tw-research.log')); researchLogFile(message) } catch { /* logging must never fail a capture */ }
}
const researchUsageControllers = new Map<string, AbortController>()
ipcMain.on('research:cancel-usage', (event, requestId: unknown) => {
  if (typeof requestId === 'string') researchUsageControllers.get(`${event.sender.id}:${requestId}`)?.abort()
})
for (const [channel, verb] of [['research:list', 'research.list'], ['research:where-used', 'research.whereUsed'], ['research:search', 'research.search']] as const) {
  ipcMain.handle(channel, async (event, input: unknown) => {
    const requestId = input && typeof input === 'object' && 'requestId' in input ? input.requestId : undefined
    const key = typeof requestId === 'string' && requestId.length <= 128 ? `${event.sender.id}:${requestId}` : null
    const controller = new AbortController()
    if (key) { researchUsageControllers.get(key)?.abort(); researchUsageControllers.set(key, controller) }
    const destroyed = (): void => controller.abort()
    event.sender.once('destroyed', destroyed)
    try {
      return await researchReadHandler(verb, input, {
        signal: controller.signal,
        vaultRootFor: (dir) => availableVaults().find(v => pathStaysInside(v.root, dir) !== null)?.root ?? null,
        vaultRoots: availableVaults().map(v => v.root), log: researchLog
      })
    } finally {
      event.sender.removeListener('destroyed', destroyed)
      if (key && researchUsageControllers.get(key) === controller) researchUsageControllers.delete(key)
    }
  })
}
ipcMain.handle('research:usage-paths', (event, outline: unknown, raw: unknown): [string, string][] => {
  const editor = editorWindows.get(event.sender.id)
  if (typeof outline !== 'string' || outline !== editor?.outlinePath || !Array.isArray(raw) || raw.length > 512) return []
  const resolveLink = researchUsagePathResolver(outline, availableVaults().map(v => v.root))
  return raw.flatMap((path): [string, string][] => {
    const resolved = typeof path === 'string' && path.length <= 8192 ? resolveLink(path) : null
    return resolved ? [[path, resolved]] : []
  })
})
// Remote authoring previews use the existing isolated capture network and return pixels.
ipcMain.handle('research:web-preview', async (event, outline: unknown, url: unknown, picture: unknown) => {
  const editor = editorWindows.get(event.sender.id)
  if (typeof url !== 'string' || url.length > 2048 || typeof outline !== 'string' || editor?.outlinePath !== outline) return null
  const image = await (picture === true ? researchWebPicture(url) : embedPreviewArtwork(url))
  return editor.outlinePath === outline ? image : null
})
// Capture for the slide ID the reader is about to insert. Saving the file and adding its
// reference are separate here so the reference arrives in the new slide's one Undo step.
ipcMain.handle('research:first-page-view', async (event, raw: unknown): Promise<ResearchSavedView | null> => {
  if (!htmlPageImportSupportedOn(process.platform)) return null
  const checked = checkCaptureEmbedRequest(raw, { writableTalkRoot, allowance: livePageAllowance })
  if (!checked.ok) return null
  const { outlinePath, pageUrl, slideId } = checked.request
  const sender = event.sender
  const id = sender.id
  const controller = new AbortController()
  const stop = (): void => controller.abort()
  const isCurrent = (): boolean => !controller.signal.aborted && editorWindows.get(id)?.outlinePath === outlinePath
  if (!isCurrent()) return null
  sender.once('destroyed', stop)
  try {
    const result = await captureFirstResearchView({ pageUrl, slideId }, {
      isCurrent,
      findReusable: async () => {
        const answer = await answerEarlierViews(id, outlinePath, pageUrl, { ...objectStatusTalks, researchFirstViews: true })
        if (!isCurrent() || !answer.ok) return { ok: false }
        const view = answer.views.find(candidate => readCaptureEmbedViews(outlinePath, [candidate])[0]?.src)
        return { ok: true, views: view ? [view] : [] }
      },
      capture: url => captureResearchPageArtwork(url, controller.signal),
      save: request => saveLivePageCapture.saveForNewSlide(() => {
        const root = isCurrent() ? writableTalkRoot(outlinePath) : undefined
        return root ? { root, outlinePath, bound: { slideId, pageUrl } } : null
      }, request)
    })
    return isCurrent() && result.ok && result.image ? { image: result.image, capturedAt: result.capturedAt } : null
  } catch { return null }
  finally { sender.removeListener('destroyed', stop) }
})
// Copy only a page the research reader validated for this item, into the sender's current talk.
ipcMain.handle('research:copy-page', async (event, talkDir: unknown, file: unknown, page: unknown, outline: unknown) => {
  const editor = editorWindows.get(event.sender.id)
  const refuse = { ok: false, reason: 'outside-vault', message: 'This research page could not be copied into the open talk.' }
  if (typeof outline !== 'string' || editor?.outlinePath !== outline || typeof page !== 'string') return refuse
  const reply = await researchReadHandler('research.list', { talkDir, file }, {
    vaultRootFor: dir => vaultRootFor(dir) ?? null, vaultRoots: availableVaults().map(v => v.root)
  })
  const root = writableTalkRoot(outline)
  const source = reply.ok && 'items' in reply && reply.items[0]?.artefacts.find(asset => asset.file === page && asset.type === 'html')
  if (!source || !root || editor.outlinePath !== outline) return refuse
  const checked = checkHtmlPageSource(source.file)
  if (!checked.ok || checked.real !== source.file) return refuse
  return importHtmlPage({ root, outlinePath: outline }, source.file, htmlPageRunImport, checked.id, undefined, { alwaysCopy: true })
})
ipcMain.handle('research:destinations', () => researchDestinations({ vaultRoot: null, vaultRoots: availableVaults().map(v => v.root) }))
ipcMain.handle('research:write', async (event, op: unknown, input: unknown) => {
  if (typeof op !== 'string') return { ok: false, error: { code: 'invalid-input', message: 'Choose a research action.' } }
  const editor = editorWindows.get(event.sender.id)
  if (!editor?.outlinePath) return { ok: false, error: { code: 'not-open', message: 'Open a talk first.' } }
  const outlinePath = editor.outlinePath
  return researchWriteHandler(op, input, {
    vaultRoot: null, vaultRoots: availableVaults().map(v => v.root), log: researchLog,
    activeTalkDir: () => editor.outlinePath === outlinePath ? dirname(outlinePath) : null,
    trash: file => shell.trashItem(file),
    insertResearch: async (file, slide) => {
      if (editor.outlinePath !== outlinePath) return { ok: false, error: { code: 'not-open', message: 'The active talk changed. The copy was kept.' } }
      const reply = await requestEditorDocument(editor.win, { kind: 'research-insert', outlinePath, file, slide })
      return reply?.ok ? { ok: true } : { ok: false, error: { code: 'insert-failed', message: reply && !reply.ok ? reply.error : 'The editor did not answer. The copy was kept.' } }
    }
  })
})
ipcMain.handle('research:insert', async (event, input: unknown, slide: unknown) => {
  const editor = editorWindows.get(event.sender.id)
  if (!editor?.outlinePath) return { ok: false, error: { code: 'not-open', message: 'Open a talk first.' } }
  const outlinePath = editor.outlinePath
  return (slide === true ? RESEARCH_MAKE_SLIDE_VERB : RESEARCH_INSERT_VERB).run(input, {
    vaultRoot: null, vaultRoots: availableVaults().map(v => v.root),
    activeTalkDir: () => editor.outlinePath === outlinePath ? dirname(outlinePath) : null,
    insertResearch: async (file, makeSlide) => {
      const reply = await requestEditorDocument(editor.win, { kind: 'research-insert', outlinePath, file, slide: makeSlide })
      return reply?.ok ? { ok: true } : { ok: false, error: { code: 'insert-failed', message: reply && !reply.ok ? reply.error : 'The editor did not answer. Try again.' } }
    }
  })
})
ipcMain.handle('research:reveal-source', (_event, input: unknown) => revealResearchSource(input, {
  vaultRoot: null, vaultRoots: availableVaults().map(v => v.root), log: researchLog,
  reveal: (file) => { if (!E2E) shell.showItemInFolder(file) }
}))
ipcMain.handle('research:capture', (_event, input: unknown) =>
  researchCaptureHandler(input, { vaultRootFor: (dir) => vaultRootFor(dir) ?? null, log: researchLog })
)
ipcMain.handle('research:reveal-folder', (_event, talkDir: unknown) =>
  researchRevealHandler(talkDir, {
    vaultRootFor: (dir) => vaultRootFor(dir) ?? null,
    reveal: (path) => { if (!E2E) shell.showItemInFolder(path) }
  })
)

// ── Slide Scratchpad (scratchpad-ipc.ts): the open talk's scratch folder; agent files read-only ─────────
// An agent's HTML page is previewed through twpresent://preview/… from its own small store, so it never
// pushes a deck's preview out of slidePreviewStore.
const scratchpadPreviewStore = createSlidePreviewStore(6)
const scratchpadHtmlPreview = createScratchpadHtmlPreviews({ compilerDir: () => getCompilerPath(), store: scratchpadPreviewStore })
const scratchpadHtmlThumbs = createHtmlThumbnailer({
  cacheDir: join(app.getPath('userData'), 'cache', 'scratchpad-html-thumbs'),
  preview: scratchpadHtmlPreview,
  capture: createHtmlCapture({ store: scratchpadPreviewStore })
})
const scratchpadIpc = registerScratchpadIpc({
  ipc: ipcMain,
  outlinePathFor: (event) => editorWindows.get(event.sender.id)?.outlinePath ?? null,
  sketchVaultRoot: outline => writableTalkRoot(outline) ?? null,
  chooseSketchCopy: async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || E2E) return undefined
    const choice = await dialog.showSaveDialog(window, {
      title: 'Save a copy of the sketch',
      defaultPath: 'Sketch recovery.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    return choice.canceled ? undefined : choice.filePath
  },
  // Compact URLs stream only checked private snapshots when their cards request an image.
  storeOptions: {
    fileUrlFor: scratchSnapshotUrl,
    renderedTextFor: (absolutePath) => scratchpadHtmlThumbs.textFor(absolutePath)
  },
  htmlPreview: scratchpadHtmlPreview,
  // Thumbnails of agent HTML pages: captured once in a hidden window, cached in userData (never in the talk).
  htmlThumb: scratchpadHtmlThumbs,
  htmlText: (path) => scratchpadHtmlThumbs.textFor(path),
  revealFolder: (folder) => {
    try { mkdirSync(folder, { recursive: true }) } catch { /* the reveal below says nothing then */ }
    if (!E2E) shell.showItemInFolder(folder)
  },
  // Insert visual only (ticket 2): a picture through the image drawer's pool import (a lookup that answers this one
  // file only), an SVG or a page through Insert › HTML page…'s checked copy into the talk's assets folder.
  importVisual: createScratchVisualImporter({
    importPicture: (path, outlinePath, provenance) => importImageForTalk(
      { ...imageImportDeps, fileFor: async (asked) => (asked === path ? { absPath: path, provenance } : null) }, path, outlinePath),
    copyIntoAssets: async (path, outlinePath, kind) => {
      const root = writableTalkRoot(outlinePath)
      if (!root) return { ok: false, reason: 'vault-unavailable', message: HTML_PAGE_TEXT.vaultUnavailable }
      // Agent files arrive as private snapshots. Picked slide assets still use their source vault.
      const sourceRootFor = () => scratchSnapshotDirectory(path) ?? vaultRootFor(path)
      const sourceRoot = sourceRootFor()
      const source = sourceRoot && pathStaysInside(sourceRoot, path)
      const target = pathStaysInside(root, outlinePath)
      if (!sourceRoot || !source || !target) return { ok: false, reason: 'outside-vault', message: 'The source or destination is outside its vault.' }
      const copied = await importHtmlPage({ root, outlinePath }, path, htmlPageRunImport, undefined, undefined, { kind, alwaysCopy: true })
      if (!copied.ok) return copied
      if (sourceRootFor() !== sourceRoot || writableTalkRoot(outlinePath) !== root ||
          pathStaysInside(sourceRoot, path) !== source || pathStaysInside(root, outlinePath) !== target) {
        return { ok: false, reason: 'talk-changed', message: 'The source or destination changed during the copy.' }
      }
      try {
        const dependenciesCopied = copySlideWidgetDependencies(source, target, copied.embedPath)
        return { ...copied, dependenciesCopied }
      } catch (error) {
        return { ok: false, reason: 'write-failed', message: error instanceof Error ? error.message : '' }
      }
    }
  }),
  slideSource: (slide, outlinePath) => {
    const holding = vaultRegistry.resolve(outlinePath)?.vault.root
    const own = slide.vaultId ? vaultRegistry.get(slide.vaultId) : null
    const roots = [holding, own?.open ? own.root : undefined, currentVaultRoot()].filter((r): r is string => typeof r === 'string' && r !== '')
    const source = slideSourceOutline(slide, roots)
    if (!source) return null
    const hit = vaultRegistry.resolve(source)
    return { outlinePath: source, root: hit && hit.vault.open && vaultAvailable(hit.vault) ? hit.vault.root : null }
  }
})

// ── Per-item icon override (ADR-0021 icon picker) ────────────────────────────
// Pin (or clear, iconKey=null) the icon on ONE top-level list item of a slide, by writing the
// canonical `{icon=KEY}` token at the end of that bullet's line. Operates on the renderer's LIVE
// in-memory `content` (not the on-disk file, which lags behind a debounced autosave) and returns
// the rewritten text; the renderer then drives onContentChange → autosave so the file syncs. The
// item is addressed by its 1-based line (`itemLine`, what the editor knows) and the heading line of
// its slide, which the verb checks against the slide that holds the line. There is no other
// address on this route: a call without a whole-number line or without a heading line is answered
// as null and nothing is read (an item number counted by the editor can name another row than the
// caret's, so the route does not take one). The verb finds the
// item on the compiler's own reading, checks its edit by compiling and refuses otherwise
// (compiler/scripts/lib/outline-list-item-icon.mjs, issue #120): a refusal is logged with its
// reason and answered as null, and the renderer leaves its buffer alone.
ipcMain.handle(
  'outline:set-item-icon',
  async (
    _event,
    content: string,
    slideHeading: unknown,
    iconKey: string | null,
    itemLine: unknown
  ) => {
    if (typeof itemLine !== 'number' || !Number.isInteger(itemLine) || typeof slideHeading !== 'string') return null
    const compilerDir = getCompilerPath()
    if (!compilerDir) return null
    try {
      const { setListItemIcon } = await import(
        pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href
      )
      const result = setListItemIcon(content, { heading: slideHeading }, { line: itemLine }, iconKey)
      if (!result.ok) {
        console.error('[outline:set-item-icon] refused:', result.reason)
        return null
      }
      return result.text
    } catch (e) {
      console.error('[outline:set-item-icon]', e)
      return null
    }
  }
)

// ── Title icon and paragraph icon (plain view ticket 07) ─────────────────────
// The renderer's LIVE buffer in, the verb's own result out, unaltered: { ok: true, text, changed }
// or a refusal { ok: false, text (the buffer as given), reason } the renderer can show (null only
// when the compiler is missing or the verb threw). The verbs check their edit by compiling and
// refuse otherwise (12-outline-edit.mjs setHeadingIcon / setParagraphIcon). Nothing is written
// here: the renderer applies `text` to its buffer when `ok && changed`, and autosave writes the file.
ipcMain.handle(
  'outline:set-heading-icon',
  async (_event, content: string, slideHeading: string, slideOccurrence: number, iconKey: string | null) => {
    const compilerDir = getCompilerPath()
    if (!compilerDir) return null
    try {
      const { setHeadingIcon } = await import(
        pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href
      )
      // The verb renders the target slide to see whether its title is painted. A slide that holds
      // an SVG fence needs the compiler's sanitiser, which loads asynchronously; the verb is not.
      const { loadCompilerSvgSanitiser } = await import(
        pathToFileURL(join(compilerDir, 'lib/06-block-renderers.mjs')).href
      )
      await loadCompilerSvgSanitiser()
      return setHeadingIcon(content, { heading: slideHeading, occurrence: slideOccurrence || 1 }, iconKey)
    } catch (e) {
      console.error('[outline:set-heading-icon]', e)
      return null
    }
  }
)
ipcMain.handle(
  'outline:set-paragraph-icon',
  async (
    _event,
    content: string,
    line: number,
    iconKey: string | null
  ) => {
    const compilerDir = getCompilerPath()
    if (!compilerDir) return null
    try {
      const { setParagraphIcon } = await import(
        pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href
      )
      return setParagraphIcon(content, line, iconKey)
    } catch (e) {
      console.error('[outline:set-paragraph-icon]', e)
      return null
    }
  }
)

// ── Trigger merge (⌘L layout picker) ─────────────────────────────────────────
// Merge the chosen trigger onto the slide under `lineNumber` (1-based caret line) in the
// renderer's LIVE content: same-key tokens replaced via the Trigger Dictionary, everything
// else — {id=…} above all — kept verbatim (ADR-0032 id-loss fix). Returns rewritten text
// or null; the renderer must no-op on null, never fall back to replacing the line.
ipcMain.handle('outline:merge-trigger', async (_event, content: string, lineNumber: number, trigger: string) => {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return null
  try {
    const { mergeTriggerAtLine } = await import(
      pathToFileURL(join(compilerDir, 'lib/12-outline-edit.mjs')).href
    )
    return mergeTriggerAtLine(content, lineNumber, trigger)
  } catch (e) {
    console.error('[outline:merge-trigger]', e)
    return null
  }
})

// ── Asset paste ────────────────────────────────────────────────────────────

// ADR-0020: normalise clipboard images to WebP via sharp, then content-address the
// POST-CONVERSION bytes. sharp is a native module loaded lazily so a missing/broken
// build never breaks app startup; if conversion throws we fall back to the original
// bytes/ext so paste NEVER fails. The twasset:// handler tries webp first, so converted
// assets display without renderer changes.
async function normaliseToWebp(buf: Buffer): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sharp = require('sharp')
  return sharp(buf).webp({ quality: 82 }).toBuffer()
}

// outlinePath (the open talk) names the vault whose asset pool receives the image; without it, the current vault.
ipcMain.handle('asset:paste-image', async (_event, bytes: ArrayBuffer | Uint8Array, ext: string = 'png', outlinePath?: string) => {
  const vaultRoot = typeof outlinePath === 'string' && outlinePath ? writableRootFor(outlinePath) : writableVaultRoot()
  if (!vaultRoot) return null
  try {
    // The renderer sends an ArrayBuffer over IPC; crypto/fs need a Buffer/TypedArray.
    return await storePastedImage(vaultRoot, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), ext, normaliseToWebp)
  } catch (e) {
    console.error('[asset:paste-image]', e)
    return null
  }
})

// PA1: the ordinary four-view workspace keeps pasted still images with the talk.
ipcMain.handle('asset:paste-talk-pictures', async (_event, outlinePath: string, pictures?: ArrayBuffer[]) => {
  if (outlineRefused(outlinePath) || !insideVault(outlinePath) || !existsSync(outlinePath)) return null
  const root = writableRootFor(outlinePath)
  if (!root) return null
  try {
    const inputs = pictures === undefined ? [clipboard.readImage().toPNG()] : pictures.map(bytes => Buffer.from(bytes))
    if (!inputs.length || inputs.some(input => !input.length)) return null
    // Decode the whole selection before creating anything in the talk.
    const converted = await Promise.all(inputs.map(normaliseToWebp))
    const talkDir = pathStaysInside(root, dirname(outlinePath))
    if (!talkDir) return null
    const media = join(talkDir, 'assets')
    if (pathStaysInside(talkDir, media) !== media) return null
    mkdirInVault(talkDir, media)
    const refs: string[] = []
    for (const webp of converted) {
      const hash = createHash('sha256').update(webp).digest('hex').slice(0, 12)
      let suffix = 0
      for (;;) {
        const name = `pasted-${hash}${suffix ? '-' + suffix : ''}.webp`
        try {
          await writeNewFile(join(media, name), webp)
          refs.push('assets/' + name)
          break
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          if (++suffix === 100) throw error
        }
      }
    }
    return refs
  } catch (error) {
    console.warn('[asset:paste-talk-pictures]', error)
  }
  return null
})

// ── Instant slides after the talk (live-presenting ticket 07, frame L6) ─────────────────────
// "Add to talk" writes the talk's source outline. If an editor window has the talk open, the
// insertion is planned against that window's BUFFER and applied there (apply-only-if-unchanged,
// then saved through the editor's normal save path), so an unsaved edit is never overwritten and
// the next autosave cannot undo the slide. Otherwise the file is re-read, checked unchanged and
// written atomically. Either way the operation itself is addRunInstantSlide (instant-slide-insert.ts).
const editorDocumentReplies = new Map<string, { senderId: number; resolve(value: EditorDocumentReply | null): void }>()
ipcMain.handle('outline:editor-reply', (event, requestId: unknown, value: unknown) => {
  const reply = typeof requestId === 'string' ? editorDocumentReplies.get(requestId) : undefined
  if (!reply || reply.senderId !== event.sender.id) return
  reply.resolve(value && typeof value === 'object' ? value as EditorDocumentReply : null)
})
function requestEditorDocument(win: BrowserWindow, request: EditorDocumentRequestBody, signal?: AbortSignal): Promise<EditorDocumentReply | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(null); return }
    const requestId = randomBytes(12).toString('hex')
    const finish = (value: EditorDocumentReply | null) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', expire)
      editorDocumentReplies.delete(requestId)
      resolve(value)
    }
    const expire = () => finish(null)
    const timer = signal ? undefined : setTimeout(expire, 10_000)
    signal?.addEventListener('abort', expire, { once: true })
    editorDocumentReplies.set(requestId, { senderId: win.webContents.id, resolve: finish })
    try { win.webContents.send('outline:editor-request', { ...request, requestId }) } catch { expire() }
  })
}
// Also the talk writer's editor route (talk-writer.ts EditorBuffer): `origin` names the writer so the
// window words its refusal; "Add to talk" calls commit without one (its own words are kept).
function editorOutlineDocument(win: BrowserWindow, outlinePath: string, authoredOnly?: boolean): OutlineDocument & EditorBuffer {
  return {
    async read() {
      const reply = await requestEditorDocument(win, { kind: 'read', outlinePath, authoredOnly })
      if (!reply) throw new OutlineRefusal('The editor window with this talk did not respond. Nothing was added; try again.')
      if (!reply.ok || typeof reply.text !== 'string') throw new OutlineRefusal(reply.ok ? 'The editor did not return the talk.' : reply.error)
      return reply.text
    },
    // The editor replies ok only once the insertion's save has been written to disk; a failed save
    // is a refusal (the entry stays un-added; the edit stays in the editor, undoable).
    async commit(base: string, next: string, origin?: TalkWriteOrigin) {
      const reply = await requestEditorDocument(win, { kind: 'apply', outlinePath, base, next, origin: origin ?? INSTANT_SLIDE_ORIGIN })
      if (!reply) {
        return {
          ok: false as const,
          error: origin
            ? `The editor window with this talk did not confirm the save of ${changeNoun(origin)}. Check the talk in the editor before trying again.`
            : 'The editor window with this talk did not confirm the save, so the slide is not marked as added. Check the talk in the editor before adding it again.',
        }
      }
      return reply.ok
        ? { ok: true as const, ...(typeof reply.text === 'string' ? { text: reply.text } : {}) }
        : { ok: false as const, error: reply.error, moved: reply.moved === true }
    },
  }
}
// The editor window holding this talk's real file, whichever path (link or real) History and the
// window each use; requests to it carry the WINDOW's own path, which is what its buffer is bound to.
function editorWindowForOutline(outlinePath: string): { win: BrowserWindow; outlinePath: string } | null {
  const entry = editorEntryForOutline(editorWindows.values(), outlinePath, liveWindow)
  return entry ? { win: entry.win, outlinePath: entry.outlinePath } : null
}
// One writer for talk files (talk-writer.ts): a main-process write of a talk an editor window has open
// goes through that window's buffer, by the same read / apply messages as "Add to talk".
// External-change guard (shared-talk ticket 01, outline-disk-guard.ts): watches each open talk's folder
// (the same watcher registry as TalkText) and tells the window when its outline changed behind it.
const outlineDiskWatchers = createDirectoryWatcherRegistry((directory, onChange) => watchDirectory(directory, {}, onChange))
const editorJournal = createEditorJournal(join(app.getPath('userData'), 'recovery', 'journal'), Date.now, recoveryTalkIdentity)
const outlineRecovery = createOutlineRecovery(join(app.getPath('userData'), 'recovery'), Date.now, {
  talkIdentity: recoveryTalkIdentity,
  preserveMoveCollision: (target, copy, owner) => editorJournal.freeze(target, copy, undefined, owner.talkId, owner.receiptId),
  collisionChanged: () => {
    for (const { win } of editorWindows.values()) {
      try { if (!win.isDestroyed()) win.webContents.send('outline:recovery-retry-changed') } catch { /* editor closing */ }
    }
  },
})
// The app's own rename or move carries the editor journal's drafts and offers with the talk, beside
// the outline recovery copy (vault-ipc.ts calls outlineRecovery.rekey for every such move).
{
  const rekeyRecoveryCopy = outlineRecovery.rekey
  outlineRecovery.rekey = async (from, to, opts) => {
    const journalMove = editorJournal.rekey(from, to, opts).catch(error => console.error('[editor-journal] rekey', error))
    await rekeyRecoveryCopy(from, to, opts, journalMove)
  }
}
const editorJournalSources = new Map<number, {
  outlinePath: string; realPath: string; baseDiskHash: string
  acknowledgedSaveHash?: string; talkId?: string
  loadedFile?: { root: string; key: string; birthtimeMs: number }
}>()

// Windows whose close the person confirmed (the close sheet), and whether ⌘Q is under way.
const closeConfirmed = new Set<number>()
// A close held for the person's choice, until the renderer acknowledges it (the 5-second fallback).
const closeHolds = new Map<number, ReturnType<typeof setTimeout>>()
// A sketch can still have unsaved text after an outside move releases the editor's outline path.
const editorSketchDrafts = new Set<number>()
ipcMain.on('scratchpad:sketch-dirty', (event, dirty: unknown) => {
  const id = event.sender.id
  if (!editorWindows.has(id)) return
  if (dirty === true) editorSketchDrafts.add(id)
  else if (dirty === false) editorSketchDrafts.delete(id)
})

// The last text each guarded talk's editor failed to save (real path → text): the fallback close's
// recovery copy. Cleared by the next successful save.
const lastUnsavedText = new Map<string, string>()
// Editor windows (webContents ids) whose most recent save did not succeed, for any reason. Cleared by its next
// successful save.
const lastSaveFailed = new Set<number>()
/** Each editor window's saves by revision (editor-revisions.ts): what its close confirms against. */
const editorRevisions = createEditorRevisions()
// ⌘Q in progress. Set by before-quit; a close that holds for the person takes it (and resets it); and it
// is cleared once the close cycle is over, so a quit cancelled anywhere else never lingers to quit the
// app on some later close.
let quitting = false
let quitCycle = 0
function recordQuitAttempt(): void {
  beginQuitAttempt()
  quitCycle++
  quitting = true
}
function captureQuitVeto(): () => void {
  const attempt = quitAttempt
  const cycle = quitCycle
  return () => { if (quitCycle === cycle) cancelQuitAttempt(attempt) }
}
quitSequence.add({ name: 'Record quit attempt', stage: 'before-quit', timeoutMs: 0, run: recordQuitAttempt })
const outlineDiskGuard = createOutlineDiskGuard({
  canonical: canonicalOutlinePath,
  ownerIsVisible(owner) {
    const win = editorWindows.get(Number(owner))?.win
    // GUI tests exercise the visible editor path with their windows kept off-screen.
    return !!win && !win.isDestroyed() && !win.isMinimized() && (E2E || win.isVisible())
  },
  async readText(realPath) {
    try { return await readFileAsync(realPath, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw error
    }
  },
  async mtime(realPath) { try { return statSync(realPath).mtimeMs } catch { return null } },
  withLock: (outlinePath, work) => withTalkFileLock(outlinePath, () => work()),
  // The same folder watch feeds the conflict-copy scan (ticket 09): once when the talk opens, then on
  // every change in its folder.
  watch: (realPath, onChange, onError) => {
    // The talk-open scan runs even when the folder cannot be watched (review T3).
    try {
      outlineDiskWatchers.acquire(dirname(realPath), realPath, () => { onChange(); scheduleConflictScan(realPath) }, onError)
    } finally {
      scheduleConflictScan(realPath)
    }
  },
  unwatch: (realPath) => outlineDiskWatchers.releaseOwner(realPath),
  notify(owner, outlinePath, change: OutlineDiskChange | null) {
    const win = editorWindows.get(Number(owner))?.win
    if (win && !win.isDestroyed()) win.webContents.send('outline:changed-on-disk', { outlinePath, change })
  },
})
const outlineSlideMerge = createOutlineSlideMerge({
  guard: outlineDiskGuard,
  recovery: outlineRecovery,
  vaultFor(owner, path) {
    const editor = editorWindows.get(Number(owner))
    if (!editor || !liveWindow(editor.win) || editor.outlinePath !== path) return null
    const root = vaultRootFor(path)
    return outlineSaveRefusal(root, path) ? null : root ?? null
  },
  async readWindow(owner, path) {
    const editor = editorWindows.get(Number(owner))
    if (!editor) throw new Error('The editor is no longer open.')
    return editorOutlineDocument(editor.win, path, true).read()
  },
  async reservedIds(root) {
    const ledger = await ledgerLib()
    if (!ledger) throw new Error('The vault’s slide ledger is unavailable.')
    return ledger.idsInVault(root)
  },
  stageInWindow(owner, request, signal) {
    const editor = editorWindows.get(Number(owner))
    return editor ? requestEditorDocument(editor.win, request, signal) : Promise.resolve(null)
  },
})
quitSequence.add({ name: 'Stop directory watch process', stage: 'will-quit', timeoutMs: 0, run: directoryWatchService.stop })
quitSequence.add({ name: 'Release scratchpad subscriptions', stage: 'will-quit', timeoutMs: 0, run: scratchpadIpc.closeAll })
quitSequence.add({
  name: 'Flush editor recovery journal', stage: 'will-quit', timeoutMs: 3000,
  when: () => writeQueuesBusy().includes('editor-journal'), run: editorJournal.flush,
})
quitSequence.add({
  name: 'Flush outline history', stage: 'will-quit', timeoutMs: 10_000,
  when: () => writeQueuesBusy().includes('outline-history'), run: outlineHistory.flush,
})
quitSequence.add({ name: 'Dispose outline disk guard', stage: 'will-quit', timeoutMs: 0, run: () => outlineDiskGuard.dispose() })
quitSequence.add({ name: 'Release outline disk watchers', stage: 'will-quit', timeoutMs: 0, run: () => outlineDiskWatchers.releaseAll() })
configureTalkWriter({
  diskGuard: outlineDiskGuard,
  editorBufferFor(outlinePath) {
    const editor = editorWindowForOutline(outlinePath)
    return editor ? editorOutlineDocument(editor.win, editor.outlinePath) : null
  },
  trace({ outlinePath, origin, result }) {
    if (PUBLISH_ARGS || TALK_ARGS || (origin === 'editor' && result.ok)) return
    console.log(`[talk-writer] ${origin} ${outlinePath}: ${result.ok ? `${result.changed ? 'written' : 'unchanged'} via ${result.via}` : `refused: ${result.error}`}`)
  },
})
ipcMain.handle('outline:canonical-path', (_event, outlinePath: unknown) =>
  typeof outlinePath === 'string' && outlinePath ? outlineIdentity(outlinePath).realPath : null)
let instantOutlineTools: Promise<OutlineTools> | null = null
function outlineTools(): Promise<OutlineTools> {
  const compilerDir = getCompilerPath()
  if (!compilerDir) return Promise.reject(new Error('Compiler not found.'))
  instantOutlineTools ??= loadOutlineTools(compilerDir).catch((error) => { instantOutlineTools = null; throw error })
  return instantOutlineTools
}

ipcMain.handle('history:instant-anchors', async (_event, payload: { talkSlug?: unknown; runId?: unknown; home?: unknown }) => {
  if (payload?.home === null) return {}
  const vaultRoot = currentVaultRoot()
  const talkSlug = String(payload?.talkSlug ?? ''), runId = String(payload?.runId ?? '')
  // Only this talk's own Run, from this talk's folder (the names are validated as path segments).
  const run = vaultRoot ? readRunForTalk(vaultRoot, talkSlug, runId) : null
  const talk = run ? talkBySlug(talkSlug) : null
  if (!run?.instantSlides?.length || !talk) return {}
  try {
    // The open editor's buffer is what "Add to talk" will plan against, so the numbers shown match it.
    const editor = editorWindowForOutline(talk.outlinePath)
    const text = editor ? await editorOutlineDocument(editor.win, editor.outlinePath).read().catch(() => readFileSync(talk.outlinePath, 'utf8'))
      : readFileSync(talk.outlinePath, 'utf8')
    const anchors = await resolveInstantAnchors(talk.outlinePath, text, run.instantSlides.map((entry) => entry.afterSlideId), await outlineTools())
    return Object.fromEntries(run.instantSlides.map((entry) => [entry.id, entry.afterSlideId ? anchors[entry.afterSlideId] ?? null : null]))
  } catch (error) {
    console.error('[history:instant-anchors]', error)
    return {}
  }
})

// Reactions ticket 06: where each slide a Run's questions and reactions name sits in the talk NOW
// (number and title for the Run card), keyed by slide id; null when the slide is no longer there.
ipcMain.handle('history:feedback-slides', async (_event, payload: { talkSlug?: unknown; runId?: unknown; home?: unknown }) => {
  if (payload?.home === null) return {}
  const vaultRoot = currentVaultRoot()
  const talkSlug = String(payload?.talkSlug ?? ''), runId = String(payload?.runId ?? '')
  const run = vaultRoot ? readRunForTalk(vaultRoot, talkSlug, runId) : null
  const talk = run ? talkBySlug(talkSlug) : null
  // Feedback-boards ticket 06: the board and poll blocks name their slides too ("slide 44").
  const slideIds = [...(run?.questions ?? []), ...(run?.reactions ?? [])].map((entry) => entry.slideId)
    .concat((run?.boards ?? []).flatMap((board) => board.slideId ? [board.slideId] : []))
    .concat((run?.polls ?? []).flatMap((poll) => poll.slideId ? [poll.slideId] : []))
  if (!slideIds.length || !talk) return {}
  try {
    const editor = editorWindowForOutline(talk.outlinePath)
    const text = editor ? await editorOutlineDocument(editor.win, editor.outlinePath).read().catch(() => readFileSync(talk.outlinePath, 'utf8'))
      : readFileSync(talk.outlinePath, 'utf8')
    return await resolveInstantAnchors(talk.outlinePath, text, slideIds, await outlineTools())
  } catch (error) {
    console.error('[history:feedback-slides]', error)
    return {}
  }
})

type HistoryInstantSlide = { talkSlug?: unknown; runId?: unknown; home?: unknown; entryId?: unknown }
ipcMain.handle('history:add-instant-slide', (_event, payload: HistoryInstantSlide) => {
  if (payload?.home === null) return { ok: false, error: 'This action requires a Run in an open vault.' }
  return outlineHistory.track(() => addHistoryInstantSlide(payload))
})

async function addHistoryInstantSlide(payload: HistoryInstantSlide) {
  const vaultRoot = writableVaultRoot()
  if (!vaultRoot) return { ok: false, error: 'No vault is open.' }
  const talkSlug = String(payload?.talkSlug ?? ''), runId = String(payload?.runId ?? ''), entryId = String(payload?.entryId ?? '')
  const talk = talkBySlug(talkSlug)
  if (!talk) return { ok: false, error: 'This talk is no longer in the vault, so nothing was added.' }
  let tools: OutlineTools
  try { tools = await outlineTools() } catch { return { ok: false, error: 'The talk compiler is unavailable, so nothing was added.' } }
  const editor = editorWindowForOutline(talk.outlinePath)
  const result = await addRunInstantSlide({
    vaultRoot, talkSlug, runId, entryId, outlinePath: talk.outlinePath, tools,
    document: editor ? editorOutlineDocument(editor.win, editor.outlinePath) : fileOutlineDocument(talk.outlinePath),
    // `format` is the image's real type by its header (checked in addInstantSlideToTalk). The image
    // must fully decode (sharp reads a real size and converts it) or nothing is stored and the Add
    // refuses — never the paste route's keep-the-original fallback.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    storeImage: async (bytes, format) => (await storePastedImage(vaultRoot, bytes, format, (buf) => decodeToWebp(require('sharp'), buf), { requireDecode: true })).id,
  })
  if (!result.ok) return result
  if (!editor) {
    // The file route bypassed talk:write-outline, so do its bookkeeping here (the editor route's
    // save went through talk:write-outline itself).
    notifyPathwaysChanged(talk.outlinePath)
    try { noteAppEdit(talk.outlinePath) } catch { /* backup bookkeeping never breaks a write */ }
    try { await ledgerRecord(talk.outlinePath, await readFileAsync(talk.outlinePath, 'utf8')) } catch { /* ledger is best-effort */ }
    return result
  }
  // The editor route reported success only after its save reached the disk (the renderer's D1 seam,
  // lib/outlineMutation.ts applyFromMain), so there is nothing left to reconcile here.
  return result
}

// Store an image buffer under the img- namespace (used as the GIF fallback path). Returns the id.
function storeBufAsImage(assetsDir: string, buf: Buffer, ext: string, note: string): string {
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 7)
  const id = 'img-' + hash
  const p = join(assetsDir, id + '.' + ext)
  if (!existsSync(p)) {
    writeFileSync(p, buf)
    const sc = join(assetsDir, id + '.yml')
    if (!existsSync(sc)) {
      writeFileSync(sc, [
        'id: ' + id,
        'created: ' + new Date().toISOString().slice(0, 10),
        'original_format: ' + ext,
        'note: ' + JSON.stringify(note),
        'alt: ""', 'caption: ""', 'source: ""', 'tags: []'
      ].join('\n') + '\n', 'utf8')
    }
  }
  return id
}

const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'webm']

// Idempotently write a clip's poster + sidecar beside vid-<id>.<ext> (best effort for the poster).
async function ensureVideoSidecars(assetsDir: string, id: string, videoPath: string, originalFormat: string, durationMs: number): Promise<void> {
  const posterPath = join(assetsDir, id + '.jpg')
  if (!existsSync(posterPath)) await runMediaBin(['poster', videoPath, posterPath])
  const sidecarPath = join(assetsDir, id + '.yml')
  if (!existsSync(sidecarPath)) {
    writeFileSync(sidecarPath, [
      'id: ' + id,
      'kind: video',
      'created: ' + new Date().toISOString().slice(0, 10),
      'original_format: ' + originalFormat,
      'duration_ms: ' + durationMs,
      'alt: ""', 'caption: ""', 'source: ""', 'tags: []'
    ].join('\n') + '\n', 'utf8')
  }
}

// Ingest a video or animated GIF into the Vault Asset Pool (ADR-0028). Accepts either a file
// `path` (drag-drop — avoids piping big bytes over IPC) or `bytes` (paste). Animated GIFs are
// converted to silent MP4; static GIFs and conversion failures fall back to the img- image path.
// Stores `vid-<7hex>.<ext>` + a generated poster `vid-<id>.jpg` + a `vid-<id>.yml` sidecar.
// The id hashes the SOURCE bytes, not the converted output — the GIF→MP4 encode is not byte-
// deterministic, so hashing the MP4 would mint a fresh id on every re-import (defeating ADR-0020).
ipcMain.handle('asset:add-video', async (_event, input: { path?: string; bytes?: ArrayBuffer | Uint8Array; ext?: string }) => {
  const vaultRoot = writableVaultRoot()
  if (!vaultRoot) return { success: false, error: 'No vault root' }
  if (!resolveMediaBin()) return { success: false, error: 'Media helper not found (rebuild the app)' }
  const tmp: string[] = []
  try {
    let ext = (input.ext || '').toLowerCase().replace('jpeg', 'jpg')
    // 1. Resolve a concrete source file on disk.
    let srcPath: string
    if (input.path && existsSync(input.path)) {
      srcPath = input.path
      if (!ext) ext = (input.path.split('.').pop() || '').toLowerCase()
    } else if (input.bytes) {
      const buf = Buffer.from(input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes))
      srcPath = join(tmpdir(), 'tw-ingest-' + randomBytes(6).toString('hex') + '.' + (ext || 'bin'))
      writeFileSync(srcPath, buf); tmp.push(srcPath)
    } else {
      return { success: false, error: 'No file path or bytes' }
    }

    const assetsDir = join(vaultRoot, '_assets')
    mkdirInVault(vaultRoot, assetsDir)

    // Content identity from the SOURCE bytes — stable across the non-deterministic GIF→MP4 encode.
    const srcHash = await hashFileSoon(srcPath)

    // 2. GIF → MP4. Static (single-frame) GIFs and conversion failures degrade to an image.
    if (ext === 'gif') {
      const id = 'vid-' + srcHash
      const finalPath = join(assetsDir, id + '.mp4')
      if (existsSync(finalPath)) { // already imported — idempotent, skip re-conversion
        await ensureVideoSidecars(assetsDir, id, finalPath, 'gif', 0)
        return { success: true, id, ext: 'mp4', origin: 'gif' as const }
      }
      if (existsSync(join(assetsDir, 'img-' + srcHash + '.gif'))) { // previously fell back to image
        return { success: true, id: 'img-' + srcHash, ext: 'gif', origin: 'image' as const }
      }
      const tmpMp4 = join(tmpdir(), 'tw-conv-' + randomBytes(6).toString('hex') + '.mp4'); tmp.push(tmpMp4)
      const res = await runMediaBin(['convert-gif', srcPath, tmpMp4])
      if (!res.ok || res.static) {
        const sid = storeBufAsImage(assetsDir, readFileSync(srcPath), 'gif',
          res.static ? 'static gif kept as image' : 'gif->mp4 failed; kept as image: ' + (res.error || ''))
        return { success: true, id: sid, ext: 'gif', origin: 'image' as const, ...(res.static ? {} : { warning: 'GIF could not be converted; stored as image' }) }
      }
      cpSync(tmpMp4, finalPath)
      await ensureVideoSidecars(assetsDir, id, finalPath, 'gif', Number(res.durationMs || 0))
      return { success: true, id, ext: 'mp4', origin: 'gif' as const }
    }

    if (!VIDEO_EXTS.includes(ext)) return { success: false, error: 'Unsupported media type: .' + ext }

    // 3. MP4/MOV/… stored as-is; id is the hash of its own bytes (source == stored here).
    const id = 'vid-' + srcHash
    const finalPath = join(assetsDir, id + '.' + ext)
    if (!existsSync(finalPath)) cpSync(srcPath, finalPath)
    await ensureVideoSidecars(assetsDir, id, finalPath, ext, 0)
    return { success: true, id, ext, origin: 'video' as const }
  } catch (e) {
    console.error('[asset:add-video]', e)
    return { success: false, error: String(e) }
  } finally {
    for (const f of tmp) { try { rmSync(f, { force: true }) } catch { /* ignore */ } }
  }
})

// ── Clone + folder management (ported from the Raycast extension's rename.ts) ────────────────
// slugify must match the compiler's slugify so a cloned talk's files line up with its outline.
function slugifyTalk(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
// Rename every `{oldSlug}-…` / `{oldSlug}.…` file in dir to use newSlug (the outline + siblings).
function renameSlugFiles(dir: string, oldSlug: string, newSlug: string): void {
  if (oldSlug === newSlug) return
  for (const file of readdirSync(dir)) {
    let renamed: string | null = null
    if (file.startsWith(`${oldSlug}-`)) renamed = `${newSlug}-${file.slice(oldSlug.length + 1)}`
    else if (file.startsWith(`${oldSlug}.`)) renamed = `${newSlug}${file.slice(oldSlug.length)}`
    if (renamed) renameSync(join(dir, file), join(dir, renamed))
  }
}
// Both edit the talk's current text through the one writer (talk-writer.ts): the open editor's
// buffer when a window has the talk, else the file.
async function retitleOutline(outlinePath: string, newTitle: string, authorize?: () => void, subtitle?: string): Promise<void> {
  if (!existsSync(outlinePath)) return
  // Rename and Duplicate have always written the title as a double-quoted scalar.
  const edits: FrontmatterEdit[] = [{ key: 'title', value: JSON.stringify(newTitle), raw: true }]
  if (subtitle !== undefined) {
    if (typeof subtitle !== 'string' || /[\r\n\0]/.test(subtitle)) throw new Error('Invalid subtitle')
    edits.push({ key: 'subtitle', value: subtitle || null })
  }
  const written = await writeTalkOutline(outlinePath, text => editFrontmatterText(text, edits), 'retitle', { authorize })
  if (!written.ok) throw new Error(written.error)
}
// A clone is NOT published — drop handout_url so it doesn't inherit the original's live link.
async function stripPublishedFields(outlinePath: string, authorize?: () => void): Promise<void> {
  if (!existsSync(outlinePath)) return
  const written = await writeTalkOutline(outlinePath, (text) => {
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!fm) return text
    const lines = fm[1].split(/\r?\n/)
    const kept = lines.filter((l) => !/^\s*handout_url\s*:/.test(l))
    if (kept.length === lines.length) return text
    return text.slice(0, fm.index!) + `---\n${kept.join('\n')}\n---` + text.slice(fm.index! + fm[0].length)
  }, 'strip-published', { authorize })
  if (!written.ok) throw new Error(written.error)
}
function findOutlineIn(dir: string): string | null {
  try {
    const hit = pickOutlineName(readdirSync(dir), basename(dir))
    return hit ? join(dir, hit) : null
  } catch { return null }
}
function talkInfoFor(talkDir: string): TalkInfo | null {
  const outlinePath = findOutlineIn(talkDir)
  if (!outlinePath) return null
  const slug = basename(outlinePath).replace('-outline.md', '')
  let title = slug
  try {
    const m = readFileSync(outlinePath, 'utf8').match(/^title:\s*["']?(.+?)["']?\s*$/m)
    if (m) title = m[1]
  } catch { /* keep slug as title */ }
  return { name: slug, path: talkDir, outlinePath, title, slug }
}



function transferMovedEditor(senderId: number, source: string): ((destination: string) => void) | undefined {
  const entry = editorWindows.get(senderId)
  if (!entry?.outlinePath) return
  const previous = entry.outlinePath
  // Capture before rename, while the old paths still resolve through case and symlink aliases.
  const real = canonicalOutlinePath(previous)
  if (real !== source && !real.startsWith(source + pathSep)) return
  const suffix = real.slice(source.length)
  return destination => {
    if (editorWindows.get(senderId) !== entry || entry.outlinePath !== previous) return
    entry.outlinePath = destination + suffix
    if (entry.outlinePath !== previous) editorJournalSources.delete(senderId)
    openTalks.set(senderId, entry.outlinePath)
    const root = writableRootFor(entry.outlinePath)
    if (!root) throw new Error('Moved talk root unavailable')
    movedEditorReceipts.set(senderId, {from:previous,to:entry.outlinePath,root,rootKey:outlineIdentity(root).key,fileKey:outlineIdentity(entry.outlinePath).key,epoch:galleryEpoch,settled:false,movedText:readFileSync(entry.outlinePath, 'utf8')})
    establishedGalleryClaims.delete(senderId)
    galleryClaimEpochs.delete(senderId)
    try { outlineDiskGuard.release(String(senderId)) } catch (error) { console.error('[move notification]',error) }
  }
}

// Vault-relative path of an absolute path (forward-slashed), or '' when it is the root itself.
// The registry's resolve() does the stripping, so a root stored with a trailing slash (or any
// unnormalised form) still yields a clean relative path. A path in no vault keeps the old answer.
function vaultRel(abs: string, vaults: Vault[] = vaultRegistry.list()): string {
  const hit = resolveInVaults(vaults, abs)
  if (hit) return hit.rel
  const root = vaultRootFor(abs)
  if (!root) return ''
  const rel = abs.startsWith(root) ? abs.slice(root.length) : abs
  return rel.replace(/^[/\\]+/, '').split(pathSep).join('/')
}







// Open a built artifact (file or folder) in the OS file manager / browser.
// The path comes from the renderer: only a folder or a document inside an open vault, never an app,
// installer or script (shell-path-policy.ts).
const openVaultRoots = (): string[] => vaultRegistry.list().filter((v) => v.open).map((v) => v.root)
ipcMain.handle('shell:open-path', async (_event, path: string): Promise<boolean> => {
  try {
    const target = decideShellPath('open', path, openVaultRoots())
    if (!target.ok) { console.error('[shell:open-path] refused', target.reason, String(path).slice(0, 300)); return false }
    const err = await shell.openPath(target.path)
    return err === ''
  } catch (e) {
    console.error('[shell:open-path]', e)
    return false
  }
})

// Reveal a file in Finder (select it in its folder) — for "I want to copy the file, not view it".
ipcMain.handle('shell:show-item-in-folder', async (_event, path: string): Promise<boolean> => {
  try {
    const userData = app.getPath('userData'), merges = join(userData, 'recovery', 'merges')
    const roots = openVaultRoots()
    // Reveal only: app-owned merge archives are outside vaults. Do not authorise a
    // recovery directory redirected outside userData, nor broaden shell:open-path.
    if (pathStaysInside(userData, merges)) roots.push(merges)
    const target = decideShellPath('reveal', path, roots)
    if (!target.ok) { console.error('[shell:show-item-in-folder] refused', target.reason, String(path).slice(0, 300)); return false }
    shell.showItemInFolder(target.path)
    return true
  } catch (e) {
    console.error('[shell:show-item-in-folder]', e)
    return false
  }
})

// Open an external URL (e.g. the published handout link) in the default browser.
ipcMain.handle('shell:open-external', async (_event, url: string): Promise<boolean> => {
  try {
    // The editor's own links (the published handout, the share link, an embed's source, a Run's
    // handout). Some of these strings come from a talk or a Run record, so the link is parsed once
    // and handed out as that parsed object's normalised href: web links only (hand-out.ts).
    const link = handOutLink(url)
    if (!link || link.kind !== 'web') { console.error('[shell:open-external] refused', String(url).slice(0, 200)); return false }
    if (E2E) { console.log('[shell:open-external] external (E2E):', link.href); return true }
    await shell.openExternal(link.href)
    return true
  } catch (e) {
    console.error('[shell:open-external]', e)
    return false
  }
})

// ── Image search + import (read-only, ADR-0019 / ADR-0026; one seam, ticket 10) ──────────
// src/main/image-search/ holds the seam: SlideWell's shared store when it is on disk (screenshots,
// added images, talk images and old-PowerPoint images, picture matches while SlideWell runs), else
// the old-PowerPoint archive alone, exactly as before. Both are read through the system sqlite3
// binary, read-only. Thumbnails go through the twarchive:// scheme (registered below in whenReady),
// which serves only files the seam vouches for. Importing copies the bytes into the CURRENT
// vault's _assets, content-addressed exactly like asset:paste-image, with a provenance sidecar.
// Under E2E the SlideWell store is never read (tests must not see this Mac's own SlideWell).

function detectArchiveRoot(): string | null {
  const root = getConfig('archiveRoot', undefined) ?? null
  if (!root) return null
  return existsSync(join(root, 'registry', 'media.db')) ? root : null
}

// Guard: resolve symlinks where possible and require the path to sit inside the root.
function isInsideArchive(absPath: string, archiveRoot: string): boolean {
  return isInsideRoot(absPath, archiveRoot)
}

const archiveImageProvider = createArchiveProvider({ archiveRoot: detectArchiveRoot, sqlite3: detectSqlite3 })
const imageSearch = createImageSearch({
  archive: archiveImageProvider,
  slidewell: E2E
    ? null
    : createSlideWellProvider({
        location: () => locateSlideWell(),
        archive: archiveImageProvider,
        sqlite3: detectSqlite3,
        vaultRoots: () => [...new Set([currentVaultRoot(), ...openVaultRoots()].filter((r): r is string => Boolean(r)))]
      })
})

ipcMain.handle('images:status', async (): Promise<ImageSearchStatus> => imageSearch.status())

ipcMain.handle('images:search', async (_event, query: string, opts?: { match?: MatchMode }): Promise<ImageSearchResult | null> => {
  const match = opts?.match === 'words' || opts?.match === 'meaning' ? opts.match : 'both'
  try {
    return await imageSearch.search(typeof query === 'string' ? query : '', { match })
  } catch (e) {
    console.error('[images:search]', e)
    return null
  }
})

/** `images:search-vault` (query): the pictures in the `_assets` of every open vault (image-search/vault-pictures.ts).
 *  Nothing is stored; the answer is kept in memory for a few seconds. The query is a string of at most
 *  MAX_VAULT_QUERY characters, else nothing is searched. */
const vaultPictures = createVaultPictureSearch({
  vaults: () => availableVaults().map((v) => ({ id: v.id, root: v.root, name: basename(v.root) })),
  readSidecar: (vaultRoot, id) => readSidecarIn(vaultRoot, id),
  talks: (vaultRoot) => findTalks(vaultRoot).map((t) => ({ title: t.title, outlinePath: t.outlinePath }))
})

ipcMain.handle('images:search-vault', async (_event, query: unknown): Promise<VaultPictureResult | null> => {
  if (typeof query !== 'string' || query.length > MAX_VAULT_QUERY) return null
  try {
    return vaultPictures.search(query)
  } catch (e) {
    console.error('[images:search-vault]', e)
    return null
  }
})

/** `images:import` (thumbUrl, talkPath): a search hit copied into the _assets of the vault holding the named
 *  talk (image-search/image-import.ts). The vault is worked out here from the talk path through the vault
 *  registry, as for a talk's other writes (writableTalkRoot), but a path in no open vault is refused, never
 *  sent to the current vault. */
const imageImportDeps: ImageImportDeps = {
  // A picture of a vault (the In your talks tab) or one the search seam vouches for.
  fileFor: async (thumbUrlOrPath) => (await vaultPictures.fileFor(thumbUrlOrPath)) ?? imageSearch.fileFor(thumbUrlOrPath),
  vaultRootForTalk: (talkPath) => talkVaultWriteRoot(vaultRegistry, talkPath, (vault) =>
    vaultAvailable(vaultRegistry.get(vault.id)) ? writableRoot(vault.root, rootFs) ?? undefined : undefined),
  warn: (message) => console.warn(message)
}

ipcMain.handle('asset:read-image-edit', async (_event, outlinePath: unknown, id: unknown) => {
  const root = imageImportDeps.vaultRootForTalk(outlinePath)
  if (!root || typeof id !== 'string') return null
  try {
    const source = await readImageEdit(root, id)
    const hit = typeof outlinePath === 'string' ? vaultRegistry.resolve(outlinePath) : null
    if (!hit || hit.vault.root !== root || imageImportDeps.vaultRootForTalk(outlinePath) !== root) return null
    return { ...source, previewUrl: `twasset://${source.originalId}?vault=${encodeURIComponent(hit.vault.id)}` }
  } catch { return null }
})
ipcMain.handle('asset:save-image-edit', async (_event, outlinePath: unknown, id: unknown, recipe: unknown) => {
  const root = imageImportDeps.vaultRootForTalk(outlinePath)
  if (!root || typeof id !== 'string') return {ok:false, message:'Open a writable talk and choose its image again.'}
  try { return {ok:true, id:await saveImageEdit(root,id,recipe,()=>imageImportDeps.vaultRootForTalk(outlinePath)===root)} }
  catch (error) { return {ok:false, message:error instanceof ImageEditRecipeSizeError ? error.message : 'The edited copy could not be saved. Check the crop and marks, then try again.'} }
})

ipcMain.handle('images:import', async (_event, thumbUrl: unknown, talkPath: unknown): Promise<ImportedImage | null> =>
  importImageForTalk(imageImportDeps, thumbUrl, talkPath)
)

// ── `setup` (ticket 07, spec D14): the same operations as the window, with no window ─────────────

/** The Importer's slide-pictures row: the same discovery and the same words as the Importer (D17). */
async function importerRow(): Promise<ImporterRow> {
  const available = process.platform === 'darwin'
  const renderer = await discoverRenderer()
  const notice = rendererNotice(renderer)
  return {
    state: notice.showPointer ? 'not-available' : renderer.status === 'ready' ? 'ready' : 'unknown',
    available,
    pointer: notice.showPointer ? PPT_EXTRACTOR_POINTER : null,
    url: notice.showPointer ? PPT_EXTRACTOR_URL : null,
  }
}

/** Run the one setup command and exit with its code. Nothing here opens a window. The process holds
 *  the single-instance lock (top of this file) until it exits. */
async function runSetupCommand(args: string[]): Promise<void> {
  app.dock?.hide()
  const write = (stream: NodeJS.WriteStream, line: string): void => { try { stream.write(`${line}\n`) } catch { /* the reader has gone */ } }
  // The preferences setup reads and writes (the recording endpoint and bucket, the publishing fields)
  // live in the settings store: it is opened after the migration, as the app opens it, and every
  // readConfig / writeConfig below goes through it (Sol review 1, #6). Never config.json's old copies.
  // runWithSettings (settings-open.ts, Sol review 2) refuses a store that did not open or may not be
  // used (a newer version's file, another app's, a damaged one) with "Nothing was done.", and fails
  // the command when a preference it wrote was not saved.
  const code = await runWithSettings(
    () => openSettings({
      dir: app.getPath('userData'),
      appVersion: app.getVersion(),
      file: { read: () => configFile().read() as Record<string, unknown>, write: (patch) => configFile().write(patch as Partial<Config>) },
      watch: false,
      log: (line) => write(process.stderr, line)
    }),
    async (opened) => {
      settingsOverlay = opened.overlay
      const ops = createSetupOperations({
        connection: cloudflareConnection(),
        liveService: liveService(),
        recording: recordingStorage(),
        transcription: transcriptionSetup(),
        importer: importerRow,
        publishSettings: { read: publishSettings, apply: applyPublishSettings },
        recordingSettings: { read: recordingSettings, apply: applyRecordingSettings },
        watchLiveRow: (listener) => { liveRowListeners.add(listener); return () => { liveRowListeners.delete(listener) } },
        applyShareAddress: () => applyShareAddress(),
        // The second-Mac check in `setup status` (0.45): the same statuses Settings shows.
        wordTiming: () => alignmentModels().status(),
        agentSkill: async () => {
          const report = await agentSkills().status()
          return { agentsFound: report.agents.filter((row) => row.found && row.state !== 'via').length, installedFor: report.agents.filter((row) => ['installed', 'shared', 'separate', 'changed'].includes(row.state)).map((row) => row.name) }
        },
        setupFolder: async () => {
          const chosen = opened.store.view().settings[SETUP_FOLDER_SETTING]
          const look = await lookAtSetupFolder({ dir: app.getPath('userData'), chosen: typeof chosen === 'string' ? chosen : '' })
          return { chosen: !!look.folder, joined: look.joined, macs: look.macs, lastRead: look.lastRead, skipped: look.skipped.map((k) => ({ file: k.file, words: k.words })), problem: look.problem }
        },
      })
      return runSetup(args, {
        out: (line) => write(process.stdout, line),
        err: (line) => write(process.stderr, line),
        readSecret: (prompts, pipeHint) => readSecretInput(process.stdin, process.stderr, prompts, pipeHint),
      }, ops, {
        // A test harness's S3 stand-in, accepted as the recording endpoint only through the shared guard
        // (test-network-guard.ts: unpackaged, TW_E2E=1, a harness profile) and only as http://127.0.0.1:<port>.
        testEndpoint: !app.isPackaged && E2E ? loopbackOrigin(testNetworkOverride('TW_E2E_RECORDING_ENDPOINT')) : null,
      })
    },
    (line) => write(process.stderr, line)
  )
  settingsOverlay = null
  // A test harness may confirm that the command opened no window (an unpackaged test run only).
  if (E2E && !app.isPackaged) write(process.stderr, `[setup] windows=${BrowserWindow.getAllWindows().length}`)
  // Standard output may be a pipe, which Node writes to later: everything is handed over before exit.
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((done) => {
    try { stream.write('', () => done()) } catch { done() }
  })))
  app.exit(code)
}

// ── App lifecycle ──────────────────────────────────────────────────────────


// ── Shared settings (0.42): the store, the Settings window, the menu bar (settings-host.ts) ──────────
// Started first thing at launch (app.whenReady below), before anything reads a preference.
let sharedSettings: TalkWeaverSettings | null = null

registerPreferencesIpc({
  ipcMain, handleFromSettingsWindow, dialog, readConfig, writeConfig, getConfig,
  broadcastToWindows, currentVaultRoot, detectArchiveRoot,
  userDataPath: () => app.getPath('userData'),
  get settingsStore() { return sharedSettings?.store },
  invalidateArchiveCaches: () => {
    searchCache.clear()
    invalidateTalkCache()
  },
  transcriptionSettings, backupSettings, runLaunchBackup, timerSettings, metadataDefaults,
  actionBarState, broadcastActionBar, workspaceViewPreferences, plainLook, placeChipVisible,
  guideButtonVisible, setGuideButtonVisible
})

// The settings store's own writes (the Settings window's, an import's) are waited for before an update's native call
// (write-queues.ts 'settings-store'); preference writes main makes are the overlay's ('settings-overlay').
registerDrainHook('settings-store', {
  idle: () => !sharedSettings || sharedSettings.store.pending() === 0,
  drain: async () => !sharedSettings || await sharedSettings.store.flushWithin(10_000),
})
let settingsKeymap: SettingsKeymap | null = null
let lastShortcutKeys = ''

/** Opens the Settings window (one only), at `section` when it names one. False before the store is open. */
function openSettingsWindow(section?: string): boolean {
  if (!sharedSettings) return false
  sharedSettings.host.openSettingsWindow(typeof section === 'string' && section ? section : undefined)
  return true
}

/** Every change to the store, from anywhere, reaches the windows and services that follow a preference. */
function preferencesChanged(keys: string[], shortcutKeys: Readonly<Record<string, string>>): void {
  const has = (...wanted: string[]): boolean => wanted.some((k) => keys.includes(k))
  if (has('updates.checkForNewVersions', 'updates.alphaVersions')) updateChecker?.settingChanged()
  if (has('writing.actionBar')) broadcastActionBar()
  if (has('writing.openInView', 'writing.slidesPanelView', 'writing.slideTabView')) broadcastToWindows('workspace-views:changed', workspaceViewPreferences())
  if (has('general.placeChip')) broadcastToWindows('place-chip:changed', { visible: placeChipVisible() })
  if (has('general.guideButton')) { broadcastToWindows('guide-button:changed', { visible: guideButtonVisible() }); pushPresentChapter() }
  if (has('writing.plainFont', 'writing.plainTextSize')) broadcastToWindows('plain-look:changed', plainLook())
  if (has('recording.endpoint', 'recording.bucket', 'recording.discardShorter')) recordingStorage().settingsChanged()
  if (has('publishing.customDomain')) void cloudflareConnection().settingsChanged().catch(() => {})
  // The Settings window and CLI can enable main's background image-text pass after startup.
  if (has('general.imageText') && getConfig('ocrEnabled', true)) ocrAllVaultImages()
  // Turning backup on, or a new folder: whatever is enrolled and stale is backed up (never a vault scan).
  if (has('presenting.backup', 'presenting.backupFolder') && getConfig('backupEnabled', false) && getConfig('backupFolder', undefined)) {
    setTimeout(() => { runLaunchBackup().catch(() => {}) }, 400)
  }
  const shortcuts = JSON.stringify(shortcutKeys)
  if (has(KEYMAP_SETTING) || shortcuts !== lastShortcutKeys) {
    // A registry shortcut changed (a rebind or reset in Settings, an import, the CLI): that command's
    // app-layer key goes too, so a reset shows the default (Sol review 1, #5). The write comes back here.
    if (shortcuts !== lastShortcutKeys && settingsKeymap) {
      let before: Record<string, string> = {}
      try { before = JSON.parse(lastShortcutKeys || '{}') as Record<string, string> } catch { /* none known */ }
      void settingsKeymap.registryChanged(before, shortcutKeys)
    }
    lastShortcutKeys = shortcuts
    if (settingsKeymap) broadcastToWindows('keymap:changed', settingsKeymap.overrides())
  }
  // The set-up folder (0.45): a new folder chosen starts a cycle now; any other change here, after a pause.
  if (has(SETUP_FOLDER_SETTING)) setupFolderHost?.folderChosen()
  else setupFolderHost?.localChanged()
}

function applyThemePreference(theme: unknown): void {
  nativeTheme.themeSource = theme === 'light' || theme === 'dark' ? theme : 'system'
}

async function startSharedSettings(): Promise<void> {
  const dir = app.getPath('userData')
  sharedSettings = await startSettingsHost({
    dir,
    appVersion: app.getVersion(),
    waitBeforeWrite: updateTestSettingsDelay, // the packaged proof's pending preference write; nothing in a release
    file: { read: () => configFile().read() as Record<string, unknown>, write: (patch) => configFile().write(patch as Partial<Config>) },
    window: { preload: join(__dirname, '../preload/settings.js'), url: settingsPageUrl(process.env['ELECTRON_RENDERER_URL'], __dirname) },
    slots: createSecretSlots({
      cloudflare: {
        has: () => secrets().has('cloudflare-token'),
        save: (token) => cloudflareConnection().saveToken(token),
        disconnect: () => cloudflareConnection().disconnect()
      },
      recording: {
        has: () => recordingStorage().hasKeys(),
        save: (keys) => recordingStorage().saveKeys(keys),
        clear: () => recordingStorage().clearKeys()
      }
    }),
    openMain: () => {
      const win = targetEditorFor(null)
      if (!win) { createWindow(); return }
      if (!E2E) bringToFront(win)
    },
    runInEditor: (commandId) => {
      const win = targetEditorFor(null)
      if (!win) return
      sendEditorMenuCommand(win.webContents, commandId)
    },
    runInMain: (commandId) => {
      if (commandId === 'tools-animated-video') { showAnimatedVideoChoice(); return true }
      if (commandId !== 'new-window') return false
      createWindow()
      guideLearn.commandRan('new-window', { inExample: false })
      return true
    },
    changed: (keys, state) => {
      if (keys.includes(THEME_SETTING)) applyThemePreference(state.settings[THEME_SETTING])
      preferencesChanged(keys, state.keys)
    }
  })
  applyThemePreference(sharedSettings.store.view().settings[THEME_SETTING])
  settingsOverlay = sharedSettings.overlay
  settingsKeymap = createSettingsKeymap(sharedSettings.store, { bridleIdOfKeymapId, keymapIdOf })
  lastShortcutKeys = JSON.stringify(sharedSettings.store.view().keys)
}

// ── The set-up folder (0.45, two Macs): src/main/setup-folder.ts, rules in src/shared/setup-folder.ts ──
// Started after the settings store; it reads and writes through that store (the change log and Undo
// import), the vault registry's personal settings, and, for the two addresses offered to confirm, the
// same Save Settings › Cloudflare runs. Nothing here holds a key or sends one anywhere.
let setupFolderEngine: SetupFolderEngine | null = null
let setupFolderHost: SetupFolderHost | null = null
function setupFolderVaults(): Array<{ id: string; name: string; travels: boolean }> {
  return vaultRegistry.list().flatMap((v) => {
    if (vaultAvailability.isUnavailable(v.id)) return []
    const file = vaultFileCache.get(v.id) ?? vaultFiles.read(v.root)
    return [{ id: v.id, name: vaultNameOf(v.id) || basename(v.root), travels: file?.state === 'ok' && file.file.id === v.id }]
  })
}
const SETUP_HANDOUT_ADDRESS = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/?$/
function startSetupFolder(): void {
  if (!sharedSettings) return
  const store = sharedSettings.store
  const cloudflareBefore = (): string => `${getConfig('cfAccountId', undefined) ?? ''}\n${getConfig('cfPagesProject', undefined) ?? ''}`
  let lastCloudflare = cloudflareBefore()
  setupFolderEngine = createSetupFolderEngine({
    dir: app.getPath('userData'),
    store: {
      view: () => store.view(),
      problem: () => store.problem(),
      previewImport: (file) => store.previewImport(file),
      applyImport: (preview, opts) => store.applyImport(preview, opts),
      undoBatch: (id) => store.undoBatch(id)
    },
    schema: settingsSchema,
    commands: commandsAdapter(commandRegistry),
    commandLabel: (id) => commandRegistry.byId(id)?.label ?? id,
    chosen: () => { const v = store.view().settings[SETUP_FOLDER_SETTING]; return typeof v === 'string' ? v : '' },
    macName: () => computerName(),
    appVersion: app.getVersion(),
    vaults: {
      list: () => setupFolderVaults(),
      personal: (id) => vaultRegistry.personal(id),
      setPersonal: (id, patch) => { vaultRegistry.setPersonal(id, patch) }
    },
    suggestions: {
      current: () => {
        const base = attachedShareLinkBase()
        let share = ''
        try { share = base ? new URL(base).hostname : '' } catch { share = '' }
        return { handoutAddress: getConfig('publishBaseUrl', undefined) ?? '', shareLinkAddress: share }
      },
      canUse: (kind: SuggestionKind) => kind === 'shareLinkAddress' && cloudflareConnection().status().connection.state !== 'connected'
        ? { ok: false as const, why: 'Connect Cloudflare on this Mac first (Settings › Cloudflare).' }
        : { ok: true as const },
      use: async (kind: SuggestionKind, value: string) => {
        // The same Save as Settings › Cloudflare: the share-link address is attached by that Save and nowhere else (decision R2).
        if (kind === 'handoutAddress' && !SETUP_HANDOUT_ADDRESS.test(value)) return { ok: false as const, error: 'That is not a web address this Mac can use.' }
        if (kind === 'shareLinkAddress' && !isValidShareDomain(value)) return { ok: false as const, error: 'That is not a share-link address this Mac can use.' }
        const saved = applyPublishSettings({ ...publishSettings(), ...(kind === 'handoutAddress' ? { baseUrl: value } : { shareDomain: value }) })
        if (!saved.success) return { ok: false as const, error: saved.error }
        try { await saved.checked } catch { /* the Cloudflare rows say what happened */ }
        return { ok: true as const }
      }
    },
    log: (line) => console.info(line)
  })
  setupFolderHost = startSetupFolderHost({
    engine: setupFolderEngine,
    changed: (status) => {
      broadcastToWindows('setup-folder:changed', status)
      // The account or site came from another Mac: the Cloudflare rows are asked for again.
      const now = cloudflareBefore()
      if (now !== lastCloudflare) { lastCloudflare = now; void cloudflareConnection().settingsChanged().catch(() => {}) }
    },
    log: (line) => console.warn(line)
  })
  vaultRegistry.onChange(() => setupFolderHost?.localChanged())
}
const setupFolderStatus = () => setupFolderEngine?.status() ?? null
ipcMain.handle('setup-folder:status', () => setupFolderStatus())
const setupFolderRefused = () => ({ ok: false, error: 'This can be changed only in the Settings window.', status: setupFolderStatus() })
const setupFolderReply = <T>(run: (engine: SetupFolderEngine) => Promise<T>): Promise<T | { ok: false; error: string; status: null }> =>
  setupFolderEngine ? run(setupFolderEngine) : Promise.resolve({ ok: false as const, error: 'The settings file could not be opened.', status: null })
handleFromSettingsWindow('setup-folder:read-now', setupFolderRefused, () => setupFolderHost ? setupFolderHost.readNow() : setupFolderStatus())
handleFromSettingsWindow('setup-folder:choose', setupFolderRefused, async (event) => {
  if (!sharedSettings) return setupFolderStatus()
  const win = BrowserWindow.fromWebContents(event.sender)
  const options = { title: 'Choose the folder your Macs share', buttonLabel: 'Use this folder', properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  const picked = result.canceled ? null : result.filePaths[0]
  if (!picked) return setupFolderStatus()
  const saved = await sharedSettings.store.set(SETUP_FOLDER_SETTING, picked)
  if (!saved.ok) return { ...(setupFolderStatus() ?? {}), problem: saved.error }
  return setupFolderHost ? setupFolderHost.readNow() : setupFolderStatus()
})
handleFromSettingsWindow('setup-folder:stop', setupFolderRefused, async () => {
  if (!sharedSettings) return setupFolderStatus()
  await sharedSettings.store.reset(SETUP_FOLDER_SETTING)
  // A cycle still running stops before its next change; the reply comes once it has.
  return setupFolderHost ? setupFolderHost.stop() : setupFolderStatus()
})
handleFromSettingsWindow('setup-folder:apply', setupFolderRefused, (_event, token: unknown) => setupFolderReply((e) => e.applyJoin(typeof token === 'string' ? token : '')))
handleFromSettingsWindow('setup-folder:not-now', setupFolderRefused, () => setupFolderEngine?.notNow() ?? null)
handleFromSettingsWindow('setup-folder:undo', setupFolderRefused, (_event, id: unknown) => setupFolderReply((e) => e.undo(typeof id === 'string' ? id : '')))
handleFromSettingsWindow('setup-folder:use', setupFolderRefused, (_event, kind: unknown) => {
  const offered = OFFER_KINDS.find((k) => k === kind)
  return offered ? setupFolderReply((e) => e.useSuggestion(offered)) : Promise.resolve({ ok: false as const, error: 'There is nothing to use just now.', status: setupFolderStatus() })
})
handleFromSettingsWindow('setup-folder:remove-own', setupFolderRefused, () => setupFolderReply((e) => e.removeOwnFile()))
handleFromSettingsWindow('setup-folder:new-file', setupFolderRefused, () => setupFolderReply((e) => e.newFileForThisMac()))
// Show in Finder: only a file the status names (one skipped, or this Mac's own), in the folder it names. Carries no path in.
ipcMain.handle('setup-folder:reveal', (_event, name: unknown) => {
  const status = setupFolderStatus()
  if (!status || typeof name !== 'string') return false
  const skipped = status.skipped.find((k) => k.file === name)
  const path = skipped ? skipped.path : name === status.thisMac.file && status.folder ? join(status.folder, name) : name === '' && status.folder ? status.folder : null
  if (!path) return false
  if (!E2E) shell.showItemInFolder(path)
  return true
})

// Every app window may open Settings (its own window), at a section.
ipcMain.handle('settings-window:open', (_event, section: unknown) => openSettingsWindow(typeof section === 'string' ? section : undefined))
// The Settings window's Get started page: these run in the editor window. Only the Settings window may ask.
handleFromSettingsWindow('settings-window:editor-action', () => false, (_event, action: unknown) => {
  if (action === 'whats-new') {
    const win = targetEditorFor(null) ?? createWindow()
    sendEditorMenuCommand(win.webContents, action)
    return true
  }
  if (action !== 'open-guide' && action !== 'restore-example' && action !== 'add-vault') return false
  const win = targetEditorFor(null) ?? createWindow()
  if (!E2E) bringToFront(win)
  sendEditorMenuCommand(win.webContents, action, 'settings-window:editor-action')
  return true
})
ipcMain.handle('settings-window:example-removed', () => readConfig().exampleVaultRemoved === true && !vaultRegistry.list().some((v) => v.example))
// The editor keymap's overrides (keymap/store.ts): kept in the store, the same for every window.
ipcMain.handle('keymap:get', () => settingsKeymap?.overrides() ?? {})
ipcMain.handle('keymap:set', async (_event, wanted: unknown) => {
  const overrides = overridesArg(wanted)
  if (!settingsKeymap || !overrides) return { ok: false, overrides: settingsKeymap?.overrides() ?? {} }
  const r = await settingsKeymap.set(overrides)
  return { ok: r.ok, overrides: r.overrides }
})
// Answers consumed (the renderer may delete its localStorage copy) or retry (it keeps it): Sol review 1, #9.
ipcMain.handle('keymap:move-legacy', async (_event, legacy: unknown) => {
  const overrides = legacyOverridesArg(legacy)
  if (!settingsKeymap || !overrides) return { outcome: 'retry', overrides: settingsKeymap?.overrides() ?? {} }
  return settingsKeymap.moveLegacy(
    overrides,
    () => configFile().read().keymapOverridesMoved === true,
    () => configFile().write({ keymapOverridesMoved: true })
  )
})

// ── Built-in agent skill (agent-skill-host.ts; contract: design element 19) ─────────────────────────
// One service behind the Settings card, the onboarding step, the status-bar offer, the launch refresh and
// the `agent` command. A failed write is a state in Settings, never a startup failure.
function agentSkillParams(): { userDataDir: string; version: string; skillDir: string | null } {
  const packaged = join(process.resourcesPath ?? '', 'agent-skill', 'talkweaver')
  const dev = join(app.getAppPath(), 'agent-skill-dist', 'talkweaver')
  return { userDataDir: app.getPath('userData'), version: app.getVersion(), skillDir: app.isPackaged ? packaged : existsSync(dev) ? dev : null }
}
let agentSkillService: ReturnType<typeof createTalkWeaverAgentSkills> | null = null
function agentSkills() { return (agentSkillService ??= createTalkWeaverAgentSkills(agentSkillParams())) }
ipcMain.handle('agent-skill:status', () => agentSkills().status())
// A test run is never offered the skill for the agents on the machine it happens to run on.
ipcMain.handle('agent-skill:offer', () => (E2E ? { kind: 'none', agents: [], via: [] } : agentSkills().offer()))
ipcMain.handle('agent-skill:install', (_e, ids: unknown) => agentSkills().install(agentIdsArg(ids)))
ipcMain.handle('agent-skill:decline', (_e, ids: unknown) => agentSkills().decline(agentIdsArg(ids)))
ipcMain.handle('agent-skill:answer-offer', (_e, answer: unknown) => {
  const a = (answer && typeof answer === 'object' ? answer : {}) as { install?: unknown; decline?: unknown }
  return agentSkills().answerOffer(agentIdsArg(a.install), agentIdsArg(a.decline))
})
ipcMain.handle('agent-skill:offer-shown', (_e, ids: unknown) => agentSkills().offerShown(agentIdsArg(ids)))
handleFromSettingsWindow('agent-skill:remove', () => null, (_e, ids: unknown) => agentSkills().remove(agentIdsArg(ids)))
handleFromSettingsWindow('agent-skill:replace', () => null, (_e, ids: unknown) => agentSkills().install(agentIdsArg(ids), { replace: true }))

function vaultIpcHost() {
  return {
    ipcMain, BrowserWindow, E2E, afterExampleVaultChange, app, availableVaults, checkVaultAvailability,
    claimGalleryTalk, claimTalkForWindow, currentVaultRoot, dialog, editorWindows,
    establishedGalleryClaims, exampleVault, findOutlineIn, galleryAdmission, galleryCatalogue,
    galleryClaimEpochs, galleryFacts, galleryHandoutSites, galleryReservations, invalidateTalkCache,
    invalidateVaultCaches, metadataDefaults, mkdirInVault, movedEditorReceipts, mutationBlocks,
    openTalks, otherEditorHolding, otherEditorUnder, outlineDiskGuard, outlineRecovery, primaryVault,
    publishSiteDir, readHandoutRegistry, renameSlugFiles, reserveManagementMutation, resolveGalleryTalk,
    retitleOutline, revokeGalleryReads, rootFs, rootOfVault, scheduleVaultWarm, searchCache, shell,
    slugifyTalk, stripPublishedFields, surfacedWarningCount, talkCache, talkInfoFor, transferMovedEditor,
    vaultAvailability, vaultIndex, vaultOfRoot, vaultRegistry, vaultRel, vaultRootFor, vaultViews,
    watchGallerySender, writableRootFor, writableRootOfVault, writableVaultRoot,
    get galleryEpoch() { return galleryEpoch },
  }
}
export type VaultIpcHost = ReturnType<typeof vaultIpcHost>
export type { ProjectionRowMain, TalkInfo }

registerVaultIpc(vaultIpcHost())

// Desktop publish IPC can copy to the system clipboard. The CLI and test app leave it alone.
function copyPublishedHandoutLink(url: string): boolean {
  if (E2E || !isPublicHandoutUrl(url)) return false
  try { clipboard.writeText(url); return true }
  catch { return false }
}

function talkIpcHost() {
  return {
    ipcMain, BrowserWindow, E2E, TAKES_ENABLED, app, assetRootsFor, attachLivePageHost, attachLiveWindow,
    browserThumbnailMediaOptions, buildHandoutPagesOffThread, buildTalkPresentFile, buildVaultAssetIndex,
    cancelQuitAttempt, checkEmbedUrl, copyPublishedHandoutLink, crossVaultTools, currentVaultRoot, deckWindowOpenOpts, dialog,
    editorJournal, editorJournalSources, editorRevisions, editorWindows, extractDeckEmbeds, findTalks, fingerprintDoctorCompile, getCompilerPath, getConfig, guideLearn,
    handoutPublishing, htmlPageRunImport, invalidateVaultCaches, lastSaveFailed, lastUnsavedText,
    latestThumbnailRequest, ledgerSeal, livePageAllowance, livePageHosts, livePresenterContexts,
    localHandoutWorkerBaseUrl, logThumbnails, maybeOfferOutlineMigration, metadataDefaults, mkdirInVault,
    normaliseToWebp, ocrCandidates, ocrIndex, openDeckAudience, outlineDiskGuard, outlineRecovery, outlineSlideMerge,
    loadedEditorRoot, outlineRefused, outlineUrlOnDisk, pendingOrigins, pictureTextForCompile, plannedRunOf, prepareTalk,
    preparedTalkCache, presentWindows, presentedVaultDeps, presenterAudienceWindows, presenterGuide,
    presenterPublications, provenanceStore, readHandoutRegistry, refreshDeckFromEditor, resolveOcrBin,
    publishingHistory,
    resolvePooledRefs, rootFs, screen, shell, talkActivity, talkThumbCacheDir, thumbNamespaceDir,
    thumbnailDocumentId, thumbnailTalkOwner, timerSettings, vaultAvailable, vaultIdOf, vaultNameOf,
    variantMedia, vaultRegistry, vaultRootFor, verifiedRunSource, writableRootFor, writableTalkRoot, writableVaultRoot,
    captureEditorSaveRecovery, writeHandoutRegistry, writeOutlineFromEditor,
    captureOfflinePage, clearThumbnailFocus, guardDeckWindowTree, offlineSource, parseRetake,
    recordingAudioArmed, registerRecordingContext, renderThumbnails, sendRecordingCloseOffer,
    setThumbnailFocus, setupRecordingPermissions, shouldOfferRunSave, supersedeThumbnailRender,
    unregisterRecordingContext, updateTestSaveDelay, verifyRetake,
    get liveSessions() { return liveSessions },
    get presentReloadNonce() { return presentReloadNonce },
    set presentReloadNonce(value: typeof presentReloadNonce) { presentReloadNonce = value },
    get toolsWindow() { return toolsWindow },
    get updateChecker() { return updateChecker },
    get vaultAssetIndex() { return vaultAssetIndex },
    set vaultAssetIndex(value: typeof vaultAssetIndex) { vaultAssetIndex = value },
  }
}
export type TalkIpcHost = ReturnType<typeof talkIpcHost>
export type { EmbedStatus }

registerTalkIpc(talkIpcHost())

async function runLocalPublish(args: string[], cwd: string, io: AgentCliIO, signal: AbortSignal, running = false): Promise<number> {
  // Listing a legacy vault can migrate config. The lock-free status command uses an in-memory view.
  const registry = PUBLISH_COMMAND?.command === 'status'
    ? createVaultRegistry({ read: readConfig, write: () => {}, realpath: path => realpathSync(path), files: vaultFiles })
    : vaultRegistry
  const libraryFor = (path: string) => {
    const hit = registry.resolve(path)
    return hit && vaultAvailable(hit.vault) ? hit.vault.root : undefined
  }
  return runPublishCli(args, {
    resolve: input => resolvePublishTalk(input, cwd, {
      findOutlineIn: dir => {
        const root = libraryFor(dir)
        return root && pathStaysInside(root, dir) ? findOutlineIn(dir) : null
      },
      isTalk: path => !outlineRefusal(libraryFor(path), path),
      listTalks: () => registry.list().filter(vaultAvailable).flatMap(vault => findTalks(vault.root)),
    }),
    status: path => publishingHistory().forOutline(outlineIdentity(path).key),
    async publish(path, options) {
      const settingsUnavailable = {
        success: false as const, error: 'The TalkWeaver settings file could not be opened.',
        notReady: { kind: 'not-ready' as const, title: 'Publishing settings are unavailable', detail: 'Check Settings → Cloudflare in TalkWeaver.', fix: { action: 'open-settings' as const, label: 'Open Settings' } },
      }
      const handout = (outlinePath: string, input: typeof options) => publishTalkHandout(talkIpcHost(), outlinePath, '', undefined, input)
      if (running) return publishFromRunningApp(path, options, (outline, input) =>
        sharedSettings && !sharedSettings.store.problem() ? handout(outline, input) : Promise.resolve(settingsUnavailable), update => {
        const editor = editorWindowForOutline(path)
        if (!editor) return
        try { editor.win.webContents.send('talk:cli-publish', { ...update, outlinePath: editor.outlinePath }) }
        catch { /* the editor can close without affecting the publish */ }
      })
      const opened = await openSettings({
        dir: app.getPath('userData'), appVersion: app.getVersion(), watch: false, log: () => {},
        file: { read: () => configFile().read() as Record<string, unknown>, write: patch => configFile().write(patch as Partial<Config>) },
      }).catch(() => null)
      try {
        if (!opened || opened.problem) return settingsUnavailable
        settingsOverlay = opened.overlay
        return await handout(path, options)
      } finally {
        if (opened) {
          const closed = await opened.close().catch(() => null)
          if (!closed || closed.unsaved.length) io.stderr('Some TalkWeaver settings could not be saved. Check Settings → Cloudflare.\n')
        }
      }
    },
  }, io, signal)
}

let closePublishSocket: (() => void) | undefined
async function runHeadlessCommand(run: (io: AgentCliIO) => Promise<number>, failure: string): Promise<void> {
  let code = 1
  let outputFailed = false
  const write = (stream: NodeJS.WriteStream, value: string): void => {
    try { stream.write(value, error => { if (error) outputFailed = true }) }
    catch { outputFailed = true }
  }
  const io = {
    stdout: (value: string) => write(process.stdout, value),
    stderr: (value: string) => write(process.stderr, value),
  }
  try { code = await run(io) }
  catch { io.stderr(failure + '\n') }
  finally {
    // app.exit does not flush pipes. A trailing callback waits for queued output.
    await Promise.all([process.stdout, process.stderr].map(stream => new Promise<void>(done => {
      try { stream.write('', error => { if (error) outputFailed = true; done() }) }
      catch { outputFailed = true; done() }
    })))
    app.exit(outputFailed ? 1 : code)
  }
}

function runPublishCommand(args: string[]): Promise<void> {
  return runHeadlessCommand(async io => {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    process.on('SIGINT', cancel)
    try {
      const cwd = process.cwd()
      const result = publishNeedsLock && !holdsInstanceLock
        ? await forwardPublish(app.getPath('userData'), { args, cwd }, io, controller.signal)
        : await runLocalPublish(args, cwd, io, controller.signal)
      return typeof result === 'number' ? result : publishConnectionFailure(args, io, result)
    } finally {
      process.removeListener('SIGINT', cancel)
    }
  }, 'The publish command could not run.')
}

// Keep app.name unchanged: userData and the Keychain entry depend on it.
app.setAboutPanelOptions({ applicationName: PRODUCT_NAME })

app.whenReady().then(async () => {
  // A setup refused because the app is open has already exited (app.exit above); one holding the
  // lock runs its command and exits.
  if (PUBLISH_ARGS) { await runPublishCommand(PUBLISH_ARGS); return }
  if (TALK_ARGS) {
    const args = TALK_ARGS
    if (args[0] === 'status') {
      await runHeadlessCommand(async io => runTalkStatusCli(args, { cwd: process.cwd(), registryPath: openTalkRegistryPath, io }),
        'The status command could not run.')
      return
    }
    await runHeadlessCommand(io => runTalkMetadataCli(args, {
      cwd: process.cwd(),
      mayWrite: holdsInstanceLock,
      vaultFor: (path, writing) => {
        const hit = vaultRegistry.resolve(path) ?? resolveByRealRoot(vaultRegistry.list().filter(vault => vault.open), path, p => realpathSync(p))
        if (!hit?.rel || !vaultAvailable(hit.vault)) return null
        return writing ? writableRoot(hit.vault.root, rootFs) : hit.vault.root
      },
      io
    }), 'The metadata command could not run.')
    return
  }
  if (SETTINGS_ARGS) {
    let code = 1
    try {
      code = await runTalkWeaverSettings(SETTINGS_ARGS, {
        dir: app.getPath('userData'),
        version: app.getVersion(),
        io: {
          stdout: (text) => { try { process.stdout.write(text) } catch { /* the reader has gone */ } },
          stderr: (text) => { try { process.stderr.write(text) } catch { /* the reader has gone */ } }
        }
      })
    } catch { try { process.stderr.write('The settings command could not run.\n') } catch { /* gone */ } }
    // app.exit does not flush pipes. A trailing write callback waits for every queued byte on
    // each stream, including error output, without closing either stream. A gone reader is safe.
    await Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((done) => {
      try { stream.write('', () => done()) } catch { done() }
    })))
    app.exit(code)
    return
  }
  if (AGENT_ARGS) {
    let code = 1
    try {
      code = await runTalkWeaverAgent(AGENT_ARGS, agentSkillParams(), {
        stdout: (text) => { try { process.stdout.write(text) } catch { /* the reader has gone */ } },
        stderr: (text) => { try { process.stderr.write(text) } catch { /* the reader has gone */ } }
      })
    } catch { try { process.stderr.write('The agent command could not run.\n') } catch { /* gone */ } }
    await Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((done) => {
      try { stream.write('', () => done()) } catch { done() }
    })))
    app.exit(code)
    return
  }
  if (SETUP_ARGS) { if (holdsInstanceLock) await runSetupCommand(SETUP_ARGS); return }
  // A second instance on this user-data folder is quitting (the lock above): it starts nothing.
  if (!holdsInstanceLock) return
  openTalks.reset()
  outlineRecovery.startCollisionRetries()
  const pruneEditorRecovery = () => void editorJournal.prune().catch(error => console.error('[editor-journal] prune', error))
  pruneEditorRecovery()
  setInterval(pruneEditorRecovery, 24 * 60 * 60_000).unref()
  if (vaultProbeTrigger) watchTestVaultProbeTrigger(vaultProbeTrigger)
  sweepTranscriptionTemps()
  // The agent skill: decide once whether this is a first run (before any vault exists), then refresh the
  // copies the person installed when the running version differs from the stored one. Never awaited by the
  // window and never a startup failure.
  try {
    const store = agentSkillStateStore(app.getPath('userData'))
    const vaults = configFile().read().vaults as unknown
    decideOnboarding(store, Array.isArray(vaults) ? vaults.length > 0 : typeof vaults === 'object' && vaults !== null && Object.keys(vaults).length > 0)
    void agentSkills().refresh().catch(() => {})
  } catch (error) { console.warn('[agent-skill] launch check skipped', error) }
  // Shared settings first: the preferences are moved in (or again after a downgrade) and the store
  // opened before anything reads one. A store that cannot open leaves config.json as the source.
  try { await startSharedSettings() } catch (error) { console.error('[settings] the settings store did not open', error) }
  try { startSetupFolder() } catch (error) { console.error('[setup-folder] not started', error) }
  // Owner tokens (owner-tokens.ts). Before anything reads a registry: with the switch, write them
  // back into the registries for an older version and quit; otherwise move any that are still in a
  // registry into the secrets store. Only counts are logged.
  if (app.commandLine.hasSwitch(RESTORE_PLAIN_OWNER_TOKENS_SWITCH)) {
    const restoredOwnerTokens = restorePlainOwnerTokens(app.getPath('userData'), ownerTokens())
    console.info('[owner-tokens] restored to the registries', JSON.stringify(restoredOwnerTokens))
    // Anything short of every row of every registry having its token again is a failure, by name:
    // a registry that could not be read, or a row the store holds no token for.
    const notRestored = incompleteOwnerTokenRestores(restoredOwnerTokens)
    if (notRestored.length > 0) console.error(`[owner-tokens] NOT fully restored: ${notRestored.join(', ')}`)
    app.exit(notRestored.length > 0 ? 1 : 0)
    return
  }
  const movedOwnerTokens = migrateOwnerTokens(app.getPath('userData'), ownerTokens())
  if (Object.values(movedOwnerTokens).some((step) => 'failed' in step || step.found > 0)) {
    console.info('[owner-tokens] moved into secure storage', JSON.stringify(movedOwnerTokens))
  }
  initialiseLiveSessions()
  // Work-files ticket 09: the Sessions view's list, every Run of every open vault (read-only).
  registerSessionsListIpc({
    ipcMain: ipcMain as unknown as Parameters<typeof registerSessionsListIpc>[0]['ipcMain'],
    vaults: () => availableVaults().map((v) => ({ id: v.id, root: v.root })),
    reveal: (path) => { if (!E2E) shell.showItemInFolder(path) },
    liveRuns: () => liveSessions?.liveRuns() ?? [],
    listTalks: listIndexedTalks,
    // The one sent set (ticket 17, D1): the Unpublish confirmation names exactly what the job withdraws.
    sentPhases: (run, root) => sentPhases(runPrework(), run, root),
    // Responses waiting on the live service (counted on the work timer, never pulled here), for the Run's own vault.
    waitingOf: (run, root) => (['pre', 'post'] as const).reduce((sum, phase) => {
      const state = runPrework().status(run.talkSlug, run.id, phase, root)
      return sum + (state?.waiting && (!state.vaultRoot || state.vaultRoot === root) ? state.waiting : 0)
    }, 0)
  })
  // Work-files ticket 22: the Published pages view's list, every live page of every open vault (read-only).
  registerPublishedPagesIpc({
    ipcMain: ipcMain as unknown as Parameters<typeof registerPublishedPagesIpc>[0]['ipcMain'],
    ...publishedPagesDeps(),
  })
  // Work-files ticket 10: the Run page (how its files read, Mark as delivered, Open file, Open live view).
  registerRunPageIpc({
    ipcMain: ipcMain as unknown as Parameters<typeof registerRunPageIpc>[0]['ipcMain'],
    vaults: () => availableVaults().map((v) => ({ id: v.id, root: v.root })),
    openPath: (path) => E2E ? Promise.resolve('') : shell.openPath(path),
    focusLive: (talkSlug, runId, vaultRoot) => {
      const id = liveSessions?.windowFor(talkSlug, runId, vaultRoot)
      const win = id == null ? undefined : BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.id === id)
      if (!win) return false
      if (win.isMinimized()) win.restore()
      win.focus()
      return true
    },
    // The Run's own vault, never the current one: a Run from another vault reads that vault's talk.
    readOutline: (root, talkSlug) => {
      try { const talk = findTalks(root).find((item) => item.slug === talkSlug); return talk ? readFileSync(talk.outlinePath, 'utf8') : null } catch { return null }
    },
    // Pulls, stars and marks write to the Run's own vault: any open vault whose folder is there.
    writableVault: (vaultId) => { const picked = runVaultFor(vaultId); return !('error' in picked) && Boolean(picked.root) },
    // Pre-work or post-work published before 0.41 by a vault nothing records (issue 256): the Run page says so.
    ownerUnknown: (root, run) => (['pre', 'post'] as const).filter((phase) => runPrework().ownerUnknown(run.talkSlug, run.id, phase, root)),
    // Extra slides (ticket 25): the talk of the Run's own vault, compiled as the strip compiles it ("Place after").
    talkSlides: async (root, talkSlug) => {
      const talk = talkInVault(root, talkSlug)
      if (!talk || outlineRefused(talk.outlinePath)) return null
      const prepared = await prepareTalk(talk.outlinePath, readFileSync(talk.outlinePath, 'utf8'), timerSettings())
      if (!prepared) return null
      const prework = prepared.model.prework as { slideIds?: unknown } | undefined
      return {
        slides: ((prepared.rows ?? []) as Array<{ slide_id?: unknown; title?: unknown }>)
          .filter((row) => typeof row.slide_id === 'string' && row.slide_id)
          .map((row) => ({ id: String(row.slide_id), title: typeof row.title === 'string' ? row.title : '' })),
        preworkIds: Array.isArray(prework?.slideIds) ? prework.slideIds.filter((id): id is string => typeof id === 'string') : [],
        // An outline in the older format never takes a Run's extra slides (compiler 08-source-adapters.mjs).
        ...(prepared.model.adapter === LEGACY_OUTLINE_ADAPTER ? { legacy: true } : {}),
      }
    },
    onDelivered: (talkSlug, runId, vaultRoot) => { notifyTalkMetaUpdated(); openPostWorkFor(talkSlug, runId, vaultRoot) },
    // Preview page (ticket 16).
    previewPage: async (root, run) => {
      const compilerDir = getCompilerPath()
      if (!compilerDir) return { ok: false, error: 'Compiler not found' }
      return buildRunWorkPreview({ vaultRoot: root, run, compilerDir, talkTitle: run.talkTitle || run.talkSlug })
    },
    qrSvg: (url) => instantLinkQrSvg(url),
  })
  // Feedback-boards ticket 06: History's board actions and the Run's read-only share link.
  registerRunBoardIpc({
    ipcMain: ipcMain as unknown as Parameters<typeof registerRunBoardIpc>[0]['ipcMain'],
    vaultRoot: () => writableVaultRoot() ?? null, // writes: only a vault folder that is there (ticket 07)
    sessions: () => liveSessions,
    shares: createRunResultsShares({
      registryPath: join(app.getPath('userData'), 'run-results-share-registry.json'),
      ownerTokens: ownerTokens(),
      endpoint: () => liveAdminEndpoint(),
      linkBase: () => attachedShareLinkBase(),
      fetch,
    }),
  })
  // Feedback-boards ticket 09: History's pre-work actions, and a pull every few minutes while any
  // Run's pre-work is open (answers reach the Run through the atomic Run writer).
  registerRunPreworkIpc(ipcMain as unknown as Parameters<typeof registerRunPreworkIpc>[0], runPrework(), {
    // The Run page names the Run's vault: its pulls and marks go there, never to another vault.
    vaultFor: (vaultId) => runVaultFor(vaultId),
    onQuestionMarked: (talkSlug, runId) => {
      for (const wcId of livePresenterContexts.keys()) {
        const record = liveSessions?.record(wcId)
        if (!record || record.talkSlug !== talkSlug || record.runId !== runId) continue
        const win = BrowserWindow.getAllWindows().find((item) => item.webContents.id === wcId)
        if (win && !win.isDestroyed()) win.webContents.send('live:prework-questions', preworkTrayForLiveSession(record, liveVaultReadable))
      }
    },
  })
  // The Run page's board slides: which board slide each pre-work step feeds, with the compiler's own slide ids.
  ipcMain.handle('history:prework-feeds', async (_event, payload: unknown) => {
    try {
      const asked = (payload ?? {}) as { talkSlug?: unknown; vaultId?: unknown }
      const slug = String(asked.talkSlug ?? '')
      // The Run page names the Run's vault: its talk is read from there (read only: any open vault that is there).
      // Only an absent vaultId means the current vault: null, '' or a non-text id reads nothing (rootOfVault would give the current vault).
      const root = asked.vaultId === undefined ? undefined : typeof asked.vaultId === 'string' && asked.vaultId ? rootOfVault(asked.vaultId) : undefined
      if (asked.vaultId !== undefined && !root) return { ok: false as const }
      const talk = root ? talkInVault(root, slug) : talkBySlug(slug)
      if (!talk) return { ok: false as const }
      const prepared = await prepareTalk(talk.outlinePath, readFileSync(talk.outlinePath, 'utf8'))
      return prepared ? { ok: true as const, feeds: feedsOfModel(prepared.model) ?? [] } : { ok: false as const }
    } catch { return { ok: false as const } }
  })
  startRunPreworkTimer(runPrework(), () => notifyTalkMetaUpdated())
  // Ticket 19: at launch (post-work whose session ended while the app was closed) and every pull cycle.
  startPostWorkOpenTimer(postWorkOpener(), () => notifyTalkMetaUpdated())
  // A recording that never reached Stop last time (crash, power loss) becomes a Run marked partial
  // that references the audio already on disk. Never blocks launch; never deletes audio.
  void recoverInterruptedRecordings()
    .then((n) => { if (n) console.log(`[recording] recovered ${n} interrupted recording(s)`) })
    .catch((error) => console.warn('[recording] recovery failed', error))
  // A share whose create was under way when the app last quit, and whose owner token was never kept:
  // reported only (ticket 12 round 2) — the log here, and the talk's share sheet, which asks before
  // sharing; that Share replaces it on the service. No request is sent.
  try {
    for (const create of sharedTalks().interruptedCreates()) console.warn(`[shared-talk] ${create.outlinePath}: ${create.message}`)
  } catch (error) { console.warn('[shared-talk] interrupted creates not read', error) }
  // Feedback rail: open the owner socket of every shared talk (never blocks launch).
  try { sharedTalkFeedback().sync() } catch (error) { console.warn('[shared-talk] feedback start failed', error) }
  // The menu bar is generated from the command registry by the shared settings host (startSharedSettings).
  if (!sharedSettings) installFallbackMenu()
  updateChecker = installUpdateNotices({
    editorWindows: () => [...editorWindows.values()].map((entry) => entry.win).concat((sharedSettings?.host.settingsWindow() as BrowserWindow | null) ?? []),
    isPresentingNow: () => presentWindows.size > 0 || recordingOpen() || (liveSessions?.anyOpen() ?? false),
    restartBlockers: () => restartBlockers({
      presentWindows: presentWindows.size,
      recording: recordingOpen(),
      liveSession: liveSessions?.anyOpen() ?? false,
      exporting: recordingVideo.busy() || restartHolds.active('exporting'),
      publishing: restartHolds.active('publishing'),
      sharing: sharedTalkService?.createsPending() ?? false,
      unsaved: lastUnsavedText.size > 0 || [...editorWindows.keys()].some((id) => outlineDiskGuard.pendingFor(String(id)) !== null),
      // Rule A: Tools, Settings, Capture embed and any other window that is not an editor or a hidden helper.
      windows: windowRestartBlockers(),
    }),
    // The restart's commit (ADR-0044, update-engine.ts): every window closes through its own close route (an editor
    // saves first; "Stay here" keeps it and calls the restart off). The same helper gate as Quit prevents late
    // renders throughout the restart. The native install is still called only with no window open.
    closeWindowsForRestart: () => {
      beginQuitAttempt()
      return restartWindows.closeWindows()
    },
    openWindows: () => restartWindows.openWindows(),
    // The restart was called off after windows began closing: no further close, late closes settled, and an editor
    // open again whenever none is left (restart-windows.ts).
    restartAbandoned: () => {
      cancelQuitAttempt()
      restartWindows.abandoned()
    },
    // Rule C (ADR-0044 §6): after the windows have closed, every main-process write queue finishes before the native
    // call (write-queues.ts); a failure or twenty seconds without finishing calls the restart off.
    drainWriteQueues: async (baseline) => {
      const outcome = await drainWriteQueues(20_000, baseline)
      console.log(`[update] write queues: ${outcome.ok ? 'every one drained' : `not drained (failed: ${outcome.failed.join(', ') || 'none'}; still busy: ${outcome.timedOut.join(', ') || 'none'})`}`)
      return outcome.ok
    },
    writeQueuesBusy: () => writeQueuesBusy(),
    readConfig,
    writeConfig,
    e2e: E2E,
  })
  onRecordingOpenChange(() => updateChecker?.busyChanged())
  // Rule A: a window that is a blocker (Tools, Settings, Capture embed, a deck's) opening or closing changes what holds
  // the restart; the notices are redrawn once its kind is registered (the next turn) and when it has gone.
  const blockersMayHaveChanged = (): void => { try { updateChecker?.busyChanged(); updateChecker?.tell() } catch { /* starting */ } }
  app.on('browser-window-created', (_event, win) => {
    setImmediate(blockersMayHaveChanged)
    win.once('closed', () => setImmediate(blockersMayHaveChanged))
  })
  // Every permission request and check is answered by one table from app start: the microphone to a
  // presenter window's own page, clipboard and full screen to a window's own page, nothing to a
  // frame embedded in a slide (recording-permissions.ts).
  installRecordingPermissions(session.defaultSession)
  // The Settings window lists the microphones by name (Settings › Recording › Microphone); it never opens one.
  setDeviceListWindow(() => {
    const win = sharedSettings?.host.settingsWindow() as BrowserWindow | null | undefined
    return win && !win.isDestroyed() ? win.webContents.id : null
  })
  // A page embedded in a slide does not reach this Mac's services or the local network
  // (local-address-filter.ts). The session's ONE onBeforeRequest listener; the player Referer hook
  // below is another event (onBeforeSendHeaders) and is untouched.
  // A request with no frame (main's own, or a worker's) may reach a local address only at a host
  // registered here: the dev server in development. Main asks for no other local address this way.
  // Only an app window saves a download; a deck window, a hidden renderer and a request with no
  // window are cancelled (window-kinds.ts). There was no handler: any page could raise the Save dialog.
  session.defaultSession.on('will-download', (event, item, contents) => {
    if (decideDownload(contents?.id) === 'allow') return
    event.preventDefault()
    console.warn(`[download] cancelled ${String(item?.getURL?.() ?? '').slice(0, 120)} from window ${String(contents?.id ?? '?')}: only the editor saves downloads`)
  })
  installLocalAddressFilter(session.defaultSession, { appLocalHosts: [appLocalHostOf(process.env['ELECTRON_RENDERER_URL'])].filter((host): host is string => !!host) })
  // A page that refuses to be framed (X-Frame-Options, CSP frame-ancestors) is refused in the app
  // too: no response header is rewritten, for any frame. Such a page shows Chromium's refusal in the
  // frame, beside the "Open <host> ↗" link the compiler gives every remote page, and Check embeds
  // reports it as "Refuses framing" (e2e/check-remote-page-framing.mjs).

  // 2026-07-08: YouTube's embedded player refuses to configure without an HTTP Referer
  // ("Error 153 — video player configuration error"). Decks load from file:// / twpresent://,
  // which send none, so inject a stable https referer on player requests. Vimeo's player has
  // the same domain-check behaviour. App-only — an exported deck opened from file:// in a
  // plain browser still needs "Watch on YouTube" (the player's own fallback link).
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://player.vimeo.com/*'] },
    (details, callback) => {
      const headers = details.requestHeaders ?? {}
      if (!headers['Referer'] && !headers['referer']) headers['Referer'] = 'https://talkweaver.app/'
      callback({ requestHeaders: headers })
    }
  )

  // Register twasset:// to serve vault asset files safely: twasset://img-a3f9b2 reads the current vault's
  // pool; ?vault=<id> that open vault's (the image drawer's In your talks tab). Only a plain pool file reached
  // through plain folders is served, never through a link (twassetFileFor → containedPoolFile).
  protocol.registerFileProtocol('twasset', (request, callback) => {
    const file = twassetFileFor(request.url, currentVaultRoot(), availableVaults())
    callback(file ? { path: file } : { error: -2 })
  })
  // Serve rendered slide thumbnails: twthumb://thumb/<slug>/<key> -> {userData}/thumb-cache/<slug>/<key>.png
  // (slug and key percent-encoded, shared/thumb-url.ts). `?vault=<id>` reads that vault's folder only;
  // a bare URL tries the open vaults in order, then the namespace level (thumb-cache-dirs.ts).
  protocol.registerFileProtocol('twthumb', (request, callback) => {
    if (request.url.startsWith('twthumb://scratch/')) {
      const file = scratchSnapshotFileFor(request.url)
      callback(file ? { path: file } : { error: -2 })
      return
    }
    try {
      const req = parseThumbUrl(request.url)
      if (!req) { callback({ error: -2 }); return }
      // Slug and key come from the URL, decoded: only a PNG inside this talk's thumbnail folders
      // (thumbFileFor runs the containment guards on the decoded values).
      const namespaceDir = thumbNamespaceDir()
      if (!thumbCacheDir(namespaceDir, req.slug).ok) { callback({ error: -2 }); return }
      adoptLegacyThumbsOnce()
      touchNamespaceHourly() // a read-only session keeps older builds' cache sweep away too
      const openIds = vaultRegistry.list().filter((v) => v.open).map((v) => v.id)
      // Fallback: the pre-render writes DOCUMENT-SCOPED filenames `<documentId>-<render_hash>.png`
      // (thumbnailDocumentCacheKey), but the Slide Browser can only address a slide by its bare
      // `render_hash` — it never compiles the talk, so it cannot know the documentId. Resolve the
      // bare key to `<documentId>-<key>.png`. This is safe: render_hash is the PICTURE identity
      // (it already folds in layout + section accent), so any file with that suffix is the same
      // picture. Without this, tens of thousands of correctly-built thumbnails were unreachable and
      // every browser card rendered blank (2026-07-19).
      const hit = thumbFileFor(namespaceDir, req, openIds)
      if (hit) { callback({ path: hit }); return }
    } catch { /* fall through */ }
    callback({ error: -2 })
  })
  // Serve only a segment named by this talk's Run (or its recovery marker).
  protocol.registerFileProtocol('twrec', (request, callback) => {
    try {
      const url = new URL(request.url)
      const sessionId = url.hostname
      // A playback copy the recording panel prepared (recording-video.ts): only its own checked names.
      const play = url.searchParams.get('play'), copy = url.searchParams.get('copy')
      if (play !== null || copy !== null) {
        const file = play && copy ? playbackFile(app.getPath('userData'), sessionId, copy, play) : null
        callback(file ? { path: file } : { error: -2 })
        return
      }
      const talkSlug = url.searchParams.get('talk')
      if (!sessionId || !talkSlug) { callback({ error: -2 }); return }
      const home = url.searchParams.get('home')
      const vault = home === null ? currentVaultRoot() ?? null : home === '' ? null
        : availableVaults().some((v) => v.root === home) ? writableRoot(home, rootFs) : undefined
      if (vault === undefined) { callback({ error: -2 }); return }
      const p = recordingAudioPath(app.getPath('userData'), sessionId, vault, talkSlug)
      if (p && existsSync(p)) { callback({ path: p }); return }
    } catch { /* fall through */ }
    callback({ error: -2 })
  })
  // Serve in-memory live previews from the dedicated preview host, and Talk build files to
  // Studio replay everywhere else. Talk paths keep the existing containment guards.
  protocol.handle('twpresent', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'preview') {
        const previewId = slidePreviewIdFromUrl(request.url)
        const html = previewId == null ? undefined : slidePreviewStore.get(previewId) ?? authoringPreviewStore.get(previewId) ?? scratchpadPreviewStore.get(previewId)
        const notFound = (): Response => new Response('Preview not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
        if (html == null) return notFound()
        if (typeof html !== 'string' && !('gzip' in html)) return notFound()
        return htmlResponse(html)
      }
      const slug = decodeURIComponent(url.hostname)
      const talk = talkBySlug(slug)
      if (!talk) return new Response('Not found', { status: 404 })
      const rel = decodeURIComponent(url.pathname.replace(/^\/+/, '')) || `${slug}-present.html`
      const absPath = resolvePath(talk.path, rel)
      if (!isInsideArchive(absPath, talk.path)) return new Response('Not found', { status: 404 })
      if (existsSync(absPath) && statSync(absPath).isFile()) return net.fetch(pathToFileURL(absPath).href)
    } catch { /* fall through */ }
    return new Response('Not found', { status: 404 })
  })
  // Serve read-only search thumbnails: twarchive://f/<b64url> where b64url is the base64url of an
  // absolute file path. Served ONLY when the image search seam vouches for the file (fileFor).
  protocol.registerFileProtocol('twarchive', (request, callback) => {
    // The image search seam decides, at request time: an archive image the registry lists or a
    // search returned, or a SlideWell item a search returned and SlideWell still lists.
    imageSearch.fileFor(request.url).then(
      (file) => callback(file ? { path: file.absPath } : { error: -2 }),
      () => callback({ error: -2 })
    )
  })
  // Serve local image files referenced by path in an outline: twfile://f/<b64url> where b64url
  // is the base64url of an absolute path. Served ONLY if the resolved real path sits inside the
  // vault root (path-traversal guard) — the editor uses this to preview path-based images.
  protocol.registerFileProtocol('twfile', (request, callback) => {
    try {
      const vaultRoot = currentVaultRoot()
      if (!vaultRoot) { callback({ error: -2 }); return }
      const rest = request.url.slice('twfile://'.length)
      const slash = rest.indexOf('/')
      const payload = slash >= 0 ? rest.slice(slash + 1) : rest
      const decoded = fromBase64Url(decodeURIComponent(payload.replace(/\/+$/, '')))
      const absPath = resolvePath(decoded)
      if (!isInsideArchive(absPath, vaultRoot)) { callback({ error: -2 }); return }
      if (existsSync(absPath)) { callback({ path: absPath }); return }
    } catch { /* fall through */ }
    callback({ error: -2 })
  })
  createWindow()
  if (process.getuid) {
    const receive = restartHolds.during('publishing', ({ args, cwd }: { args: string[]; cwd: string }, io: AgentCliIO, signal: AbortSignal) =>
      quitting ? publishConnectionFailure(args, io, 'unavailable') : runLocalPublish(args, cwd, io, signal, true))
    void listenForPublish(app.getPath('userData'), receive).then(close => { closePublishSocket = close })
      .catch(() => { console.warn('[publish] The local command connection could not be opened.') })
  }

  // Recording uploads are ON REQUEST ONLY (never automatic) — no launch drain, no retry loop.
  // A recording uploads only when the user clicks Upload in Studio (recording:upload).

  // Load any persisted search index, then warm stale entries in the background so the first ⌘K
  // is instant. Once the text index is warm, prerender only changed/new talks (or talks whose
  // thumbnail directory is missing); the persisted prerender ledger skips compilation entirely
  // for unchanged talks while keeping cross-Talk search backed by rendered slides (ADR-0019).
  await loadSearchIndexFromDisk()
  // Temp files an interrupted config write left behind (config-file.ts), older than a minute.
  configFile().sweepStaleTemps(60_000)
  // SCALE (2026-07-20, Dominik): a vault can now hold thousands of imported slides. The old startup
  // ran an EAGER whole-vault sweep — render every changed slide's thumbnail in a hidden window, then
  // OCR every image — which, dumped 1400+ slides at once, beachballed and natively crashed the app.
  // New policy = lazy + bounded: thumbnails render ON DEMAND as talks are browsed (the Slide Browser
  // already requests a per-talk render on a cache miss), and OCR (image-text search, the heaviest and
  // least essential pass) is OPT-IN via `ocrEnabled` (default off). Only the light search-index warm
  // still runs at startup so cross-talk ⌘K stays instant; prerenderAllThumbnails remains available
  // for an explicit "rebuild previews" action.
  // 2026-10-20: thumbnails are rendered ahead of the Browser again, but by the bounded prewarm
  // (thumbnail-prewarm.ts): one video-free talk at a time, lowest render priority, paused under
  // memory pressure and while presenting — not the eager sweep above.
  setTimeout(() => {
    // Frontmatter details and delivery summaries for talk search: cheap, read before first use.
    talkSearch.warm().catch(() => {})
    warmSearchIndex()
      .catch(() => {})
      .finally(() => {
        // Image text is on by default (Settings can turn the background pass off); one helper
        // process at a time, queued behind a debounce, never blocking search.
        if (getConfig('ocrEnabled', true)) {
          setTimeout(() => { ocrAllVaultImages() }, 3000)
        }
        // Thumbnail prewarm: after the search rows it reads are warm and the image-text pass has
        // started; it then waits its own start delay and works only while nothing else is.
        if (PREWARM_ENABLED) thumbnailPrewarm.start()
      })
  }, 800)
  // Presentation backup (ADR-0024): ONE pass over the enrolled talks that are stale, never a
  // vault scan and never a timer. It waits for the first window to be on screen and then a further
  // 30s, so nothing competes with launch — the old startup sweep OOM-killed the app at ~13.6s.
  {
    const first = BrowserWindow.getAllWindows()[0]
    const armLaunchBackup = (): void => {
      setTimeout(() => { runLaunchBackup().catch(() => {}) }, 30_000)
    }
    if (!first || first.isVisible()) armLaunchBackup()
    else first.once('ready-to-show', armLaunchBackup)
  }
  // The app holds the profile's instance lock. Clean generated caches after startup,
  // with one asynchronous filesystem operation at a time.
  if (holdsInstanceLock) {
    void createPreviewVariantFiles(join(app.getPath('userData'), 'preview-variants')).ready
    void sweepStaleSearchIndexTemps(searchIndexFile())
    void sweepOrphanedThumbCaches(app.getPath('userData'), thumbCacheRoot(), { graceMs: 24 * 60 * 60 * 1000, log: console.log })
      .catch((error) => console.error('[thumbnails] cache sweep failed', error))
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Wait for preference writes from the overlay and the store before exiting.
quitSequence.add({
  name: 'Drain preference writes', stage: 'will-quit', timeoutMs: 3000,
  run: () => sharedSettings?.dispose(),
})

// A share's create on the service under way at quit: up to 5 s for its reply, so its owner token is
// kept (ticket 12 round 2). What does not finish in time keeps its note: reported at the next start,
// and replaced on the service when the talk is next shared.
quitSequence.add({
  name: 'Drain share creates', stage: 'will-quit', timeoutMs: 5000,
  when: () => sharedTalkService?.createsPending() ?? false,
  run: () => sharedTalkService?.drainCreates(5000),
})

quitSequence.add({ name: 'Stop thumbnail prewarm', stage: 'will-quit', timeoutMs: 0, run: () => { void thumbnailPrewarm.stop() } })
quitSequence.add({ name: 'Stop live sessions', stage: 'will-quit', timeoutMs: 0, run: () => liveSessions?.shutdown() })
quitSequence.add({ name: 'Stop live feedback', stage: 'will-quit', timeoutMs: 0, run: () => sharedTalkFeedbackService?.stopAll() })
quitSequence.add({
  name: 'Stop local live worker', stage: 'will-quit', timeoutMs: 0,
  run: () => {
    try { localLiveWorker?.process.kill('SIGTERM') } catch { /* already stopped */ }
    localLiveWorker = null
  },
})
// An in-flight publish or live-service setup runs in a process group that would outlive the app.
quitSequence.add({ name: 'Close the publishing command socket', stage: 'will-quit', timeoutMs: 0, run: () => closePublishSocket?.() })
quitSequence.add({ name: 'Stop publish and setup tools', stage: 'will-quit', timeoutMs: 0, run: () => { endAllWranglerRuns() } })

app.on('activate', () => {
  // A headless command may own the instance lock without opening an editor.
  if (SETUP_ARGS || PUBLISH_ARGS || TALK_ARGS || !holdsInstanceLock) return
  // Settings and hidden utility windows are not editors. createWindow keeps E2E runs hidden.
  if (!targetEditorFor(null)) createWindow()
})
