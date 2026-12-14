import { useState } from 'react';
import { FolderOpen, PanelBottom } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { MewnaSays } from '../onboarding/MewnaSays';
import { usePinnedStore, pinKey } from '../../stores/pinnedStore';
import { useSidebarLayoutStore } from '../../stores/sidebarLayoutStore';

function PinToggle({ icon: Icon, label, hint, checked, onChange }: {
  icon: typeof PanelBottom;
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border bg-bg-input/40 px-3.5 py-3 hover:bg-bg-hover/40">
      <Icon className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-text-primary">{label}</span>
        <span className="block text-xs text-text-muted">{hint}</span>
      </span>
      <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} className="sr-only" aria-label={label} />
      <span className={`relative h-6 w-12 shrink-0 rounded-full transition-colors ${checked ? 'bg-accent' : 'bg-bg-hover'}`} aria-hidden="true">
        <span className={`absolute top-1 h-4 w-4 rounded-full bg-white transition-all ${checked ? 'left-7' : 'left-1'}`} />
      </span>
    </label>
  );
}

/**
 * Mewna asks how to pin a channel: to the taskbar, to its category (it stays
 * visible when the category is folded), both, or neither.
 */
export function ChannelPinOptionsModal() {
  const target = useSidebarLayoutStore((s) => s.pinOptions);
  const close = useSidebarLayoutStore((s) => s.closePinOptions);
  const setCategoryPinned = useSidebarLayoutStore((s) => s.setCategoryPinned);
  const categoryPins = useSidebarLayoutStore((s) => s.categoryPins);
  const pinnedItems = usePinnedStore((s) => s.pinnedItems);
  const addPin = usePinnedStore((s) => s.addPin);
  const removePin = usePinnedStore((s) => s.removePin);

  const taskbarKey = target ? pinKey(target.taskbarItem) : '';
  const onTaskbar = !!target && pinnedItems.some((item) => pinKey(item) === taskbarKey);
  const onCategory = !!target && !!categoryPins[`${target.serverUrl}|${target.channelId}`];

  // The toggles start from the channel's current pins each time Mewna asks.
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const [taskbar, setTaskbar] = useState(false);
  const [category, setCategory] = useState(false);
  const askingKey = target ? `${target.serverUrl}|${target.channelId}` : null;
  if (askingKey !== askedFor) {
    setAskedFor(askingKey);
    setTaskbar(onTaskbar);
    setCategory(onCategory);
  }

  if (!target) return null;
  const name = target.channelName.startsWith('#') ? target.channelName : `#${target.channelName}`;
  const changed = taskbar !== onTaskbar || category !== onCategory;

  const save = () => {
    if (taskbar !== onTaskbar) {
      if (taskbar) addPin(target.taskbarItem);
      else removePin(taskbarKey);
    }
    if (category !== onCategory) setCategoryPinned(target.serverUrl, target.channelId, category);
    close();
  };

  const line = onTaskbar || onCategory
    ? `${name} is already pinned. Want to change where it stays~?`
    : `Where should I pin ${name}? Pick one, or both~`;

  return (
    <Modal open onClose={close} title="Pin channel" className="max-w-md">
      <div className="space-y-4">
        <MewnaSays pose="point" line={line} lineKey={askingKey ?? ''} />
        <div className="space-y-2">
          <PinToggle
            icon={PanelBottom}
            label="Pin to taskbar"
            hint="A quick button on your taskbar, from any realm."
            checked={taskbar}
            onChange={setTaskbar}
          />
          <PinToggle
            icon={FolderOpen}
            label="Pin to category"
            hint="Stays visible when its category is folded."
            checked={category}
            onChange={setCategory}
          />
        </div>
        <p className="text-xs text-text-muted">Tip: Shift-click the pin icon to pin to the taskbar straight away.</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" type="button" onClick={close}>Cancel</Button>
          <Button type="button" onClick={save} disabled={!changed}>Save</Button>
        </div>
      </div>
    </Modal>
  );
}
