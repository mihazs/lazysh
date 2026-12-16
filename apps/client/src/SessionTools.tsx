import {captureUiError, errorMessage, LocalUiError, uiErrorText, type UiErrorCause} from './i18n/localError';
import {t, useUi, formatNumber} from './i18n/core';
import { useProtectedApi, useProtectedInvoke } from './access';
import {uploadDirectory} from './attachment';
import {useHostUpload} from './useHostUpload';
import {resolveHostPath} from './hostPath';
import HostFileActions from './HostFileActions';
import FilePreview, {type FileContent} from './FilePreview';
import {IMAGE_PREVIEW_LIMIT, MEDIA_PREVIEW_LIMIT, imageUrl, mediaClip, previewKind} from './mediaPreview';
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  File,
  Folder,
  RefreshCw,
  Upload,
  GitCompareArrows,
} from "lucide-react";
import { api as nativeApi, type FileEntry } from "./bridge";
export { MuxPanel } from "./MultiplexerPanel";

export {errorMessage} from './i18n/localError';
export type FileErrorState = UiErrorCause | {history: UiErrorCause};
export function fileErrorText(error: FileErrorState): string {
  return typeof error === 'object' && 'history' in error ? t('repoHistoryUnavailable', {error:uiErrorText(error.history)}) : uiErrorText(error);
}

const join = (parent: string, child: string) =>
  `${parent.replace(/\/$/, "")}/${child}`;

/** `target` is a host file to show as soon as the panel opens (from an Agent view file card); `onTarget` says it was taken. */
export function FilesPanel({ sessionId, target, onTarget }: { sessionId: string; target?: string; onTarget?: () => void }) {
  useUi();
  const api = useProtectedApi(nativeApi);
  const invoke = useProtectedInvoke();
  const [path, setPath] = useState(".");
  const [draft, setDraft] = useState(".");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [content, setContent] = useState<FileContent | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<FileErrorState>("");
  const [loading, setBusy] = useState(false);
  const uploadJob=useHostUpload(api,sessionId,error=>setError(captureUiError(error)));
  const busy=loading||uploadJob.busy;
  const [upload, setUpload] = useState<File | null>(null);
  const [destination, setDestination] = useState("");
  const request = useRef(0);
  const draftRevision = useRef(0);
  const picker = useRef<HTMLInputElement>(null);

  async function load(next: string): Promise<{dir: string; list: FileEntry[]} | undefined> {
    const current = ++request.current;
    const revision = draftRevision.current;
    setBusy(true);
    setError("");
    try {
      const resolved = await resolveHostPath(api, sessionId, next);
      const result = await api.listDirectory(sessionId, resolved);
      if (current !== request.current) return;
      setEntries(
        result.sort(
          (a, b) =>
            Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name),
        ),
      );
      setPath(resolved);
      if (draftRevision.current === revision) setDraft(resolved);
      setContent(null);
      setSelected("");
      return {dir: resolved, list: result};
    } catch (e) {
      if (current === request.current) setError(captureUiError(e));
    } finally {
      if (current === request.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (target) {
      onTarget?.();
      const slash = target.lastIndexOf('/');
      void load(target.slice(0, slash) || '/').then(loaded => {
        const entry = loaded?.list.find(item => item.name === target.slice(slash + 1) && !item.isDir);
        if (entry) return open(entry, loaded!.dir);
      });
    } else void load(".");
    return () => {
      request.current++;
    };
  }, [sessionId]);

  async function open(entry: FileEntry, dir = path) {
    const next = join(dir, entry.name);
    if (entry.isDir) {
      await load(next);
      return;
    }
    const current = ++request.current;
    setBusy(true);
    setError("");
    setSelected(next);
    try {
      const kind = previewKind(entry.name);
      if (kind === 'image') {
        if (entry.size > IMAGE_PREVIEW_LIMIT) throw new LocalUiError('filesImageTooLarge');
        // The native reader rejects symlinks and sniffs PNG, JPEG, GIF or WebP bytes.
        const image = imageUrl(await invoke('repository_image', { sessionId, path: dir, filePath: entry.name, objectId: null }));
        if (current === request.current) setContent({ path: next, image });
      } else if (kind === 'video' || kind === 'audio') {
        if (entry.size > MEDIA_PREVIEW_LIMIT) throw new LocalUiError('filesMediaTooLarge');
        // The native reader rejects symlinks, caps the read and refuses bytes whose signature is not this kind.
        const clip = mediaClip(await invoke('file_media', { sessionId, path: dir, fileName: entry.name, kind }), kind);
        // A media element on a system without GStreamer's audio sink takes WebKitGTK's web process down; ask before making one.
        if (await invoke('media_playback') !== true) throw new LocalUiError('filesMediaNoPlayer');
        if (current === request.current) setContent({ path: next, clip });
      } else if (kind === 'pdf') {
        // No WebView here draws a PDF inside a frame without running code, so the host's viewer app opens it.
        setContent({ path: next, pdf: true });
      } else {
        const text = await api.readFile(sessionId, next);
        if (current === request.current) setContent({ path: next, text });
      }
    } catch (e) {
      // A refused file must not leave the previous file's preview (and its media frame) on screen under the refusal.
      if (current === request.current) { setContent(null); setError(captureUiError(e)); }
    } finally {
      if (current === request.current) setBusy(false);
    }
  }

  async function sendFile() {
    if (!upload || !destination.trim() || busy) return;
    setError("");
    await uploadJob.start(async()=>({path:await resolveHostPath(api,sessionId,destination),bytes:new Uint8Array(await upload.arrayBuffer())}),uploadedPath=>{
      setUpload(null);
      void load(uploadDirectory(uploadedPath));
    });
  }

  return (
    <section className="tool-panel" aria-label={t('filesRemote')}>
      <form
        className="tool-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void load(draft);
        }}
      >
        <button
          type="button"
          className="icon-button"
          aria-label={t('filesParent')}
          disabled={busy}
          onClick={() => void load(join(path, ".."))}
        >
          <ArrowLeft size={16} />
        </button>
        <label className="sr-only" htmlFor="remote-path">
          {t('filesDirectory')}
        </label>
        <input
          id="remote-path"
          value={draft}
          onChange={(e) => {
            draftRevision.current++;
            setDraft(e.target.value);
          }}
          required
        />
        <button className="subtle-button" disabled={busy}>
          {t('filesOpen')}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t('filesRefresh')}
          disabled={busy}
          onClick={() => void load(path)}
        >
          <RefreshCw size={16} />
        </button>
        {/* Local sessions read this device's files; uploads stay an SSH host tool for now. */}
        {!sessionId.startsWith('local:') && <>
        <button
          type="button"
          className="subtle-button"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <Upload size={15} /> {t('filesUpload')}
        </button>
        <input
          type="file"
          aria-label={t('filesChooseUpload')}
          className="sr-only"
          ref={picker}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            if (file.size > 10 * 1024 * 1024) {
              setError(new LocalUiError('filesTooLarge'));
              return;
            }
            setUpload(file);
            setDestination(join(path, file.name));
          }}
        />
        </>}
      </form>
      {uploadJob.cancelled && <p role="status">{t('uploadCancelledWarning')}</p>}
      {error && (
        <p className="inline-error" role="alert">
          {fileErrorText(error)}
        </p>
      )}
      {upload && (
        <div className="upload-confirm">
          <p>
            {t('filesConfirm',{name:upload.name,bytes:formatNumber(upload.size)})}
          </p>
          <label>
            {t('filesDestination')}
            <input
              value={destination}
              disabled={busy}
              onChange={(e) => setDestination(e.target.value)}
            />
          </label>
          <div className="button-row">
            <button
              className="primary-button"
              disabled={busy || !destination.trim()}
              onClick={() => void sendFile()}
            >
              {t('filesUploadFile')}
            </button>
            <button
              className="subtle-button"
              disabled={loading || uploadJob.cancelling}
              onClick={() => uploadJob.busy ? uploadJob.cancel() : setUpload(null)}
            >
              {uploadJob.cancelling?t('uploadCancelling'):t('filesCancel')}
            </button>
          </div>
        </div>
      )}
      {busy && (
        <p className="loading" role="status">
          {t('filesLoading')}
        </p>
      )}
      <div className="file-layout">
        <div className="file-list" aria-label={t('filesEntries')}>
          {entries.length === 0 && !busy && (
            <p className="muted">{t('filesEmpty')}</p>
          )}
          {entries.map((entry) => (
            <button
              key={entry.name}
              className="file-entry"
              disabled={busy}
              onClick={() => void open(entry)}
            >
              {entry.isDir ? <Folder size={16} /> : <File size={16} />}
              <span>{entry.name}</span>
              <small>
                {entry.isDir ? "" : `${formatNumber(entry.size)} B`}
              </small>
            </button>
          ))}
        </div>
        <div className="file-preview">
          {selected && <div className="preview-heading">{selected}</div>}
          {selected && <HostFileActions key={`actions:${selected}`} sessionId={sessionId} path={selected}/>}
          {content ? <FilePreview key={`preview:${content.path}`} content={content}/> : !selected && (
            <div className="panel-empty">
              <File size={28} />
              <h3>{t('filesReadSource')}</h3>
              <p>
                {t('filesReadHint')}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export function DiffPanel({ sessionId }: { sessionId: string }) {
  useUi();
  const api = useProtectedApi(nativeApi);
  const [path, setPath] = useState(".");
  const [staged, setStaged] = useState(false);
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    setError("");
    try {
      setDiff(await api.diff(sessionId, path, staged));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="tool-panel" aria-label={t('diffTitle')}>
      <form
        className="tool-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <label className="sr-only" htmlFor="repository-path">
          {t('diffPath')}
        </label>
        <input
          id="repository-path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder={t('diffPathHint')}
          required
        />
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={staged}
            onChange={(e) => setStaged(e.target.checked)}
          />{" "}
          {t('diffStaged')}
        </label>
        <button className="subtle-button" disabled={busy}>
          {busy ? t('diffLoading') : t('diffRead')}
        </button>
      </form>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {diff === null ? (
        <div className="panel-empty">
          <GitCompareArrows size={28} />
          <h3>{t('diffReview')}</h3>
          <p>
            {t('diffHint')}
          </p>
        </div>
      ) : diff ? (
        <pre className="diff-content" tabIndex={0}>
          {diff.split("\n").map((line, i) => (
            <span
              key={i}
              className={
                line.startsWith("+")
                  ? "diff-add"
                  : line.startsWith("-")
                    ? "diff-remove"
                    : line.startsWith("@@")
                      ? "diff-location"
                      : ""
              }
            >
              {line}
              {"\n"}
            </span>
          ))}
        </pre>
      ) : (
        <div className="panel-empty">
          <GitCompareArrows size={28} />
          <h3>{t('diffEmpty')}</h3>
          <p>
            {staged
              ? t('diffNothingStaged')
              : t('diffClean')}
          </p>
        </div>
      )}
    </section>
  );
}
