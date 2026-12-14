import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProcessIdentifier } from '../ProcessIdentifier';

const mocks = vi.hoisted(() => ({
  accountType: 'central' as 'central' | 'local',
  post: vi.fn(),
  getDesktopSources: vi.fn(),
  saveGameProcessJson: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key.replace('settingsContent.', '') }),
}));

vi.mock('../../../../stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { accountType: string } }) => unknown) =>
    selector({ user: { accountType: mocks.accountType } }),
}));

vi.mock('../../../../lib/authApi', () => ({
  createAuthenticatedApi: () => ({ post: mocks.post }),
}));

async function selectWindow(id: string) {
  await screen.findByRole('option', { name: 'Balatro' });
  fireEvent.change(screen.getByLabelText('runningWindows'), { target: { value: id } });
}

describe('Process Identifier', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountType = 'central';
    mocks.post.mockResolvedValue({});
    mocks.saveGameProcessJson.mockResolvedValue('catrealm-game-processes.json');
    mocks.getDesktopSources.mockResolvedValue([
      { id: 'window:1:0', name: 'Balatro', processName: 'Balatro.exe' },
      { id: 'window:2:0', name: 'Buckshot Roulette', processName: 'Buckshot Roulette.exe' },
      { id: 'window:3:0', name: 'Same title', processName: 'First.exe' },
      { id: 'window:4:0', name: 'Same title', processName: 'Second.exe' },
      { id: 'window:5:0', name: 'Closed window', processName: null },
    ]);
    vi.stubGlobal('electron', {
      getDesktopSources: mocks.getDesktopSources,
      saveGameProcessJson: mocks.saveGameProcessJson,
    });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('prefills the title and executable and queues the game through Central', async () => {
    render(<ProcessIdentifier activity={null} />);
    await selectWindow('window:1:0');
    expect(mocks.getDesktopSources).toHaveBeenCalledWith(expect.objectContaining({ includeProcessNames: true }));
    expect(screen.getByLabelText('gameTitle')).toHaveValue('Balatro');
    expect(screen.getByLabelText('processName')).toHaveValue('Balatro.exe');
    fireEvent.click(screen.getByRole('button', { name: 'submitGameToLibrary' }));

    expect(await screen.findByRole('status')).toHaveTextContent('gameSubmittedForReview');
    expect(mocks.post).toHaveBeenCalledTimes(1);
    const [route, form] = mocks.post.mock.calls[0];
    expect(route).toBe('/api/gamelibrary/submissions');
    expect(form.get('title')).toBe('Balatro');
    expect(form.get('processNames')).toBe('["Balatro.exe"]');
    expect(form.has('steamAppId')).toBe(false);
    expect(mocks.saveGameProcessJson).not.toHaveBeenCalled();
  });

  it('writes the game directly as JSON for a local account', async () => {
    mocks.accountType = 'local';
    render(<ProcessIdentifier activity={null} />);
    await selectWindow('window:2:0');
    fireEvent.change(screen.getByLabelText(/steamAppId/), { target: { value: '2835570' } });
    fireEvent.click(screen.getByRole('button', { name: 'downloadGameJson' }));

    expect(await screen.findByRole('status')).toHaveTextContent('gameJsonSaved');
    expect(mocks.saveGameProcessJson).toHaveBeenCalledWith([
      { title: 'Buckshot Roulette', processNames: ['Buckshot Roulette.exe'], steamAppId: 2835570 },
    ]);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('matches by window ID and clears the previous executable when resolution fails', async () => {
    render(<ProcessIdentifier activity={null} />);
    await selectWindow('window:4:0');
    expect(screen.getByLabelText('processName')).toHaveValue('Second.exe');

    await selectWindow('window:5:0');
    expect(screen.getByLabelText('gameTitle')).toHaveValue('Closed window');
    expect(screen.getByLabelText('processName')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'submitGameToLibrary' })).toBeDisabled();
  });

  it('keeps the form for a retry if Central rejects the submission', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline'));
    render(<ProcessIdentifier activity={null} />);
    await selectWindow('window:1:0');
    fireEvent.click(screen.getByRole('button', { name: 'submitGameToLibrary' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('gameSubmissionFailed');
    expect(screen.getByLabelText('processName')).toHaveValue('Balatro.exe');
    expect(screen.getByRole('button', { name: 'submitGameToLibrary' })).toBeEnabled();
  });

  it('still exports games from the previous local list', async () => {
    mocks.accountType = 'local';
    localStorage.setItem('catrealm:process-identifier', JSON.stringify([
      { title: 'Earlier game', processName: 'Earlier.exe', steamAppId: null },
    ]));
    render(<ProcessIdentifier activity={null} />);
    await screen.findByRole('option', { name: 'Balatro' });
    fireEvent.click(screen.getByRole('button', { name: 'exportGameLibraryJson' }));

    expect(await screen.findByRole('status')).toHaveTextContent('gameJsonSaved');
    expect(mocks.saveGameProcessJson).toHaveBeenCalledWith([
      { title: 'Earlier game', processNames: ['Earlier.exe'], steamAppId: null },
    ]);
  });
});
