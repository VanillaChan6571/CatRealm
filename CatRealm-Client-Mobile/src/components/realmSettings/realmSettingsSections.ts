/**
 * The Realm settings tabs, mirroring the desktop admin ServerSettingsModal.
 * Each tab is shown only when the signed-in Realm user could load it; the
 * Realm still enforces every permission on its own endpoints.
 */

import {
  Bot,
  Clapperboard,
  Download,
  Gavel,
  Home,
  Link as LinkIcon,
  ScrollText,
  Shield,
  ShieldCheck,
  SmilePlus,
  Sparkles,
  Users,
  Webhook,
} from 'lucide-react-native';
import { hasPermissionKey } from '@/utils/permissions';

export type RealmSettingsSection =
  | 'accountClaim'
  | 'overview'
  | 'roles'
  | 'members'
  | 'moderation'
  | 'auditLog'
  | 'invites'
  | 'expressions'
  | 'webhooks'
  | 'bots'
  | 'theaterYoutubeCookies'
  | 'welcome'
  | 'template';

export interface RealmSettingsNavItem {
  id: RealmSettingsSection;
  label: string;
  description: string;
  Icon: typeof Shield;
}

/** The fields of the Realm's `/api/auth/me` user that decide which tabs show. */
export interface RealmSettingsUser {
  role?: string;
  isOwner?: boolean;
  permissions?: number;
  permissionKeys?: string[];
  viewAsRole?: unknown;
}

/** In desktop order. */
const ALL_ITEMS: readonly RealmSettingsNavItem[] = [
  { id: 'accountClaim', label: 'Account Claim', Icon: ShieldCheck,
    description: 'Connect a local Realm identity to Central and set up a Realm-local sign-in method.' },
  { id: 'overview', label: 'Overview', Icon: Home,
    description: 'The Realm name, icon, banner and general settings.' },
  { id: 'roles', label: 'Roles', Icon: Shield,
    description: 'Create, order and edit roles, their colors, icons and permissions.' },
  { id: 'members', label: 'Members', Icon: Users,
    description: 'Assign roles to members, and kick or ban them.' },
  { id: 'moderation', label: 'Moderation', Icon: Gavel,
    description: 'Review member reports and set moderation rules.' },
  { id: 'auditLog', label: 'Audit Log', Icon: ScrollText,
    description: 'See who changed what in this Realm, and how long the log is kept.' },
  { id: 'invites', label: 'Invites', Icon: LinkIcon,
    description: 'Create invite links, share them and revoke them.' },
  { id: 'expressions', label: 'Expressions', Icon: SmilePlus,
    description: 'Rename custom emotes and stickers. Upload or remove them on desktop or web.' },
  { id: 'webhooks', label: 'Webhooks', Icon: Webhook,
    description: 'Edit webhooks and regenerate their secrets.' },
  { id: 'bots', label: 'Bots', Icon: Bot,
    description: 'Create, install and manage bots, and regenerate their tokens.' },
  { id: 'theaterYoutubeCookies', label: 'Theater YouTube', Icon: Clapperboard,
    description: 'Manage the YouTube cookies Theater uses for playback.' },
  { id: 'welcome', label: 'Welcome Board', Icon: Sparkles,
    description: 'Set the rules, onboarding questions and answers new members see.' },
  { id: 'template', label: 'Template Import', Icon: Download,
    description: 'Preview and import a Realm template.' },
];

const SECTION_IDS = ALL_ITEMS.map((item) => item.id);

export function normalizeRealmSettingsSection(section: string | undefined): RealmSettingsSection | null {
  return SECTION_IDS.includes(section as RealmSettingsSection) ? (section as RealmSettingsSection) : null;
}

/** Same check as the desktop modal's `can()`: view-as-role grants nothing. */
export function canRealm(user: RealmSettingsUser | null, key: string): boolean {
  return !!user && !user.viewAsRole && (
    !!user.isOwner || user.role === 'owner' || user.role === 'admin'
    || hasPermissionKey(user.permissionKeys, key, user.permissions)
  );
}

/** Same rules as the desktop modal: view-as-role hides every admin tab. */
export function realmSettingsNavItems(user: RealmSettingsUser | null): RealmSettingsNavItem[] {
  const can = (key: string) => canRealm(user, key);
  const canManageServer = can('MANAGE_ROLES'); // Backend MANAGE_SERVER alias.
  const allowed: Record<RealmSettingsSection, boolean> = {
    accountClaim: true,
    overview: canManageServer,
    roles: can('MANAGE_ROLES'),
    members: can('MANAGE_ROLES'),
    moderation: canManageServer,
    auditLog: can('VIEW_AUDIT_LOG'),
    invites: canManageServer,
    expressions: can('MANAGE_CUSTOM_EMOTES') || can('MANAGE_CUSTOM_STICKERS'),
    webhooks: can('MANAGE_WEBHOOKS'),
    bots: can('MANAGE_BOTS'),
    theaterYoutubeCookies: canManageServer,
    welcome: canManageServer,
    template: canManageServer,
  };
  return ALL_ITEMS.filter((item) => allowed[item.id]);
}
