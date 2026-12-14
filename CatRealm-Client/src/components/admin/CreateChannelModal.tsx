import { useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft, Check, CircleDot, Clapperboard, FolderOpen, Hash, Image as ImageIcon, Megaphone, MessageSquare, SquareKanban, Volume2,
} from 'lucide-react';
import { useChannelStore } from '../../stores/channelStore';
import { useUIStore } from '../../stores/uiStore';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { type ChibiPose } from '../onboarding/guideAssets';
import { MewnaSays } from '../onboarding/MewnaSays';
import { channelNamePreview } from '../../lib/channelNames';

type Step = 'type' | 'name' | 'category' | 'confirm';

type ChannelTypeOption = {
  id: string;
  label: string;
  blurb: string;
  Icon: ComponentType<{ className?: string }>;
};

/**
 * Create Channel as a short wizard with Mewna: pick a type, name it, pick a
 * category (skipped when opened from a category's menu), then confirm.
 */
export function CreateChannelModal() {
  const { t } = useTranslation();
  const activeModal = useUIStore((s) => s.activeModal);
  const modalData = useUIStore((s) => s.modalData) as { categoryId?: string | null } | null;
  const closeModal = useUIStore((s) => s.closeModal);
  const createChannel = useChannelStore((s) => s.createChannel);
  const categories = useChannelStore((s) => s.categories);

  const [step, setStep] = useState<Step>('type');
  const [type, setType] = useState('basic');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [keepCapsAndSpaces, setKeepCapsAndSpaces] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  // Opened from a category's menu: that category is the answer, so skip asking.
  const [categoryChosen, setCategoryChosen] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Start fresh on every open. Starts "closed": the modal is lazy-mounted on its first open.
  const open = activeModal === 'createChannel';
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      const presetCategory = modalData && 'categoryId' in modalData ? modalData.categoryId ?? null : undefined;
      setStep('type');
      setType('basic');
      setName('');
      setDescription('');
      setKeepCapsAndSpaces(false);
      setCategoryId(presetCategory ?? null);
      setCategoryChosen(presetCategory !== undefined);
      setError('');
    }
  }

  const types: ChannelTypeOption[] = [
    { id: 'basic', label: 'Text', blurb: 'Chat with messages, images and files.', Icon: Hash },
    { id: 'voice', label: t('channels.voice'), blurb: 'Hop in to talk, stream and share your screen.', Icon: Volume2 },
    { id: 'media', label: 'Media', blurb: 'Only pictures and videos, like a gallery.', Icon: ImageIcon },
    { id: 'announcement', label: 'Announcement', blurb: 'News and updates for everyone to read.', Icon: Megaphone },
    { id: 'forum', label: 'Forum', blurb: 'Topics that each get their own thread.', Icon: MessageSquare },
    { id: 'tracker', label: 'Tracker', blurb: 'Report and follow issues and bugs.', Icon: CircleDot },
    { id: 'board', label: 'Board', blurb: 'Lists and cards for planning things.', Icon: SquareKanban },
    { id: 'theater', label: t('channels.theater'), blurb: 'Watch videos together in sync.', Icon: Clapperboard },
  ];
  const chosenType = types.find((option) => option.id === type) ?? types[0];
  const finalName = channelNamePreview(name, keepCapsAndSpaces);
  const categoryName = categoryId ? categories.find((cat) => cat.id === categoryId)?.name ?? 'that category' : 'Uncategorized';
  const steps: Step[] = categoryChosen ? ['type', 'name', 'confirm'] : ['type', 'name', 'category', 'confirm'];
  const stepIndex = steps.indexOf(step);
  const back = () => { setError(''); setStep(steps[Math.max(0, stepIndex - 1)]); };
  const forward = () => setStep(steps[Math.min(steps.length - 1, stepIndex + 1)]);

  const create = async () => {
    if (!name.trim()) return;
    setLoading(true);
    setError('');
    try {
      await createChannel(name.trim(), description.trim(), type, categoryId, keepCapsAndSpaces);
      closeModal();
    } catch {
      setError('Hmm, that didn\'t work. Want to try again?');
    } finally {
      setLoading(false);
    }
  };

  const mewna: Record<Step, { pose: ChibiPose; line: string }> = {
    type: { pose: 'thinking', line: 'A new star for this realm? What kind of channel should we make~?' },
    name: { pose: 'present', line: `Ooh, a ${chosenType.label.toLowerCase()} channel! What should we call it?` },
    category: { pose: 'point', line: 'Which category should it live in?' },
    confirm: { pose: 'cheer', line: error || `All set! Shall I make ${finalName || 'it'} in ${categoryName}?` },
  };

  return (
    <Modal open={open} onClose={closeModal} title="Create Channel" className="max-w-xl">
      <div className="space-y-4">
        <MewnaSays pose={error ? 'thinking' : mewna[step].pose} line={mewna[step].line} lineKey={`${step}:${error}`} />

        <div className="flex gap-1.5" aria-hidden="true">
          {steps.map((s, i) => (
            <span key={s} className={`h-1 flex-1 rounded-full ${i <= stepIndex ? 'bg-accent' : 'bg-bg-hover'}`} />
          ))}
        </div>

        {step === 'type' && (
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Channel type">
            {types.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={type === option.id}
                onClick={() => { setType(option.id); forward(); }}
                className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors hover:border-accent/60 hover:bg-bg-hover/50 ${
                  type === option.id ? 'border-accent/60 bg-accent/10' : 'border-border bg-bg-input/40'
                }`}
              >
                <option.Icon className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-text-primary">{option.label}</span>
                  <span className="block text-xs text-text-muted">{option.blurb}</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {step === 'name' && (
          <form
            className="space-y-3"
            onSubmit={(event) => { event.preventDefault(); if (name.trim()) forward(); }}
          >
            <div className="flex flex-col gap-1">
              <label htmlFor="create-channel-name" className="text-xs font-semibold uppercase text-text-secondary">Channel name</label>
              <input
                id="create-channel-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={keepCapsAndSpaces ? 'General Cat Chat' : 'general-cat-chat'}
                maxLength={100}
                autoFocus
                className="w-full rounded-md border border-border bg-bg-input px-3 py-2 text-sm text-text-primary focus:border-accent focus:outline-none"
              />
              <p className="text-xs text-text-muted" aria-live="polite">
                {finalName ? <>It will show as <span className="font-semibold text-text-primary">{finalName}</span></> : 'Type a name to see how it will look.'}
              </p>
            </div>
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg bg-bg-hover/30 px-3 py-2.5">
              <span>
                <span className="block text-sm font-medium text-text-primary">Keep caps & spaces</span>
                <span className="block text-xs text-text-muted">Off: lowercase with dashes, like general-cat-chat.</span>
              </span>
              <input
                type="checkbox"
                checked={keepCapsAndSpaces}
                onChange={(event) => setKeepCapsAndSpaces(event.target.checked)}
                className="sr-only"
              />
              <span className={`relative h-6 w-12 shrink-0 rounded-full transition-colors ${keepCapsAndSpaces ? 'bg-accent' : 'bg-bg-hover'}`} aria-hidden="true">
                <span className={`absolute top-1 h-4 w-4 rounded-full bg-white transition-all ${keepCapsAndSpaces ? 'left-7' : 'left-1'}`} />
              </span>
            </label>
            <div className="flex flex-col gap-1">
              <label htmlFor="create-channel-description" className="text-xs font-semibold uppercase text-text-secondary">Description (optional)</label>
              <input
                id="create-channel-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What's this channel about?"
                className="w-full rounded-md border border-border bg-bg-input px-3 py-2 text-sm text-text-primary focus:border-accent focus:outline-none"
              />
            </div>
            <div className="flex justify-between gap-2">
              <Button variant="ghost" type="button" onClick={back}><ArrowLeft className="mr-1 inline h-4 w-4" />Back</Button>
              <Button type="submit" disabled={!name.trim()}>Next</Button>
            </div>
          </form>
        )}

        {step === 'category' && (
          <div className="space-y-3">
            <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1" role="radiogroup" aria-label="Category">
              {[{ id: null as string | null, name: 'Uncategorized' }, ...categories.map((cat) => ({ id: cat.id as string | null, name: cat.name }))].map((cat) => (
                <button
                  key={cat.id ?? 'none'}
                  type="button"
                  role="radio"
                  aria-checked={categoryId === cat.id}
                  onClick={() => { setCategoryId(cat.id); forward(); }}
                  className={`flex w-full items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:border-accent/60 hover:bg-bg-hover/50 ${
                    categoryId === cat.id ? 'border-accent/60 bg-accent/10 text-text-primary' : 'border-border bg-bg-input/40 text-text-secondary'
                  }`}
                >
                  <FolderOpen className="h-4 w-4 shrink-0 text-accent" />
                  <span className="truncate">{cat.name}</span>
                </button>
              ))}
            </div>
            <Button variant="ghost" type="button" onClick={back}><ArrowLeft className="mr-1 inline h-4 w-4" />Back</Button>
          </div>
        )}

        {step === 'confirm' && (
          <div className="space-y-3">
            <dl className="divide-y divide-border rounded-lg border border-border bg-bg-input/40 text-sm">
              <div className="flex items-center justify-between gap-3 px-3 py-2">
                <dt className="text-text-muted">Type</dt>
                <dd className="flex items-center gap-1.5 text-text-primary"><chosenType.Icon className="h-4 w-4 text-accent" />{chosenType.label}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2">
                <dt className="text-text-muted">Name</dt>
                <dd className="truncate font-semibold text-text-primary">{finalName}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2">
                <dt className="text-text-muted">Category</dt>
                <dd className="truncate text-text-primary">{categoryName}</dd>
              </div>
              {description.trim() && (
                <div className="flex items-center justify-between gap-3 px-3 py-2">
                  <dt className="text-text-muted">Description</dt>
                  <dd className="truncate text-text-primary">{description.trim()}</dd>
                </div>
              )}
            </dl>
            <div className="flex justify-between gap-2">
              <Button variant="ghost" type="button" onClick={back} disabled={loading}><ArrowLeft className="mr-1 inline h-4 w-4" />Back</Button>
              <Button type="button" onClick={() => { void create(); }} disabled={loading || !name.trim()} autoFocus>
                <Check className="mr-1 inline h-4 w-4" />{loading ? 'Creating…' : 'Create channel'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
