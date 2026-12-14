import { isAxiosError } from 'axios';
import { X } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { createAuthenticatedApi } from '../../../lib/authApi';
import { useAuthStore } from '../../../stores/authStore';

type WindowSource = { id: string; name: string; processName?: string | null };
type SavedGame = { title: string; processName: string; steamAppId: number | null };
type GameSubmission = { title: string; processNames: string[]; steamAppId: number | null };
type Feedback = { text: string; error?: boolean };

const SAVED_GAMES_KEY = 'catrealm:process-identifier';
const inputClass = 'w-full bg-bg-primary border border-border rounded px-3 py-2 text-sm text-text-primary focus:outline-none focus:border-accent';

function readSavedGames(): SavedGame[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SAVED_GAMES_KEY) ?? '[]');
    return Array.isArray(saved)
      ? saved.filter((game) => typeof game?.title === 'string' && typeof game?.processName === 'string')
      : [];
  } catch {
    return [];
  }
}

async function saveJson(games: GameSubmission[]): Promise<string | null> {
  const save = window.electron?.saveGameProcessJson;
  if (save) return save(games);

  const url = URL.createObjectURL(new Blob([JSON.stringify(games, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'catrealm-game-processes.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return null;
}

export function ProcessIdentifier({ activity }: { activity: DesktopGameActivity | null }) {
  const { t } = useTranslation();
  const accountType = useAuthStore((state) => state.user?.accountType);
  const isCentral = accountType === 'central';
  const [sources, setSources] = useState<WindowSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [title, setTitle] = useState('');
  const [processName, setProcessName] = useState('');
  const [steamAppId, setSteamAppId] = useState('');
  const [savedGames, setSavedGames] = useState(readSavedGames);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const selectedWindow = sources.find((source) => source.id === selectedId);

  const loadWindows = useCallback(() => {
    void Promise.resolve()
      .then(() => window.electron?.getDesktopSources({
        types: ['window'],
        thumbnailSize: { width: 0, height: 0 },
        includeProcessNames: true,
      }))
      .then((windows) => setSources((windows ?? []).filter((source) => source.name?.trim())))
      .catch(() => setListFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadWindows();
  }, [loadWindows]);

  function fillGame(windowId: string, name: string, executable: string) {
    setSelectedId(windowId);
    setTitle(name);
    setProcessName(executable);
    setSteamAppId('');
    setFeedback(null);
  }

  async function download(games: GameSubmission[]) {
    const filename = await saveJson(games);
    setFeedback({
      text: filename
        ? t('settingsContent.gameJsonSaved', { filename })
        : t('settingsContent.gameJsonDownloadStarted'),
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !title.trim() || !processName.trim()) return;

    const steamId = steamAppId.trim() ? Number(steamAppId) : null;
    if (steamId !== null && (!Number.isSafeInteger(steamId) || steamId < 1)) {
      setFeedback({ text: t('settingsContent.gameSteamIdInvalid'), error: true });
      return;
    }

    const game = { title: title.trim(), processNames: [processName.trim()], steamAppId: steamId };
    setBusy(true);
    setFeedback(null);
    try {
      if (isCentral) {
        const form = new FormData();
        form.append('title', game.title);
        form.append('processNames', JSON.stringify(game.processNames));
        if (steamId !== null) form.append('steamAppId', String(steamId));
        await createAuthenticatedApi().post('/api/gamelibrary/submissions', form);
        setFeedback({ text: t('settingsContent.gameSubmittedForReview') });
      } else {
        await download([game]);
      }
      setSelectedId('');
      setTitle('');
      setProcessName('');
      setSteamAppId('');
    } catch (error) {
      const detail = isAxiosError<{ error?: string }>(error) ? error.response?.data?.error : null;
      setFeedback({
        text: isCentral
          ? detail || t('settingsContent.gameSubmissionFailed')
          : t('settingsContent.gameJsonDownloadFailed'),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  async function downloadSavedGames() {
    setBusy(true);
    setFeedback(null);
    try {
      await download(savedGames.map((game) => ({
        title: game.title,
        processNames: [game.processName],
        steamAppId: game.steamAppId ?? null,
      })));
    } catch {
      setFeedback({ text: t('settingsContent.gameJsonDownloadFailed'), error: true });
    } finally {
      setBusy(false);
    }
  }

  function removeSavedGame(process: string) {
    const next = savedGames.filter((game) => game.processName !== process);
    localStorage.setItem(SAVED_GAMES_KEY, JSON.stringify(next));
    setSavedGames(next);
  }

  return (
    <>
      <div className="border-b border-border pb-2">
        <h4 className="text-base font-semibold text-text-primary">{t('settingsContent.processIdentifier')}</h4>
        <p className="text-xs text-text-muted mt-0.5">
          {t(isCentral ? 'settingsContent.processIdentifierDesc' : 'settingsContent.processIdentifierLocalDesc')}
        </p>
      </div>
      <form onSubmit={submit} className="bg-bg-hover/30 p-4 rounded-lg">
        <fieldset disabled={busy} className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="catlab-game-window" className="text-xs font-medium text-text-secondary">
                {t('settingsContent.runningWindows')}
              </label>
              <button
                type="button"
                onClick={() => {
                  setSelectedId('');
                  setLoading(true);
                  setListFailed(false);
                  loadWindows();
                }}
                disabled={loading}
                className="text-xs text-accent hover:text-accent-hover disabled:opacity-50"
              >
                {loading ? t('common.refreshing') : t('common.refresh')}
              </button>
            </div>
            <select
              id="catlab-game-window"
              value={selectedId}
              onChange={(event) => {
                const source = sources.find(({ id }) => id === event.target.value);
                if (source) fillGame(source.id, source.name.trim(), source.processName ?? '');
              }}
              className={inputClass}
            >
              <option value="" disabled>
                {loading ? t('common.refreshing') : t(sources.length > 0
                  ? 'settingsContent.selectWindow'
                  : 'settingsContent.noGameWindows')}
              </option>
              {sources.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
            {listFailed && <p role="alert" className="text-xs text-danger">{t('settingsContent.gameWindowsFailed')}</p>}
          </div>
          <div className="space-y-1">
            <label htmlFor="catlab-game-title" className="text-xs font-medium text-text-secondary">
              {t('settingsContent.gameTitle')}
            </label>
            <input
              id="catlab-game-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('settingsContent.gameTitlePlaceholder')}
              required
              className={inputClass}
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="catlab-game-process" className="text-xs font-medium text-text-secondary">
                {t('settingsContent.processName')}
              </label>
              {activity?.processName && (
                <button
                  type="button"
                  onClick={() => fillGame('', activity.activityText, activity.processName ?? '')}
                  className="text-xs text-accent hover:text-accent-hover"
                >
                  {t('settingsContent.useDetected', { processName: activity.processName })}
                </button>
              )}
            </div>
            <input
              id="catlab-game-process"
              value={processName}
              onChange={(event) => setProcessName(event.target.value)}
              placeholder={t('settingsContent.processNamePlaceholder')}
              required
              className={inputClass}
            />
            {selectedWindow && !selectedWindow.processName && !processName.trim() && (
              <p className="text-xs text-text-muted">{t('settingsContent.gameProcessUnavailable')}</p>
            )}
          </div>
          <div className="space-y-1">
            <label htmlFor="catlab-game-steam-id" className="text-xs font-medium text-text-secondary">
              {t('settingsContent.steamAppId')} <span className="text-text-muted">{t('settingsContent.optional')}</span>
            </label>
            <input
              id="catlab-game-steam-id"
              type="number"
              min={1}
              value={steamAppId}
              onChange={(event) => setSteamAppId(event.target.value)}
              placeholder={t('settingsContent.steamAppIdPlaceholder')}
              className={inputClass}
            />
          </div>
          <button
            type="submit"
            disabled={!title.trim() || !processName.trim()}
            className="px-4 py-2 rounded text-sm bg-accent text-white hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? t('settingsContent.gameSaving') : t(isCentral
              ? 'settingsContent.submitGameToLibrary'
              : 'settingsContent.downloadGameJson')}
          </button>
        </fieldset>
      </form>
      {savedGames.length > 0 && (
        <div className="space-y-2">
          {savedGames.map((game) => (
            <div key={game.processName} className="flex items-center gap-2 bg-bg-hover/20 px-3 py-2 rounded-lg text-sm">
              <span className="text-text-primary truncate flex-1">{game.title}</span>
              <span className="font-mono text-xs text-text-muted">{game.processName}</span>
              <button
                type="button"
                onClick={() => removeSavedGame(game.processName)}
                aria-label={t('common.remove')}
                disabled={busy}
                className="text-text-muted hover:text-danger shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={downloadSavedGames}
            disabled={busy}
            className="w-full py-2 rounded text-sm border border-accent/50 text-accent hover:bg-accent/10"
          >
            {t('settingsContent.exportGameLibraryJson')}
          </button>
        </div>
      )}
      {feedback && (
        <p role={feedback.error ? 'alert' : 'status'} className={`text-sm ${feedback.error ? 'text-danger' : 'text-text-secondary'}`}>
          {feedback.text}
        </p>
      )}
    </>
  );
}
