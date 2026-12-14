import type { ChibiPose } from './guideAssets';

export type TourStep = {
  // A [data-tour] anchor; steps whose anchor isn't on screen are skipped.
  target?: string;
  title: string;
  body: string;
  // Run when the step is entered: click an anchor for the user, or close
  // whatever modal is open.
  onEnter?: { click: string } | 'closeModal';
  // The user has to do this themselves; Next is replaced by a hint.
  waitFor?: 'settingsOpen';
  // Leave the page usable (no dimming or click blocking) so they can act on it.
  interactive?: boolean;
  // A secondary button that moves on without doing the thing.
  laterLabel?: string;
  // The guide's pose while she says this step (default: presenting).
  pose?: ChibiPose;
  // Only in this layout: Central accounts get the home layout (server bar,
  // Home, Discover), local accounts their realm's own sidebar. Steps for the
  // other layout are skipped without waiting for their anchor.
  layout?: 'central' | 'local';
};

const settingsTab = (id: string, title: string, body: string, pose: ChibiPose = 'present'): TourStep => ({
  target: `settings-tab-${id}`,
  onEnter: { click: `settings-tab-${id}` },
  title,
  body,
  pose,
});

export const TOUR_STEPS: TourStep[] = [
  { onEnter: { click: 'home' }, title: 'Welcome to CatRealm', body: "Hi there, I'm Mewna Realmi! Just Mewna works too~ Every realm is a star I watch over, and a new light just arrived: you! Let me show you around. You can skip whenever you like.", pose: 'cheer' },
  { layout: 'central', target: 'home', title: 'Home', body: 'This is Home, where your friends, direct messages and group chats gather. Click it to come back here from any realm.', pose: 'point' },
  { layout: 'central', target: 'home-nav', title: 'Friends and notes', body: 'Your notifications and friends list live here, along with adding friends and your own personal notes.', pose: 'present' },
  { layout: 'central', target: 'discover', onEnter: { click: 'discover' }, title: 'Discover servers', body: 'My favourite place! Every public realm shines here. Browse around and join any star that looks fun.', pose: 'cheer' },
  { layout: 'central', target: 'chats', title: 'Your conversations', body: 'Hop between your direct chats and your group chats here.', pose: 'point' },
  { layout: 'central', target: 'add-server', title: 'Join a server', body: 'Got an invite? Join a realm here, or connect to a server by its address. Wanderers are always welcome~', pose: 'fingerguns' },
  { layout: 'central', target: 'voice-controls', title: 'Mic, sound, privacy and changelog', body: "Mute or deafen yourself, peek at your privacy dashboard, and see what's new. Hmm, I always read the changelog first!", pose: 'thinking' },
  { layout: 'central', target: 'profile', title: 'Your profile', body: "That's you! Your name and status. Click it any time to edit your profile.", pose: 'present' },
  // Local-account layout: the realm's own sidebar and member list.
  { layout: 'local', target: 'realm-channels', title: 'Channels', body: "This realm's channels. Text channels to chat in, voice channels to hop into and talk. Click one to step inside~", pose: 'point' },
  { layout: 'local', target: 'realm-members', title: "Who's here", body: 'Everyone in this realm, and who is shining online right now.', pose: 'present' },
  { layout: 'local', target: 'realm-profile', onEnter: 'closeModal', waitFor: 'settingsOpen', title: 'Your profile and settings', body: 'That little star is you! Click your name to open your profile and settings.', pose: 'point' },
  { layout: 'central', target: 'settings', onEnter: 'closeModal', waitFor: 'settingsOpen', title: 'Open Settings', body: 'Now click the settings cog for me~', pose: 'point' },
  settingsTab('profile', 'Main Profile', 'How you shine across CatRealm: your picture, banner, display name, bio and status.'),
  { target: 'profile-avatar', interactive: true, laterLabel: 'Will do later', title: 'Add a profile picture', body: 'Click your avatar to upload a picture, so everyone can see your light!', pose: 'fingerguns' },
  { target: 'profile-banner', interactive: true, laterLabel: 'Will do later', title: 'Add a banner', body: 'And a banner for the top of your profile card. Make it yours~', pose: 'point' },
  settingsTab('server-profiles', 'Server Profiles', 'Want to look different in some realms? Set a picture or banner per server. Your main profile fills in everywhere else.'),
  settingsTab('account-security', 'Account Security', 'Your signed-in devices, passkeys and security keys. I keep my stars safe, and this keeps you safe.', 'thinking'),
  settingsTab('voice', 'Voice', 'Your microphone and speakers, plus voice activity or push to talk.'),
  settingsTab('notifications', 'Notifications', 'Mobile push notifications, and the sounds for messages, calls and voice.'),
  settingsTab('appearance', 'Appearance', 'Themes, custom themes, and how lively the animations are. Pick whatever feels like home!', 'cheer'),
  settingsTab('emotes-settings', 'Emotes', 'How big emotes appear, plus your very own personal emotes.'),
  settingsTab('windows', 'Desktop', 'Open on startup, minimise to the tray, and open links inside CatRealm.'),
  settingsTab('updates', 'Updates', 'Check for updates and choose your update channel.'),
  settingsTab('time-format', 'Time Format', 'A 12 or 24 hour clock, whichever you like.'),
  settingsTab('language', 'Language', 'The language CatRealm speaks on this device.'),
  settingsTab('streamer-mode', 'Streamer Mode', 'Streaming? This hides your personal information and mutes sounds while you stream or record. Smart, right~?', 'smug'),
  settingsTab('content-social', 'Content & Social', 'NSFW filters and the link domains you trust.', 'thinking'),
  settingsTab('cat-lab', 'Cat Lab', 'Experimental features! Fun to play with, but use them at your own risk, hehe.', 'smug'),
  { onEnter: 'closeModal', title: "You're all set", body: "That's everything! You can replay this tour from Settings any time. Now go shine, little star~", pose: 'peek' },
];
