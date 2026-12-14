import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2, Twitch, Youtube } from 'lucide-react';
import type { Profile, SocialProfileConfig } from '../../types';
import { openExternalUrl } from '../../utils/externalLinks';
import {
  MAX_CUSTOM_PROFILE_CARDS,
  MAX_PROFILE_CARDS,
  MAX_PROFILE_CARD_TEXT,
  MAX_PROFILE_CARD_TITLE,
  isBuiltinProfileCardId,
  newCustomProfileCardId,
  normalizeProfileCards,
  resolveProfileCardLayout,
  type ProfileCardConfig,
} from '../../lib/profileCards';
import { FlipCard, SectionLabel } from './profileTriptychParts';
import { FavoriteRealmPicker, SocialLinksEditor } from './ProfileLinkEditors';
import { normalizedLinksForSave, socialLinksProblem, type SocialProfileLink } from '../../lib/socialLinks';

type FavoriteRealm = NonNullable<SocialProfileConfig['favoriteRealm']>;

/** What a Save from customize mode changes. */
export interface ProfileCardStackSave {
  cards: ProfileCardConfig[];
  links: SocialProfileLink[];
  favoriteRealm: FavoriteRealm | null;
}

/** What the modal provides for the built-in cards. */
export interface ProfileCardSlots {
  bio: ReactNode;
  memberSince: ReactNode | null;
  activity: ReactNode | null;
  notes: ReactNode | null;
}

const BUILTIN_META: Record<string, { title: string; defaultBack: string; emptyHint: string }> = {
  about: { title: 'About', defaultBack: 'Member since dates', emptyHint: 'Your bio.' },
  activity: { title: 'Right now', defaultBack: 'No back', emptyHint: 'Shows the game or song you have on. Hidden when nothing is playing.' },
  socials: { title: 'Socials', defaultBack: "The viewer's private note", emptyHint: 'Your YouTube and Twitch channels. Verified YouTube links get a check mark.' },
  realm: { title: 'Favorite realm', defaultBack: 'No back', emptyHint: 'The realm you want people to see. Hidden when none is picked.' },
};

function SocialLinks({ profile }: { profile: Profile }) {
  const links = profile.socialProfileConfig?.links ?? [];
  if (links.length === 0) return <p className="text-sm text-[#a9b2d8]">No linked channels yet.</p>;
  return (
    <div className="flex flex-col gap-2">
      {links.map((link) => {
        const Icon = link.type === 'youtube' ? Youtube : Twitch;
        return (
          <button
            key={`${link.type}:${link.url}`}
            type="button"
            onClick={() => { void openExternalUrl(link.url); }}
            className="flex min-h-10 items-center gap-2.5 rounded-lg bg-[#0f1226] px-2.5 text-left text-sm text-[#e8ebff] hover:bg-[#1a1f40]"
          >
            <Icon className={`h-4 w-4 shrink-0 ${link.type === 'youtube' ? 'text-[#ff6b6b]' : 'text-[#b08cff]'}`} aria-hidden="true" />
            <span className="truncate">{link.label || (link.type === 'youtube' ? 'YouTube' : 'Twitch')}</span>
          </button>
        );
      })}
    </div>
  );
}

function FavoriteRealmFront({ profile }: { profile: Profile }) {
  const realm = profile.socialProfileConfig?.favoriteRealm;
  if (!realm) return null;
  const initials = realm.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  return (
    <div className="flex items-center gap-3">
      {realm.icon ? (
        <img src={realm.icon} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" />
      ) : (
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#ffb547] text-base font-bold text-[#3d2600]">{initials}</div>
      )}
      <div className="min-w-0">
        <p className="truncate text-base font-semibold text-[#e8ebff]">{realm.name}</p>
        {realm.url && <p className="truncate text-xs text-[#a9b2d8]">{realm.url}</p>}
      </div>
    </div>
  );
}

function OwnerText({ text }: { text: string | null | undefined }) {
  return <p className="whitespace-pre-line text-sm leading-relaxed text-[#cfd5f5]">{text}</p>;
}

/** One card as viewers see it; null when the card has nothing to show. */
function ViewCard({ card, profile, slots }: { card: ProfileCardConfig; profile: Profile; slots: ProfileCardSlots }) {
  const ownerBack = card.backText ? <OwnerText text={card.backText} /> : null;
  const ownerBackTitle = card.backTitle || 'More';

  switch (card.id) {
    case 'about':
      return (
        <FlipCard
          title="About"
          backTitle={ownerBack ? ownerBackTitle : 'Member since'}
          front={slots.bio}
          back={ownerBack ?? slots.memberSince}
          flipLabel="Flip about card"
        />
      );
    case 'activity':
      if (!slots.activity) return null;
      return <FlipCard title="Right now" backTitle={ownerBackTitle} front={slots.activity} back={ownerBack} flipLabel="Flip activity card" />;
    case 'socials':
      return (
        <FlipCard
          title="Socials"
          backTitle={ownerBack ? ownerBackTitle : 'Your note'}
          front={<SocialLinks profile={profile} />}
          back={ownerBack ?? slots.notes}
          flipLabel="Flip socials card"
        />
      );
    case 'realm':
      if (!profile.socialProfileConfig?.favoriteRealm) return null;
      return <FlipCard title="Favorite realm" backTitle={ownerBackTitle} front={<FavoriteRealmFront profile={profile} />} back={ownerBack} flipLabel="Flip realm card" />;
    default:
      return (
        <FlipCard
          title={card.title || 'Note'}
          backTitle={ownerBackTitle}
          front={<OwnerText text={card.text} />}
          back={ownerBack}
          flipLabel={`Flip ${card.title || 'note'} card`}
        />
      );
  }
}

const inputClass = 'w-full rounded-lg border border-[#2b3160] bg-[#0f1226] px-2.5 py-2 text-sm text-[#e8ebff] placeholder:text-[#6f789f] focus:border-[#6c63ff] focus:outline-none';

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#2b3160] bg-[#0f1226] text-[#b9c4ff] hover:text-white disabled:opacity-35"
    >
      {children}
    </button>
  );
}

function EditCard({ card, index, count, onChange, onMove, onRemove, children }: {
  card: ProfileCardConfig;
  index: number;
  count: number;
  onChange: (patch: Partial<ProfileCardConfig>) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  /** The card's own content fields (links, realm). */
  children?: ReactNode;
}) {
  const builtin = isBuiltinProfileCardId(card.id);
  const meta = builtin ? BUILTIN_META[card.id] : null;
  const name = meta?.title ?? (card.title || 'Text card');
  const fieldId = `profile-card-${card.id}`;

  return (
    <div className={`flex flex-col gap-2.5 rounded-xl border bg-[#161a33] p-3 ${card.hidden ? 'border-dashed border-[#3a4170] opacity-70' : 'border-[#2b3160]'}`}>
      <div className="flex items-center gap-1.5">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold text-[#e8ebff]">
          {name}
          {card.hidden && <span className="ml-2 text-xs font-normal text-[#9aa3c7]">Hidden</span>}
        </p>
        <IconButton label={`Move ${name} up`} onClick={() => onMove(-1)} disabled={index === 0}><ArrowUp className="h-4 w-4" aria-hidden="true" /></IconButton>
        <IconButton label={`Move ${name} down`} onClick={() => onMove(1)} disabled={index === count - 1}><ArrowDown className="h-4 w-4" aria-hidden="true" /></IconButton>
        {builtin ? (
          <IconButton label={card.hidden ? `Show ${name}` : `Hide ${name}`} onClick={() => onChange({ hidden: !card.hidden })}>
            {card.hidden ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          </IconButton>
        ) : (
          <IconButton label={`Remove ${name}`} onClick={onRemove}><Trash2 className="h-4 w-4" aria-hidden="true" /></IconButton>
        )}
      </div>

      {meta && <p className="text-xs text-[#9aa3c7]">{meta.emptyHint}</p>}
      {children}

      {!builtin && (
        <>
          <label className="sr-only" htmlFor={`${fieldId}-title`}>Card title</label>
          <input
            id={`${fieldId}-title`}
            className={inputClass}
            value={card.title ?? ''}
            maxLength={MAX_PROFILE_CARD_TITLE}
            placeholder="Card title"
            onChange={(event) => onChange({ title: event.target.value })}
          />
          <label className="sr-only" htmlFor={`${fieldId}-text`}>Card text</label>
          <textarea
            id={`${fieldId}-text`}
            className={`${inputClass} min-h-[72px] resize-y`}
            value={card.text ?? ''}
            maxLength={MAX_PROFILE_CARD_TEXT}
            placeholder="What should this card say?"
            onChange={(event) => onChange({ text: event.target.value })}
          />
        </>
      )}

      <details className="group" open={!!card.backText}>
        <summary className="cursor-pointer select-none text-xs font-semibold text-[#b9c4ff]">
          Back of card{!card.backText && meta ? ` · default: ${meta.defaultBack}` : ''}
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <label className="sr-only" htmlFor={`${fieldId}-back-title`}>Back title</label>
          <input
            id={`${fieldId}-back-title`}
            className={inputClass}
            value={card.backTitle ?? ''}
            maxLength={MAX_PROFILE_CARD_TITLE}
            placeholder="Back title (optional)"
            onChange={(event) => onChange({ backTitle: event.target.value })}
          />
          <label className="sr-only" htmlFor={`${fieldId}-back-text`}>Back text</label>
          <textarea
            id={`${fieldId}-back-text`}
            className={`${inputClass} min-h-[60px] resize-y`}
            value={card.backText ?? ''}
            maxLength={MAX_PROFILE_CARD_TEXT}
            placeholder={meta ? 'Leave empty to keep the default back' : 'Leave empty for no back'}
            onChange={(event) => onChange({ backText: event.target.value })}
          />
        </div>
      </details>
    </div>
  );
}

/**
 * The left screen's cards. The profile owner can switch to customize mode to
 * reorder, hide, add text cards and write their own card backs.
 */
export function ProfileCardStack({ heading, profile, cards, slots, canCustomize, saveBlockedReason, onSave }: {
  heading: string;
  profile: Profile;
  cards: ProfileCardConfig[] | null | undefined;
  slots: ProfileCardSlots;
  canCustomize: boolean;
  /** Why saving can't happen here (e.g. not a Central account); null when it can. */
  saveBlockedReason: string | null;
  onSave: (save: ProfileCardStackSave) => Promise<void>;
}) {
  const [draft, setDraft] = useState<ProfileCardConfig[] | null>(null);
  const [linksDraft, setLinksDraft] = useState<SocialProfileLink[]>([]);
  const [realmDraft, setRealmDraft] = useState<FavoriteRealm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = draft !== null;
  const layout = resolveProfileCardLayout(cards);

  const startEditing = () => {
    setError(null);
    setDraft(layout.map((card) => ({ ...card })));
    setLinksDraft((profile.socialProfileConfig?.links ?? []).map((link) => ({ ...link })));
    setRealmDraft(profile.socialProfileConfig?.favoriteRealm ?? null);
  };

  const update = (index: number, patch: Partial<ProfileCardConfig>) => {
    setDraft((current) => current && current.map((card, i) => (i === index ? { ...card, ...patch } : card)));
  };

  const move = (index: number, delta: -1 | 1) => {
    setDraft((current) => {
      if (!current) return current;
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const customCount = draft?.filter((card) => !isBuiltinProfileCardId(card.id)).length ?? 0;
  const canAdd = !!draft && customCount < MAX_CUSTOM_PROFILE_CARDS && draft.length < MAX_PROFILE_CARDS;

  const save = async () => {
    if (!draft || saveBlockedReason) return;
    const linkProblem = socialLinksProblem(linksDraft);
    if (linkProblem) {
      setError(linkProblem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({ cards: normalizeProfileCards(draft), links: normalizedLinksForSave(linksDraft), favoriteRealm: realmDraft });
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save your cards.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>{editing ? 'Customize cards' : heading}</SectionLabel>
        {canCustomize && !editing && (
          <button
            type="button"
            onClick={startEditing}
            className="h-8 rounded-lg bg-[#20264d] px-3 text-xs font-semibold text-[#dfe4ff] hover:bg-[#2b3160]"
          >
            Customize
          </button>
        )}
      </div>

      {!editing && (
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
          {layout.filter((card) => !card.hidden).map((card) => (
            <ViewCard key={card.id} card={card} profile={profile} slots={slots} />
          ))}
        </div>
      )}

      {editing && draft && (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-1">
            {draft.map((card, index) => (
              <EditCard
                key={card.id}
                card={card}
                index={index}
                count={draft.length}
                onChange={(patch) => update(index, patch)}
                onMove={(delta) => move(index, delta)}
                onRemove={() => setDraft((current) => current && current.filter((_, i) => i !== index))}
              >
                {card.id === 'socials' && (
                  <SocialLinksEditor links={linksDraft} onChange={setLinksDraft} disabled={!!saveBlockedReason} />
                )}
                {card.id === 'realm' && <FavoriteRealmPicker value={realmDraft} onChange={setRealmDraft} />}
              </EditCard>
            ))}
            <button
              type="button"
              onClick={() => setDraft((current) => current && [...current, { id: newCustomProfileCardId(current), title: '', text: '' }])}
              disabled={!canAdd}
              className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-dashed border-[#4a5290] text-sm font-semibold text-[#b9c4ff] hover:bg-[#161a33] disabled:opacity-40"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add text card ({customCount}/{MAX_CUSTOM_PROFILE_CARDS})
            </button>
          </div>
          <div className="flex flex-col gap-2 border-t border-[#20264d] pt-3">
            {(saveBlockedReason || error) && (
              <p className={`text-xs ${error ? 'text-danger' : 'text-[#a9b2d8]'}`} role={error ? 'alert' : undefined}>
                {error ?? saveBlockedReason}
              </p>
            )}
            <p className="text-[11px] text-[#7d86ad]">Empty text cards are dropped when you save.</p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => { setDraft(null); setError(null); }}
                disabled={saving}
                className="h-10 flex-1 rounded-lg border border-[#2b3160] text-sm font-semibold text-[#e8ebff] hover:bg-[#161a33]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => { void save(); }}
                disabled={saving || !!saveBlockedReason}
                className="h-10 flex-1 rounded-lg bg-[var(--tri-accent)] text-sm font-semibold text-[var(--tri-accent-text)] disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save cards'}
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
