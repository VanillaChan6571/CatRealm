import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeftRight, Palette } from 'lucide-react';
import type { Profile } from '../../types';
import { ProfileBadges, type ProfileBadgeShowcase } from './ProfileBadges';
import { getStreakVisual, getNextStreakVisual } from './profileStreak';
import { BadgeShowcaseOverlay } from './BadgeShowcaseOverlay';
import { FlipCard, SectionLabel } from './profileTriptychParts';
import { ProfileCardStack, type ProfileCardStackSave } from './ProfileCardStack';
import type { ProfileCardConfig } from '../../lib/profileCards';
import {
  DEFAULT_PROFILE_SCREEN_COLORS,
  DEFAULT_PROFILE_SCREEN_DIM,
  contrastRatio,
  normalizeProfileScreens,
  type ProfileScreenStyle,
  type ProfileScreensConfig,
} from '../../lib/profileScreens';
import { ProfileScreenStyler } from './ProfileScreenStyler';

/**
 * Cat Lab "three-monitor" layout for the full profile: two angled side
 * screens of flippable cards around a flat centre screen. The modal keeps
 * owning data and actions; this component only arranges the slots it is given.
 */
export interface ProfileTriptychProps {
  profile: Profile;
  inCentralContext: boolean;
  /** The roles slot holds the viewer's private roles, not the realm's. */
  personalRoles: boolean;
  /** The viewer can toggle between the Central and realm profile. */
  canSwitchContext: boolean;
  realmName: string | null;
  /** True while the other context's profile is loading after a switch. */
  busy: boolean;
  onSwitchContext: () => void;
  header: ReactNode;
  actions: ReactNode;
  bio: ReactNode;
  memberSince: ReactNode;
  activity: ReactNode | null;
  notes: ReactNode | null;
  mutualFriends: ReactNode | null;
  mutualServers: ReactNode | null;
  roles: ReactNode;
  nickname: ReactNode | null;
  centerExtra?: ReactNode;
  /** The owner's saved card layout. */
  cards: ProfileCardConfig[] | null | undefined;
  /** Show the Customize button (the viewer owns this profile). */
  canCustomize: boolean;
  saveBlockedReason: string | null;
  onSaveCards: (save: ProfileCardStackSave) => Promise<void>;
  /** The owner's saved screen colors and images. */
  screens: ProfileScreensConfig | null | undefined;
  /** Turns a stored image path into a URL (images live on Central). */
  resolveScreenImage: (path: string) => string | null;
  onUploadScreenImage: (file: File) => Promise<string>;
  onSaveScreens: (screens: ProfileScreensConfig | null) => Promise<void>;
}

const SCREEN_TURN_MS = 220;

// Layout shared by the profile and its loading placeholder, so the screens
// sit in the same place before and after the data arrives.
const STAGE = 'relative flex min-h-screen flex-col justify-center overflow-hidden px-4 pb-24 pt-24 text-[#e8ebff]';
const SCREEN_ROW = 'flex flex-col items-center gap-6 transition-[translate,scale] duration-300 lg:flex-row lg:items-center lg:justify-center lg:gap-0 lg:[perspective:1600px]';
const LEFT_SCREEN = 'order-2 flex w-full max-w-[400px] flex-col items-center lg:order-1 lg:-mr-3 lg:w-[340px] lg:origin-right lg:[transform:rotateY(22deg)] 2xl:w-[400px]';
const CENTER_SCREEN = 'relative z-10 order-1 flex w-full max-w-[560px] flex-col items-center lg:order-2 2xl:max-w-[660px]';
const RIGHT_SCREEN = 'order-3 flex w-full max-w-[400px] flex-col items-center lg:-ml-3 lg:w-[340px] lg:origin-left lg:[transform:rotateY(-22deg)] 2xl:w-[400px]';
const SIDE_SCREEN_SIZE = 'w-full lg:h-[min(600px,calc(100vh-15rem))] 2xl:h-[min(700px,calc(100vh-15rem))]';
const CENTER_SCREEN_SIZE = 'w-full lg:h-[min(680px,calc(100vh-12rem))] 2xl:h-[min(780px,calc(100vh-12rem))]';


function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function Screen({ children, turning, delayMs, floatOffsetS = 0, className = '', bodyClassName = '', look, imageUrl }: {
  children: ReactNode;
  turning: boolean;
  delayMs: number;
  bodyClassName?: string;
  look: ProfileScreenStyle | undefined;
  imageUrl: string | null;
  /** Seconds into the float cycle this screen starts at. */
  floatOffsetS?: number;
  className?: string;
}) {
  return (
    // Gentle bob, offset per screen so they don't move in lockstep.
    <div className="profile-float w-full" style={{ animationDelay: `${-floatOffsetS}s` }}>
      <div
        className={`relative flex min-h-0 flex-col overflow-hidden rounded-2xl border-[10px] shadow-[0_0_0_1px_#2a2f4f,0_30px_60px_rgba(0,0,0,0.55)] ${className}`}
        style={{
          borderColor: look?.frame ?? DEFAULT_PROFILE_SCREEN_COLORS.frame,
          backgroundColor: look?.surface ?? DEFAULT_PROFILE_SCREEN_COLORS.surface,
          transform: turning ? 'rotateY(90deg)' : 'rotateY(0deg)',
          transition: `transform ${SCREEN_TURN_MS}ms ease`,
          transitionDelay: `${delayMs}ms`,
        }}
      >
        {imageUrl && (
          <>
            <img src={imageUrl} alt="" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
            {/* The screen color laid over the image, so text stays readable. */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                backgroundColor: look?.surface ?? DEFAULT_PROFILE_SCREEN_COLORS.surface,
                opacity: (look?.dim ?? DEFAULT_PROFILE_SCREEN_DIM) / 100,
              }}
            />
          </>
        )}
        <div className={`relative flex min-h-0 flex-1 flex-col ${bodyClassName}`}>{children}</div>
      </div>
    </div>
  );
}

function StreakPanel({ days }: { days: number }) {
  const visual = getStreakVisual(days);
  const next = getNextStreakVisual(days);
  const progress = next
    ? Math.min(100, Math.max(0, ((days - visual.minDays) / (next.minDays - visual.minDays)) * 100))
    : 100;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3.5">
        <div className={`h-14 w-14 shrink-0 rounded-full bg-gradient-to-br ${visual.accent}`} aria-hidden="true" />
        <div>
          <p className="text-2xl font-bold leading-none text-[#e8ebff]">{days} {days === 1 ? 'day' : 'days'}</p>
          <p className="mt-1 text-sm text-[#a9b2d8]">{visual.label} tier</p>
        </div>
      </div>
      <div className="h-1.5 rounded-full bg-[#20264d]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)} aria-label="Progress to next streak tier">
        <div className="h-1.5 rounded-full bg-[#e9a6c6]" style={{ width: `${progress}%` }} />
      </div>
      <p className="text-xs text-[#9aa3c7]">
        {next ? `${next.minDays - days} days to ${next.label}` : 'Top tier reached'}
      </p>
    </div>
  );
}

export function ProfileTriptych({
  profile,
  inCentralContext,
  personalRoles,
  canSwitchContext,
  realmName,
  busy,
  onSwitchContext,
  header,
  actions,
  bio,
  memberSince,
  activity,
  notes,
  mutualFriends,
  mutualServers,
  roles,
  nickname,
  centerExtra,
  cards,
  canCustomize,
  saveBlockedReason,
  onSaveCards,
  screens,
  resolveScreenImage,
  onUploadScreenImage,
  onSaveScreens,
}: ProfileTriptychProps) {
  const [turning, setTurning] = useState(false);
  const [tab, setTab] = useState<'friends' | 'servers'>('friends');
  const [selectedBadge, setSelectedBadge] = useState<ProfileBadgeShowcase | null>(null);
  // While styling, the screens show the draft instead of the saved style.
  const [styleDraft, setStyleDraft] = useState<ProfileScreensConfig | null>(null);
  const timers = useRef<number[]>([]);
  const awaitingReload = useRef<'idle' | 'waiting' | 'loading'>('idle');

  useEffect(() => () => { timers.current.forEach((id) => window.clearTimeout(id)); }, []);

  // After a switch, hold the screens edge-on until the new context has loaded.
  useEffect(() => {
    if (awaitingReload.current === 'waiting' && busy) awaitingReload.current = 'loading';
    if (awaitingReload.current === 'loading' && !busy) {
      awaitingReload.current = 'idle';
      setTurning(false);
    }
  }, [busy]);

  const switchContext = () => {
    if (!canSwitchContext || turning) return;
    if (prefersReducedMotion()) {
      onSwitchContext();
      return;
    }
    // Turn every screen edge-on, swap the context while it's hidden, turn back.
    setTurning(true);
    timers.current.push(window.setTimeout(() => {
      awaitingReload.current = 'waiting';
      onSwitchContext();
      // Fallback in case the reload never reports busy (or fails).
      timers.current.push(window.setTimeout(() => {
        awaitingReload.current = 'idle';
        setTurning(false);
      }, 4000));
    }, SCREEN_TURN_MS + 120));
  };

  const realmLabel = realmName || 'Realm';
  const rolesTitle = personalRoles ? 'Personal roles' : `${realmLabel} roles`;
  const rolesBackTitle = personalRoles ? `${realmLabel} roles` : 'Personal roles';
  const streakDays = profile.accountType === 'central' && typeof profile.streakDays === 'number' ? profile.streakDays : null;
  const tabClass = (active: boolean) => `h-9 flex-1 rounded-lg text-sm font-semibold transition-colors ${active ? 'bg-[var(--tri-accent)] text-[var(--tri-accent-text)]' : 'text-[#9aa3c7] hover:text-white'}`;
  const look = styleDraft ?? screens ?? {};
  const accent = look.accent ?? DEFAULT_PROFILE_SCREEN_COLORS.accent;
  const themeVars = {
    '--tri-accent': accent,
    // Light accents get dark text on buttons so the label stays readable.
    '--tri-accent-text': contrastRatio(accent, '#ffffff') >= 4.5 ? '#ffffff' : '#0b0d1c',
  } as CSSProperties;
  const imageFor = (screen: ProfileScreenStyle | undefined) => (screen?.image ? resolveScreenImage(screen.image) : null);
  const saveScreens = async () => {
    await onSaveScreens(normalizeProfileScreens(styleDraft));
    setStyleDraft(null);
  };

  return (
    <div className={STAGE} style={themeVars}>
      <div className={`${SCREEN_ROW} ${styleDraft ? 'lg:-translate-x-[180px] lg:scale-[0.8]' : ''}`}>
        {/* Left screen: flippable cards */}
        <div className={LEFT_SCREEN}>
          <Screen turning={turning} delayMs={0} look={look.left} imageUrl={imageFor(look.left)} bodyClassName="gap-3 p-4" className={SIDE_SCREEN_SIZE}>
            <ProfileCardStack
              heading={inCentralContext ? 'Cards' : `${realmLabel} cards`}
              profile={profile}
              cards={cards}
              slots={{ bio, memberSince, activity, notes }}
              canCustomize={canCustomize}
              saveBlockedReason={saveBlockedReason}
              onSave={onSaveCards}
            />
          </Screen>
        </div>

        {/* Centre screen: identity, actions, mutuals */}
        <div className={CENTER_SCREEN}>
          <Screen turning={turning} delayMs={60} floatOffsetS={2.3} look={look.center} imageUrl={imageFor(look.center)} className={CENTER_SCREEN_SIZE}>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
              {header}
              {actions}
              {(mutualFriends || mutualServers) && (
                <>
                  <div className="flex gap-1 rounded-xl bg-[#161a33] p-1" role="tablist" aria-label="Mutuals">
                    <button type="button" role="tab" aria-selected={tab === 'friends'} className={tabClass(tab === 'friends')} onClick={() => setTab('friends')}>Mutual friends</button>
                    <button type="button" role="tab" aria-selected={tab === 'servers'} className={tabClass(tab === 'servers')} onClick={() => setTab('servers')}>Servers</button>
                  </div>
                  <div role="tabpanel">
                    {tab === 'servers'
                      ? (mutualServers ?? <p className="text-sm text-[#a9b2d8]">No shared realms to show.</p>)
                      : (mutualFriends ?? <p className="text-sm text-[#a9b2d8]">Mutual friends are available for Central profiles.</p>)}
                  </div>
                </>
              )}
              {centerExtra}
            </div>
          </Screen>
        </div>

        {/* Right screen: badges, roles, streak */}
        <div className={RIGHT_SCREEN}>
          <Screen turning={turning} delayMs={120} floatOffsetS={4.6} look={look.right} imageUrl={imageFor(look.right)} className={SIDE_SCREEN_SIZE}>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <div className="flex flex-col gap-2.5 border-b-8 border-[#05060b] p-4">
                <SectionLabel>Badges</SectionLabel>
                <ProfileBadges profile={profile} onBadgeImageClick={setSelectedBadge} />
                <p className="text-xs text-[#a9b2d8]">Tap a badge to see it up close.</p>
              </div>
              <div className="border-b-8 border-[#05060b] p-3">
                <FlipCard
                  title={rolesTitle}
                  backTitle={rolesBackTitle}
                  front={(
                    <div className="flex flex-col gap-3">
                      {roles}
                      {nickname}
                    </div>
                  )}
                  onFlip={canSwitchContext ? switchContext : undefined}
                  flipLabel={`Show ${rolesBackTitle.toLowerCase()}`}
                />
              </div>
              {streakDays !== null && (
                <div className="flex flex-col gap-3 p-4">
                  <SectionLabel>Online streak</SectionLabel>
                  <StreakPanel days={streakDays} />
                </div>
              )}
            </div>
          </Screen>
        </div>
      </div>

      {canCustomize && !styleDraft && (
        <button
          type="button"
          onClick={() => setStyleDraft({ ...(screens ?? {}) })}
          className="fixed right-5 top-4 z-30 flex h-11 items-center gap-2 rounded-full border border-[#2b3160] bg-[#11142a]/90 px-4 text-sm font-semibold text-[#e8ebff] backdrop-blur hover:bg-[#1a1f40]"
        >
          <Palette className="h-4 w-4" aria-hidden="true" />
          Style screens
        </button>
      )}
      {styleDraft && (
        <ProfileScreenStyler
          draft={styleDraft}
          onChange={setStyleDraft}
          resolveImage={resolveScreenImage}
          onUploadImage={onUploadScreenImage}
          saveBlockedReason={saveBlockedReason}
          onSave={saveScreens}
          onCancel={() => setStyleDraft(null)}
        />
      )}

      {selectedBadge && (
        <BadgeShowcaseOverlay key={selectedBadge.label} showcase={selectedBadge} onClosed={() => setSelectedBadge(null)} />
      )}

      {canSwitchContext && (
        <div className="fixed inset-x-0 bottom-5 z-20 flex justify-center">
          <button
            type="button"
            onClick={switchContext}
            disabled={turning}
            className="flex h-11 items-center gap-3 rounded-full border border-[#2b3160] bg-[#11142a] pl-5 pr-1.5 text-[15px] text-[#e8ebff] disabled:opacity-70"
          >
            {inCentralContext ? 'Viewing Central Profile' : `Viewing ${realmLabel} Profile`}
            <span className="flex h-8 items-center gap-1.5 rounded-full bg-[var(--tri-accent)] px-3 text-[13px] font-semibold text-[var(--tri-accent-text)]">
              <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
              {inCentralContext ? 'Realm' : 'Central'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Three empty screens shown while a profile loads, so nothing pops in. */
export function ProfileTriptychSkeleton() {
  const pulse = <div className="m-4 h-24 animate-pulse rounded-xl bg-[#161a33]" aria-hidden="true" />;
  return (
    <div className={STAGE} role="status" aria-label="Loading profile">
      <div className={SCREEN_ROW}>
        <div className={LEFT_SCREEN}>
          <Screen turning={false} delayMs={0} look={undefined} imageUrl={null} className={SIDE_SCREEN_SIZE}>{pulse}</Screen>
        </div>
        <div className={CENTER_SCREEN}>
          <Screen turning={false} delayMs={0} floatOffsetS={2.3} look={undefined} imageUrl={null} className={CENTER_SCREEN_SIZE}>
            <div className="m-4 h-40 animate-pulse rounded-xl bg-[#161a33]" aria-hidden="true" />
          </Screen>
        </div>
        <div className={RIGHT_SCREEN}>
          <Screen turning={false} delayMs={0} floatOffsetS={4.6} look={undefined} imageUrl={null} className={SIDE_SCREEN_SIZE}>{pulse}</Screen>
        </div>
      </div>
    </div>
  );
}
