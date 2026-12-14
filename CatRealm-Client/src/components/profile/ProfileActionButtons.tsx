import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { ProfileContextMenu } from './ProfileContextMenu';
import type { Profile } from '../../types';

interface ProfileActionButtonsProps {
  profile: Profile;
  isOwnProfile: boolean;
  isBlocked: boolean;
  isFriend: boolean;
  hasPendingRequest: boolean;
  inCentralContext: boolean;
  canViewServerProfile: boolean;
  onMessage: () => void;
  onFriendRequest: () => void;
  onRemoveFriend: () => void;
  onBlock: () => void;
  onUnblock: () => void;
  onViewMainProfile: () => void;
  onViewServerProfile: () => void;
  onInviteToServer: () => void;
  onCopyUserId: () => void;
  onReport: () => void;
}

export function ProfileActionButtons({
  profile,
  isOwnProfile,
  isBlocked,
  isFriend,
  hasPendingRequest,
  inCentralContext,
  canViewServerProfile,
  onMessage,
  onFriendRequest,
  onRemoveFriend,
  onBlock,
  onUnblock,
  onViewMainProfile,
  onViewServerProfile,
  onInviteToServer,
  onCopyUserId,
  onReport,
}: ProfileActionButtonsProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Message Button */}
      {!isOwnProfile && !isBlocked && profile.accountType === 'central' && !profile.isBot && (
        <Button
          size="sm"
          variant="secondary"
          onClick={onMessage}
          className="flex-1"
        >
          {t('profile.message')}
        </Button>
      )}

      {/* Friend Button */}
      {!isOwnProfile && !isBlocked && profile.accountType === 'central' && !profile.isBot && (
        <Button
          size="sm"
          variant={isFriend ? 'ghost' : 'primary'}
          onClick={isFriend ? onRemoveFriend : onFriendRequest}
          disabled={hasPendingRequest}
          className="flex-1"
        >
          {hasPendingRequest
            ? t('profile.requestSent')
            : isFriend
            ? t('profile.removeFriend')
            : t('profile.addFriend')}
        </Button>
      )}

      {/* Three Dots Menu */}
      <div className="relative">
        <Button
          ref={menuButtonRef}
          size="sm"
          variant="ghost"
          onClick={() => setMenuOpen(!menuOpen)}
          className="px-3"
        >
          •••
        </Button>

        {menuOpen && (
          <ProfileContextMenu
            profile={profile}
            isOwnProfile={isOwnProfile}
            isBlocked={isBlocked}
            inCentralContext={inCentralContext}
            canViewServerProfile={canViewServerProfile}
            anchorRef={menuButtonRef}
            onClose={() => setMenuOpen(false)}
            onViewMainProfile={onViewMainProfile}
            onViewServerProfile={onViewServerProfile}
            onInviteToServer={onInviteToServer}
            onBlock={onBlock}
            onUnblock={onUnblock}
            onCopyUserId={onCopyUserId}
            onReport={onReport}
          />
        )}
      </div>
    </div>
  );
}
